import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { groupName } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { blank, body, conflict, denied, param } from "../../utils/http.js";
import { claimEmail, setLoginActive } from "../accounts/service.js";

export const teachers = Router();
const fields = z.object({ name: z.string().trim().min(2).max(100), email: blank(z.string().trim().toLowerCase().email()), phone: blank(z.string().trim().max(20)) });

teachers.get("/", async (req, res) => {
  const a = req.actor;
  if (!a.isAdmin && !a.teacherId && !a.coordinatorId) throw denied();
  const full = a.permissions.has("staff.manage");
  const rows = await db.teacher.findMany({ orderBy: { name: "asc" }, include: { user: { select: { status: true, lastLoginAt: true, passwordHash: true } }, groups: { where: { endedAt: null, group: { status: "ACTIVE" } }, include: { group: { include: { subject: true } } } } } });
  res.json({ items: rows.map((t) => ({ id: t.id, name: t.name, active: t.active, groups: t.groups.map((g) => ({ id: g.groupId, name: groupName(g.group) })), ...(full ? { email: t.email, phone: t.phone, login: t.user?.passwordHash ? t.user.status : null, lastLoginAt: t.user?.lastLoginAt ?? null } : {}) })) });
});
teachers.post("/", allow("staff.manage"), async (req, res) => {
  const t = await db.teacher.create({ data: body(fields, req) });
  await audit(req, "teacher.create", "Teacher", t.id, `Added teacher ${t.name}`);
  res.status(201).json(t);
});
teachers.patch("/:id", allow("staff.manage"), async (req, res) => {
  const b = body(fields.partial().extend({ active: z.boolean().optional() }), req);
  const n = await db.groupTeacher.count({ where: { teacherId: param(req), endedAt: null, group: { status: "ACTIVE" } } });
  if (b.active === false && n) throw conflict(`Give this teacher's ${n} groups to someone else first.`, "TEACHER_IN_USE");
  const twin = b.email ? await db.teacher.findFirst({ where: { email: b.email, id: { not: param(req) } } }) : null;
  if (twin) throw conflict(`${twin.name} already uses this email. If it's the same person listed twice, deactivate one of them.`, "EMAIL_TAKEN");
  const t = await db.$transaction(async (tx) => {
    const t = await tx.teacher.update({ where: { id: param(req) }, data: b });
    // Someone who also coordinates keeps one login for both.
    if (t.userId && (b.email !== undefined || b.name)) return { ...t, userId: await claimEmail(tx, t.userId, t.email, t.name) };
    return t;
  });
  if (b.active !== undefined && !(await db.coordinator.count({ where: { userId: t.userId ?? "none", active: true } }))) await setLoginActive(req, t.userId, b.active);
  await audit(req, "teacher.update", "Teacher", t.id, `Updated teacher ${t.name}`, b);
  res.json(t);
});
