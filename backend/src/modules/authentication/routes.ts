import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { authenticate, COOKIE, cookieOptions } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { audit } from "../../utils/audit.js";
import { checkPassword, DUMMY_HASH, hashPassword, passwordProblem, sha256, token } from "../../utils/crypto.js";
import { bad, body, HttpError, missing, param } from "../../utils/http.js";
import { mailReady, sendMail } from "../notifications/service.js";
import { checkAllowed, knownBrowser, recordFailure, rememberBrowser, requireProof } from "./protection.js";

export const auth = Router();
const wrong = () => new HttpError(401, "Those details don't match an account.", "WRONG_LOGIN");

const findUser = (login: string) => db.user.findFirst({
  where: { OR: [{ email: login.toLowerCase() }, { student: { prn: { equals: login, mode: "insensitive" } } }] },
  include: { student: { select: { prn: true } } },
});

auth.post("/login", async (req, res) => {
  const b = body(z.object({ login: z.string().trim().min(1).max(100), password: z.string().min(1).max(200), proof: z.object({ challenge: z.string().max(300), nonce: z.string().max(40) }).nullish() }), req);
  const user = await findUser(b.login), known = user ? knownBrowser(req, user) : null;
  checkAllowed(b.login, user, known);
  requireProof(b.login, known, b.proof);
  const ok = await checkPassword(user?.passwordHash ?? DUMMY_HASH, b.password);
  if (!user?.passwordHash || !ok) {
    await recordFailure(b.login, user, known);
    throw wrong();
  }
  if (user.status === "DEACTIVATED") throw new HttpError(403, "This account is deactivated. Contact the college office.", "DEACTIVATED");
  const raw = token(32), hours = (await policies())["account.sessionHours"];
  await db.$transaction([
    db.session.create({ data: { tokenHash: sha256(raw), userId: user.id, userAgent: req.get("user-agent")?.slice(0, 200), ip: req.ip, expiresAt: new Date(Date.now() + hours * 36e5) } }),
    db.user.update({ where: { id: user.id }, data: { ...(known ? {} : { failedLogins: 0, lockedUntil: null }), lastLoginAt: new Date(), status: "ACTIVE" } }),
  ]);
  res.cookie(COOKIE, raw, { ...cookieOptions, maxAge: hours * 36e5 });
  rememberBrowser(req, res, user);
  res.json({ mustChangePassword: user.mustChangePassword });
});

/** Same answer whether or not the account exists. */
auth.post("/forgot", limit("forgot", 5, 900, (r) => String(r.body?.login).trim().toLowerCase().slice(0, 100)), async (req, res) => {
  const b = body(z.object({ login: z.string().trim().min(1).max(100) }), req);
  const user = await findUser(b.login);
  if (user?.email && user.status !== "DEACTIVATED" && (await mailReady())) await sendResetLink(user.id, user.email, 1).catch(() => {});
  res.json({ emailAvailable: await mailReady() });
});
export async function sendResetLink(userId: string, email: string, hours: number, invite = false) {
  const raw = token(32);
  await db.passwordResetRequest.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.passwordResetRequest.create({ data: { userId, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + hours * 36e5) } });
  await sendMail(email, invite ? "Your Campus Connect account" : "Set your Campus Connect password",
    `${invite ? "An account has been created for you on Campus Connect." : "Someone asked for a link to set your Campus Connect password. If it wasn't you, ignore this email."}\n\nChoose your password here. The link works once, for ${hours} hour${hours === 1 ? "" : "s"}:\n${env.APP_URL}/login/reset#${raw}`);
}
auth.post("/reset", limit("reset", 10, 900, (r) => sha256(String(r.body?.token))), async (req, res) => {
  const b = body(z.object({ token: z.string().min(20).max(100), password: z.string().max(200) }), req);
  const r = await db.passwordResetRequest.findUnique({ where: { tokenHash: sha256(b.token) }, include: { user: { include: { student: true } } } });
  if (!r || r.usedAt || r.expiresAt < new Date()) throw bad("This link has expired or was already used. Ask for a new one.", "LINK_EXPIRED");
  const problem = passwordProblem(b.password, { ...r.user, prn: r.user.student?.prn });
  if (problem) throw bad(problem, "WEAK_PASSWORD");
  const passwordHash = await hashPassword(b.password);
  await db.$transaction([
    db.passwordResetRequest.update({ where: { id: r.id }, data: { usedAt: new Date() } }),
    db.user.update({ where: { id: r.userId }, data: { passwordHash, mustChangePassword: false, failedLogins: 0, lockedUntil: null } }),
    db.session.updateMany({ where: { userId: r.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    db.auditLog.create({ data: { actorId: r.userId, actorName: r.user.name, action: "auth.reset", entity: "User", entityId: r.userId, summary: "Reset their password by email link", ip: req.ip } }),
  ]);
  res.json({ ok: true });
});

auth.use(authenticate);
auth.get("/me", async (req, res) => {
  const a = req.actor;
  const [unread, student, sections, user] = await Promise.all([
    db.notification.count({ where: { userId: a.id, readAt: null } }),
    a.studentId ? db.student.findUnique({ where: { id: a.studentId }, select: { prn: true, homeSection: { select: { number: true, name: true } } } }) : null,
    a.sectionIds.length ? db.homeSection.findMany({ where: { id: { in: a.sectionIds } }, select: { id: true, number: true, name: true }, orderBy: { number: "asc" } }) : [],
    db.user.findUniqueOrThrow({ where: { id: a.id }, select: { emailNotifications: true } }),
  ]);
  res.json({ emailNotifications: user.emailNotifications, emailAvailable: await mailReady(), id: a.id, name: a.name, email: a.email, roles: a.roles, permissions: [...a.permissions], mustChangePassword: a.mustChangePassword, studentId: a.studentId, teacherId: a.teacherId, unread, student, sections });
});
auth.post("/logout", async (req, res) => {
  await db.session.update({ where: { id: req.actor.sessionId }, data: { revokedAt: new Date() } });
  res.clearCookie(COOKIE, cookieOptions).json({ ok: true });
});
auth.post("/password", limit("password", 10, 900), async (req, res) => {
  const b = body(z.object({ current: z.string().max(200), next: z.string().max(200) }), req);
  const u = await db.user.findUniqueOrThrow({ where: { id: req.actor.id }, include: { student: true } });
  if (!u.passwordHash || !(await checkPassword(u.passwordHash, b.current))) throw bad("Your current password isn't right.", "WRONG_PASSWORD");
  if (b.current === b.next) throw bad("Choose a password you haven't just used.", "SAME_PASSWORD");
  const problem = passwordProblem(b.next, { ...u, prn: u.student?.prn });
  if (problem) throw bad(problem, "WEAK_PASSWORD");
  const passwordHash = await hashPassword(b.next);
  await db.$transaction([
    db.user.update({ where: { id: u.id }, data: { passwordHash, mustChangePassword: false } }),
    db.session.updateMany({ where: { userId: u.id, revokedAt: null, id: { not: req.actor.sessionId } }, data: { revokedAt: new Date() } }),
  ]);
  await audit(req, "auth.password", "User", u.id, "Changed their password");
  rememberBrowser(req, res, { ...u, passwordHash });
  res.json({ ok: true });
});
auth.get("/sessions", async (req, res) => {
  const items = await db.session.findMany({ where: { userId: req.actor.id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastSeenAt: "desc" }, select: { id: true, userAgent: true, ip: true, createdAt: true, lastSeenAt: true } });
  res.json({ items: items.map((s) => ({ ...s, current: s.id === req.actor.sessionId })) });
});
auth.post("/sessions/:id/revoke", async (req, res) => {
  const which = param(req);
  const n = await db.session.updateMany({ where: { userId: req.actor.id, revokedAt: null, id: which === "others" ? { not: req.actor.sessionId } : which }, data: { revokedAt: new Date() } });
  if (which !== "others" && !n.count) throw missing("That session");
  res.json({ ended: n.count });
});
auth.post("/preferences", async (req, res) => {
  const b = body(z.object({ emailNotifications: z.boolean() }), req);
  await db.user.update({ where: { id: req.actor.id }, data: b });
  res.json({ ok: true });
});
