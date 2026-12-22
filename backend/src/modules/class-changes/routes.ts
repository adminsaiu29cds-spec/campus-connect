import { Router } from "express";
import { z } from "zod";
import { db, type Tx } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { groupName, teachGroup } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { bad, body, conflict, dateStr, denied, id, missing, param, reason, timeStr } from "../../utils/http.js";
import { day, dayStr, localDate, mins, overlaps } from "../../utils/time.js";
import { notify } from "../notifications/service.js";
import { classesBetween, teacherClasses } from "../timetable/service.js";

export const classChanges = Router();
const form = z.object({
  type: z.enum(["EXCHANGE", "SUBSTITUTION", "RESCHEDULE", "ROOM_CHANGE"]), groupId: id, date: dateStr, startTime: timeStr, reason,
  replacementTeacherId: id.nullish(), withGroupId: id.nullish(), withDate: dateStr.nullish(), withStart: timeStr.nullish(), newDate: dateStr.nullish(), newStart: timeStr.nullish(), newEnd: timeStr.nullish(), newRoom: z.string().trim().max(60).nullish(),
});
type Form = z.infer<typeof form>;
const include = { requester: true, replacementTeacher: true, group: { include: { subject: true } }, withGroup: { include: { subject: true } } } as const;

/** Looks for anyone or any room already busy at the new time. */
async function conflictsAt(groupId: string, date: string, slot: { startTime: string; endTime: string }, room: string | null, teacherIds: string[], ignore: string[], moves = true) {
  const out: string[] = [], skip = (c: { groupId: string; date: string; startTime: string }) => ignore.includes(`${c.groupId} ${c.date} ${c.startTime}`);
  for (const t of teacherIds) { const n = (await db.teacher.findUnique({ where: { id: t } }))?.name; for (const c of await teacherClasses(t, date, 1)) if (!skip(c) && overlaps(c, slot)) out.push(`${n} teaches ${c.subject}, Group ${c.groupNumber} at ${c.startTime}.`); }
  const everyone = await classesBetween((await db.subjectGroup.findMany({ where: { status: "ACTIVE" }, select: { id: true } })).map((g) => g.id), date, 1);
  if (room) for (const c of everyone) if (!skip(c) && c.room === room && overlaps(c, slot)) out.push(`${room} is used by ${c.subject}, Group ${c.groupNumber} at ${c.startTime}.`);
  // A new teacher or room keeps the time, so the students' day is the same as before.
  if (!moves) return out;
  const students = (await db.enrolment.findMany({ where: { groupId, status: "ACTIVE" }, select: { studentId: true } })).map((e) => e.studentId);
  const busy = everyone.filter((c) => !skip(c) && c.groupId !== groupId && overlaps(c, slot)).map((c) => c.groupId);
  const n = busy.length ? (await db.enrolment.findMany({ where: { groupId: { in: busy }, status: "ACTIVE", studentId: { in: students } }, distinct: ["studentId"] })).length : 0;
  if (n) out.push(`${n} student${n === 1 ? " has" : "s have"} another class at that time.`);
  return out;
}
async function plan(b: Form) {
  const own = (await classesBetween([b.groupId], b.date, 1)).find((c) => c.startTime === b.startTime);
  if (!own) throw bad("That class isn't on the timetable for that day.", "NO_CLASS");
  if (own.change) throw conflict("That class already has an approved change.");
  if (b.date < localDate()) throw bad("Choose a class that hasn't happened yet.");
  const teachersOf = async (g: string) => (await db.groupTeacher.findMany({ where: { groupId: g, endedAt: null } })).map((t) => t.teacherId);
  const here = `${b.groupId} ${b.date} ${b.startTime}`;
  if (b.type === "SUBSTITUTION") {
    if (!b.replacementTeacherId) throw bad("Choose the replacement teacher.");
    return { own, other: null, conflicts: await conflictsAt(b.groupId, b.date, own, null, [b.replacementTeacherId], [here], false) };
  }
  if (b.type === "ROOM_CHANGE") {
    if (!b.newRoom) throw bad("Enter the new room.");
    return { own, other: null, conflicts: await conflictsAt(b.groupId, b.date, own, b.newRoom, [], [here], false) };
  }
  if (b.type === "RESCHEDULE") {
    if (!b.newDate || !b.newStart || !b.newEnd) throw bad("Enter the new date and time.");
    if (mins(b.newEnd) <= mins(b.newStart) || b.newDate < localDate()) throw bad("The new time isn't valid.");
    return { own, other: null, conflicts: await conflictsAt(b.groupId, b.newDate, { startTime: b.newStart, endTime: b.newEnd }, b.newRoom || own.room, await teachersOf(b.groupId), [here]) };
  }
  if (!b.withGroupId || !b.withDate || !b.withStart) throw bad("Choose the class to exchange with.");
  const other = (await classesBetween([b.withGroupId], b.withDate, 1)).find((c) => c.startTime === b.withStart);
  if (!other || b.withDate < localDate()) throw bad("The class to exchange with isn't on the timetable for that day.", "NO_CLASS");
  const both = [here, `${b.withGroupId} ${b.withDate} ${b.withStart}`];
  return { own, other, conflicts: [...(await conflictsAt(b.groupId, other.date, other, other.room, await teachersOf(b.groupId), both)), ...(await conflictsAt(b.withGroupId, own.date, own, own.room, await teachersOf(b.withGroupId), both))] };
}

classChanges.post("/check", allow("changes.request"), async (req, res) => { const b = body(form.extend({ reason: z.string().default("") }), req); await teachGroup(req.actor, b.groupId); res.json({ conflicts: (await plan(b)).conflicts }); });
classChanges.post("/", allow("changes.request"), async (req, res) => {
  const b = body(form, req);
  if (!req.actor.teacherId) throw denied("Only a teacher can ask for a class change.");
  const g = await teachGroup(req.actor, b.groupId), p = await plan(b);
  if (await db.classChangeRequest.count({ where: { groupId: b.groupId, date: day(b.date), startTime: b.startTime, status: "PENDING" } })) throw conflict("A request for this class is already waiting.", "DUPLICATE");
  const d = (s?: string | null) => (s ? day(s) : null);
  const r = await db.classChangeRequest.create({ data: { ...b, requesterId: req.actor.teacherId, date: day(b.date), endTime: p.own.endTime, withDate: d(b.withDate), withEnd: p.other?.endTime ?? null, newDate: d(b.newDate), conflicts: p.conflicts } });
  await audit(req, "change.request", "ClassChangeRequest", r.id, `Asked for a class change: ${groupName(g)} on ${b.date}`, { ...b, conflicts: p.conflicts });
  await notify((await db.userRole.findMany({ where: { role: "ADMIN" } })).map((u) => u.userId), { type: "REQUEST", title: `${req.actor.name} asked for a class change`, body: `${groupName(g)}, ${b.date} ${b.startTime}`, link: "/admin/requests" });
  res.status(201).json({ id: r.id, conflicts: p.conflicts });
});
classChanges.get("/", async (req, res) => {
  const a = req.actor, all = a.permissions.has("changes.decide");
  if (!all && !a.teacherId) throw denied();
  const rows = await db.classChangeRequest.findMany({ where: all ? {} : { OR: [{ requesterId: a.teacherId! }, { replacementTeacherId: a.teacherId! }, { withGroupId: { in: a.groupIds } }] }, include, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 200 });
  res.json({ items: rows.map((r) => ({ id: r.id, type: r.type, status: r.status, group: groupName(r.group), date: dayStr(r.date), startTime: r.startTime, endTime: r.endTime, requester: r.requester.name, mine: r.requesterId === a.teacherId, replacement: r.replacementTeacher?.name, withGroup: r.withGroup ? groupName(r.withGroup) : null, withDate: r.withDate && dayStr(r.withDate), withStart: r.withStart, newDate: r.newDate && dayStr(r.newDate), newStart: r.newStart, newEnd: r.newEnd, newRoom: r.newRoom, reason: r.reason, conflicts: r.conflicts, decidedBy: r.decidedBy, decisionNote: r.decisionNote, createdAt: r.createdAt })) });
});
classChanges.post("/:id/decide", allow("changes.decide"), async (req, res) => {
  const b = body(z.object({ approve: z.boolean(), note: z.string().trim().max(500).nullish(), override: z.boolean().default(false) }), req);
  const r = await db.classChangeRequest.findFirst({ where: { id: param(req), status: "PENDING" }, include });
  if (!r) throw conflict("This request has already been decided or has expired.");
  let p: Awaited<ReturnType<typeof plan>> | null = null;
  if (b.approve) {
    // Things may have moved since the request was made, so everything is checked again.
    p = await plan({ ...r, type: r.type as Form["type"], date: dayStr(r.date), withDate: r.withDate && dayStr(r.withDate), newDate: r.newDate && dayStr(r.newDate) });
    if (p.conflicts.length && !b.override) throw conflict(p.conflicts.join(" "), "CHANGE_CLASH", p.conflicts);
    if (p.conflicts.length && (b.note?.length ?? 0) < 5) throw bad("Give a reason for approving despite the clash.", "REASON_REQUIRED");
  }
  await db.$transaction(async (tx: Tx) => {
    const n = await tx.classChangeRequest.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: b.approve ? "APPROVED" : "REJECTED", decidedBy: req.actor.name, decidedAt: new Date(), decisionNote: b.note, ...(p ? { conflicts: p.conflicts } : {}) } });
    if (!n.count) throw conflict("This request has already been decided.");
    if (p) {
      const { own, other } = p, base = { requestId: r.id, groupId: r.groupId, date: r.date, startTime: r.startTime };
      if (other) {
        await tx.scheduleOverride.create({ data: { ...base, newDate: day(other.date), newStart: other.startTime, newEnd: other.endTime, newRoom: other.room } });
        await tx.scheduleOverride.create({ data: { requestId: r.id, groupId: r.withGroupId!, date: day(other.date), startTime: other.startTime, newDate: r.date, newStart: own.startTime, newEnd: own.endTime, newRoom: own.room } });
      } else await tx.scheduleOverride.create({ data: { ...base, newDate: r.newDate ?? r.date, newStart: r.newStart ?? own.startTime, newEnd: r.newEnd ?? own.endTime, newRoom: r.newRoom ?? own.room, substituteTeacherId: r.type === "SUBSTITUTION" ? r.replacementTeacherId : null } });
      const users = await tx.enrolment.findMany({ where: { groupId: { in: [r.groupId, r.withGroupId ?? ""] }, status: "ACTIVE" }, include: { student: { select: { userId: true } } } });
      const staff = await tx.groupTeacher.findMany({ where: { groupId: { in: [r.groupId, r.withGroupId ?? ""] }, endedAt: null }, include: { teacher: true } });
      const now = other ? `${other.date} ${other.startTime}` : `${dayStr(r.newDate ?? r.date)} ${r.newStart ?? own.startTime}${r.newRoom ? `, ${r.newRoom}` : ""}${r.replacementTeacher ? `, with ${r.replacementTeacher.name}` : ""}`;
      await notify([...users.map((u) => u.student.userId), ...staff.map((s) => s.teacher.userId), r.replacementTeacher?.userId], { type: "TIMETABLE", title: `Class change: ${groupName(r.group)}`, body: `${dayStr(r.date)} ${r.startTime} is now ${now}.`, dedupeKey: `change:${r.id}`, email: true }, tx);
    } else await notify([r.requester.userId], { type: "REQUEST", title: "Your class change wasn't approved", body: b.note ?? undefined, link: "/teacher/changes" }, tx);
    await audit(req, "change.decide", "ClassChangeRequest", r.id, `${b.approve ? "Approved" : "Rejected"} a class change for ${groupName(r.group)}`, { note: b.note, conflicts: p?.conflicts }, tx);
  });
  res.json({ ok: true });
});
classChanges.post("/:id/cancel", async (req, res) => {
  const n = await db.classChangeRequest.updateMany({ where: { id: param(req), requesterId: req.actor.teacherId ?? "none", status: "PENDING" }, data: { status: "CANCELLED" } });
  if (!n.count) throw missing("A waiting request");
  await audit(req, "change.cancel", "ClassChangeRequest", param(req), "Cancelled their class change request");
  res.json({ ok: true });
});
