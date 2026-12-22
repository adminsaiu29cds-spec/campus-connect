import { Router } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { groupName, groupScope, openGroup, rosterScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { bad, body, conflict, id, missing, param, query, reason, timeStr } from "../../utils/http.js";
import { DAYS, mins, overlaps } from "../../utils/time.js";
import { cancelGroup, eligibility } from "../enrolments/service.js";
import { slotClashes, slotsFor } from "../timetable/service.js";
import { notify } from "../notifications/service.js";

export const groups = Router();
const manage = allow("groups.manage");
const when = z.string().datetime({ offset: true }).nullish();
const fields = z.object({
  label: z.string().trim().max(60).nullish(), capacityMax: z.number().int().min(1).max(2000).nullish(), capacityMin: z.number().int().min(0).max(2000).nullish(),
  enrolOpensAt: when, enrolClosesAt: when, requiresApproval: z.boolean().optional(), waitlistEnabled: z.boolean().optional(), eligibility: eligibility.nullish(),
});
const checkRules = (b: Partial<z.infer<typeof fields>>) => {
  if (b.capacityMax && b.capacityMin && b.capacityMin > b.capacityMax) throw bad("The minimum capacity can't be above the maximum.");
  if (b.enrolOpensAt && b.enrolClosesAt && b.enrolOpensAt >= b.enrolClosesAt) throw bad("Enrolment must close after it opens.");
};

groups.get("/", async (req, res) => {
  const q = query(z.object({ subjectId: id.optional(), teaching: z.string().optional(), status: z.enum(["ACTIVE", "CANCELLED", "ARCHIVED"]).optional() }), req);
  const a = req.actor;
  const rows = await db.subjectGroup.findMany({
    where: { AND: [groupScope(a), { subjectId: q.subjectId, status: q.status, term: { isCurrent: true } }, q.teaching ? { id: { in: a.groupIds } } : {}] },
    include: { subject: true, teachers: { where: { endedAt: null }, include: { teacher: { select: { id: true, name: true } } } }, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } }, orderBy: [{ subject: { name: "asc" } }, { kind: "asc" }, { number: "asc" }],
  });
  const slots = await slotsFor(rows.map((r) => r.id));
  res.json({ items: rows.map((g) => ({ id: g.id, name: groupName(g), number: g.number, kind: g.kind, label: g.label, status: g.status, subjectId: g.subjectId, subject: g.subject.name, code: g.subject.code, credits: g.subject.credits, isElective: g.subject.isElective, teachers: g.teachers.map((t) => t.teacher), capacityMax: g.capacityMax, students: a.studentId && !a.isAdmin ? undefined : g._count.enrolments, slots: slots.get(g.id) })) });
});

groups.post("/", manage, async (req, res) => {
  const b = body(fields.extend({ subjectId: id, kind: z.enum(["LECTURE", "LAB", "TUTORIAL"]).default("LECTURE"), number: z.number().int().min(1).max(999).nullish(), teacherIds: z.array(id).default([]) }), req);
  checkRules(b);
  const term = await db.term.findFirst({ where: { isCurrent: true } });
  if (!term) throw conflict("Set the current term first, under Settings.", "NO_TERM");
  const subject = await db.subject.findUnique({ where: { id: b.subjectId } });
  if (!subject?.active) throw conflict("That subject isn't active.");
  const { teacherIds, number, subjectId, kind, eligibility: rules, ...data } = b;
  const top = await db.subjectGroup.aggregate({ where: { subjectId, termId: term.id, kind }, _max: { number: true } });
  const g = await db.subjectGroup.create({
    data: { ...data, subjectId, kind, termId: term.id, number: number ?? (top._max.number ?? 0) + 1, eligibility: rules ?? undefined, teachers: { create: teacherIds.map((teacherId) => ({ teacherId })) } }, include: { subject: true },
  });
  await audit(req, "group.create", "SubjectGroup", g.id, `Created ${groupName(g)}`);
  res.status(201).json({ id: g.id, name: groupName(g) });
});

groups.get("/:id", async (req, res) => {
  const a = req.actor, g = await openGroup(a, param(req));
  const slots = (await slotsFor([g.id])).get(g.id)!;
  const base = { id: g.id, name: groupName(g), number: g.number, kind: g.kind, label: g.label, status: g.status, cancelledReason: g.cancelledReason, subject: { id: g.subject.id, name: g.subject.name, code: g.subject.code, credits: g.subject.credits, isElective: g.subject.isElective }, term: g.term.name, teachers: g.teachers.map((t) => ({ id: t.teacher.id, name: t.teacher.name })), slots };
  if (!a.isAdmin && !a.groupIds.includes(g.id) && !a.sectionIds.length) return void res.json(base); // a student sees the class, not the class list
  const [enrolled, links, manual] = await Promise.all([
    db.enrolment.findMany({ where: { groupId: g.id, student: rosterScope(a, g.id) }, include: { student: { select: { id: true, fullName: true, prn: true, collegeEmail: true, status: true, homeSection: { select: { id: true, number: true } } } }, history: { orderBy: { at: "desc" }, take: 1 } }, orderBy: [{ status: "asc" }, { student: { fullName: "asc" } }] }),
    db.timetableLink.findMany({ where: { groupId: g.id } }),
    db.timetableEntry.findMany({ where: { groupId: g.id }, include: { room: true } }),
  ]);
  res.json({ ...base, capacityMax: g.capacityMax, capacityMin: g.capacityMin, enrolOpensAt: g.enrolOpensAt, enrolClosesAt: g.enrolClosesAt, requiresApproval: g.requiresApproval, waitlistEnabled: g.waitlistEnabled, eligibility: g.eligibility, links: links.map((l) => l.offeringKey), manualSlots: manual.map((m) => ({ id: m.id, day: m.day, startTime: m.startTime, endTime: m.endTime, room: m.room?.name })),
    enrolments: enrolled.map((e) => ({ id: e.id, status: e.status, startedAt: e.startedAt, endedAt: e.endedAt, overrideReason: e.overrideReason, lastReason: e.history[0]?.reason, student: e.student })) });
});
groups.patch("/:id", manage, async (req, res) => {
  const { eligibility: rules, ...b } = body(fields, req);
  checkRules(b);
  const g = await db.subjectGroup.update({ where: { id: param(req) }, data: { ...b, ...(rules !== undefined ? { eligibility: rules ?? {} } : {}) }, include: { subject: true } });
  await audit(req, "group.update", "SubjectGroup", g.id, `Updated ${groupName(g)}`, { ...b, eligibility: rules });
  res.json({ ok: true });
});

/** Sets who teaches a group. Every screen reads this one place, so a change shows everywhere at once. */
groups.put("/:id/teachers", manage, async (req, res) => {
  const b = body(z.object({ teacherIds: z.array(id).max(10), override: z.boolean().default(false), reason: z.string().trim().max(500).nullish() }), req);
  const gid = param(req);
  const g = await db.subjectGroup.findUnique({ where: { id: gid }, include: { subject: true, teachers: { where: { endedAt: null } } } });
  if (!g) throw missing("That group");
  const added = b.teacherIds.filter((t) => !g.teachers.some((x) => x.teacherId === t));
  const people = await db.teacher.findMany({ where: { id: { in: b.teacherIds }, active: true }, include: { groups: { where: { endedAt: null, group: { status: "ACTIVE" } }, include: { group: { include: { subject: true } } } } } });
  if (people.length !== b.teacherIds.length) throw missing("One of those teachers");
  const mine = (await slotsFor([gid])).get(gid)!, clashes: string[] = [];
  for (const t of people.filter((p) => added.includes(p.id))) {
    const theirs = await slotsFor(t.groups.map((x) => x.groupId));
    for (const x of t.groups) for (const c of slotClashes(mine, theirs.get(x.groupId)!)) clashes.push(`${t.name} already teaches ${groupName(x.group)} on ${c.day} ${c.b}.`);
  }
  if (clashes.length && !b.override) throw conflict(clashes.join(" "), "TEACHER_CLASH", clashes);
  if (clashes.length && (b.reason?.length ?? 0) < 5) throw bad("Give a reason for the override.", "REASON_REQUIRED");
  await db.$transaction(async (tx) => {
    await tx.groupTeacher.updateMany({ where: { groupId: gid, endedAt: null, teacherId: { notIn: b.teacherIds } }, data: { endedAt: new Date() } });
    await tx.groupTeacher.createMany({ data: added.map((teacherId) => ({ groupId: gid, teacherId })) });
    await audit(req, "group.teachers", "SubjectGroup", gid, `${groupName(g)} is now taught by ${people.map((p) => p.name).join(", ") || "nobody"}`, { reason: b.reason, clashes }, tx);
    await notify(people.filter((p) => added.includes(p.id)).map((p) => p.userId), { type: "TEACHING", title: `You now teach ${groupName(g)}`, link: `/teacher/groups/${gid}` }, tx);
  });
  res.json({ ok: true });
});

groups.post("/:id/cancel", manage, async (req, res) => void res.json(await cancelGroup(req, param(req), body(z.object({ reason }), req).reason)));

/** Adds a weekly slot by hand, for a class the timetable site doesn't list. */
groups.post("/:id/slots", manage, async (req, res) => {
  const b = body(z.object({ day: z.number().int().min(0).max(6), startTime: timeStr, endTime: timeStr, room: z.string().trim().max(60).nullish(), override: z.boolean().default(false), reason: z.string().trim().max(500).nullish() }), req);
  if (mins(b.endTime) <= mins(b.startTime)) throw bad("The end time must be after the start time.");
  const g = await db.subjectGroup.findUnique({ where: { id: param(req) }, include: { subject: true, teachers: { where: { endedAt: null }, include: { teacher: { include: { groups: { where: { endedAt: null } } } } } }, enrolments: { where: { status: "ACTIVE" }, select: { studentId: true } } } });
  if (!g) throw missing("That group");
  const problems: string[] = [];
  if (b.room) {
    const busy = await db.timetableEntry.findMany({ where: { room: { name: b.room }, day: b.day, OR: [{ version: { status: "ACTIVE" } }, { groupId: { not: null } }] } });
    for (const x of busy.filter((x) => overlaps(x, b))) problems.push(`${b.room} is used by ${x.courseName} on ${DAYS[b.day]} ${x.startTime}–${x.endTime}.`);
  }
  for (const t of g.teachers) for (const s of [...(await slotsFor(t.teacher.groups.map((x) => x.groupId))).values()].flat()) if (s.day === b.day && overlaps(s, b)) problems.push(`${t.teacher.name} teaches another class at that time.`);
  const others = await db.enrolment.findMany({ where: { status: "ACTIVE", studentId: { in: g.enrolments.map((e) => e.studentId) }, groupId: { not: g.id } }, select: { studentId: true, groupId: true } });
  const slots = await slotsFor([...new Set(others.map((o) => o.groupId))]);
  const hit = new Set(others.filter((o) => slots.get(o.groupId)!.some((s) => s.day === b.day && overlaps(s, b))).map((o) => o.studentId));
  if (hit.size) problems.push(`${hit.size} enrolled student${hit.size === 1 ? " has" : "s have"} another class at that time.`);
  if (problems.length && !b.override) throw conflict(problems.join(" "), "SLOT_CLASH", problems);
  if (problems.length && (b.reason?.length ?? 0) < 5) throw bad("Give a reason for the override.", "REASON_REQUIRED");
  await db.timetableEntry.create({ data: { group: { connect: { id: g.id } }, day: b.day, startTime: b.startTime, endTime: b.endTime, courseName: g.subject.name, isLab: g.kind === "LAB", ...(b.room ? { room: { connectOrCreate: { where: { name: b.room }, create: { name: b.room } } } } : {}) } satisfies Prisma.TimetableEntryCreateInput });
  await audit(req, "group.slot", "SubjectGroup", g.id, `Added ${DAYS[b.day]} ${b.startTime}–${b.endTime} to ${groupName(g)}`, { ...b, problems });
  res.status(201).json({ ok: true });
});
groups.delete("/:id/slots/:slotId", manage, async (req, res) => {
  const n = await db.timetableEntry.deleteMany({ where: { id: param(req, "slotId"), groupId: param(req) } });
  if (!n.count) throw missing("That slot");
  await audit(req, "group.slot.delete", "SubjectGroup", param(req), "Removed a weekly slot");
  res.json({ ok: true });
});
