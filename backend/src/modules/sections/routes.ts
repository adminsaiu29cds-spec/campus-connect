import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { audit } from "../../utils/audit.js";
import { body, conflict, denied, id, param, reason } from "../../utils/http.js";

export const sections = Router();
const manage = allow("sections.manage");

/** Numbers and names are college structure, open to every signed-in user. Counts and coordinators are for staff. */
sections.get("/", async (req, res) => {
  const a = req.actor, staff = a.isAdmin || a.sectionIds.length > 0;
  const rows = await db.homeSection.findMany({ orderBy: { number: "asc" }, include: { coordinators: { include: { coordinator: { select: { id: true, name: true } } } }, _count: { select: { students: { where: { status: "ACTIVE" } } } } } });
  res.json({ items: rows.map((s) => ({ id: s.id, number: s.number, name: s.name, active: s.active, mine: a.sectionIds.includes(s.id), ...(staff && (a.isAdmin || a.sectionIds.includes(s.id)) ? { students: s._count.students, coordinators: s.coordinators.map((c) => c.coordinator) } : {}) })) });
});
sections.post("/", manage, async (req, res) => {
  const b = body(z.object({ number: z.number().int().min(1).max(999), name: z.string().trim().max(60).nullish() }), req);
  const s = await db.homeSection.create({ data: { number: b.number, name: b.name || `Section ${b.number}` } });
  await audit(req, "section.create", "HomeSection", s.id, `Created Section ${s.number}`);
  res.status(201).json(s);
});
sections.patch("/:id", manage, async (req, res) => {
  const b = body(z.object({ name: z.string().trim().min(1).max(60).optional(), active: z.boolean().optional(), coordinatorIds: z.array(id).optional() }), req);
  const sid = param(req);
  const n = await db.student.count({ where: { homeSectionId: sid, status: "ACTIVE" } });
  if (b.active === false && n) throw conflict(`Move this section's ${n} students first, then deactivate it.`, "SECTION_IN_USE");
  const s = await db.$transaction(async (tx) => {
    if (b.coordinatorIds) {
      await tx.coordinatorSection.deleteMany({ where: { sectionId: sid } });
      await tx.coordinatorSection.createMany({ data: b.coordinatorIds.map((coordinatorId) => ({ coordinatorId, sectionId: sid })) });
    }
    const s = await tx.homeSection.update({ where: { id: sid }, data: { name: b.name, active: b.active } });
    await audit(req, "section.update", "HomeSection", sid, `Updated Section ${s.number}`, b, tx);
    return s;
  });
  res.json(s);
});
/** Moves students to another home section. Their subject groups are untouched. */
sections.post("/:id/assign", allow("students.manage"), async (req, res) => {
  const b = body(z.object({ studentIds: z.array(id).min(1).max(1000), reason }), req);
  const to = await db.homeSection.findUniqueOrThrow({ where: { id: param(req) } });
  if (!to.active) throw conflict("That section is inactive.");
  if (!req.actor.isAdmin) throw denied();
  const moved = await db.$transaction(async (tx) => {
    const list = await tx.student.findMany({ where: { id: { in: b.studentIds }, OR: [{ homeSectionId: null }, { homeSectionId: { not: to.id } }] }, select: { id: true } });
    const ids = list.map((s) => s.id);
    await tx.sectionMembership.updateMany({ where: { studentId: { in: ids }, endedAt: null }, data: { endedAt: new Date() } });
    await tx.sectionMembership.createMany({ data: ids.map((studentId) => ({ studentId, sectionId: to.id, reason: b.reason, changedBy: req.actor.name })) });
    await tx.student.updateMany({ where: { id: { in: ids } }, data: { homeSectionId: to.id } });
    await audit(req, "section.assign", "HomeSection", to.id, `Moved ${ids.length} students to Section ${to.number}`, { reason: b.reason, ids }, tx);
    return ids.length;
  });
  res.json({ moved });
});
