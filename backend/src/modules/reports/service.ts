import { policies } from "../../config/settings.js";
import { db, type Prisma } from "../../database/client.js";
import { groupName, groupScope, studentScope, type Actor } from "../../utils/access.js";
import { denied } from "../../utils/http.js";
import { day, dayStr, localDate, addDays } from "../../utils/time.js";
import type { Table } from "../../utils/spreadsheet.js";
import { add, countable, noCounts, percentage, perSession, perStudent, type Counts } from "../attendance/service.js";
import { manyResults } from "../marks/service.js";
import { classesBetween } from "../timetable/service.js";

export interface Filter { from?: string; to?: string; sectionId?: string; subjectId?: string; groupId?: string }
interface Report { title: string; about: string; adminOnly?: boolean; run: (a: Actor, f: Filter) => Promise<Pick<Table, "columns" | "rows">> }
const who = (a: Actor, f: Filter): Prisma.StudentWhereInput => ({ AND: [studentScope(a), { homeSectionId: f.sectionId }, f.groupId ? { enrolments: { some: { groupId: f.groupId, status: "ACTIVE" } } } : {}, f.subjectId ? { enrolments: { some: { subjectId: f.subjectId, status: "ACTIVE" } } } : {}] });
const att = (a: Actor, f: Filter): Prisma.AttendanceRecordWhereInput => countable(a, { session: { status: "CLOSED", groupId: f.groupId, group: f.subjectId ? { subjectId: f.subjectId } : undefined, date: { gte: f.from ? day(f.from) : undefined, lte: f.to ? day(f.to) : undefined } }, student: f.sectionId ? { homeSectionId: f.sectionId } : undefined });
const group = (a: Actor, f: Filter): Prisma.SubjectGroupWhereInput => ({ AND: [groupScope(a), { term: { isCurrent: true }, id: f.groupId, subjectId: f.subjectId }] });
const cols = ["Present", "Late", "Absent", "Excused", "Attendance %"];
async function row(): Promise<(c: Counts) => (string | number | null)[]> { const p = await percentage(); return (c) => [c.PRESENT, c.LATE, c.ABSENT, c.EXCUSED, p(c).percent]; }

async function bySession(a: Actor, f: Filter, key: (s: { date: Date; group: Parameters<typeof groupName>[0] & { subject: { name: string } } }) => string, name: string) {
  const counts = await perSession(att(a, f)), out = new Map<string, { c: Counts; n: number }>(), r = await row();
  const sessions = await db.attendanceSession.findMany({ where: { id: { in: [...counts.keys()] } }, include: { group: { include: { subject: true } } }, orderBy: { date: "asc" } });
  for (const s of sessions) { const k = key(s), v = out.get(k) ?? { c: noCounts(), n: 0 }; add(v.c, counts.get(s.id)!); v.n++; out.set(k, v); }
  return { columns: [name, "Classes held", ...cols], rows: [...out].map(([k, v]) => [k, v.n, ...r(v.c)]) };
}
async function students(a: Actor, f: Filter) { return db.student.findMany({ where: { AND: [who(a, f), { status: "ACTIVE" }] }, include: { homeSection: true }, orderBy: [{ homeSection: { number: "asc" } }, { fullName: "asc" }] }); }

export const REPORTS: Record<string, Report> = {
  "attendance-daily": { title: "Daily attendance", about: "Totals for each day", run: (a, f) => bySession(a, f, (s) => dayStr(s.date), "Date") },
  "attendance-monthly": { title: "Monthly attendance", about: "Totals for each month", run: (a, f) => bySession(a, f, (s) => dayStr(s.date).slice(0, 7), "Month") },
  "attendance-subject": { title: "Subject attendance", about: "Each subject, all groups together", run: (a, f) => bySession(a, f, (s) => s.group.subject.name, "Subject") },
  "attendance-group": { title: "Group attendance", about: "Each subject group on its own", run: (a, f) => bySession(a, f, (s) => groupName(s.group), "Group") },
  "attendance-student": { title: "Student attendance", about: "Each student, with those below the minimum marked", run: async (a, f) => {
    const [list, by, r, p, t] = await Promise.all([students(a, f), perStudent(att(a, f)), row(), percentage(), policies()]);
    return { columns: ["PRN", "Name", "Section", ...cols, "Status"], rows: list.map((s) => { const c = by.get(s.id) ?? noCounts(), x = p(c).percent; return [s.prn, s.fullName, s.homeSection?.number, ...r(c), x === null ? "No classes yet" : x < t["attendance.threshold"] ? "Shortage" : "OK"]; }) };
  } },
  "attendance-shortage": { title: "Attendance shortage", about: "Only students below the minimum", run: async (a, f) => { const x = await REPORTS["attendance-student"]!.run(a, f); return { columns: x.columns.slice(0, -1), rows: x.rows.filter((r) => r.at(-1) === "Shortage").map((r) => r.slice(0, -1)) }; } },
  "attendance-section": { title: "Section attendance", about: "Each home section, across all the groups its students attend", run: async (a, f) => {
    const [list, by, r] = await Promise.all([students(a, f), perStudent(att(a, f)), row()]), out = new Map<number, { c: Counts; n: number }>();
    for (const s of list) { const k = s.homeSection?.number ?? 0, v = out.get(k) ?? { c: noCounts(), n: 0 }; v.n++; if (by.has(s.id)) add(v.c, by.get(s.id)!); out.set(k, v); }
    return { columns: ["Section", "Students", ...cols], rows: [...out].sort(([x], [y]) => x - y).map(([k, v]) => [k ? `Section ${k}` : "No section", v.n, ...r(v.c)]) };
  } },
  students: { title: "Student list", about: "Students with their section, year and number of groups", run: async (a, f) => {
    const contact = a.isAdmin || a.sectionIds.length > 0, list = await db.student.findMany({ where: who(a, f), include: { homeSection: true, programme: true, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } }, orderBy: [{ homeSection: { number: "asc" } }, { fullName: "asc" }] });
    return { columns: ["PRN", "Name", "Section", "Year", "Semester", "Programme", "Groups", "Status", ...(contact ? ["College email", "Phone"] : [])], rows: list.map((s) => [s.prn, s.fullName, s.homeSection?.number, s.yearOfStudy, s.semester, s.programme?.name, s._count.enrolments, s.status, ...(contact ? [s.collegeEmail, s.phone] : [])]) };
  } },
  enrolments: { title: "Group enrolment", about: "Who is in each subject group, with their home section", run: async (a, f) => {
    const list = await db.enrolment.findMany({ where: { status: "ACTIVE", group: group(a, f), student: who(a, { sectionId: f.sectionId }) }, include: { student: { include: { homeSection: true } }, group: { include: { subject: true } } }, orderBy: [{ group: { subject: { name: "asc" } } }, { group: { number: "asc" } }, { student: { fullName: "asc" } }] });
    return { columns: ["Subject", "Class type", "Group", "PRN", "Name", "Home section", "Since"], rows: list.filter((e) => a.isAdmin || a.groupIds.includes(e.groupId) || a.sectionIds.includes(e.student.homeSectionId ?? "")).map((e) => [e.group.subject.name, e.kind === "LECTURE" ? "Lecture" : e.kind === "LAB" ? "Lab" : "Tutorial", e.group.number, e.student.prn, e.student.fullName, e.student.homeSection?.number, localDate(e.startedAt)]) };
  } },
  electives: { title: "Elective enrolment", about: "How full each elective group is, and which sections its students come from", run: async (a, f) => {
    const list = await db.subjectGroup.findMany({ where: { AND: [group(a, f), { subject: { isElective: true } }] }, include: { subject: true, teachers: { where: { endedAt: null }, include: { teacher: true } }, enrolments: { where: { status: { in: ["ACTIVE", "WAITLISTED"] } }, include: { student: { include: { homeSection: true } } } } }, orderBy: [{ subject: { name: "asc" } }, { number: "asc" }] });
    return { columns: ["Subject", "Group", "Teacher", "Enrolled", "Capacity", "Waitlisted", "Home sections"], rows: list.map((g) => { const on = g.enrolments.filter((e) => e.status === "ACTIVE"), by = new Map<number, number>(); for (const e of on) by.set(e.student.homeSection?.number ?? 0, (by.get(e.student.homeSection?.number ?? 0) ?? 0) + 1); return [g.subject.name, `${g.kind === "LAB" ? "Lab " : ""}${g.number}`, g.teachers.map((t) => t.teacher.name).join(", "), on.length, g.capacityMax, g.enrolments.length - on.length, [...by].sort(([x], [y]) => x - y).map(([n, c]) => `Section ${n}: ${c}`).join("; ")]; }) };
  } },
  workload: { title: "Teacher workload", about: "Groups, students and weekly hours for each teacher", adminOnly: true, run: async () => {
    const list = await db.teacher.findMany({ where: { active: true }, include: { groups: { where: { endedAt: null, group: { status: "ACTIVE" } }, include: { group: { include: { _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } } } } } }, orderBy: { name: "asc" } }), rows = [];
    // A plain week ahead, so one-off changes average out of the picture only if they fall outside it.
    for (const t of list) { const c = await classesBetween(t.groups.map((g) => g.groupId), localDate(), 7), m = c.reduce((n, x) => n + (Number(x.endTime.slice(0, 2)) - Number(x.startTime.slice(0, 2))) * 60 + Number(x.endTime.slice(3)) - Number(x.startTime.slice(3)), 0); rows.push([t.name, t.groups.length, t.groups.reduce((n, g) => n + g.group._count.enrolments, 0), c.length, Math.round((m / 60) * 10) / 10]); }
    return { columns: ["Teacher", "Groups", "Students", "Classes in the next 7 days", "Hours"], rows };
  } },
  marks: { title: "Marks", about: "Every mark in your scope, with its approval state", run: async (a, f) => {
    const list = await db.mark.findMany({ where: { group: group(a, f), student: who(a, { sectionId: f.sectionId }), ...(a.isAdmin || a.groupIds.length ? {} : { state: { in: ["APPROVED", "PUBLISHED"] } }) }, include: { student: { include: { homeSection: true } }, assessment: { include: { subject: true } }, group: true }, orderBy: [{ assessment: { subject: { name: "asc" } } }, { assessment: { createdAt: "asc" } }, { student: { fullName: "asc" } }] });
    return { columns: ["Subject", "Assessment", "Group", "PRN", "Name", "Section", "Marks", "Out of", "State"], rows: list.filter((m) => a.isAdmin || a.groupIds.includes(m.groupId) || (a.sectionIds.includes(m.student.homeSectionId ?? "") && ["APPROVED", "PUBLISHED"].includes(m.state))).map((m) => [m.assessment.subject.name, m.assessment.name, m.group.number, m.student.prn, m.student.fullName, m.student.homeSection?.number, m.score ?? (m.status === "ABSENT" ? "AB" : "WH"), m.assessment.maxMarks, m.state]) };
  } },
  results: { title: "SGPA and CGPA", about: "From published marks only", run: async (a, f) => {
    if (!a.isAdmin && !a.sectionIds.length) throw denied("SGPA and CGPA cover subjects outside your groups.");
    const list = (await students(a, f)).filter((s) => a.isAdmin || a.sectionIds.includes(s.homeSectionId ?? "")), rows = [];
    const all = await manyResults(list.map((s) => s.id), { publishedOnly: true });
    for (const s of list) { const r = all.get(s.id)!; rows.push([s.prn, s.fullName, s.homeSection?.number, r.sgpa, r.cgpa, r.sgpa === null ? `${r.sgpaPending} subjects not complete` : "Complete"]); }
    return { columns: ["PRN", "Name", "Section", "SGPA", "CGPA", "Status"], rows };
  } },
  progress: { title: "Student progress", about: "Attendance and marks side by side", run: async (a, f) => {
    const [list, by, p] = await Promise.all([students(a, f), perStudent(att(a, f)), percentage()]);
    const m = await db.mark.findMany({ where: { studentId: { in: list.map((s) => s.id) }, status: "SCORED", state: { in: ["APPROVED", "PUBLISHED"] }, group: group(a, f) }, select: { studentId: true, score: true, groupId: true, assessment: { select: { maxMarks: true } } } }), of = new Map<string, typeof m>();
    for (const x of m) { const v = of.get(x.studentId); if (v) v.push(x); else of.set(x.studentId, [x]); }
    return { columns: ["PRN", "Name", "Section", "Attendance %", "Assessments", "Average marks %"], rows: list.map((s) => { const x = (of.get(s.id) ?? []).filter((q) => (a.isAdmin || a.groupIds.includes(q.groupId) || a.sectionIds.includes(s.homeSectionId ?? ""))); return [s.prn, s.fullName, s.homeSection?.number, p(by.get(s.id) ?? noCounts()).percent, x.length, x.length ? Math.round((x.reduce((n, q) => n + (q.score! / q.assessment.maxMarks) * 100, 0) / x.length) * 10) / 10 : null]; }) };
  } },
  integrations: { title: "Imports and integrations", about: "Every file import and timetable update", adminOnly: true, run: async (_a, f) => {
    const since = { gte: day(f.from ?? addDays(localDate(), -180)), lte: new Date(day(f.to ?? localDate()).getTime() + 864e5) };
    const [i, v] = await Promise.all([db.importJob.findMany({ where: { createdAt: since } }), db.timetableVersion.findMany({ where: { fetchedAt: since } })]);
    return { columns: ["When", "Type", "Source", "Status", "By"], rows: [...i.map((x) => [x.createdAt.toISOString(), x.kind === "STUDENTS" ? "Student import" : "Marks import", x.fileName, x.status, x.createdBy]), ...v.map((x) => [x.fetchedAt.toISOString(), "Timetable update", `${x.entryCount} classes`, x.status, x.appliedBy])].sort((x, y) => String(y[0]).localeCompare(String(x[0]))) };
  } },
};
