import { Router } from "express";
import { policies } from "../../config/settings.js";
import { db, type Prisma } from "../../database/client.js";
import { groupName, groupScope, studentScope, type Actor } from "../../utils/access.js";
import { denied } from "../../utils/http.js";
import { addDays, day, dayStr, localDate } from "../../utils/time.js";
import { add, countable, noCounts, percentage, perSession, perStudent, studentSubjects } from "../attendance/service.js";
import { studentResults } from "../marks/service.js";
import { classesBetween, studentGroupIds, teacherClasses } from "../timetable/service.js";
import { mySubjects, subjectDetail, subjectsOverview } from "./subjects.js";

export const dashboard = Router();
dashboard.get("/subjects", async (req, res) => void res.json(await subjectsOverview(req.actor)));
dashboard.get("/subjects/:id", async (req, res) => void res.json(await subjectDetail(req.actor, String(req.params.id))));
dashboard.get("/student/subjects", async (req, res) => void res.json(await mySubjects(req.actor)));
/** Average marks by home section and by subject, from approved marks only. */
async function sectionMarks(a: Actor) {
  const rows = await db.$queryRaw<{ section: number; subject: string; total: number; n: number }[]>`
    SELECT h.number AS section, u.name AS subject, sum(m.score / x."maxMarks" * 100)::float8 AS total, count(*)::int AS n
    FROM "Mark" m JOIN "Assessment" x ON x.id = m."assessmentId" JOIN "Term" t ON t.id = x."termId" AND t."isCurrent" JOIN "Subject" u ON u.id = x."subjectId" JOIN "Student" s ON s.id = m."studentId" JOIN "HomeSection" h ON h.id = s."homeSectionId"
    WHERE m.status = 'SCORED' AND m.state IN ('APPROVED', 'PUBLISHED') AND x."maxMarks" > 0 AND (${a.isAdmin} OR s."homeSectionId" = ANY(${a.sectionIds})) GROUP BY 1, 2`;
  const by = <K,>(key: (r: (typeof rows)[number]) => K) => { const g = new Map<K, { total: number; n: number }>(); for (const r of rows) { const v = g.get(key(r)) ?? { total: 0, n: 0 }; v.total += r.total; v.n += r.n; g.set(key(r), v); } return [...g].map(([k, v]) => ({ key: k, average: Math.round((v.total / v.n) * 10) / 10, marks: v.n })); };
  return { sections: by((r) => r.section).sort((x, y) => x.key - y.key), subjects: by((r) => r.subject).sort((x, y) => y.average - x.average) };
}
async function trend(a: Actor, extra: Prisma.AttendanceRecordWhereInput = {}) {
  const from = addDays(localDate(), -29), counts = await perSession(countable(a, { AND: [extra, { session: { status: "CLOSED", date: { gte: day(from) } } }] })), pct = await percentage();
  const s = await db.attendanceSession.findMany({ where: { id: { in: [...counts.keys()] } }, select: { id: true, date: true } }), days = new Map<string, ReturnType<typeof noCounts>>(), all = noCounts();
  for (const x of s) { const k = dayStr(x.date); days.set(k, add(days.get(k) ?? noCounts(), counts.get(x.id)!)); add(all, counts.get(x.id)!); }
  return { overall: pct(all).percent, days: [...days].sort(([x], [y]) => x.localeCompare(y)).map(([date, c]) => ({ date, percent: pct(c).percent })) };
}
async function shortages(a: Actor) {
  const t = (await policies())["attendance.threshold"], pct = await percentage(), by = [...(await perStudent(countable(a)))].map(([id, c]) => ({ id, percent: pct(c).percent })).filter((x) => x.percent !== null && x.percent < t).sort((x, y) => x.percent! - y.percent!);
  const people = new Map((await db.student.findMany({ where: { AND: [{ id: { in: by.slice(0, 8).map((b) => b.id) } }, studentScope(a)] }, select: { id: true, fullName: true, prn: true, homeSection: { select: { number: true } } } })).map((s) => [s.id, s]));
  return { threshold: t, count: by.length, top: by.slice(0, 8).filter((b) => people.has(b.id)).map((b) => ({ ...people.get(b.id)!, percent: b.percent })) };
}
const news = (a: Actor) => db.notification.findMany({ where: { userId: a.id, announcement: { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }, orderBy: { createdAt: "desc" }, take: 4, select: { id: true, title: true, createdAt: true, readAt: true, announcement: { select: { category: true, priority: true } } } });

dashboard.get("/admin", async (req, res) => {
  const a = req.actor;
  if (!a.isAdmin) return void res.status(403).json({ error: { message: "You don't have permission to do this.", code: "FORBIDDEN" } });
  const live = { status: "ACTIVE" as const };
  const [students, teachers, coordinators, subjects, groups, electives, sections, waiting, approved, enrolReq, changes, corrections, leave, tickets, flags, devices, sent, source, integrations, jobs, imports, unconfirmed, ungrouped] = await Promise.all([
    db.student.count({ where: live }), db.teacher.count({ where: { active: true } }), db.coordinator.count({ where: { active: true } }), db.subject.count({ where: { active: true } }), db.subjectGroup.count({ where: { ...live, term: { isCurrent: true } } }),
    db.enrolment.count({ where: { ...live, subject: { isElective: true } } }), db.homeSection.findMany({ where: { active: true }, orderBy: { number: "asc" }, select: { id: true, number: true, name: true, _count: { select: { students: { where: live } } } } }),
    db.mark.groupBy({ by: ["assessmentId", "groupId"], where: { state: "SUBMITTED" } }), db.mark.groupBy({ by: ["assessmentId", "groupId"], where: { state: "APPROVED" } }), db.enrolmentRequest.count({ where: { status: "PENDING" } }), db.classChangeRequest.count({ where: { status: "PENDING" } }), db.correctionRequest.count({ where: { status: "PENDING" } }), db.leaveRequest.count({ where: { status: "PENDING" } }), db.supportTicket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }), db.suspiciousFlag.count({ where: { status: "OPEN" } }), db.device.count({ where: { status: "PENDING" } }),
    db.announcement.findMany({ where: { publishedAt: { not: null } }, orderBy: { publishedAt: "desc" }, take: 4, select: { id: true, title: true, publishedAt: true, category: true } }), db.timetableSource.findFirst({ include: { versions: { where: { status: "PENDING" }, select: { id: true } } } }), db.integration.findMany({ select: { kind: true, status: true, lastError: true } }), db.jobRun.findMany(),
    db.importJob.findMany({ where: { status: { in: ["COMMITTED", "PREVIEWED", "UPLOADED"] } }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, kind: true, fileName: true, status: true, createdBy: true, createdAt: true } }), db.systemSetting.count({ where: { confirmed: false } }), db.student.count({ where: { ...live, enrolments: { none: { status: "ACTIVE" } } } }),
  ]);
  const [perf, attendance, short] = await Promise.all([sectionMarks(a), trend(a), shortages(a)]);
  res.json({ counts: { students, teachers, coordinators, sections: sections.length, subjects, groups, electives, ungrouped, marksWaiting: waiting.length, marksToPublish: approved.length }, sections: sections.map((s) => ({ id: s.id, number: s.number, name: s.name, students: s._count.students })), performance: perf, attendance, shortages: short, pending: { enrolments: enrolReq, changes, corrections, leave, tickets, flags, devices }, announcements: sent, imports, timetable: source && { lastCheckedAt: source.lastCheckedAt, lastSuccessAt: source.lastSuccessAt, lastError: source.lastError, waiting: source.versions.length }, integrations, jobs, unconfirmed });
});
dashboard.get("/coordinator", async (req, res) => {
  if (!req.actor.roles.includes("COORDINATOR")) throw denied();
  const a = { ...req.actor, groupIds: [], isAdmin: false, studentId: null };
  const mine = { student: { homeSectionId: { in: a.sectionIds } } };
  const [sections, corrections, leave, flags, list] = await Promise.all([db.homeSection.findMany({ where: { id: { in: a.sectionIds } }, orderBy: { number: "asc" }, select: { id: true, number: true, name: true, _count: { select: { students: { where: { status: "ACTIVE" } } } } } }), db.correctionRequest.count({ where: { status: "PENDING", ...mine } }), db.leaveRequest.count({ where: { status: "PENDING", ...mine } }), db.suspiciousFlag.count({ where: { status: "OPEN", ...mine } }), news(a)]);
  const [perf, attendance, short, groups] = await Promise.all([sectionMarks(a), trend(a), shortages(a), db.subjectGroup.count({ where: { AND: [groupScope(a), { status: "ACTIVE" }] } })]);
  res.json({ sections: sections.map((s) => ({ id: s.id, number: s.number, name: s.name, students: s._count.students })), groups, performance: perf, attendance, shortages: short, pending: { corrections, leave, flags }, announcements: list });
});
dashboard.get("/teacher", async (req, res) => {
  if (!req.actor.roles.includes("TEACHER")) throw denied();
  const a = { ...req.actor, sectionIds: [], isAdmin: false, studentId: null };
  const groups = await db.subjectGroup.findMany({ where: { id: { in: a.groupIds }, status: "ACTIVE", term: { isCurrent: true } }, include: { subject: true, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } }, orderBy: [{ subject: { name: "asc" } }, { number: "asc" }] });
  const today = localDate();
  const [classes, sessions, review, states, requests, list, attendance, short] = await Promise.all([a.teacherId ? teacherClasses(a.teacherId, today, 1) : [], db.attendanceSession.findMany({ where: { date: day(today), OR: [{ groupId: { in: a.groupIds } }, { teacherId: a.teacherId ?? "none" }] }, select: { id: true, groupId: true, startTime: true, status: true } }), db.submission.count({ where: { reviewedAt: null, assignment: { groupId: { in: a.groupIds } } } }), db.mark.groupBy({ by: ["state"], where: { groupId: { in: a.groupIds } }, _count: true }), db.classChangeRequest.count({ where: { requesterId: a.teacherId ?? "none", status: "PENDING" } }), news(a), trend(a), shortages(a)]);
  res.json({ groups: groups.map((g) => ({ id: g.id, name: groupName(g), subject: g.subject.name, number: g.number, kind: g.kind, students: g._count.enrolments })), today: classes.map((c) => ({ ...c, session: sessions.find((s) => s.groupId === c.groupId && s.startTime === c.startTime) ?? null })), toReview: review, marks: Object.fromEntries(states.map((s) => [s.state, s._count])), requests, announcements: list, attendance, shortages: short });
});
dashboard.get("/student", async (req, res) => {
  const a = req.actor;
  if (!a.studentId) return void res.status(403).json({ error: { message: "Only a student account can do this.", code: "FORBIDDEN" } });
  const s = await db.student.findUniqueOrThrow({ where: { id: a.studentId }, include: { homeSection: true, programme: true, enrolments: { where: { status: "ACTIVE" }, include: { group: { include: { subject: true } } } } } });
  const [classes, attendance, results, due, exams, list, mentoring] = await Promise.all([
    classesBetween(await studentGroupIds(s.id), localDate(), 1), studentSubjects(s.id, a), studentResults(s.id, { publishedOnly: true }),
    db.assignment.findMany({ where: { group: { enrolments: { some: { studentId: s.id, status: "ACTIVE" } } }, cancelled: false, dueAt: { gte: new Date() }, submissions: { none: { studentId: s.id } } }, orderBy: { dueAt: "asc" }, take: 5, select: { id: true, title: true, dueAt: true, group: { select: { subject: { select: { name: true } } } } } }),
    db.exam.findMany({ where: { date: { gte: day(localDate()) }, term: { isCurrent: true }, subject: { enrolments: { some: { studentId: s.id, status: "ACTIVE" } } } }, orderBy: { date: "asc" }, take: 4, include: { subject: { select: { name: true } } } }), news(a), db.mentorshipRequest.count({ where: { studentId: s.id, status: "APPROVED" } }),
  ]);
  res.json({ profile: { name: s.fullName, prn: s.prn, section: s.homeSection && { number: s.homeSection.number, name: s.homeSection.name }, year: s.yearOfStudy, semester: s.semester, programme: s.programme?.name ?? null }, groups: s.enrolments.map((e) => ({ id: e.groupId, name: groupName(e.group), subject: e.group.subject.name, number: e.group.number, kind: e.kind, elective: e.group.subject.isElective })), today: classes, threshold: (await policies())["attendance.threshold"], attendance, results: { sgpa: results.sgpa, cgpa: results.cgpa, pending: results.sgpaPending, history: results.history, latest: results.subjects.flatMap((x) => x.assessments.map((m) => ({ subject: x.subject, name: m.name, score: m.score, max: m.max, status: m.status }))).slice(0, 6) }, assignments: due.map((d) => ({ id: d.id, title: d.title, dueAt: d.dueAt, subject: d.group.subject.name })), exams: exams.map((e) => ({ id: e.id, title: e.title, subject: e.subject.name, date: dayStr(e.date), startTime: e.startTime, room: e.room })), announcements: list, mentoring });
});
