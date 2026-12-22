import { Router } from "express";
import { env } from "../../config/env.js";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { audit } from "../../utils/audit.js";
import { bad, body, param } from "../../utils/http.js";
import { z } from "zod";
import { encrypt } from "../../utils/crypto.js";
import { checkGmail, mailReady, mailVia, sendMail } from "../notifications/service.js";
import { begin, configured, finish, google, googleCan, outside, saveApp, type Kind } from "./service.js";

export const integrations = Router();
integrations.use(allow("integrations.manage"));
const kind = (s: string): Kind => { const k = s.toUpperCase(); if (k !== "GOOGLE" && k !== "MICROSOFT") throw bad("Unknown integration."); return k; };

integrations.get("/", async (_req, res) => {
  const [rows, sources, queue] = await Promise.all([db.integration.findMany(), db.timetableSource.findMany(), db.notificationDelivery.groupBy({ by: ["status"], where: { channel: "EMAIL" }, _count: true })]);
  const ready = { GOOGLE: await configured("GOOGLE"), MICROSOFT: await configured("MICROSOFT") }, one = (k: Kind) => { const r = rows.find((x) => x.kind === k); return { kind: k, configured: ready[k], status: r?.status ?? "DISCONNECTED", accountEmail: r?.accountEmail ?? null, lastError: r?.lastError ?? null, connectedAt: r?.connectedAt ?? null, expected: k === "GOOGLE" ? env.GOOGLE_EXPECTED_ACCOUNT ?? null : null }; };
  res.json({ google: { ...one("GOOGLE"), redirectUri: `${env.APP_URL}/api/integrations/google/callback`, can: Object.fromEntries(await Promise.all((Object.keys(google.CAN) as (keyof typeof google.CAN)[]).map(async (j) => [j, await googleCan(j)]))) }, microsoft: one("MICROSOFT"), timetable: sources, email: { configured: await mailReady(), via: await mailVia(), gmail: rows.find((x) => x.kind === "GMAIL" && x.status === "CONNECTED")?.accountEmail ?? null, queue: Object.fromEntries(queue.map((q) => [q.status, q._count])) } });
});
/** Saved encrypted, and never shown again. */
integrations.put("/:kind/app", async (req, res) => {
  const k = kind(param(req, "kind")), b = body(z.object({ clientId: z.string().trim().min(10).max(300), clientSecret: z.string().trim().min(8).max(300) }), req);
  if (k === "GOOGLE" && !b.clientId.endsWith(".apps.googleusercontent.com")) throw bad("A Google client ID ends in .apps.googleusercontent.com. Copy it again from Google.");
  await saveApp(k, b);
  await audit(req, "integration.app", "Integration", k, `Saved the ${k === "GOOGLE" ? "Google" : "Microsoft"} client ID and secret`);
  res.json({ ok: true });
});
integrations.post("/email/test", async (req, res) => {
  if (!req.actor.email) throw bad("Your account has no email address to send a test to.");
  if (!(await mailReady())) throw bad("Set up mail first.", "NO_EMAIL");
  const via = await mailVia(); if (via === "GOOGLE") await outside("GOOGLE", () => sendMail(req.actor.email!, "Campus Connect can send mail", "This is a test. If you can read it, students and teachers will get mail from Campus Connect.")); else try { await sendMail(req.actor.email!, "Campus Connect can send mail", "This is a test. If you can read it, students and teachers will get mail from Campus Connect."); } catch (e) { throw bad(`The mail couldn't be sent: ${(e as Error).message}`, "MAIL_FAILED"); }
  res.json({ to: req.actor.email });
});
/** Gmail with an app password. The password is checked with Gmail, stored encrypted, and never shown again. */
integrations.put("/gmail", async (req, res) => {
  const b = body(z.object({ email: z.string().trim().toLowerCase().email("Type the full Gmail address."), password: z.string().transform((s) => s.replace(/\s+/g, "")).pipe(z.string().length(16, "An app password has 16 letters. Copy it again from Google.")) }), req);
  try { await checkGmail(b.email, b.password); } catch (e) { throw bad((e as Error).message, "GMAIL_REFUSED"); }
  const data = { accountEmail: b.email, tokens: encrypt(b.password), status: "CONNECTED", connectedAt: new Date(), lastError: null, scopes: [] as string[] };
  await db.integration.upsert({ where: { kind: "GMAIL" }, create: { kind: "GMAIL", ...data }, update: data });
  await audit(req, "integration.connect", "Integration", "GMAIL", `Mail is sent from ${b.email}`);
  res.json({ email: b.email });
});
integrations.delete("/gmail", async (req, res) => {
  await db.integration.deleteMany({ where: { kind: "GMAIL" } });
  await audit(req, "integration.disconnect", "Integration", "GMAIL", "Stopped sending mail through Gmail and deleted its app password");
  res.json({ ok: true });
});
integrations.post("/:kind/connect", async (req, res) => void res.json({ url: await outside(kind(param(req, "kind")), async () => begin(kind(param(req, "kind")), req.actor.id)) }));
integrations.get("/:kind/callback", async (req, res) => {
  const k = kind(param(req, "kind")), back = (q: string) => res.redirect(`${env.APP_URL}/admin/integrations?${q}`);
  if (typeof req.query.code !== "string" || typeof req.query.state !== "string") return void back(`problem=${encodeURIComponent("The sign-in was cancelled.")}`);
  try {
    const email = await outside(k, () => finish(k, req.query.state as string, req.query.code as string, req.actor.id));
    await audit(req, "integration.connect", "Integration", k, `Connected ${k === "GOOGLE" ? "Google" : "Microsoft"} as ${email}`);
    back(`connected=${k.toLowerCase()}`);
  } catch (e) { back(`problem=${encodeURIComponent((e as Error).message)}`); }
});
integrations.post("/:kind/disconnect", async (req, res) => {
  const k = kind(param(req, "kind"));
  await db.integration.updateMany({ where: { kind: k }, data: { status: "DISCONNECTED", tokens: null, lastError: null } });
  await audit(req, "integration.disconnect", "Integration", k, `Disconnected ${k === "GOOGLE" ? "Google" : "Microsoft"} and deleted its saved sign-in`);
  res.json({ ok: true });
});
