import webpush from "web-push";
import { env } from "../../config/env.js";
import { db } from "../../database/client.js";
import { decrypt, encrypt } from "../../utils/crypto.js";

/** The app's own pair of keys, made once. Phones that allowed notifications trust only this pair. */
let pair: { publicKey: string; privateKey: string } | null = null;
export async function pushKeys() {
  if (pair) return pair;
  const row = await db.systemSetting.findUnique({ where: { key: "push.keys" } }); if (row) return (pair = JSON.parse(decrypt(row.value as string)));
  const made = webpush.generateVAPIDKeys(); await db.systemSetting.create({ data: { key: "push.keys", value: encrypt(JSON.stringify(made)) } }).catch(() => {});
  return (pair = JSON.parse(decrypt((await db.systemSetting.findUniqueOrThrow({ where: { key: "push.keys" } })).value as string)));
}
export const forgetKeys = () => { pair = null; };
/** Anyone near the phone can read its lock screen, so these say only that something arrived. */
const QUIET = new Set(["LEAVE", "MENTORSHIP", "TICKET"]);
type Sub = { endpoint: string; keys: { p256dh: string; auth: string } };
const send = async (s: Sub, payload: string, urgent: boolean) => { const k = await pushKeys(); await webpush.sendNotification(s, payload, { vapidDetails: { subject: env.APP_URL.startsWith("https") ? env.APP_URL : "mailto:campus@localhost.invalid", ...k }, TTL: 3 * 86_400, urgency: urgent ? "high" : "normal", timeout: 15_000 }); };

/** Sends what is waiting to phones. One that no longer accepts them is forgotten. */
export async function deliverPush(out = send) {
  const due = await db.notificationDelivery.findMany({ where: { channel: "PUSH", status: "QUEUED", nextAttemptAt: { lte: new Date() } }, take: 400, orderBy: { nextAttemptAt: "asc" }, include: { notification: { include: { user: { select: { push: true } }, announcement: { select: { priority: true, expiresAt: true } } } } } });
  let sent = 0;
  for (let i = 0; i < due.length; i += 25) await Promise.all(due.slice(i, i + 25).map(async (d) => {
    const n = d.notification, old = n.readAt || (n.announcement?.expiresAt && n.announcement.expiresAt < new Date()); let ok = 0, retry = false, error: string | null = null;
    if (!old) for (const s of n.user.push) try { await out({ endpoint: s.endpoint, keys: s.keys as Sub["keys"] }, JSON.stringify({ title: n.title, body: QUIET.has(n.type) ? "" : n.body?.slice(0, 180) ?? "", link: n.link ?? "/", tag: n.id }), n.announcement?.priority === "URGENT"); ok++; } catch (e) {
      const code = (e as { statusCode?: number }).statusCode; error = `${code ?? ""} ${(e as Error).message}`.trim().slice(0, 300); if (code === 404 || code === 410) await db.pushSubscription.deleteMany({ where: { id: s.id } }); else retry = true;
    }
    const attempts = d.attempts + 1; if (ok) sent++;
    await db.notificationDelivery.update({ where: { id: d.id }, data: ok ? { status: "SENT", sentAt: new Date(), attempts, lastError: null } : retry && attempts < 4 ? { attempts, lastError: error, nextAttemptAt: new Date(Date.now() + 60_000 * 3 ** attempts) } : { status: retry ? "FAILED" : "SKIPPED", attempts, lastError: error } });
  }));
  return sent;
}
