import { db } from "../../database/client.js";
import { addDays, day, localDate, TZ } from "../../utils/time.js";
import { pairsOf } from "../feedback/routes.js";
import { notify } from "./service.js";

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: TZ, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Reminders that nobody has to send by hand. Each one goes out once (the dedupe key), so running this often is safe. */
export async function sendReminders() {
  const now = new Date(), soon = new Date(now.getTime() + 24 * 3600_000);
  // Work due within a day that hasn't been handed in.
  const work = await db.assignment.findMany({ where: { cancelled: false, dueAt: { gt: now, lte: soon } }, select: { id: true, title: true, dueAt: true, submissions: { select: { studentId: true } }, group: { select: { subject: { select: { name: true } }, enrolments: { where: { status: "ACTIVE" }, select: { studentId: true, student: { select: { userId: true } } } } } } } });
  for (const a of work) {
    const done = new Set(a.submissions.map((s) => s.studentId));
    await notify(a.group.enrolments.filter((e) => !done.has(e.studentId)).map((e) => e.student.userId), { type: "ASSIGNMENT", title: `Due soon: ${a.title}`, body: `${a.group.subject.name}, due ${when(a.dueAt)}. You haven't handed it in yet.`, link: "/student/assignments", dedupeKey: `due:${a.id}` });
  }
  // Forms closing within a day, for the people who were asked and haven't answered.
  const forms = await db.form.findMany({ where: { closedAt: null, closesAt: { gt: now, lte: soon } }, select: { id: true, title: true, closesAt: true, responses: { select: { userId: true } } } });
  for (const f of forms) {
    const done = new Set(f.responses.map((r) => r.userId)), asked = await db.notification.findMany({ where: { dedupeKey: `form:${f.id}` }, select: { userId: true } });
    await notify(asked.map((n) => n.userId).filter((u) => !done.has(u)), { type: "FORM", title: `Closing soon: ${f.title}`, body: `Fill it in before ${when(f.closesAt!)}.`, link: `/forms/${f.id}`, dedupeKey: `form-due:${f.id}` });
  }
  // Teacher feedback closing within a day, for students with teachers still to rate.
  for (const r of await db.feedbackRound.findMany({ where: { closedAt: null, closesAt: { gt: now, lte: soon } }, select: { id: true, title: true, closesAt: true } })) {
    const [pairs, done] = await Promise.all([pairsOf(), db.feedbackDone.findMany({ where: { roundId: r.id }, select: { studentId: true, groupId: true, teacherId: true } })]), had = new Set(done.map((d) => `${d.studentId}|${d.groupId}|${d.teacherId}`));
    await notify([...new Set(pairs.filter((p) => !had.has(`${p.studentId}|${p.groupId}|${p.teacherId}`)).map((p) => p.userId))], { type: "FEEDBACK", title: `Closing soon: ${r.title}`, body: `Rate the rest of your teachers before ${when(r.closesAt!)}.`, link: "/student/feedback", dedupeKey: `feedback-due:${r.id}` });
  }
  // Exams tomorrow.
  for (const e of await db.exam.findMany({ where: { date: day(addDays(localDate(), 1)) }, include: { subject: { select: { name: true } } } })) {
    const who = await db.enrolment.findMany({ where: { subjectId: e.subjectId, status: "ACTIVE" }, distinct: ["studentId"], select: { student: { select: { userId: true } } } });
    await notify(who.map((x) => x.student.userId), { type: "EXAM", title: `Exam tomorrow: ${e.subject.name}`, body: `${e.title}, ${e.startTime} to ${e.endTime}${e.room ? `, ${e.room}` : ""}.`, link: "/student/exams", dedupeKey: `exam-soon:${e.id}` });
  }
}
