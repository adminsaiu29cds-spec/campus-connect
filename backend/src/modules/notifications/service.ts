import nodemailer from "nodemailer";
import { decrypt } from "../../utils/crypto.js";
import { env } from "../../config/env.js";
import { db, type Tx } from "../../database/client.js";
import { accessToken, google, googleCan } from "../integrations/service.js";

export interface Note { type: string; title: string; body?: string; link?: string; announcementId?: string; dedupeKey?: string; email?: boolean }

/** Creates one notification per person. The unique keys make a repeat call a no-op, never a duplicate. */
export async function notify(userIds: (string | null | undefined)[], n: Note, tx: Tx | typeof db = db) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  if (!ids.length) return 0;
  const { email, ...data } = n;
  const made = await tx.notification.createManyAndReturn({ data: ids.map((userId) => ({ userId, ...data })), skipDuplicates: true, select: { id: true, userId: true } });
  if (made.length) {
    const phones = new Set((await tx.pushSubscription.findMany({ where: { userId: { in: made.map((m) => m.userId) } }, select: { userId: true }, distinct: ["userId"] })).map((p) => p.userId));
    if (phones.size) await tx.notificationDelivery.createMany({ data: made.filter((m) => phones.has(m.userId)).map((m) => ({ notificationId: m.id, channel: "PUSH" })) });
  }
  if (email && made.length) {
    const wants = await tx.user.findMany({ where: { id: { in: made.map((m) => m.userId) }, email: { not: null }, emailNotifications: true }, select: { id: true } });
    const ok = new Set(wants.map((w) => w.id));
    await tx.notificationDelivery.createMany({ data: made.filter((m) => ok.has(m.userId)).map((m) => ({ notificationId: m.id, channel: "EMAIL" })) });
  }
  return made.length;
}

const smtp = env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : null;

// ── Gmail with an app password: the simplest way, set up on screen by Admin ──
interface Mailer { verify(): Promise<unknown>; sendMail(m: { from: string; to: string; subject: string; text: string }): Promise<unknown>; close?(): void }
let build = (user: string, pass: string): Mailer => nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass }, pool: true, maxConnections: 2, connectionTimeout: 20_000 });
/** Tests use a stand-in for Gmail. */
export const useMailer = (f: typeof build) => { build = f; gmail?.t.close?.(); gmail = null; };
let gmail: { at: number; from: string; t: Mailer } | null = null;
async function gmailNow() {
  const r = await db.integration.findUnique({ where: { kind: "GMAIL" } });
  if (!r || r.status !== "CONNECTED" || !r.tokens || !r.accountEmail) return null;
  if (gmail?.at === r.updatedAt.getTime()) return gmail;
  let pass: string; try { pass = decrypt(r.tokens); } catch { return null; } // unreadable after the secret key changed: set it up again
  gmail?.t.close?.(); return (gmail = { at: r.updatedAt.getTime(), from: r.accountEmail, t: build(r.accountEmail, pass) });
}
/** Signs in to Gmail once, so a wrong app password is caught while Admin is still on the page. */
export async function checkGmail(user: string, pass: string) {
  const t = build(user, pass);
  try { await t.verify(); } catch (e) {
    const x = e as { code?: string; responseCode?: number };
    throw new Error(x.code === "EAUTH" || x.responseCode === 535 ? "Gmail didn't accept that email and app password. Check the address, make a new app password and paste it again." : /ETIMEDOUT|ECONNECTION|ESOCKET|ENOTFOUND|EDNS/.test(x.code ?? "") ? "Couldn't reach Gmail. Check this computer's internet connection and try again." : (e as Error).message);
  } finally { t.close?.(); }
}
export const mailVia = async () => (smtp ? "SMTP" : (await gmailNow()) ? "GMAIL" : (await googleCan("mail")) ? "GOOGLE" : null);
export const mailReady = async () => !!(await mailVia());
export async function sendMail(to: string, subject: string, text: string) {
  if (smtp) return void (await smtp.sendMail({ from: env.MAIL_FROM, to, subject, text }));
  const g = await gmailNow(); if (g) return void (await g.t.sendMail({ from: `Campus Connect <${g.from}>`, to, subject, text }));
  const r = await db.integration.findUnique({ where: { kind: "GOOGLE" }, select: { accountEmail: true } });
  if (!(await googleCan("mail")) || !r?.accountEmail) throw new Error("Email is not set up yet. Admin connects Google on the Integrations page.");
  await google.sendMail(await accessToken("GOOGLE"), { from: r.accountEmail, to, subject, text });
}

/** A Gmail account may send about 500 a day. Password mail isn't counted here, so some room is always left for it. */
const DAY = () => env.EMAILS_PER_DAY;
/** Sends queued email. A failure is retried with growing gaps, then marked FAILED where Admin can see it. */
export async function deliverQueued(send = sendMail) {
  // News that waited days for mail to be set up is stale by now: it stays in the app, without an email.
  await db.notificationDelivery.updateMany({ where: { channel: "EMAIL", status: "QUEUED", notification: { createdAt: { lt: new Date(Date.now() - 3 * 864e5) } } }, data: { status: "SKIPPED", lastError: "More than 3 days old by the time mail could be sent" } });
  const room = DAY() - (await db.notificationDelivery.count({ where: { channel: "EMAIL", status: "SENT", sentAt: { gte: new Date(Date.now() - 864e5) } } }));
  if (room <= 0) return 0; // the rest goes out as the day's room comes back
  const ready = { channel: "EMAIL", status: "QUEUED", nextAttemptAt: { lte: new Date() } }, urgent = await db.notificationDelivery.findMany({ where: { ...ready, notification: { announcement: { priority: "URGENT" } } }, take: Math.min(50, room), select: { id: true } }), others = await db.notificationDelivery.findMany({ where: { ...ready, id: { notIn: urgent.map((u) => u.id) } }, take: Math.min(50, room) - urgent.length, orderBy: { nextAttemptAt: "asc" }, select: { id: true } }), first = new Set(urgent.map((u) => u.id));
  const due = await db.notificationDelivery.findMany({
    where: { id: { in: [...first, ...others.map((o) => o.id)] } }, orderBy: { nextAttemptAt: "asc" },
    include: { notification: { include: { user: { select: { email: true, emailNotifications: true, passwordHash: true } }, announcement: { select: { expiresAt: true } } } } },
  });
  let sent = 0;
  for (const d of due.sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)))) {
    const { user, announcement, title, body, link } = d.notification;
    if (!user.email || !user.emailNotifications || (announcement?.expiresAt && announcement.expiresAt < new Date())) {
      await db.notificationDelivery.update({ where: { id: d.id }, data: { status: "SKIPPED" } });
      continue;
    }
    try {
      await send(user.email, title, [body, link && `Open it here: ${env.APP_URL}${link}`, user.passwordHash ? "" : `You haven't signed in yet. Set your password at ${env.APP_URL}/login, using "First time here?".`, "Campus Connect, Sai University\nYou can turn these emails off under Account and security."].filter(Boolean).join("\n\n"));
      await db.notificationDelivery.update({ where: { id: d.id }, data: { status: "SENT", sentAt: new Date(), attempts: { increment: 1 }, lastError: null } });
      sent++;
    } catch (e) {
      const attempts = d.attempts + 1;
      await db.notificationDelivery.update({
        where: { id: d.id },
        data: { attempts, lastError: String((e as Error).message).slice(0, 300), status: attempts >= 5 ? "FAILED" : "QUEUED", nextAttemptAt: new Date(Date.now() + 60_000 * 4 ** (attempts - 1)) },
      });
    }
  }
  return sent;
}
