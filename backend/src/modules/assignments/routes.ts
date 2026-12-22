import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { groupName, groupScope, openGroup, teachGroup } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { filesOf, storeFile, upload } from "../../utils/files.js";
import { bad, body, conflict, denied, id, missing, param } from "../../utils/http.js";
import { notify } from "../notifications/service.js";
import { localDate } from "../../utils/time.js";

export const assignments = Router();
const files = (req: import("express").Request) => (req.files as Express.Multer.File[]) ?? [];
const form = z.object({ title: z.string().trim().min(3).max(150), description: z.string().trim().max(5000).default(""), dueAt: z.string().datetime({ offset: true }), maxMarks: z.coerce.number().positive().max(1000).nullish(), allowLate: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).default(false) });

assignments.get("/", async (req, res) => {
  const a = req.actor;
  const rows = await db.assignment.findMany({ where: { group: groupScope(a), ...(a.isAdmin || a.groupIds.length ? {} : { cancelled: false }) }, include: { group: { include: { subject: true, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } } }, submissions: { where: a.studentId && !a.groupIds.length && !a.isAdmin ? { studentId: a.studentId } : {}, select: { id: true, studentId: true, submittedAt: true, late: true, marks: true, feedback: true, reviewedAt: true, text: true } } }, orderBy: { dueAt: "desc" }, take: 200 });
  const [mine, attached] = await Promise.all([a.studentId ? filesOf("submission", rows.flatMap((r) => r.submissions.map((s) => s.id))) : [], filesOf("assignment", rows.map((r) => r.id))]);
  res.json({ items: rows.map((r) => { const s = r.submissions.find((x) => x.studentId === a.studentId); return { id: r.id, title: r.title, description: r.description, dueAt: r.dueAt, maxMarks: r.maxMarks, allowLate: r.allowLate, cancelled: r.cancelled, groupId: r.groupId, group: groupName(r.group), files: attached.filter((f) => f.ownerId === r.id), canManage: a.isAdmin || a.groupIds.includes(r.groupId), ...(a.studentId ? { submission: s ? { ...s, files: mine.filter((f) => f.ownerId === s.id) } : null } : { submitted: r.submissions.length, reviewed: r.submissions.filter((x) => x.reviewedAt).length, enrolled: r.group._count.enrolments }) }; }) });
});
assignments.post("/", allow("assignments.manage"), upload.array("files", 5), async (req, res) => {
  const b = body(form.extend({ groupId: id }), req), g = await teachGroup(req.actor, b.groupId);
  if (g.status !== "ACTIVE") throw conflict("This group is cancelled.");
  if (new Date(b.dueAt) <= new Date()) throw bad("The deadline must be in the future.");
  const x = await db.assignment.create({ data: { ...b, createdBy: req.actor.id } });
  try { for (const f of files(req)) await storeFile(f, "assignment", x.id, req.actor.id); } catch (e) { await db.assignment.delete({ where: { id: x.id } }); throw e; }
  const who = await db.enrolment.findMany({ where: { groupId: g.id, status: "ACTIVE" }, include: { student: { select: { userId: true } } } });
  await notify(who.map((e) => e.student.userId), { type: "ASSIGNMENT", title: `New assignment: ${x.title}`, body: groupName(g), link: "/student/assignments" });
  await audit(req, "assignment.create", "Assignment", x.id, `Set "${x.title}" for ${groupName(g)}`);
  res.status(201).json({ id: x.id });
});
async function owned(req: import("express").Request) {
  const x = await db.assignment.findUnique({ where: { id: param(req) }, include: { group: { include: { subject: true } } } });
  if (!x) throw missing("That assignment");
  await teachGroup(req.actor, x.groupId);
  return x;
}
assignments.patch("/:id", allow("assignments.manage"), async (req, res) => {
  const x = await owned(req), b = body(form.partial().extend({ allowLate: z.boolean().optional(), description: z.string().max(5000).optional(), cancelled: z.boolean().optional() }), req);
  await db.assignment.update({ where: { id: x.id }, data: b });
  if (b.cancelled || b.dueAt) {
    const who = await db.enrolment.findMany({ where: { groupId: x.groupId, status: "ACTIVE" }, include: { student: { select: { userId: true } } } });
    await notify(who.map((e) => e.student.userId), { type: "ASSIGNMENT", title: b.cancelled ? `Assignment cancelled: ${x.title}` : `Deadline changed: ${x.title}`, link: "/student/assignments" });
  }
  await audit(req, "assignment.update", "Assignment", x.id, `Updated "${x.title}"`, b);
  res.json({ ok: true });
});
assignments.get("/:id/submissions", allow("assignments.manage"), async (req, res) => {
  const x = await owned(req);
  const [subs, roster] = await Promise.all([db.submission.findMany({ where: { assignmentId: x.id } }), db.enrolment.findMany({ where: { groupId: x.groupId, status: "ACTIVE" }, include: { student: { select: { id: true, fullName: true, prn: true } } }, orderBy: { student: { fullName: "asc" } } })]);
  const f = await filesOf("submission", subs.map((s) => s.id));
  res.json({ title: x.title, maxMarks: x.maxMarks, group: groupName(x.group), items: roster.map((r) => { const s = subs.find((q) => q.studentId === r.studentId); return { student: r.student, submission: s ? { ...s, files: f.filter((q) => q.ownerId === s.id) } : null }; }) });
});
assignments.post("/submissions/:id/review", allow("assignments.manage"), async (req, res) => {
  const b = body(z.object({ marks: z.number().min(0).nullable(), feedback: z.string().trim().max(3000).nullish() }), req);
  const s = await db.submission.findUnique({ where: { id: param(req) }, include: { assignment: true, student: true } });
  if (!s) throw missing("That submission");
  await teachGroup(req.actor, s.assignment.groupId);
  if (b.marks !== null && s.assignment.maxMarks !== null && b.marks > s.assignment.maxMarks) throw bad(`Marks can't be above ${s.assignment.maxMarks}.`);
  await db.submission.update({ where: { id: s.id }, data: { ...b, reviewedAt: new Date(), reviewedBy: req.actor.name } });
  await notify([s.student.userId], { type: "ASSIGNMENT", title: `Feedback on "${s.assignment.title}"`, link: "/student/assignments" });
  res.json({ ok: true });
});
assignments.post("/:id/submit", studentOnly, upload.array("files", 5), async (req, res) => {
  const b = body(z.object({ text: z.string().trim().max(10_000).nullish() }), req), studentId = req.actor.studentId!;
  const x = await db.assignment.findUnique({ where: { id: param(req) }, include: { submissions: { where: { studentId } } } });
  if (!x) throw missing("That assignment");
  const g = await openGroup(req.actor, x.groupId);
  if (!(await db.enrolment.count({ where: { studentId, groupId: g.id, status: "ACTIVE" } }))) throw denied();
  if (x.cancelled) throw conflict("This assignment was cancelled.");
  const late = new Date() > x.dueAt, prev = x.submissions[0];
  if (late && !x.allowLate) throw conflict("The deadline has passed.", "LATE");
  if (prev?.reviewedAt) throw conflict("Your work has already been reviewed, so it can't be replaced.");
  if (!files(req).length && !b.text) throw bad("Add a file or write your answer.");
  const s = await db.submission.upsert({ where: { assignmentId_studentId: { assignmentId: x.id, studentId } }, create: { assignmentId: x.id, studentId, text: b.text, late }, update: { text: b.text, late, submittedAt: new Date() } });
  if (files(req).length) { const old = await db.storedFile.findMany({ where: { ownerType: "submission", ownerId: s.id } }); for (const f of files(req)) await storeFile(f, "submission", s.id, req.actor.id); await db.storedFile.deleteMany({ where: { id: { in: old.map((o) => o.id) } } }); }
  const teachers = (await db.groupTeacher.findMany({ where: { groupId: x.groupId, endedAt: null }, select: { teacher: { select: { userId: true } } } })).flatMap((t) => (t.teacher.userId ? [t.teacher.userId] : []));
  await notify(teachers, { type: "ASSIGNMENT", title: `Work is coming in for "${x.title}"`, body: `${req.actor.name} handed in${late ? " late" : ""}. Open it to see everyone's work.`, link: "/teacher/assignments", dedupeKey: `handed-in:${x.id}:${localDate()}` });
  res.status(201).json({ id: s.id, late });
});
