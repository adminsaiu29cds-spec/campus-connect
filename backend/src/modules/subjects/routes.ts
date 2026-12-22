import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { groupScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { body, conflict, param } from "../../utils/http.js";

export const subjects = Router();
const fields = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Use letters, numbers and dashes"), name: z.string().trim().min(2).max(120), description: z.string().trim().max(2000).nullish(),
  credits: z.number().min(0).max(30), semester: z.number().int().min(1).max(12).nullish(), isElective: z.boolean().default(false), sourceCourseIds: z.array(z.string().max(120)).optional(),
});
subjects.get("/", async (req, res) => {
  const a = req.actor;
  const rows = await db.subject.findMany({
    where: a.isAdmin ? {} : { groups: { some: groupScope(a) } }, orderBy: { name: "asc" },
    include: { groups: { where: { AND: [groupScope(a), { term: { isCurrent: true } }] }, orderBy: [{ kind: "asc" }, { number: "asc" }], include: { teachers: { where: { endedAt: null }, include: { teacher: { select: { id: true, name: true } } } }, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } } } },
  });
  res.json({ items: rows.map((s) => ({ ...s, groups: s.groups.map(({ teachers, _count, ...g }) => ({ ...g, teachers: teachers.map((t) => t.teacher), ...(a.studentId && !a.isAdmin ? {} : { students: _count.enrolments }) })) })) });
});
subjects.post("/", allow("subjects.manage"), async (req, res) => {
  const s = await db.subject.create({ data: body(fields, req) });
  await audit(req, "subject.create", "Subject", s.id, `Created subject ${s.name}`);
  res.status(201).json(s);
});
subjects.patch("/:id", allow("subjects.manage"), async (req, res) => {
  const b = body(z.object({ ...fields.partial().shape, isElective: z.boolean().optional(), active: z.boolean().optional() }), req);
  if (b.active === false) {
    const n = await db.subjectGroup.count({ where: { subjectId: param(req), status: "ACTIVE" } });
    if (n) throw conflict(`Cancel this subject's ${n} active groups first. That keeps their records and tells the students.`, "SUBJECT_IN_USE");
  }
  const s = await db.subject.update({ where: { id: param(req) }, data: b });
  await audit(req, "subject.update", "Subject", s.id, `Updated subject ${s.name}`, b);
  res.json(s);
});
