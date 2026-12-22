import { policies } from "../../config/settings.js";
import { db, Prisma, type AttendanceMethod, type AttendanceStatus, type Tx } from "../../database/client.js";
import { recordScope, type Actor } from "../../utils/access.js";
import { conflict } from "../../utils/http.js";
import { dayStr, localDate } from "../../utils/time.js";
import { notify } from "../notifications/service.js";
import { settlePlaces } from "./place.js";

export type Counts = Record<AttendanceStatus, number>;
export const noCounts = (): Counts => ({ NOT_MARKED: 0, PRESENT: 0, LATE: 0, ABSENT: 0, EXCUSED: 0 });

export async function percentage() {
  const p = await policies();
  return (c: Counts) => {
    const attended = c.PRESENT + (p["attendance.lateCountsAsPresent"] ? c.LATE : 0);
    const eligible = c.PRESENT + c.LATE + c.ABSENT + (p["attendance.excusedHandling"] === "absent" ? c.EXCUSED : 0);
    return { attended, eligible, percent: eligible ? Math.round((attended / eligible) * 1000) / 10 : null };
  };
}

/** Only closed sessions of one semester count: this one, unless a past one is asked for. Rows exist only for students enrolled at the time. */
const inTerm = (termId?: string): Prisma.SubjectGroupWhereInput => (termId ? { termId } : { term: { isCurrent: true } });
export const countable = (a: Actor, extra: Prisma.AttendanceRecordWhereInput = {}, termId?: string): Prisma.AttendanceRecordWhereInput =>
  ({ AND: [recordScope(a, "session") as Prisma.AttendanceRecordWhereInput, { session: { status: "CLOSED", group: inTerm(termId) } }, extra] });

export async function perStudent(where: Prisma.AttendanceRecordWhereInput) {
  const rows = await db.attendanceRecord.groupBy({ by: ["studentId", "status"], where, _count: true });
  const out = new Map<string, Counts>();
  for (const r of rows) { const c = out.get(r.studentId) ?? noCounts(); c[r.status] += r._count; out.set(r.studentId, c); }
  return out;
}
export async function perSession(where: Prisma.AttendanceRecordWhereInput) {
  const rows = await db.attendanceRecord.groupBy({ by: ["sessionId", "status"], where, _count: true });
  const out = new Map<string, Counts>();
  for (const r of rows) { const c = out.get(r.sessionId) ?? noCounts(); c[r.status] += r._count; out.set(r.sessionId, c); }
  return out;
}
/** How many classes a student can still miss and stay at the minimum, or must attend to get back to it. */
export function room(attended: number, eligible: number, t: number): { miss?: number; need?: number } | null {
  if (!eligible) return null;
  if ((attended / eligible) * 100 >= t) return { miss: Math.max(0, Math.floor((attended * 100) / t - eligible)) };
  return { need: t >= 100 ? undefined : Math.ceil((t * eligible - 100 * attended) / (100 - t)) };
}
export const add = (a: Counts, b: Counts) => { for (const k of Object.keys(a) as (keyof Counts)[]) a[k] += b[k]; return a; };

/** One student's attendance by subject. The database adds it up; the actor still sees only what is in their scope. */
export async function studentSubjects(studentId: string, a: Actor, termId?: string) {
  const everything = a.isAdmin || a.studentId === studentId;
  const rows = await db.$queryRaw<{ groupId: string; status: AttendanceStatus; n: number }[]>`
    SELECT x."groupId", r.status, count(*)::int AS n FROM "AttendanceRecord" r JOIN "AttendanceSession" x ON x.id = r."sessionId" JOIN "Student" s ON s.id = r."studentId" JOIN "SubjectGroup" g ON g.id = x."groupId" JOIN "Term" t ON t.id = g."termId"
    WHERE r."studentId" = ${studentId} AND x.status = 'CLOSED' AND (t.id = ${termId ?? null} OR (${termId ?? null}::text IS NULL AND t."isCurrent")) AND (${everything} OR s."homeSectionId" = ANY(${a.sectionIds}) OR x."groupId" = ANY(${a.groupIds})) GROUP BY 1, 2`;
  const groups = new Map((await db.subjectGroup.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.groupId))] } }, select: { id: true, number: true, kind: true, attendanceMin: true, subject: { select: { id: true, name: true, code: true } } } })).map((g) => [g.id, g]));
  const pct = await percentage(), least = (await policies())["attendance.threshold"], all = noCounts(), bySubject = new Map<string, { subjectId: string; subject: string; code: string; counts: Counts; groups: Set<string>; threshold: number }>();
  for (const r of rows) {
    const g = groups.get(r.groupId)!, s = bySubject.get(g.subject.id) ?? { subjectId: g.subject.id, subject: g.subject.name, code: g.subject.code, counts: noCounts(), groups: new Set<string>(), threshold: least };
    if (g.attendanceMin !== null && (g.kind === "LECTURE" || s.threshold === least)) s.threshold = g.attendanceMin; // the teacher's own minimum
    s.counts[r.status] += r.n; all[r.status] += r.n; s.groups.add(`${g.kind === "LAB" ? "Lab " : ""}Group ${g.number}`); bySubject.set(g.subject.id, s);
  }
  return { overall: { ...pct(all), counts: all }, subjects: [...bySubject.values()].map((s) => ({ ...s, groups: [...s.groups].sort(), ...pct(s.counts) })).sort((x, y) => x.subject.localeCompare(y.subject)) };
}

/** Changes one record and writes down who, what and why in the same transaction. */
export async function setStatus(tx: Tx, rec: { id: string; status: AttendanceStatus }, to: AttendanceStatus, method: AttendanceMethod, by: { id?: string; name: string }, why: string | null, extra: Prisma.AttendanceRecordUncheckedUpdateManyInput = {}) {
  const n = await tx.attendanceRecord.updateMany({ where: { id: rec.id, status: rec.status }, data: { status: to, method, markedAt: new Date(), ...extra } });
  if (!n.count) throw conflict("Someone else changed this record at the same moment. Refresh and try again.", "STALE");
  await tx.attendanceAudit.create({ data: { recordId: rec.id, fromStatus: rec.status, toStatus: to, method, actorId: by.id, actorName: by.name, reason: why } });
}

/** Adds anyone who joined the group after the class began. Closed classes are never touched. */
export async function syncRoster(sessionId: string, tx: Tx | typeof db = db) {
  const s = await tx.attendanceSession.findUnique({ where: { id: sessionId }, select: { groupId: true, status: true, date: true } });
  if (!s || !["OPEN", "REVIEW"].includes(s.status) || dayStr(s.date) !== localDate()) return;
  const late = await tx.enrolment.findMany({ where: { groupId: s.groupId, status: "ACTIVE", student: { attendance: { none: { sessionId } } } }, select: { studentId: true } });
  if (late.length) await tx.attendanceRecord.createMany({ data: late.map((e) => ({ sessionId, studentId: e.studentId })), skipDuplicates: true });
}

/**
 * Ends a class. Pressing the button marks everyone who didn't check in absent. When the time runs out by itself that is
 * only fair if the code was really on show: if the app was off, or the code was up for under two minutes, the class is
 * held for its teacher instead.
 */
export async function closeSession(id: string, by: { id?: string; name: string }, automatic = false, appWasOff = false) {
  const p = await policies(), r = await finish(id, by, automatic, appWasOff, p);
  if (r.status === "CLOSED" || r.status === "CANCELLED") await settlePlaces([id]);
  if (r.status === "CLOSED" && !r.already) await warnLow(id).catch(() => {}); // a warning that fails must never undo the attendance
  return r;
}
/** Tells each student who missed this class if it took them below the minimum for the subject. At most once a week per subject. */
export async function warnLow(sessionId: string) {
  const s = await db.attendanceSession.findUnique({ where: { id: sessionId }, select: { group: { select: { subjectId: true, attendanceMin: true, subject: { select: { name: true } } } }, records: { where: { status: "ABSENT" }, select: { studentId: true, student: { select: { userId: true } } } } } });
  if (!s?.records.length) return;
  const p = await policies(), t = s.group.attendanceMin ?? p["attendance.threshold"], ids = s.records.map((r) => r.studentId), late = !!p["attendance.lateCountsAsPresent"], exAbs = p["attendance.excusedHandling"] === "absent";
  const rows = await db.$queryRaw<{ studentId: string; att: number; elig: number }[]>`
    SELECT r."studentId", sum(CASE WHEN r.status = 'PRESENT' OR (r.status = 'LATE' AND ${late}) THEN 1 ELSE 0 END)::int AS att,
      sum(CASE WHEN r.status IN ('PRESENT', 'LATE', 'ABSENT') OR (r.status = 'EXCUSED' AND ${exAbs}) THEN 1 ELSE 0 END)::int AS elig
    FROM "AttendanceRecord" r JOIN "AttendanceSession" x ON x.id = r."sessionId" JOIN "SubjectGroup" g ON g.id = x."groupId" JOIN "Term" tm ON tm.id = g."termId" AND tm."isCurrent"
    WHERE x.status = 'CLOSED' AND g."subjectId" = ${s.group.subjectId} AND r."studentId" = ANY(${ids}) GROUP BY 1`;
  const week = localDate().slice(0, 4) + "-w" + Math.floor((Date.now() / 864e5 + 3) / 7);
  for (const x of rows) {
    const pc = x.elig ? Math.round((x.att / x.elig) * 1000) / 10 : null, gap = room(x.att, x.elig, t);
    if (pc === null || pc >= t) continue;
    await notify([s.records.find((r) => r.studentId === x.studentId)?.student.userId], { type: "ATTENDANCE", title: `${s.group.subject.name}: your attendance is ${pc}%`, body: `The minimum is ${t}%.${gap?.need ? ` Attend the next ${gap.need === 1 ? "class" : `${gap.need} classes`} to get back to it.` : ""}`, link: "/student/progress", dedupeKey: `low:${s.group.subjectId}:${week}` });
  }
}
async function finish(id: string, by: { id?: string; name: string }, automatic: boolean, appWasOff: boolean, p: Awaited<ReturnType<typeof policies>>) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "AttendanceSession" WHERE id = ${id} FOR UPDATE`;
    const s = await tx.attendanceSession.findUniqueOrThrow({ where: { id }, include: { records: { include: { student: { select: { leaves: { where: { status: "APPROVED" } } } } } }, group: { include: { subject: true } }, teacher: true } });
    if (s.status !== "OPEN" && (automatic || s.status !== "REVIEW")) return { status: s.status, already: true };
    if (automatic && s.records.every((r) => r.status === "NOT_MARKED")) {
      // Nobody checked in and nobody closed it: the likeliest cause is a lost connection, not an empty room.
      await tx.attendanceSession.update({ where: { id }, data: { status: "CANCELLED", closedAt: new Date() } });
      await notify([s.teacher?.userId ?? s.startedBy], { type: "ATTENDANCE", title: `Attendance for ${s.group.subject.name} was not saved`, body: "The session timed out with no check-ins, so nobody was marked absent. Take attendance manually if the class took place.", link: "/teacher/attendance" }, tx);
      return { status: "CANCELLED" as const, already: false };
    }
    const left = s.records.filter((r) => r.status === "NOT_MARKED").length;
    if (automatic && left) {
      const last = s.mode === "QR" ? await tx.attendanceQrToken.findFirst({ where: { sessionId: { in: s.jointId ? (await tx.attendanceSession.findMany({ where: { jointId: s.jointId }, select: { id: true } })).map((x) => x.id) : [id] } }, orderBy: { issuedAt: "desc" }, select: { issuedAt: true } }) : null;
      const short = s.mode !== "QR" || !last || last.issuedAt.getTime() - s.openedAt.getTime() < Math.min(120_000, (s.autoCloseAt.getTime() - s.openedAt.getTime()) / 2);
      if (appWasOff || short) {
        await tx.attendanceSession.update({ where: { id }, data: { status: "REVIEW" } });
        await notify([s.teacher?.userId ?? s.startedBy], { type: "ATTENDANCE", title: `Finish attendance for ${s.group.subject.name}`, body: `${left} students hadn't checked in when ${appWasOff ? "the app stopped" : s.mode === "QR" ? "the code went off the screen" : "the time ran out"}, so nobody was marked absent. Open the class to finish it.`, link: `/teacher/attendance/${id}`, dedupeKey: `review:${id}` }, tx);
        return { status: "REVIEW" as const, already: false };
      }
    }
    for (const r of s.records.filter((r) => r.status === "NOT_MARKED")) {
      // On duty counts as present; medical leave is excused; other leave follows the college's policy.
      const on = r.student.leaves.filter((l) => l.fromDate <= s.date && l.toDate >= s.date), od = on.find((l) => l.type === "ON_DUTY"), excused = on.find((l) => l.type === "MEDICAL" || (l.type === "PERSONAL" && p["attendance.leaveExcuses"]));
      await setStatus(tx, r, od ? "PRESENT" : excused ? "EXCUSED" : "ABSENT", "SYSTEM", by, od ? "On duty (approved)" : excused ? (excused.type === "MEDICAL" ? "Medical leave (approved)" : "Approved leave") : "No check-in before the session closed");
    }
    await tx.attendanceSession.update({ where: { id }, data: { status: "CLOSED", closedAt: new Date() } });
    return { status: "CLOSED" as const, already: false };
  });
}
export const today = () => localDate();
