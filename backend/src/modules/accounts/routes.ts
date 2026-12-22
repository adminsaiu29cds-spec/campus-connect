import { Router } from "express";
import { z } from "zod";
import { allow } from "../../middleware/auth.js";
import { db } from "../../database/client.js";
import { limit } from "../../middleware/security.js";
import { audit } from "../../utils/audit.js";
import { checkPassword, hashPassword, temporaryPassword } from "../../utils/crypto.js";
import { bad, body, conflict, id, missing, param } from "../../utils/http.js";
import { notify } from "../notifications/service.js";
import { issueLogins } from "./service.js";

export const accounts = Router();
accounts.post("/issue", allow("accounts.manage"), async (req, res) => {
  const b = body(z.object({ kind: z.enum(["student", "teacher", "coordinator"]), ids: z.array(id).min(1).max(500), method: z.enum(["password", "email"]) }), req);
  res.set("Cache-Control", "no-store").json(await issueLogins(req, b.kind, b.ids, b.method));
});

// ───────────── Admins ─────────────
/** Adding or removing an Admin asks for the password again: it hands over everything. */
const sure = async (req: import("express").Request, password: string) => { const u = await db.user.findUniqueOrThrow({ where: { id: req.actor.id } }); if (!u.passwordHash || !(await checkPassword(u.passwordHash, password))) throw bad("That password isn't right.", "WRONG_PASSWORD"); };
accounts.get("/admins", allow("accounts.manage"), async (req, res) => {
  const rows = await db.user.findMany({ where: { roles: { some: { role: "ADMIN" } }, status: { not: "DEACTIVATED" } }, select: { id: true, name: true, email: true, lastLoginAt: true }, orderBy: { createdAt: "asc" } });
  res.json({ items: rows.map((r) => ({ ...r, you: r.id === req.actor.id })) });
});
accounts.post("/admins", allow("accounts.manage"), limit("admins", 10, 3600), async (req, res) => {
  const b = body(z.object({ name: z.string().trim().min(2).max(120), email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) }), req); await sure(req, b.password);
  const has = await db.user.findUnique({ where: { email: b.email }, include: { roles: true, student: { select: { id: true } } } });
  if (has?.roles.some((r) => r.role === "ADMIN") && has.status !== "DEACTIVATED") throw conflict("That person is already an Admin.");
  if (has?.student) throw conflict("That email belongs to a student.");
  const password = has?.passwordHash && has.status !== "DEACTIVATED" ? null : temporaryPassword(), passwordHash = password ? await hashPassword(password) : undefined;
  const u = await db.$transaction(async (tx) => { const x = has ? await tx.user.update({ where: { id: has.id }, data: password ? { passwordHash, mustChangePassword: true, status: "ACTIVE", failedLogins: 0, lockedUntil: null } : {} }) : await tx.user.create({ data: { name: b.name, email: b.email, passwordHash } }); await tx.userRole.upsert({ where: { userId_role: { userId: x.id, role: "ADMIN" } }, create: { userId: x.id, role: "ADMIN" }, update: {} }); await audit(req, "admin.add", "User", x.id, `Made ${x.name} (${b.email}) an Admin`, undefined, tx); return x; });
  await notify((await db.userRole.findMany({ where: { role: "ADMIN", userId: { not: u.id } } })).map((r) => r.userId), { type: "SECURITY", title: `${u.name} is now an Admin`, body: `Added by ${req.actor.name}.`, link: "/admin/settings" });
  res.status(201).set("Cache-Control", "no-store").json({ id: u.id, login: b.email, password });
});
accounts.post("/admins/:id/remove", allow("accounts.manage"), async (req, res) => {
  const b = body(z.object({ password: z.string().min(1).max(200) }), req), uid = param(req); await sure(req, b.password); if (uid === req.actor.id) throw conflict("You can't remove yourself. Ask another Admin.");
  await db.$transaction(async (tx) => {
    const all = await tx.userRole.findMany({ where: { role: "ADMIN", user: { status: { not: "DEACTIVATED" } } }, include: { user: { include: { roles: true } } } }), x = all.find((r) => r.userId === uid); if (!x) throw missing("That Admin"); if (all.length < 2) throw conflict("There must always be one Admin.");
    await tx.userRole.delete({ where: { userId_role: { userId: uid, role: "ADMIN" } } }); if (x.user.roles.length === 1) await tx.user.update({ where: { id: uid }, data: { status: "DEACTIVATED" } });
    await tx.session.updateMany({ where: { userId: uid, revokedAt: null }, data: { revokedAt: new Date() } }); await audit(req, "admin.remove", "User", uid, `${x.user.name} is no longer an Admin`, undefined, tx);
  });
  res.json({ ok: true });
});
