import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { db } from "../../database/client.js";
import { decrypt, encrypt, token } from "../../utils/crypto.js";
import { bad, HttpError } from "../../utils/http.js";
import { IntegrationError, type Tokens } from "../../../../integrations/errors.js";
import * as google from "../../../../integrations/google-sheets/client.js";
import * as microsoft from "../../../../integrations/microsoft-graph/client.js";

export type Kind = "GOOGLE" | "MICROSOFT";
/** The app's own ID and secret: from .env, or typed by Admin on the Integrations page and stored encrypted. */
const app = async (k: Kind): Promise<google.App> => {
  let [clientId, clientSecret] = k === "GOOGLE" ? [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET] : [env.MICROSOFT_CLIENT_ID, env.MICROSOFT_CLIENT_SECRET];
  if (!clientId || !clientSecret) { const own = (await db.integration.findUnique({ where: { kind: `${k}_APP` } }))?.tokens; if (own) try { ({ clientId, clientSecret } = JSON.parse(decrypt(own))); } catch { /* unreadable after APP_SECRET changed: ask again below */ } }
  if (!clientId || !clientSecret) throw new IntegrationError("NOT_CONFIGURED", `${k === "GOOGLE" ? "Google" : "Microsoft"} isn't set up yet. Admin adds its client ID and secret on the Integrations page.`);
  return { clientId, clientSecret, redirectUri: `${env.APP_URL}/api/integrations/${k.toLowerCase()}/callback` };
};
export const configured = async (k: Kind) => { try { await app(k); return true; } catch { return false; } };
export async function saveApp(k: Kind, a: { clientId: string; clientSecret: string }) {
  const data = { tokens: encrypt(JSON.stringify(a)), status: "CONNECTED" };
  await db.integration.upsert({ where: { kind: `${k}_APP` }, create: { kind: `${k}_APP`, ...data }, update: data });
}

const pending = new Map<string, { verifier: string; userId: string; kind: Kind; until: number }>();
export async function begin(k: Kind, userId: string) {
  const a = await app(k), state = token(24), verifier = token(48), challenge = createHash("sha256").update(verifier).digest("base64url");
  for (const [s, p] of pending) if (p.until < Date.now()) pending.delete(s);
  pending.set(state, { verifier, userId, kind: k, until: Date.now() + 10 * 60_000 });
  return k === "GOOGLE" ? google.authUrl(a, state, challenge, env.GOOGLE_EXPECTED_ACCOUNT) : microsoft.authUrl(a, env.MICROSOFT_TENANT, state, challenge);
}
export async function finish(k: Kind, state: string, code: string, userId: string) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || p.kind !== k || p.userId !== userId || p.until < Date.now()) throw bad("This sign-in has expired. Start again from the Integrations page.", "STATE");
  const a = await app(k), t = k === "GOOGLE" ? await google.exchange(a, code, p.verifier) : await microsoft.exchange(a, env.MICROSOFT_TENANT, code, p.verifier);
  const email = await (k === "GOOGLE" ? google : microsoft).accountEmail(t.access);
  if (k === "GOOGLE" && env.GOOGLE_EXPECTED_ACCOUNT && email?.toLowerCase() !== env.GOOGLE_EXPECTED_ACCOUNT.toLowerCase()) throw bad(`Sign in as ${env.GOOGLE_EXPECTED_ACCOUNT}. You used ${email}.`, "WRONG_ACCOUNT");
  const data = { accountEmail: email, tokens: encrypt(JSON.stringify({ access: t.access, refresh: t.refresh, expiresAt: t.expiresAt } satisfies Tokens)), scopes: k === "GOOGLE" ? (t.scope?.split(" ") ?? google.SCOPES) : microsoft.SCOPES, status: "CONNECTED", lastError: null, connectedAt: new Date() };
  await db.integration.upsert({ where: { kind: k }, create: { kind: k, ...data }, update: data });
  return email;
}

/** Whether the connected Google account allowed one of the jobs. Each can be left out on Google's own screen. */
export async function googleCan(job: keyof typeof google.CAN) { const r = await db.integration.findUnique({ where: { kind: "GOOGLE" } }); return r?.status === "CONNECTED" && r.scopes.includes(google.CAN[job]); }

/** A working access token, refreshed when it is about to run out. A refusal is recorded so Admin sees "Reconnect". */
export async function accessToken(k: Kind) {
  const row = await db.integration.findUnique({ where: { kind: k } }), name = k === "GOOGLE" ? "Google" : "Microsoft";
  if (!row?.tokens || row.status === "DISCONNECTED") throw new IntegrationError("RECONNECT", `Connect ${name} first, on the Integrations page.`);
  let t: Tokens;
  try { t = JSON.parse(decrypt(row.tokens)) as Tokens; } catch { throw new IntegrationError("RECONNECT", `The saved ${name} sign-in can't be read, probably because APP_SECRET changed. Connect it again.`); }
  if (t.expiresAt > Date.now() + 60_000) return t.access;
  try {
    const n = k === "GOOGLE" ? await google.refresh(await app(k), t) : await microsoft.refresh(await app(k), env.MICROSOFT_TENANT, t);
    await db.integration.update({ where: { kind: k }, data: { tokens: encrypt(JSON.stringify({ access: n.access, refresh: n.refresh ?? t.refresh, expiresAt: n.expiresAt })), status: "CONNECTED", lastError: null } });
    return n.access;
  } catch (e) {
    if (e instanceof IntegrationError && e.problem === "RECONNECT") await db.integration.update({ where: { kind: k }, data: { status: "NEEDS_RECONNECT", lastError: e.message } });
    throw e;
  }
}
/** Runs an outside call and turns its failure into a clear answer, recording it on the Integrations page. */
export async function outside<T>(k: Kind | "TIMETABLE", run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (e) {
    if (!(e instanceof IntegrationError)) throw e;
    if (k !== "TIMETABLE") await db.integration.updateMany({ where: { kind: k }, data: { lastError: e.message, ...(e.problem === "RECONNECT" ? { status: "NEEDS_RECONNECT" } : {}) } });
    throw new HttpError({ RECONNECT: 409, NO_ACCESS: 409, NOT_FOUND: 404, RATE_LIMITED: 429, UNAVAILABLE: 502, BAD_FORMAT: 422, NOT_CONFIGURED: 409 }[e.problem], e.message, e.problem);
  }
}
export { google, microsoft };
