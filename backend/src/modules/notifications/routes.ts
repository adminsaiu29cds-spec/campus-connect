import { Router } from "express";
import { db } from "../../database/client.js";
import { z } from "zod";
import { limit } from "../../middleware/security.js";
import { bad, body, missing, param } from "../../utils/http.js";
import { pushKeys } from "./push.js";

/** Google, Apple, Mozilla and Microsoft run the services that carry these. The app never sends anywhere else. */
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
export const notifications = Router();
notifications.get("/", async (req, res) => {
  const [items, unread] = await Promise.all([db.notification.findMany({ where: { userId: req.actor.id }, orderBy: { createdAt: "desc" }, take: 60, select: { id: true, type: true, title: true, body: true, link: true, readAt: true, createdAt: true } }), db.notification.count({ where: { userId: req.actor.id, readAt: null } })]);
  res.json({ items, unread });
});
/** A phone asks for the key, the person taps Allow, and the phone hands back its own address. */
notifications.get("/push", async (req, res) => void res.json({ key: (await pushKeys()).publicKey, on: await db.pushSubscription.count({ where: { userId: req.actor.id } }) }));
notifications.post("/push", limit("push", 20, 3600), async (req, res) => {
  const b = body(z.object({ endpoint: z.string().url().startsWith("https://").max(1000), keys: z.object({ p256dh: z.string().min(40).max(200), auth: z.string().min(10).max(100) }), label: z.string().max(80).nullish() }), req);
  if (!PUSH_HOSTS.test(new URL(b.endpoint).hostname)) throw bad("This browser's notification service isn't supported.");
  // A phone passed to someone else stops getting the first person's messages.
  await db.pushSubscription.upsert({ where: { endpoint: b.endpoint }, create: { userId: req.actor.id, endpoint: b.endpoint, keys: b.keys, label: b.label }, update: { userId: req.actor.id, keys: b.keys, label: b.label } });
  res.status(201).json({ ok: true });
});
notifications.post("/push/off", async (req, res) => { const b = body(z.object({ endpoint: z.string().max(1000) }), req); await db.pushSubscription.deleteMany({ where: { endpoint: b.endpoint, userId: req.actor.id } }); res.json({ ok: true }); });
/** Each person clears their own list: one message, or everything already read. */
notifications.delete("/:id", async (req, res) => {
  const read = param(req) === "read", n = await db.notification.deleteMany({ where: { userId: req.actor.id, ...(read ? { readAt: { not: null } } : { id: param(req) }) } });
  if (!read && !n.count) throw missing("That notification");
  res.json({ ok: true, removed: n.count });
});
notifications.post("/:id/read", async (req, res) => {
  const all = param(req) === "all";
  const n = await db.notification.updateMany({ where: { userId: req.actor.id, readAt: null, ...(all ? {} : { id: param(req) }) }, data: { readAt: new Date() } });
  if (!all && !n.count && !(await db.notification.count({ where: { id: param(req), userId: req.actor.id } }))) throw missing("That notification");
  res.json({ ok: true });
});
