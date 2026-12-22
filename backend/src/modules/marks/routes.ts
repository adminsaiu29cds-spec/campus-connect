import { Router } from "express";
import { z } from "zod";
import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { groupName, groupScope, rosterScope, teachGroup, openGroup, type Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { bad, body, conflict, denied, id, missing, param, query, reason } from "../../utils/http.js";
import { notify } from "../notifications/service.js";
import { admins } from "../services/leave.js";
import { gradeBands, gradeFor, studentResults, tellMarks } from "./service.js";
import { groupTests, TESTS } from "./tests.js";

export const marks = Router();
/** Teachers send and correct their own groups' marks, unless the college wants Admin to approve them first. */
async function ownMarks(a: Actor, groupId: string | null) {
  if (a.isAdmin) return;
  if (!groupId || !a.groupIds.includes(groupId)) throw denied("You can only do this for groups you teach.");
  if ((await policies())["marks.approvalRequired"]) throw denied("Your college asks Admin to approve and send marks.");
}
/** "Mid 1", "Mid 1 and Mid 2", "Mid 1, Mid 2 and Quiz" */
export const listed = (n: string[]) => (n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`);
marks.get("/mine", studentOnly, async (req, res) => void res.json(await studentResults(req.actor.studentId!, { publishedOnly: true })));

// ── Assessment structure ──
const assessment = z.object({ name: z.string().trim().min(2).max(80), type: z.enum(["INTERNAL", "ASSIGNMENT", "PRACTICAL", "MID_SEMESTER", "END_SEMESTER", "OTHER"]), minMarks: z.number().default(0), maxMarks: z.number().positive().max(1000), weight: z.number().min(0).max(100) });
marks.get("/assessments", allow("marks.view", "marks.upload", "assessments.manage"), async (req, res) => {
  const q = query(z.object({ subjectId: id.optional() }), req);
  const rows = await db.assessment.findMany({ where: { term: { isCurrent: true }, subjectId: q.subjectId, subject: req.actor.isAdmin ? {} : { groups: { some: groupScope(req.actor) } } }, include: { subject: { select: { name: true, code: true } }, _count: { select: { marks: true } } }, orderBy: [{ subject: { name: "asc" } }, { createdAt: "asc" }] });
  res.json({ items: rows });
});
marks.post("/assessments", allow("assessments.manage"), async (req, res) => {
  const b = body(assessment.extend({ subjectId: id }), req);
  if (!req.actor.isAdmin) throw denied("Only Admin sets up a test for every group of a subject. Add it to your own group instead.");
  if (b.maxMarks <= b.minMarks) throw bad("Maximum marks must be above the minimum.");
  const term = await db.term.findFirst({ where: { isCurrent: true } });
  if (!term) throw conflict("Set the current term first, under Settings.", "NO_TERM");
  const x = await db.assessment.create({ data: { ...b, termId: term.id } });
  await audit(req, "assessment.create", "Assessment", x.id, `Added assessment ${x.name}`, b);
  res.status(201).json(x);
});
marks.get("/tests", allow("marks.view", "marks.upload"), (_req, res) => void res.json({ items: TESTS.map(({ name, type, max }) => ({ name, type, max })) }));
/** The tests one group uses, chosen from the fixed names. Each teacher decides what theirs are out of. */
marks.post("/groups/:id/tests", allow("assessments.manage"), async (req, res) => {
  const b = body(z.object({ tests: z.array(z.object({ name: z.enum(TESTS.map((t) => t.name) as [string, ...string[]]), maxMarks: z.number().positive().max(1000), weight: z.number().min(0).max(100).default(0) })).min(1).max(TESTS.length) }), req), g = await teachGroup(req.actor, param(req));
  const made = await db.$transaction(async (tx) => {
    const have = new Map((await groupTests(g, tx)).filter((x) => x.groupId === g.id).map((x) => [x.name, x])), out = [];
    for (const t of b.tests) out.push(have.get(t.name) ?? (await tx.assessment.create({ data: { name: t.name, type: TESTS.find((x) => x.name === t.name)!.type, maxMarks: t.maxMarks, weight: t.weight, subjectId: g.subjectId, termId: g.termId, groupId: g.id } })));
    await audit(req, "assessment.create", "SubjectGroup", g.id, `Set up ${listed(b.tests.map((t) => t.name))} for ${groupName(g)}`, b, tx);
    return out;
  });
  res.status(201).json({ items: made });
});
marks.patch("/assessments/:id", allow("assessments.manage"), async (req, res) => {
  const b = body(assessment.partial(), req), aid = param(req);
  const x = await db.assessment.findUnique({ where: { id: aid }, include: { marks: { select: { score: true, state: true } } } });
  if (!x) throw missing("That assessment");
  if (!req.actor.isAdmin && (!x.groupId || !req.actor.groupIds.includes(x.groupId))) throw denied("You can only change tests of groups you teach.");
  if (x.groupId && b.name && b.name !== x.name) throw bad("The names are fixed. Add another test instead.");
  const max = b.maxMarks ?? x.maxMarks, min = b.minMarks ?? x.minMarks;
  if (max <= min) throw bad("Maximum marks must be above the minimum.");
  if (x.marks.some((m) => m.score !== null && (m.score > max || m.score < min))) throw conflict("Some saved marks would fall outside that range.");
  // The teacher decides what a test is out of, even after sending, as long as every mark still fits. Students who can see it are told.
  const sent = x.marks.some((m) => m.state === "PUBLISHED"), changed = max !== x.maxMarks;
  await db.assessment.update({ where: { id: aid }, data: b });
  await audit(req, "assessment.update", "Assessment", aid, `Updated assessment ${x.name}${changed ? ` (now out of ${max}, was ${x.maxMarks})` : ""}`, b);
  if (sent && changed) {
    const who = await db.mark.findMany({ where: { assessmentId: aid, state: "PUBLISHED" }, select: { student: { select: { userId: true } } } }), subj = await db.subject.findUnique({ where: { id: x.subjectId }, select: { name: true } });
    await notify(who.map((m) => m.student.userId), { type: "MARKS", title: `${subj?.name ?? "A subject"}: ${x.name} is now out of ${max}`, body: `It was out of ${x.maxMarks}. Your mark stays the same.`, link: "/student/marks" });
  }
  res.json({ ok: true });
});
marks.delete("/assessments/:id", allow("assessments.manage"), async (req, res) => {
  const own = await db.assessment.findUnique({ where: { id: param(req) }, select: { groupId: true } });
  if (!own) throw missing("That assessment");
  if (!req.actor.isAdmin && (!own.groupId || !req.actor.groupIds.includes(own.groupId))) throw denied("You can only change tests of groups you teach.");
  if (await db.mark.count({ where: { assessmentId: param(req) } })) throw conflict("This assessment has marks, so it can't be deleted.", "IN_USE");
  const x = await db.assessment.delete({ where: { id: param(req) } });
  await audit(req, "assessment.delete", "Assessment", x.id, `Deleted assessment ${x.name}`);
  res.json({ ok: true });
});

// ── Marks for one group ──
marks.get("/groups/:id", allow("marks.view"), async (req, res) => {
  const g = await openGroup(req.actor, param(req)), full = req.actor.isAdmin || req.actor.groupIds.includes(g.id);
  const [assessments, students] = await Promise.all([
    groupTests(g),
    db.student.findMany({ where: { AND: [rosterScope(req.actor, g.id), { enrolments: { some: { groupId: g.id, status: { in: ["ACTIVE", "COMPLETED"] } } } }] }, select: { id: true, prn: true, fullName: true, homeSection: { select: { number: true } }, marks: { where: { assessment: { subjectId: g.subjectId, termId: g.termId }, ...(full ? {} : { state: { in: ["APPROVED", "PUBLISHED"] } }) }, select: { id: true, assessmentId: true, score: true, status: true, state: true } } }, orderBy: { fullName: "asc" } }),
  ]);
  const approval = (await policies())["marks.approvalRequired"];
  res.json({ group: groupName(g), subjectId: g.subjectId, assessments, students, approval, canSend: req.actor.isAdmin || (!approval && req.actor.groupIds.includes(g.id) && req.actor.permissions.has("marks.publish")) });
});
/** Typing marks in by hand. Approved marks are never touched here. */
marks.put("/groups/:id", allow("marks.upload"), async (req, res) => {
  const b = body(z.object({ assessmentId: id.optional(), submit: z.boolean(), marks: z.array(z.object({ assessmentId: id.optional(), studentId: id, score: z.number().nullable(), status: z.enum(["SCORED", "ABSENT", "WITHHELD"]) })).min(1).max(5000) }), req);
  const g = await teachGroup(req.actor, param(req));
  const tests = new Map((await groupTests(g)).map((x) => [x.id, x])), of = (m: { assessmentId?: string }) => tests.get(m.assessmentId ?? b.assessmentId ?? "");
  const enrolled = new Set((await db.enrolment.findMany({ where: { groupId: g.id, status: { in: ["ACTIVE", "COMPLETED"] } }, select: { studentId: true } })).map((e) => e.studentId));
  for (const m of b.marks) {
    const x = of(m); if (!x) throw missing("That test");
    if (!enrolled.has(m.studentId)) throw bad("One of those students isn't in this group.", "NOT_ENROLLED");
    if ((m.status === "SCORED") !== (m.score !== null)) throw bad("Enter a mark, or choose Absent or Withheld.");
    if (m.score !== null && (m.score > x.maxMarks || m.score < x.minMarks)) throw bad(`${m.score} is outside ${x.minMarks}–${x.maxMarks} for ${x.name}.`, "OUT_OF_RANGE");
  }
  const state = !b.submit ? "DRAFT" : (await policies())["marks.approvalRequired"] ? "SUBMITTED" : "APPROVED";
  await db.$transaction(async (tx) => {
    const old = new Map((await tx.mark.findMany({ where: { assessmentId: { in: [...tests.keys()] }, studentId: { in: b.marks.map((m) => m.studentId) } } })).map((m) => [`${m.assessmentId}:${m.studentId}`, m]));
    for (const m of b.marks) {
      const x = of(m)!, o = old.get(`${x.id}:${m.studentId}`), data = { score: m.score, status: m.status, state, groupId: g.id, enteredBy: req.actor.name } as const;
      if (o && (o.state === "APPROVED" || o.state === "PUBLISHED")) { if (o.score === m.score && o.status === m.status) continue; throw conflict("Some of these marks are already approved. Use a correction to change them.", "APPROVED"); }
      if (o) await tx.mark.update({ where: { id: o.id }, data }); else await tx.mark.create({ data: { ...data, assessmentId: x.id, studentId: m.studentId } });
    }
    await audit(req, "marks.enter", "SubjectGroup", g.id, `${b.submit ? "Submitted" : "Saved"} ${b.marks.length} marks for ${listed([...new Set(b.marks.map((m) => of(m)!.name))])}, ${groupName(g)}`, undefined, tx);
  });
  if (state === "SUBMITTED") await notify((await admins()).filter((u) => u !== req.actor.id), { type: "MARKS", title: `${req.actor.name} sent marks for approval`, body: `${listed([...new Set(b.marks.map((m) => of(m)!.name))])}, ${groupName(g)}`, link: "/admin/marks", dedupeKey: `marks-sent:${g.id}:${[...tests.keys()].sort().join(",")}:${Math.floor(Date.now() / 600_000)}` });
  res.json({ state });
});

// ── Approval and publication, per assessment and group ──
marks.get("/batches", allow("marks.view"), async (req, res) => {
  const a = req.actor;
  const rows = await db.mark.groupBy({ by: ["assessmentId", "groupId", "state"], where: { assessment: { term: { isCurrent: true } }, group: groupScope(a), ...(a.isAdmin || a.teacherId ? {} : { state: { in: ["APPROVED", "PUBLISHED"] } }) }, _count: true, _avg: { score: true } });
  const [as, gs] = await Promise.all([db.assessment.findMany({ where: { id: { in: rows.map((r) => r.assessmentId) } }, include: { subject: true } }), db.subjectGroup.findMany({ where: { id: { in: rows.map((r) => r.groupId) } }, include: { subject: true, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } } })]);
  const out = new Map<string, object & { states: Record<string, number> }>();
  for (const r of rows) {
    const x = as.find((q) => q.id === r.assessmentId)!, g = gs.find((q) => q.id === r.groupId)!, key = `${r.assessmentId}:${r.groupId}`;
    const e = out.get(key) ?? { assessmentId: x.id, assessment: x.name, max: x.maxMarks, groupId: g.id, group: groupName(g), subject: x.subject.name, enrolled: g._count.enrolments, states: {} as Record<string, number> };
    e.states[r.state] = r._count; out.set(key, e);
  }
  res.json({ items: [...out.values()] });
});
const batch = z.object({ assessmentId: id.optional(), assessmentIds: z.array(id).min(1).max(20).optional(), groupId: id }).refine((b) => b.assessmentId || b.assessmentIds, "Choose at least one test");
const step = (from: ("DRAFT" | "SUBMITTED" | "APPROVED")[], to: "APPROVED" | "PUBLISHED" | "DRAFT", verb: string) => async (req: import("express").Request, res: import("express").Response) => {
  const b = body(batch.and(z.object({ reason: reason.optional() })), req), ids = b.assessmentIds ?? [b.assessmentId!];
  await ownMarks(req.actor, b.groupId);
  if (to === "DRAFT" && !b.reason) throw bad("Say what needs fixing.", "REASON_REQUIRED");
  const approval = (await policies())["marks.approvalRequired"]; // off: saved marks can be sent straight away
  const where = { assessmentId: { in: ids }, groupId: b.groupId, state: { in: to === "PUBLISHED" && !approval ? (["DRAFT", "SUBMITTED", "APPROVED"] as const).slice() : from } };
  const n = await db.$transaction(async (tx) => {
    const list = await tx.mark.findMany({ where, include: { student: { select: { userId: true } }, assessment: { include: { subject: true } } } });
    if (!list.length) throw conflict(`There are no marks waiting to be ${verb}.`, "NOTHING_TO_DO");
    await tx.mark.updateMany({ where, data: { state: to, ...(to === "APPROVED" ? { approvedBy: req.actor.name } : to === "PUBLISHED" ? { publishedAt: new Date() } : {}) } });
    const subject = list[0]!.assessment.subject.name, order = new Map(ids.map((x, i) => [x, i])), names = [...new Map(list.map((m) => [m.assessment.id, m.assessment.name]))].sort((p, q) => order.get(p[0])! - order.get(q[0])!).map(([, n]) => n);
    await audit(req, `marks.${verb}`, "SubjectGroup", b.groupId, `${list.length} marks ${verb} for ${subject}, ${listed(names)}`, b, tx);
    if (to === "PUBLISHED") {
      await tellMarks(list, ids, tx);
    }
    if (to === "APPROVED" || to === "DRAFT") {
      const teachers = (await tx.groupTeacher.findMany({ where: { groupId: b.groupId, endedAt: null }, select: { teacher: { select: { userId: true } } } })).flatMap((t) => (t.teacher.userId && t.teacher.userId !== req.actor.id ? [t.teacher.userId] : []));
      await notify(teachers, { type: "MARKS", title: to === "APPROVED" ? `${subject} marks approved: ${listed(names)}` : `${subject} marks sent back: ${listed(names)}`, body: to === "APPROVED" ? `${req.actor.name} approved them. You can send them to students now.` : `${req.actor.name}: ${b.reason}`, link: "/teacher/marks" }, tx);
    }
    return list.length;
  });
  res.json({ changed: n });
};
marks.post("/approve", allow("marks.approve"), step(["SUBMITTED"], "APPROVED", "approved"));
marks.post("/return", allow("marks.approve"), step(["SUBMITTED"], "DRAFT", "returned"));
marks.post("/publish", allow("marks.publish"), step(["APPROVED"], "PUBLISHED", "published"));

/** The only way to change an approved mark: a named person, a reason, and the old value kept. */
marks.post("/:id/correct", allow("marks.approve"), async (req, res) => {
  const b = body(z.object({ score: z.number().nullable(), status: z.enum(["SCORED", "ABSENT", "WITHHELD"]), reason }), req);
  const m = await db.mark.findUnique({ where: { id: param(req) }, include: { assessment: { include: { subject: true } }, student: true } });
  if (!m) throw missing("That mark");
  await ownMarks(req.actor, m.groupId);
  if ((b.status === "SCORED") !== (b.score !== null)) throw bad("Enter a mark, or choose Absent or Withheld.");
  if (b.score !== null && (b.score > m.assessment.maxMarks || b.score < m.assessment.minMarks)) throw bad(`${b.score} is outside ${m.assessment.minMarks}–${m.assessment.maxMarks}.`, "OUT_OF_RANGE");
  await db.$transaction(async (tx) => {
    const n = await tx.mark.updateMany({ where: { id: m.id, updatedAt: m.updatedAt }, data: { score: b.score, status: b.status, approvedBy: req.actor.name } });
    if (!n.count) throw conflict("Someone else just changed this mark. Refresh and try again.", "STALE");
    await tx.markHistory.create({ data: { markId: m.id, fromScore: m.score, toScore: b.score, fromStatus: m.status, toStatus: b.status, actorName: req.actor.name, reason: b.reason } });
    await audit(req, "marks.correct", "Mark", m.id, `Corrected ${m.student.fullName}'s ${m.assessment.name} mark from ${m.score ?? m.status} to ${b.score ?? b.status}`, { reason: b.reason }, tx);
    if (m.state === "PUBLISHED") await notify([m.student.userId], { type: "MARKS", title: `Your ${m.assessment.name} mark for ${m.assessment.subject.name} was corrected`, link: "/student/marks" }, tx);
  });
  res.json({ ok: true });
});
marks.get("/:id/history", allow("marks.view"), async (req, res) => {
  const m = await db.mark.findFirst({ where: { id: param(req), group: groupScope(req.actor) }, include: { history: { orderBy: { at: "desc" } } } });
  if (!m) throw missing("That mark");
  res.json({ items: m.history });
});

const band = z.object({ min: z.number().min(0).max(100), grade: z.string().trim().min(1).max(5), points: z.number().min(0).max(10), pass: z.boolean() });
marks.get("/grade-scale", async (_req, res) => void res.json({ bands: await gradeBands() }));
marks.put("/grade-scale", allow("settings.manage"), async (req, res) => {
  const b = body(z.object({ bands: z.array(band).min(2).max(15) }), req);
  if (!b.bands.some((x) => x.min === 0)) throw bad("The lowest grade must start at 0%.");
  if (new Set(b.bands.map((x) => x.min)).size !== b.bands.length) throw bad("Two grades can't start at the same percentage.");
  const cur = await db.gradeScale.findFirst({ where: { isDefault: true } });
  if (cur) await db.gradeScale.update({ where: { id: cur.id }, data: { bands: b.bands } }); else await db.gradeScale.create({ data: { name: "Default", isDefault: true, bands: b.bands } });
  await db.systemSetting.upsert({ where: { key: "marks.gradeScale" }, create: { key: "marks.gradeScale", value: true, confirmed: true, updatedBy: req.actor.name }, update: { confirmed: true, updatedBy: req.actor.name } });
  await audit(req, "grades.update", "GradeScale", null, "Changed the grade scale", b);
  res.json({ ok: true });
});
export { gradeFor };
