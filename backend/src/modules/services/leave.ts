import type { LeaveType } from "../../database/client.js";
import { db, type Tx } from "../../database/client.js";
import { policies } from "../../config/settings.js";
import { day } from "../../utils/time.js";
import { setStatus } from "../attendance/service.js";

export const LEAVE_WORDS: Record<LeaveType, string> = { PERSONAL: "Leave", MEDICAL: "Medical leave", ON_DUTY: "On duty (OD)" };

/**
 * What an approved request does to a class the student missed. On duty counts as present, medical leave doesn't count
 * for or against, and personal leave follows the college's policy. A class the student attended is never changed.
 */
export async function leaveMark(type: LeaveType) {
  if (type === "ON_DUTY") return "PRESENT" as const;
  if (type === "MEDICAL") return "EXCUSED" as const;
  return (await policies())["attendance.leaveExcuses"] ? ("EXCUSED" as const) : null;
}

/** Applies a just-approved request to classes already closed in its dates. Classes still to come are handled when they close. */
export async function applyLeave(tx: Tx, l: { studentId: string; fromDate: Date; toDate: Date; type: LeaveType }, by: { id?: string; name: string }) {
  const to = await leaveMark(l.type); if (!to) return 0;
  const recs = await tx.attendanceRecord.findMany({ where: { studentId: l.studentId, status: { in: to === "PRESENT" ? ["ABSENT", "EXCUSED"] : ["ABSENT"] }, session: { status: "CLOSED", date: { gte: day(l.fromDate.toISOString().slice(0, 10)), lte: day(l.toDate.toISOString().slice(0, 10)) } } }, select: { id: true, status: true } });
  for (const r of recs) await setStatus(tx, r, to, "SYSTEM", by, `${LEAVE_WORDS[l.type]} approved by ${by.name}`);
  return recs.length;
}

/** Who looks after a student's requests: their section's coordinators, or every Admin when the section has none. */
export async function reviewers(studentId: string) {
  const s = await db.student.findUnique({ where: { id: studentId }, select: { homeSectionId: true } });
  const c = s?.homeSectionId ? (await db.coordinatorSection.findMany({ where: { sectionId: s.homeSectionId, coordinator: { active: true } }, select: { coordinator: { select: { userId: true } } } })).map((x) => x.coordinator.userId).filter((x): x is string => !!x) : [];
  return c.length ? { users: c, link: "/coordinator/requests" } : { users: await admins(), link: "/admin/requests" };
}
export const admins = async () => (await db.user.findMany({ where: { status: "ACTIVE", roles: { some: { role: "ADMIN" } } }, select: { id: true } })).map((u) => u.id);
/** The teachers of the student's current groups. */
export async function teachersOf(studentId: string) {
  return (await db.groupTeacher.findMany({ where: { endedAt: null, group: { status: "ACTIVE", term: { isCurrent: true }, enrolments: { some: { studentId, status: "ACTIVE" } } } }, select: { teacher: { select: { userId: true } } } })).map((t) => t.teacher.userId);
}
