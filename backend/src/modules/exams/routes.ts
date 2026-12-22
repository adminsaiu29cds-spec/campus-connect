import { Router } from "express";
import { z } from "zod";
import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { groupScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { bad, body, conflict, dateStr, id, param, timeStr } from "../../utils/http.js";
import { day, dayStr, localDate } from "../../utils/time.js";
import { studentSubjects } from "../attendance/service.js";
import { notify } from "../notifications/service.js";

export const exams = Router();
exams.get("/", async (req, res) => {
  const a = req.actor;
  const rows = await db.exam.findMany({ where: { term: { isCurrent: true }, subject: a.isAdmin ? {} : { groups: { some: groupScope(a) } } }, include: { subject: true }, orderBy: [{ date: "asc" }, { startTime: "asc" }] });
  const threshold = (await policies())["attendance.threshold"], mine = a.studentId ? (await studentSubjects(a.studentId, a)).subjects : [];
  res.json({ threshold, items: rows.map((e) => { const s = mine.find((x) => x.subjectId === e.subjectId); return { id: e.id, title: e.title, subject: e.subject.name, code: e.subject.code, date: dayStr(e.date), startTime: e.startTime, endTime: e.endTime, room: e.room, instructions: e.instructions, past: dayStr(e.date) < localDate(), ...(a.studentId ? { attendance: s?.percent ?? null, eligible: s?.percent == null ? null : s.percent >= s.threshold, minimum: s?.threshold ?? threshold } : {}) }; }) });
});
const form = z.object({ subjectId: id, title: z.string().trim().min(3).max(120), date: dateStr, startTime: timeStr, endTime: timeStr, room: z.string().trim().max(60).nullish(), instructions: z.string().trim().max(3000).nullish() });
async function check(b: z.infer<typeof form>, except?: string) {
  if (b.endTime <= b.startTime) throw bad("The end time must be after the start time.");
  const same = await db.exam.findMany({ where: { date: day(b.date), id: { not: except }, startTime: { lt: b.endTime }, endTime: { gt: b.startTime } }, include: { subject: true } });
  const mine = (await db.enrolment.findMany({ where: { subjectId: b.subjectId, status: "ACTIVE" }, select: { studentId: true }, distinct: ["studentId"] })).map((e) => e.studentId);
  for (const e of same) { const n = (await db.enrolment.findMany({ where: { subjectId: e.subjectId, status: "ACTIVE", studentId: { in: mine } }, distinct: ["studentId"] })).length; if (n) throw conflict(`${n} students also have ${e.subject.name} at that time.`, "EXAM_CLASH"); }
}
exams.post("/", allow("exams.manage"), async (req, res) => {
  const b = body(form, req);
  await check(b);
  const term = await db.term.findFirst({ where: { isCurrent: true } });
  if (!term) throw conflict("Set the current term first, under Settings.", "NO_TERM");
  const e = await db.exam.create({ data: { ...b, date: day(b.date), termId: term.id }, include: { subject: true } });
  const who = await db.enrolment.findMany({ where: { subjectId: b.subjectId, status: "ACTIVE" }, include: { student: { select: { userId: true } } } });
  await notify(who.map((x) => x.student.userId), { type: "EXAM", title: `${e.title}: ${e.subject.name}`, body: `${b.date}, ${b.startTime}–${b.endTime}${b.room ? `, ${b.room}` : ""}`, link: "/student/exams", email: true });
  await audit(req, "exam.create", "Exam", e.id, `Scheduled ${e.title} for ${e.subject.name}`, b);
  res.status(201).json({ id: e.id });
});
exams.put("/:id", allow("exams.manage"), async (req, res) => {
  const b = body(form, req);
  await check(b, param(req));
  const e = await db.exam.update({ where: { id: param(req) }, data: { ...b, date: day(b.date) }, include: { subject: true } });
  const who = await db.enrolment.findMany({ where: { subjectId: e.subjectId, status: "ACTIVE" }, include: { student: { select: { userId: true } } } });
  await notify(who.map((x) => x.student.userId), { type: "EXAM", title: `Exam updated: ${e.subject.name}`, body: `${b.date}, ${b.startTime}–${b.endTime}${b.room ? `, ${b.room}` : ""}`, link: "/student/exams", email: true });
  await audit(req, "exam.update", "Exam", e.id, `Changed ${e.title} for ${e.subject.name}`, b);
  res.json({ ok: true });
});
exams.delete("/:id", allow("exams.manage"), async (req, res) => { const e = await db.exam.delete({ where: { id: param(req) }, include: { subject: true } });
  if (e.date >= day(localDate())) { const who = await db.enrolment.findMany({ where: { subjectId: e.subjectId, status: "ACTIVE" }, distinct: ["studentId"], select: { student: { select: { userId: true } } } }); await notify(who.map((x) => x.student.userId), { type: "EXAM", title: `Exam cancelled: ${e.subject.name}`, body: `${e.title} on ${dayStr(e.date)} at ${e.startTime} won't take place.`, link: "/student/exams", email: true }); }
  await audit(req, "exam.delete", "Exam", e.id, `Removed ${e.title}`); res.json({ ok: true }); });
