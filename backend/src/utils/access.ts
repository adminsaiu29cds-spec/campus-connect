import { db, Prisma, type Role } from "../database/client.js";
import type { Permission } from "../config/permissions.js";
import { denied, missing } from "./http.js";

/**
 * Who is asking, and how far they can see. Every query that returns student data
 * goes through one of the scopes below, so access is decided in the database query
 * and never by what the screen happens to show.
 */
export interface Actor {
  id: string;
  name: string;
  email: string | null;
  roles: Role[];
  permissions: Set<Permission>;
  isAdmin: boolean;
  studentId: string | null;
  teacherId: string | null;
  /** Groups this teacher teaches now. */
  groupIds: string[];
  coordinatorId: string | null;
  /** Home sections this coordinator is responsible for. */
  sectionIds: string[];
  sessionId: string;
  mustChangePassword: boolean;
}

export const can = (a: Actor, p: Permission) => a.permissions.has(p);
export function must(a: Actor, ...ps: Permission[]) {
  if (!ps.some((p) => can(a, p))) throw denied();
}

const NOBODY = { id: "none" };
const either = <T extends object>(list: T[]): T | { OR: T[] } | typeof NOBODY =>
  list.length === 0 ? NOBODY : list.length === 1 ? list[0]! : { OR: list };

/** Students the actor may open. */
export function studentScope(a: Actor): Prisma.StudentWhereInput {
  if (a.isAdmin) return {};
  const or: Prisma.StudentWhereInput[] = [];
  if (a.studentId) or.push({ id: a.studentId });
  if (a.sectionIds.length) or.push({ homeSectionId: { in: a.sectionIds } });
  if (a.groupIds.length) or.push({ enrolments: { some: { groupId: { in: a.groupIds }, status: { in: ["ACTIVE", "COMPLETED"] } } } });
  return either(or) as Prisma.StudentWhereInput;
}

/** Groups the actor may open. Coordinators see groups their students attend. */
export function groupScope(a: Actor): Prisma.SubjectGroupWhereInput {
  if (a.isAdmin) return {};
  const or: Prisma.SubjectGroupWhereInput[] = [];
  if (a.groupIds.length) or.push({ id: { in: a.groupIds } });
  if (a.sectionIds.length) or.push({ enrolments: { some: { status: "ACTIVE", student: { homeSectionId: { in: a.sectionIds } } } } });
  if (a.studentId) or.push({ enrolments: { some: { status: "ACTIVE", studentId: a.studentId } } });
  return either(or) as Prisma.SubjectGroupWhereInput;
}

/**
 * Attendance and marks rows. A teacher sees rows of their own groups only: teaching a
 * student one subject gives no view of that student's other subjects.
 */
export function recordScope(a: Actor, groupPath: "session" | "direct"): object {
  if (a.isAdmin) return {};
  const or: object[] = [];
  if (a.studentId) or.push({ studentId: a.studentId });
  if (a.sectionIds.length) or.push({ student: { homeSectionId: { in: a.sectionIds } } });
  if (a.groupIds.length) or.push(groupPath === "session" ? { session: { groupId: { in: a.groupIds } } } : { groupId: { in: a.groupIds } });
  return either(or);
}

export async function openGroup(a: Actor, groupId: string) {
  const g = await db.subjectGroup.findFirst({
    where: { AND: [{ id: groupId }, groupScope(a)] },
    include: { subject: true, term: true, teachers: { where: { endedAt: null }, include: { teacher: true } } },
  });
  if (!g) throw missing("That group");
  return g;
}

/** For actions that change a group's teaching records: its own teacher, or Admin. */
export async function teachGroup(a: Actor, groupId: string) {
  if (!a.isAdmin && !a.groupIds.includes(groupId)) throw denied("You are not assigned to this group.");
  return openGroup(a, groupId);
}

export async function openStudent(a: Actor, studentId: string) {
  const s = await db.student.findFirst({ where: { AND: [{ id: studentId }, studentScope(a)] } });
  if (!s) throw missing("That student");
  return s;
}

/** Students of one group that the actor may see: a coordinator sees only their own sections' students. */
export function rosterScope(a: Actor, groupId: string): Prisma.StudentWhereInput {
  if (a.isAdmin || a.groupIds.includes(groupId)) return {};
  if (a.sectionIds.length) return { homeSectionId: { in: a.sectionIds } };
  return NOBODY;
}

export const groupName = (g: { number: number; kind: string; label?: string | null; subject: { name: string } }) =>
  `${g.subject.name}, ${g.kind === "LECTURE" ? "" : g.kind === "LAB" ? "Lab " : "Tutorial "}Group ${g.number}`;
