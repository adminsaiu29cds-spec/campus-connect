import type { Request } from "express";
import { z } from "zod";
import { db, type Tx } from "../../database/client.js";
import { can, groupName } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { bad, conflict, denied, missing } from "../../utils/http.js";
import { notify } from "../notifications/service.js";
import { slotClashes, slotsFor } from "../timetable/service.js";

export type IssueType = "INACTIVE" | "ALREADY_IN_GROUP" | "DUPLICATE_SUBJECT" | "CAPACITY" | "CLASH" | "ELIGIBILITY" | "WINDOW";
export interface Issue { type: IssueType; message: string; canOverride: boolean }

export const eligibility = z.object({ minYear: z.number().int().min(1).max(6).nullish(), minCgpa: z.number().min(0).max(10).nullish() });

const include = { subject: true, term: true } as const;
async function lockGroup(tx: Tx, id: string) {
  // Everyone enrolling into this group waits here, so two requests can't both take the last seat.
  await tx.$queryRaw`SELECT id FROM "SubjectGroup" WHERE id = ${id} FOR UPDATE`;
  const g = await tx.subjectGroup.findUnique({ where: { id }, include });
  if (!g) throw missing("That group");
  return g;
}
type Group = Awaited<ReturnType<typeof lockGroup>>;

/** Works out, per student, everything that stands in the way of joining a group. Saves nothing. */
export async function checkEnrolment(tx: Tx | typeof db, group: Group, studentIds: string[], opts: { ignoreEnrolmentId?: string; self?: boolean } = {}) {
  const students = await tx.student.findMany({
    where: { id: { in: studentIds } },
    include: { homeSection: { select: { number: true, name: true } }, termResults: true, enrolments: { where: { status: { in: ["ACTIVE", "WAITLISTED"] } }, include: { group: { include: { subject: true } } } } },
  });
  if (students.length !== new Set(studentIds).size) throw missing("One of those students");
  const others = [...new Set(students.flatMap((s) => s.enrolments.map((e) => e.groupId)))];
  const slots = await slotsFor([...new Set([group.id, ...others])], tx);
  let seats = group.capacityMax === null ? Infinity : group.capacityMax - (await tx.enrolment.count({ where: { groupId: group.id, status: "ACTIVE" } }));
  const rules = eligibility.safeParse(group.eligibility ?? {}).data ?? {};
  const now = new Date();
  const ordered = studentIds.map((id) => students.find((s) => s.id === id)!);
  return ordered.map((s) => {
    const issues: Issue[] = [];
    const live = s.enrolments.filter((e) => e.id !== opts.ignoreEnrolmentId);
    if (s.status !== "ACTIVE") issues.push({ type: "INACTIVE", message: `This student's status is ${s.status.toLowerCase()}.`, canOverride: false });
    const same = live.find((e) => e.groupId === group.id);
    const dup = live.find((e) => e.subjectId === group.subjectId && e.termId === group.termId && e.kind === group.kind && e.groupId !== group.id);
    if (same) issues.push({ type: "ALREADY_IN_GROUP", message: same.status === "ACTIVE" ? "Already in this group." : "Already on this group's waitlist.", canOverride: false });
    if (dup) issues.push({ type: "DUPLICATE_SUBJECT", message: `Already in ${groupName(dup.group)}. Transfer them instead.`, canOverride: false });
    for (const e of live) {
      if (e.groupId === group.id || e.status !== "ACTIVE") continue;
      const c = slotClashes(slots.get(group.id)!, slots.get(e.groupId) ?? []);
      if (c.length) issues.push({ type: "CLASH", message: `Clashes with ${groupName(e.group)} on ${[...new Set(c.map((x) => `${x.day} ${x.a}`))].join(", ")}.`, canOverride: true });
    }
    if (rules.minYear && (s.yearOfStudy ?? 0) < rules.minYear) issues.push({ type: "ELIGIBILITY", message: `Open to year ${rules.minYear} and above.`, canOverride: true });
    if (rules.minCgpa) {
      const credits = s.termResults.reduce((n, r) => n + r.credits, 0);
      const cgpa = credits ? s.termResults.reduce((n, r) => n + r.sgpa * r.credits, 0) / credits : null;
      if (cgpa === null || cgpa < rules.minCgpa) issues.push({ type: "ELIGIBILITY", message: `Needs a CGPA of ${rules.minCgpa} (${cgpa === null ? "none on record" : cgpa.toFixed(2)}).`, canOverride: true });
    }
    if (opts.self && ((group.enrolOpensAt && now < group.enrolOpensAt) || (group.enrolClosesAt && now > group.enrolClosesAt)))
      issues.push({ type: "WINDOW", message: "Enrolment for this group isn't open.", canOverride: false });
    if (!issues.some((i) => !i.canOverride)) {
      if (seats <= 0) issues.push({ type: "CAPACITY", message: `The group is full (${group.capacityMax} seats).`, canOverride: true });
      else seats--;
    }
    return { studentId: s.id, prn: s.prn, name: s.fullName, section: s.homeSection?.number ?? null, issues };
  });
}

interface Options { override?: boolean; reason?: string | null; previousId?: string; ignoreEnrolmentId?: string }

/** Enrols every student who can be, and reports each one who can't and why. Nothing is dropped silently. */
export async function enrol(req: Request, groupId: string, studentIds: string[], o: Options = {}, outer?: Tx) {
  if (o.override && !can(req.actor, "enrolments.override")) throw denied("You can't override enrolment checks.");
  if (o.override && (o.reason?.trim().length ?? 0) < 5) throw bad("Give a reason for the override.", "REASON_REQUIRED");
  const run = async (tx: Tx) => {
    const group = await lockGroup(tx, groupId);
    if (group.status !== "ACTIVE") throw conflict("This group is cancelled or archived.", "GROUP_CLOSED");
    const checks = await checkEnrolment(tx, group, [...new Set(studentIds)], { ignoreEnrolmentId: o.ignoreEnrolmentId });
    const enrolled: string[] = [], waitlisted: string[] = [], skipped: typeof checks = [];
    for (const c of checks) {
      const hard = c.issues.some((i) => !i.canOverride);
      const onlyFull = c.issues.length > 0 && c.issues.every((i) => i.type === "CAPACITY");
      const status = !c.issues.length || (o.override && !hard) ? "ACTIVE" : onlyFull && group.waitlistEnabled ? "WAITLISTED" : null;
      if (!status) { skipped.push(c); continue; }
      const overrideReason = c.issues.length && status === "ACTIVE" ? o.reason!.trim() : null;
      await tx.enrolment.create({
        data: {
          studentId: c.studentId, groupId, subjectId: group.subjectId, termId: group.termId, kind: group.kind, status, overrideReason,
          previousId: o.previousId, createdBy: req.actor.id,
          history: { create: { toStatus: status, actorName: req.actor.name, reason: overrideReason ?? o.reason ?? null } },
        },
      });
      (status === "ACTIVE" ? enrolled : waitlisted).push(c.studentId);
      if (overrideReason) await audit(req, "enrolment.override", "SubjectGroup", groupId, `Enrolled ${c.name} (${c.prn}) in ${groupName(group)} despite: ${c.issues.map((i) => i.message).join(" ")}`, { reason: overrideReason, issues: c.issues }, tx);
    }
    if (enrolled.length || waitlisted.length) {
      await audit(req, "enrolment.create", "SubjectGroup", groupId, `Enrolled ${enrolled.length} and waitlisted ${waitlisted.length} in ${groupName(group)}`, { enrolled, waitlisted }, tx);
      const users = await tx.student.findMany({ where: { id: { in: enrolled } }, select: { userId: true } });
      await notify(users.map((u) => u.userId), { type: "ENROLMENT", title: `You're enrolled in ${groupName(group)}`, link: "/student/subjects" }, tx);
    }
    return { enrolled, waitlisted, skipped };
  };
  return outer ? run(outer) : db.$transaction(run);
}

async function end(tx: Tx, req: Request | null, id: string, status: "WITHDRAWN" | "TRANSFERRED" | "CANCELLED", why: string) {
  // The status condition makes a repeated click harmless.
  const n = await tx.enrolment.updateMany({ where: { id, status: { in: ["ACTIVE", "WAITLISTED"] } }, data: { status, endedAt: new Date() } });
  if (!n.count) throw conflict("This enrolment has already ended.", "ALREADY_ENDED");
  await tx.enrolmentHistory.create({ data: { enrolmentId: id, fromStatus: "ACTIVE", toStatus: status, actorName: req?.actor.name ?? "System", reason: why } });
}

async function promoteWaitlist(tx: Tx, req: Request, groupId: string) {
  const g = await lockGroup(tx, groupId);
  if (g.status !== "ACTIVE" || g.capacityMax === null) return;
  let free = g.capacityMax - (await tx.enrolment.count({ where: { groupId, status: "ACTIVE" } }));
  for (const w of await tx.enrolment.findMany({ where: { groupId, status: "WAITLISTED" }, orderBy: { startedAt: "asc" }, include: { student: { select: { userId: true } } } })) {
    if (free <= 0) break;
    const [c] = await checkEnrolment(tx, g, [w.studentId], { ignoreEnrolmentId: w.id });
    if (c!.issues.length) continue;
    await tx.enrolment.update({ where: { id: w.id }, data: { status: "ACTIVE", startedAt: new Date(), history: { create: { fromStatus: "WAITLISTED", toStatus: "ACTIVE", actorName: "System", reason: "A seat became free" } } } });
    await notify([w.student.userId], { type: "ENROLMENT", title: `You're off the waitlist for ${groupName(g)}`, link: "/student/subjects" }, tx);
    await audit(req, "enrolment.promote", "Enrolment", w.id, `Moved a waitlisted student into ${groupName(g)}`, undefined, tx);
    free--;
  }
}

export async function withdraw(req: Request, enrolmentId: string, why: string) {
  return db.$transaction(async (tx) => {
    const e = await tx.enrolment.findUnique({ where: { id: enrolmentId }, include: { student: true, group: { include } } });
    if (!e) throw missing("That enrolment");
    await end(tx, req, e.id, "WITHDRAWN", why);
    await audit(req, "enrolment.withdraw", "Enrolment", e.id, `Withdrew ${e.student.fullName} (${e.student.prn}) from ${groupName(e.group)}`, { reason: why }, tx);
    await notify([e.student.userId], { type: "ENROLMENT", title: `You've been withdrawn from ${groupName(e.group)}`, body: why, link: "/student/subjects" }, tx);
    await promoteWaitlist(tx, req, e.groupId);
  });
}

/**
 * Moves a student to another group: a transfer within a subject, or a change of elective.
 * The old enrolment ends and stays on record with its attendance and marks; the new one starts today.
 */
export async function move(req: Request, enrolmentId: string, toGroupId: string, why: string, override = false) {
  return db.$transaction(async (tx) => {
    const e = await tx.enrolment.findUnique({ where: { id: enrolmentId }, include: { student: true, group: { include } } });
    if (!e) throw missing("That enrolment");
    if (e.groupId === toGroupId) throw bad("The student is already in that group.");
    const to = await tx.subjectGroup.findUnique({ where: { id: toGroupId }, include });
    if (!to) throw missing("That group");
    const transfer = to.subjectId === e.subjectId && to.kind === e.kind;
    await end(tx, req, e.id, transfer ? "TRANSFERRED" : "WITHDRAWN", why);
    const r = await enrol(req, toGroupId, [e.studentId], { override, reason: why, previousId: e.id }, tx);
    if (r.skipped.length) throw conflict(r.skipped[0]!.issues.map((i) => i.message).join(" "), "ENROLMENT_BLOCKED", r.skipped[0]); // rolls the withdrawal back too
    await audit(req, transfer ? "enrolment.transfer" : "enrolment.change", "Student", e.studentId, `Moved ${e.student.fullName} (${e.student.prn}) from ${groupName(e.group)} to ${groupName(to)}`, { reason: why, from: e.groupId, to: toGroupId }, tx);
    await promoteWaitlist(tx, req, e.groupId);
    return { status: r.enrolled.length ? "ACTIVE" : "WAITLISTED", transfer };
  });
}

/** Ends teaching for a group but keeps every record it ever produced. */
export async function cancelGroup(req: Request, groupId: string, why: string) {
  return db.$transaction(async (tx) => {
    const g = await lockGroup(tx, groupId);
    if (g.status !== "ACTIVE") throw conflict("This group is already cancelled or archived.");
    const live = await tx.enrolment.findMany({ where: { groupId, status: { in: ["ACTIVE", "WAITLISTED"] } }, include: { student: { select: { userId: true } } } });
    await tx.subjectGroup.update({ where: { id: groupId }, data: { status: "CANCELLED", cancelledReason: why, cancelledAt: new Date() } });
    for (const e of live) await end(tx, req, e.id, "CANCELLED", why);
    await tx.attendanceSession.updateMany({ where: { groupId, status: "OPEN" }, data: { status: "CANCELLED", closedAt: new Date() } });
    await tx.enrolmentRequest.updateMany({ where: { groupId, status: "PENDING" }, data: { status: "CANCELLED", decisionNote: "The group was cancelled." } });
    const teachers = await tx.groupTeacher.findMany({ where: { groupId, endedAt: null }, include: { teacher: { select: { userId: true } } } });
    await notify([...live.map((e) => e.student.userId), ...teachers.map((t) => t.teacher.userId)], { type: "ENROLMENT", title: `${groupName(g)} has been cancelled`, body: why, email: true }, tx);
    await audit(req, "group.cancel", "SubjectGroup", groupId, `Cancelled ${groupName(g)}, affecting ${live.length} students`, { reason: why }, tx);
    return { affected: live.length, studentIds: live.map((e) => e.studentId) };
  });
}
