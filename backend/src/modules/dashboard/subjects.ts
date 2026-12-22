import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { groupName, groupScope, type Actor } from "../../utils/access.js";
import { denied, missing } from "../../utils/http.js";
import { addDays, day, localDate } from "../../utils/time.js";
import { room, studentSubjects } from "../attendance/service.js";

/** Subject-wise numbers for staff and students. Every count stays inside what the person may already see. */

type Sum = { att: number; elig: number };
const WEEKS = 12, SMALL = 5; // a class average needs at least five marks, so nobody's mark can be worked out
const pct = (s: Sum) => (s.elig ? Math.round((s.att / s.elig) * 1000) / 10 : null);
const plus = (m: Map<string, Sum>, k: string, att: number, elig: number) => { const v = m.get(k) ?? { att: 0, elig: 0 }; v.att += att; v.elig += elig; m.set(k, v); return v; };
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((n, x) => n + x, 0) / xs.length) * 10) / 10 : null);
const at = (xs: number[], q: number) => { const i = (xs.length - 1) * q, lo = Math.floor(i); return Math.round((xs[lo]! + (xs[Math.ceil(i)]! - xs[lo]!) * (i - lo)) * 10) / 10; };
const spread = (raw: number[]) => { const xs = [...raw].sort((a, b) => a - b); return xs.length ? { min: at(xs, 0), q1: at(xs, 0.25), median: at(xs, 0.5), q3: at(xs, 0.75), max: at(xs, 1) } : null; };

/** The college rule, read once: what counts as attended, and what counts at all. */
async function rule() {
  const p = await policies();
  return { late: !!p["attendance.lateCountsAsPresent"], excusedAbsent: p["attendance.excusedHandling"] === "absent", threshold: p["attendance.threshold"] as number };
}
/** The minimum for a subject: the college's, unless a teacher set one for the lecture group (the same rule a student sees). */
function minimum(groups: { kind: string; attendanceMin: number | null }[], least: number) {
  let t = least;
  for (const g of groups) if (g.attendanceMin !== null && (g.kind === "LECTURE" || t === least)) t = g.attendanceMin;
  return t;
}
const scoped = (a: Actor) => ({ admin: a.isAdmin, sections: a.sectionIds, groups: a.groupIds });

/** Attended and counted classes per subject and student, from closed classes of this term. */
async function perStudent(a: Actor, r: Awaited<ReturnType<typeof rule>>, subjectId: string | null) {
  const s = scoped(a);
  return db.$queryRaw<{ subjectId: string; groupId: string; studentId: string; section: number | null; att: number; elig: number }[]>`
    SELECT g."subjectId", x."groupId", r."studentId", h.number AS section,
      sum(CASE WHEN r.status = 'PRESENT' OR (r.status = 'LATE' AND ${r.late}) THEN 1 ELSE 0 END)::int AS att,
      sum(CASE WHEN r.status IN ('PRESENT', 'LATE', 'ABSENT') OR (r.status = 'EXCUSED' AND ${r.excusedAbsent}) THEN 1 ELSE 0 END)::int AS elig
    FROM "AttendanceRecord" r JOIN "AttendanceSession" x ON x.id = r."sessionId" JOIN "SubjectGroup" g ON g.id = x."groupId" JOIN "Term" t ON t.id = g."termId" AND t."isCurrent"
      JOIN "Student" st ON st.id = r."studentId" LEFT JOIN "HomeSection" h ON h.id = st."homeSectionId"
    WHERE x.status = 'CLOSED' AND (${subjectId}::text IS NULL OR g."subjectId" = ${subjectId}) AND (${s.admin} OR st."homeSectionId" = ANY(${s.sections}) OR x."groupId" = ANY(${s.groups}))
    GROUP BY 1, 2, 3, 4`;
}
/** The same, added up by week, for the trend. */
async function perWeek(a: Actor, r: Awaited<ReturnType<typeof rule>>, subjectId: string | null, studentId: string | null = null, groupIds: string[] | null = null) {
  const s = scoped(a), from = day(addDays(localDate(), -7 * WEEKS));
  return db.$queryRaw<{ subjectId: string; week: string; att: number; elig: number }[]>`
    SELECT g."subjectId", to_char(date_trunc('week', x.date), 'YYYY-MM-DD') AS week,
      sum(CASE WHEN r.status = 'PRESENT' OR (r.status = 'LATE' AND ${r.late}) THEN 1 ELSE 0 END)::int AS att,
      sum(CASE WHEN r.status IN ('PRESENT', 'LATE', 'ABSENT') OR (r.status = 'EXCUSED' AND ${r.excusedAbsent}) THEN 1 ELSE 0 END)::int AS elig
    FROM "AttendanceRecord" r JOIN "AttendanceSession" x ON x.id = r."sessionId" JOIN "SubjectGroup" g ON g.id = x."groupId" JOIN "Term" t ON t.id = g."termId" AND t."isCurrent" JOIN "Student" st ON st.id = r."studentId"
    WHERE x.status = 'CLOSED' AND x.date >= ${from} AND (${subjectId}::text IS NULL OR g."subjectId" = ${subjectId}) AND (${studentId}::text IS NULL OR r."studentId" = ${studentId})
      AND (${groupIds === null} OR x."groupId" = ANY(${groupIds ?? []})) AND (${s.admin} OR st."homeSectionId" = ANY(${s.sections}) OR x."groupId" = ANY(${s.groups}) OR r."studentId" = ${a.studentId ?? ""})
    GROUP BY 1, 2 ORDER BY 2`;
}
/** Marks as a percentage of what each test is out of. Teachers see their own groups' marks as they enter them; everyone else sees approved ones. */
async function marks(a: Actor, subjectId: string | null) {
  const s = scoped(a);
  return db.$queryRaw<{ subjectId: string; groupId: string; test: string; max: number; studentId: string; section: number | null; percent: number }[]>`
    SELECT x."subjectId", m."groupId", x.name AS test, x."maxMarks" AS max, m."studentId", h.number AS section, (m.score / x."maxMarks" * 100)::float8 AS percent
    FROM "Mark" m JOIN "Assessment" x ON x.id = m."assessmentId" JOIN "Term" t ON t.id = x."termId" AND t."isCurrent" JOIN "Student" st ON st.id = m."studentId" LEFT JOIN "HomeSection" h ON h.id = st."homeSectionId"
    WHERE m.status = 'SCORED' AND m.score IS NOT NULL AND x."maxMarks" > 0 AND (${subjectId}::text IS NULL OR x."subjectId" = ${subjectId})
      AND (m."groupId" = ANY(${s.groups}) OR (m.state IN ('APPROVED', 'PUBLISHED') AND (${s.admin} OR st."homeSectionId" = ANY(${s.sections}))))`;
}
/** Current-term groups this person may see, with their subjects. */
const visibleGroups = (a: Actor, subjectId?: string) => db.subjectGroup.findMany({ where: { AND: [groupScope(a), { status: "ACTIVE", term: { isCurrent: true } }, subjectId ? { subjectId } : {}] }, select: { id: true, number: true, kind: true, attendanceMin: true, subject: { select: { id: true, name: true, code: true } }, teachers: { select: { teacher: { select: { name: true } } } } } });
/** How many students each of those groups has, counting only students this person may see. */
async function headcount(a: Actor, groupIds: string[]) {
  const rows = await db.enrolment.findMany({ where: { groupId: { in: groupIds }, status: "ACTIVE", ...(a.isAdmin ? {} : { OR: [{ groupId: { in: a.groupIds } }, { student: { homeSectionId: { in: a.sectionIds } } }] }) }, select: { groupId: true, studentId: true, group: { select: { subjectId: true } } } });
  const bySubject = new Map<string, Set<string>>(), byGroup = new Map<string, number>();
  for (const r of rows) { (bySubject.get(r.group.subjectId) ?? bySubject.set(r.group.subjectId, new Set()).get(r.group.subjectId)!).add(r.studentId); byGroup.set(r.groupId, (byGroup.get(r.groupId) ?? 0) + 1); }
  return { bySubject, byGroup };
}
const staffOnly = (a: Actor) => { if (!a.isAdmin && !a.roles.some((r) => r === "TEACHER" || r === "COORDINATOR")) throw denied(); };

/** One row per subject: attendance, how many are below the minimum, the marks average, and a weekly trend. */
export async function subjectsOverview(a: Actor) {
  staffOnly(a);
  const r = await rule(), groups = await visibleGroups(a), subjects = new Map<string, { id: string; name: string; code: string; groups: typeof groups }>();
  for (const g of groups) (subjects.get(g.subject.id) ?? subjects.set(g.subject.id, { ...g.subject, groups: [] }).get(g.subject.id)!).groups.push(g);
  const [students, weeks, scores, heads] = await Promise.all([perStudent(a, r, null), perWeek(a, r, null), marks(a, null), headcount(a, groups.map((g) => g.id))]);
  const items = [...subjects.values()].map((s) => {
    const t = minimum(s.groups, r.threshold), mine = students.filter((x) => x.subjectId === s.id), per = new Map<string, Sum>(), all = { att: 0, elig: 0 };
    for (const x of mine) { plus(per, x.studentId, x.att, x.elig); all.att += x.att; all.elig += x.elig; }
    const below = [...per.values()].filter((v) => { const p = pct(v); return p !== null && p < t; }).length, sc = scores.filter((m) => m.subjectId === s.id).map((m) => m.percent);
    return { id: s.id, name: s.name, code: s.code, threshold: t, groups: s.groups.length, students: heads.bySubject.get(s.id)?.size ?? 0, percent: pct(all), classes: all.elig, below, marks: avg(sc), marksCount: sc.length, weeks: weeks.filter((w) => w.subjectId === s.id).map((w) => ({ date: w.week, percent: pct(w) })) };
  }).sort((x, y) => x.name.localeCompare(y.name));
  return { threshold: r.threshold, items };
}

/** Everything about one subject: sections and groups compared, each test's spread, and who is below the minimum. */
export async function subjectDetail(a: Actor, subjectId: string) {
  staffOnly(a);
  const r = await rule(), groups = await visibleGroups(a, subjectId);
  if (!groups.length) throw missing("That subject");
  const subject = groups[0]!.subject, t = minimum(groups, r.threshold), shown = new Set(groups.map((g) => g.id));
  const [rows, weeks, scores, heads] = await Promise.all([perStudent(a, r, subjectId), perWeek(a, r, subjectId), marks(a, subjectId), headcount(a, groups.map((g) => g.id))]);
  const per = new Map<string, Sum>(), sec = new Map<string, Sum>(), grp = new Map<string, Sum>(), all = { att: 0, elig: 0 }, secOf = new Map<string, number | null>(), secStudents = new Map<string, Set<string>>();
  for (const x of rows) {
    plus(per, x.studentId, x.att, x.elig); plus(grp, x.groupId, x.att, x.elig); all.att += x.att; all.elig += x.elig; secOf.set(x.studentId, x.section);
    const k = String(x.section ?? "none"); plus(sec, k, x.att, x.elig); (secStudents.get(k) ?? secStudents.set(k, new Set()).get(k)!).add(x.studentId);
  }
  const risky = [...per].map(([id, v]) => ({ id, ...v, percent: pct(v), ...room(v.att, v.elig, t) })).filter((x) => x.percent !== null && x.percent < t).sort((x, y) => x.percent! - y.percent!);
  const people = new Map((await db.student.findMany({ where: { id: { in: risky.slice(0, 40).map((x) => x.id) } }, select: { id: true, fullName: true, prn: true } })).map((s) => [s.id, s]));
  const tests = new Map<string, { max: Set<number>; xs: number[] }>(), secMarks = new Map<string, number[]>();
  for (const m of scores) { const v = tests.get(m.test) ?? { max: new Set(), xs: [] }; v.max.add(m.max); v.xs.push(m.percent); tests.set(m.test, v); const k = String(m.section ?? "none"); (secMarks.get(k) ?? secMarks.set(k, []).get(k)!).push(m.percent); }
  const order = (k: string) => (k === "none" ? 1e9 : Number(k)), sections = [...new Set([...sec.keys(), ...secMarks.keys()])].sort((x, y) => order(x) - order(y));
  return {
    subject, threshold: t, students: heads.bySubject.get(subjectId)?.size ?? 0,
    attendance: { percent: pct(all), classes: all.elig, below: risky.length, weeks: weeks.map((w) => ({ date: w.week, percent: pct(w) })) },
    marks: { average: avg(scores.map((m) => m.percent)), count: scores.length, tests: [...tests].map(([name, v]) => ({ name, outOf: v.max.size === 1 ? [...v.max][0] : null, count: v.xs.length, average: avg(v.xs), ...spread(v.xs) })).sort((x, y) => x.name.localeCompare(y.name, "en", { numeric: true })) },
    sections: sections.map((k) => ({ section: k === "none" ? null : Number(k), students: secStudents.get(k)?.size ?? 0, attendance: sec.has(k) ? pct(sec.get(k)!) : null, marks: avg(secMarks.get(k) ?? []) })),
    groups: groups.filter((g) => shown.has(g.id)).map((g) => ({ id: g.id, name: groupName(g), teachers: g.teachers.map((x) => x.teacher.name), students: heads.byGroup.get(g.id) ?? 0, attendance: grp.has(g.id) ? pct(grp.get(g.id)!) : null, marks: avg(scores.filter((m) => m.groupId === g.id).map((m) => m.percent)) })).sort((x, y) => x.name.localeCompare(y.name, "en", { numeric: true })),
    belowList: risky.slice(0, 40).filter((x) => people.has(x.id)).map((x) => ({ ...people.get(x.id)!, section: secOf.get(x.id) ?? null, percent: x.percent, attended: x.att, classes: x.elig, need: x.need ?? null })),
  };
}

/** A student's own subjects: their attendance and what they can still miss, their week-by-week trend, and their sent marks next to the class average. */
export async function mySubjects(a: Actor) {
  if (!a.studentId) throw denied("Only a student account can do this.");
  const sid = a.studentId, r = await rule();
  const enrol = await db.enrolment.findMany({ where: { studentId: sid, status: "ACTIVE", group: { term: { isCurrent: true } } }, select: { groupId: true, group: { select: { number: true, kind: true, subject: { select: { id: true, name: true, code: true } }, teachers: { select: { teacher: { select: { name: true } } } } } } } });
  const groupIds = enrol.map((e) => e.groupId);
  const [att, weeks, classWeeks, mine] = await Promise.all([studentSubjects(sid, a), perWeek(a, r, null, sid), classAttendance(groupIds, r), db.mark.findMany({ where: { studentId: sid, state: "PUBLISHED", assessment: { term: { isCurrent: true } } }, select: { assessmentId: true, score: true, status: true, assessment: { select: { name: true, maxMarks: true, subjectId: true } } } })]);
  const others = mine.length ? await db.mark.groupBy({ by: ["assessmentId"], where: { assessmentId: { in: mine.map((m) => m.assessmentId) }, state: "PUBLISHED", status: "SCORED", score: { not: null } }, _avg: { score: true }, _count: { _all: true } }) : [];
  const classAvg = new Map(others.map((o) => [o.assessmentId, o._count._all >= SMALL ? o._avg.score : null]));
  const subjects = new Map<string, { id: string; name: string; code: string; groups: string[]; teachers: Set<string> }>();
  for (const e of enrol) { const s = subjects.get(e.group.subject.id) ?? subjects.set(e.group.subject.id, { ...e.group.subject, groups: [], teachers: new Set() }).get(e.group.subject.id)!; s.groups.push(groupName(e.group)); for (const t of e.group.teachers) s.teachers.add(t.teacher.name); }
  const items = [...subjects.values()].map((s) => {
    const a1 = att.subjects.find((x) => x.subjectId === s.id), t = a1?.threshold ?? r.threshold, w = classWeeks.get(s.id);
    return {
      id: s.id, name: s.name, code: s.code, groups: s.groups, teachers: [...s.teachers], threshold: t,
      attendance: { percent: a1?.percent ?? null, attended: a1?.attended ?? 0, classes: a1?.eligible ?? 0, ...(a1 ? room(a1.attended, a1.eligible, t) : {}), classPercent: w ? pct(w.total) : null, weeks: weeks.filter((x) => x.subjectId === s.id).map((x) => ({ date: x.week, percent: pct(x) })) },
      marks: mine.filter((m) => m.assessment.subjectId === s.id).map((m) => { const c = classAvg.get(m.assessmentId); return { name: m.assessment.name, outOf: m.assessment.maxMarks, score: m.score, status: m.status, percent: m.score === null ? null : Math.round((m.score / m.assessment.maxMarks) * 1000) / 10, classAverage: c == null ? null : Math.round((c / m.assessment.maxMarks) * 1000) / 10 }; }).sort((x, y) => x.name.localeCompare(y.name, "en", { numeric: true })),
    };
  }).sort((x, y) => x.name.localeCompare(y.name));
  return { threshold: r.threshold, items };
}
/** The attendance of everyone in the student's own groups, added up by subject. Only a total leaves the server. */
async function classAttendance(groupIds: string[], r: Awaited<ReturnType<typeof rule>>) {
  if (!groupIds.length) return new Map<string, { total: Sum }>();
  const rows = await db.$queryRaw<{ subjectId: string; att: number; elig: number }[]>`
    SELECT g."subjectId", sum(CASE WHEN r.status = 'PRESENT' OR (r.status = 'LATE' AND ${r.late}) THEN 1 ELSE 0 END)::int AS att,
      sum(CASE WHEN r.status IN ('PRESENT', 'LATE', 'ABSENT') OR (r.status = 'EXCUSED' AND ${r.excusedAbsent}) THEN 1 ELSE 0 END)::int AS elig
    FROM "AttendanceRecord" r JOIN "AttendanceSession" x ON x.id = r."sessionId" JOIN "SubjectGroup" g ON g.id = x."groupId"
    WHERE x.status = 'CLOSED' AND x."groupId" = ANY(${groupIds}) GROUP BY 1`;
  return new Map(rows.map((x) => [x.subjectId, { total: { att: x.att, elig: x.elig } }]));
}
