import { BlockList, isIP } from "node:net";
import { Router } from "express";
import { z } from "zod";
import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { limit, tooMany } from "../../middleware/security.js";
import { groupName, groupScope, openGroup, recordScope, rosterScope, teachGroup, type Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { sha256, token } from "../../utils/crypto.js";
import { bad, body, conflict, denied, HttpError, id, missing, param, query, reason, timeStr, dateStr } from "../../utils/http.js";
import { addDays, day, dayStr, localDate, localTime, mins } from "../../utils/time.js";
import { notify } from "../notifications/service.js";
import { classesBetween } from "../timetable/service.js";
import { browserId, signatureOk } from "./devices.js";
import { flag } from "./flags.js";
import { classApart, placeOf, settlePlaces } from "./place.js";
import { closeSession, percentage, perSession, noCounts, setStatus, studentSubjects, syncRoster } from "./service.js";

export const attendance = Router();
/** How long a code still works after the next one appears, so a slow mobile connection can finish. */
const GRACE = 8000;

/**
 * Notes whether a check-in came through one of the college's own networks. Purely information: students use
 * several campus Wi-Fi networks and mobile data, so the network never decides, delays or flags a check-in.
 */
function campusNetwork(address: string | undefined, ranges: string[]) {
  if (!ranges.length || !address) return null;
  const ip = address.replace(/^::ffff:/, ""), kind = (x: string) => (isIP(x) === 6 ? "ipv6" as const : "ipv4" as const), list = new BlockList();
  for (const r of ranges) { const [net, bits] = r.split("/"); list.addSubnet(net!, Number(bits), kind(net!)); }
  return isIP(ip) ? list.check(ip, kind(ip)) : null;
}
/** The group's teacher, an approved substitute for that class, or Admin. */
async function mayRun(a: Actor, groupId: string, date: string, startTime: string) {
  if (a.isAdmin || a.groupIds.includes(groupId)) return;
  if (a.teacherId && (await db.scheduleOverride.count({ where: { groupId, newDate: day(date), newStart: startTime, substituteTeacherId: a.teacherId } }))) return;
  throw denied("You are not assigned to this class.");
}
async function runSession(a: Actor, sessionId: string) {
  const s = await db.attendanceSession.findUnique({ where: { id: sessionId }, include: { group: { include: { subject: true } } } });
  if (!s) throw missing("That session");
  await mayRun(a, s.groupId, dayStr(s.date), s.startTime);
  return s;
}

const inRoom = { group: { include: { subject: true } } } as const;
/** Every group taught in the same room with one code. Usually just this one. */
const roomOf = async (s: { id: string; jointId: string | null }) => db.attendanceSession.findMany({ where: s.jointId ? { jointId: s.jointId } : { id: s.id }, include: inRoom, orderBy: { group: { number: "asc" } } });
/** The student's own class behind a code, adding them if they joined the group after it started. */
async function theirs(s: { id: string; jointId: string | null }, studentId: string) {
  const find = () => db.attendanceSession.findFirst({ where: { ...(s.jointId ? { jointId: s.jointId } : { id: s.id }), records: { some: { studentId } } }, include: inRoom }), first = await find();
  if (first) return first;
  for (const x of await roomOf(s)) await syncRoster(x.id);
  return find();
}

attendance.post("/sessions", allow("attendance.run"), async (req, res) => {
  const b = body(z.object({ groupId: id, date: dateStr.default(localDate()), startTime: timeStr, endTime: timeStr, room: z.string().trim().max(60).nullish(), mode: z.enum(["QR", "MANUAL"]).default("QR"), reason: z.string().trim().max(500).nullish(), alsoGroupIds: z.array(id).max(3).default([]) }), req);
  const also = [...new Set(b.alsoGroupIds)].filter((x) => x !== b.groupId);
  for (const g of [b.groupId, ...also]) await mayRun(req.actor, g, b.date, b.startTime);
  const g = await db.subjectGroup.findUnique({ where: { id: b.groupId }, include: { subject: true } });
  if (!g) throw missing("That group");
  if (g.status !== "ACTIVE") throw conflict("This group is cancelled, so attendance can't be started.", "GROUP_CLOSED");
  if (mins(b.endTime) <= mins(b.startTime)) throw bad("The end time must be after the start time.");
  if (b.mode === "QR" && b.date !== localDate()) throw bad("QR attendance can only be taken for a class today. Use manual attendance for another day.");
  if (b.date > localDate()) throw bad("Attendance can't be taken for a future class.");
  const together = await db.subjectGroup.findMany({ where: { id: { in: also }, status: "ACTIVE" }, include: { subject: true } });
  if (together.length !== also.length) throw conflict("One of the other groups is cancelled, so attendance can't be started for it.", "GROUP_CLOSED");
  const planned = (await classesBetween([g.id], b.date, 1)).find((c) => c.startTime === b.startTime);
  if ((!planned || b.mode === "MANUAL") && (b.reason?.length ?? 0) < 5) throw bad(planned ? "Give a reason for taking attendance manually." : "This class isn't on the timetable. Give a reason, such as an extra class.", "REASON_REQUIRED");
  const open = await db.attendanceSession.findFirst({ where: { groupId: g.id, date: day(b.date), startTime: b.startTime } });
  if (open?.status === "OPEN" || open?.status === "REVIEW") return void res.json({ id: open.id, resumed: true }); // a lost connection or a double click resumes the same session
  if (open?.status === "CLOSED") throw conflict("Attendance for this class is already closed. Use a correction instead.", "ALREADY_CLOSED");
  const running = await db.attendanceSession.findFirst({ where: { groupId: { in: [g.id, ...also] }, status: "OPEN" }, include: { group: { include: { subject: true } } } });
  if (running) throw conflict(`Attendance for ${groupName(running.group)} at ${running.startTime} is still open. Continue it, or close it first.`, "SESSION_OPEN", { id: running.id, group: groupName(running.group), startTime: running.startTime });
  if (also.length && (await db.attendanceSession.count({ where: { groupId: { in: also }, date: day(b.date), startTime: b.startTime, status: { not: "CANCELLED" } } }))) throw conflict("One of the other groups already has attendance for this time.", "ALREADY_CLOSED");
  const p = await policies();
  // The roster is this group's active enrolments. Home sections play no part.
  // For a past day, someone who joined later is left out. If everyone joined later, the list was simply loaded late.
  const rosterOf = async (groupId: string) => { const all = await db.enrolment.findMany({ where: { groupId, status: "ACTIVE" }, select: { studentId: true, startedAt: true } }), then = b.date < localDate() ? all.filter((e) => localDate(e.startedAt) <= b.date) : all; return (then.length ? then : all).map(({ studentId }) => ({ studentId })); };
  const roster = await rosterOf(g.id), others = await Promise.all(together.map(async (x) => ({ group: x, roster: await rosterOf(x.id) })));
  if (!roster.length || others.some((x) => !x.roster.length)) throw conflict(others.some((x) => !x.roster.length) && roster.length ? "One of the other groups has nobody enrolled yet." : "Nobody is enrolled in this group yet.", "EMPTY_GROUP");
  const now = new Date(), late = p["attendance.lateAfterMinutes"];
  const s = await db.$transaction(async (tx) => {
    if (open) { await tx.attendanceRecord.deleteMany({ where: { sessionId: open.id, status: "NOT_MARKED" } }); await tx.attendanceSession.delete({ where: { id: open.id } }); }
    const jointId = others.length ? token(12) : null, make = (groupId: string, list: { studentId: string }[]) => tx.attendanceSession.create({
      data: {
        groupId, jointId, teacherId: req.actor.groupIds.includes(g.id) || !req.actor.isAdmin ? req.actor.teacherId : null, startedBy: req.actor.id, date: day(b.date), startTime: b.startTime, endTime: b.endTime,
        roomName: b.room || planned?.room || null, mode: b.mode, lateAfter: late ? new Date(now.getTime() + late * 60_000) : null,
        autoCloseAt: new Date(now.getTime() + (b.mode === "QR" ? p["attendance.windowMinutes"] : 180) * 60_000),
        rules: { ...p, scheduled: !!planned }, records: { createMany: { data: list } },
      },
    });
    if (others.length) await tx.attendanceSession.deleteMany({ where: { groupId: { in: also }, date: day(b.date), startTime: b.startTime, status: "CANCELLED", records: { every: { status: "NOT_MARKED" } } } });
    const made = await make(g.id, roster);
    for (const x of others) await make(x.group.id, x.roster);
    await audit(req, "attendance.start", "AttendanceSession", made.id, `Started ${b.mode === "QR" ? "QR" : "manual"} attendance for ${[g, ...together].map(groupName).join(" and ")}`, { date: b.date, startTime: b.startTime, scheduled: !!planned, reason: b.reason, students: roster.length }, tx);
    return made;
  });
  if (b.mode === "QR" && b.date === localDate()) {
    const open = await db.attendanceSession.findMany({ where: s.jointId ? { jointId: s.jointId } : { id: s.id }, select: { group: { select: { subject: { select: { name: true } } } }, records: { select: { student: { select: { userId: true } } } } } });
    for (const o of open) await notify(o.records.map((r) => r.student.userId), { type: "ATTENDANCE", title: `Attendance is open: ${o.group.subject.name}`, body: "Scan the code in class to check in.", link: "/student/check-in", dedupeKey: `open:${s.id}` });
  }
  res.status(201).json({ id: s.id, resumed: false });
});

const listQuery = z.object({ groupId: id.optional(), from: dateStr.optional(), to: dateStr.optional(), status: z.enum(["OPEN", "REVIEW", "CLOSED", "CANCELLED"]).optional() });
attendance.get("/sessions", allow("attendance.view"), async (req, res) => {
  const q = query(listQuery, req);
  const rows = await db.attendanceSession.findMany({
    where: { group: groupScope(req.actor), groupId: q.groupId, status: q.status, date: { gte: day(q.from ?? addDays(localDate(), -60)), lte: day(q.to ?? localDate()) } },
    include: { group: { include: { subject: true } }, teacher: { select: { name: true } }, _count: { select: { flags: { where: { status: "OPEN" } } } } }, orderBy: [{ date: "desc" }, { startTime: "desc" }], take: 200,
  });
  const counts = await perSession({ AND: [recordScope(req.actor, "session"), { sessionId: { in: rows.map((r) => r.id) } }] });
  const pct = await percentage();
  res.json({ items: rows.map((r) => { const c = counts.get(r.id) ?? noCounts(); return { id: r.id, groupId: r.groupId, group: groupName(r.group), date: dayStr(r.date), startTime: r.startTime, endTime: r.endTime, room: r.roomName, teacher: r.teacher?.name, mode: r.mode, status: r.status, openFlags: r._count.flags, counts: c, ...pct(c) }; }) });
});

attendance.get("/sessions/:id", allow("attendance.view"), async (req, res) => {
  await syncRoster(param(req));
  const s = await db.attendanceSession.findFirst({ where: { id: param(req), OR: [{ group: groupScope(req.actor) }, ...(req.actor.teacherId ? [{ teacherId: req.actor.teacherId }] : [])] }, include: { group: { include: { subject: true } }, teacher: { select: { name: true } } } });
  if (!s) throw missing("That session");
  const mine = s.teacherId && s.teacherId === req.actor.teacherId, room = await roomOf(s), live = s.status === "OPEN" || s.status === "REVIEW", apartNow = live ? await classApart(room.map((x) => x.id)) : null;
  if (live) for (const x of room) if (x.id !== s.id) await syncRoster(x.id);
  const records = await db.attendanceRecord.findMany({ where: { sessionId: { in: room.map((x) => x.id) }, student: mine ? {} : rosterScope(req.actor, s.groupId) }, include: { student: { select: { id: true, fullName: true, prn: true, photoFileId: true, homeSection: { select: { number: true } }, flags: { where: { sessionId: { in: room.map((x) => x.id) }, status: "OPEN" }, select: { type: true } } } } }, orderBy: { student: { fullName: "asc" } } });
  res.json({
    id: s.id, groupId: s.groupId, group: room.map((x) => groupName(x.group)).join(" and "), date: dayStr(s.date), startTime: s.startTime, endTime: s.endTime, room: s.roomName, mode: s.mode, status: s.status, teacher: s.teacher?.name, openedAt: s.openedAt, autoCloseAt: s.autoCloseAt, closedAt: s.closedAt,
    canRun: req.actor.isAdmin || !!mine || req.actor.groupIds.includes(s.groupId),
    records: records.map((r) => ({ id: r.id, photoFileId: r.student.photoFileId, place: r.place, distance: r.distance, classDistance: apartNow ? apartNow.get(r.id) ?? null : r.classDistance, inGroup: room.length > 1 ? groupName(room.find((x) => x.id === r.sessionId)!.group) : null, status: r.status, method: r.method, markedAt: r.markedAt, onCampus: r.onCampus, studentId: r.student.id, name: r.student.fullName, prn: r.student.prn, section: r.student.homeSection?.number ?? null, flags: r.student.flags.map((f) => f.type) })),
  });
});

/** Issues the next QR code. The code is random, stored only as a hash, and the one before it stops working seconds later. */
attendance.post("/sessions/:id/qr", allow("attendance.run"), async (req, res) => {
  const s = await runSession(req.actor, param(req));
  if (s.status !== "OPEN" || s.autoCloseAt < new Date()) throw conflict("This session is closed.", "SESSION_CLOSED");
  if (s.mode !== "QR") throw bad("This session is manual.");
  const every = (await policies())["attendance.qrRotateSeconds"], raw = token(32), now = Date.now();
  await db.$transaction([
    db.attendanceQrToken.updateMany({ where: { sessionId: s.id, expiresAt: { gt: new Date(now + GRACE) } }, data: { expiresAt: new Date(now + GRACE) } }),
    db.attendanceQrToken.create({ data: { sessionId: s.id, tokenHash: sha256(raw), expiresAt: new Date(now + every * 1000 + GRACE) } }),
  ]);
  res.json({ token: raw, rotateIn: every, autoCloseAt: s.autoCloseAt });
});
attendance.post("/sessions/:id/extend", allow("attendance.run"), async (req, res) => {
  const s = await runSession(req.actor, param(req));
  const autoCloseAt = new Date(Math.max(Date.now(), s.autoCloseAt.getTime()) + 5 * 60_000), ids = (await roomOf(s)).map((x) => x.id);
  if (s.status === "REVIEW" && dayStr(s.date) !== localDate()) throw conflict("This class was on another day. Mark the students by hand, then close it.", "SESSION_CLOSED");
  if (s.status === "REVIEW" && (await db.attendanceSession.count({ where: { groupId: s.groupId, status: "OPEN" } }))) throw conflict("Another class for this group is open. Close that one first.", "SESSION_OPEN");
  const n = await db.attendanceSession.updateMany({ where: { id: { in: ids }, status: { in: ["OPEN", "REVIEW"] } }, data: { autoCloseAt, status: "OPEN" } });
  if (!n.count) throw conflict("This session is closed.", "SESSION_CLOSED");
  await audit(req, "attendance.extend", "AttendanceSession", s.id, s.status === "REVIEW" ? "Reopened attendance for 5 minutes" : "Extended the attendance window by 5 minutes");
  res.json({ autoCloseAt });
});
attendance.post("/sessions/:id/close", allow("attendance.run"), async (req, res) => {
  const { confirmEmpty } = body(z.object({ confirmEmpty: z.boolean().default(false) }), req);
  const s = await runSession(req.actor, param(req)), room = await roomOf(s), ids = room.map((x) => x.id);
  if (["OPEN", "REVIEW"].includes(s.status) && !confirmEmpty && !(await db.attendanceRecord.count({ where: { sessionId: { in: ids }, status: { not: "NOT_MARKED" } } }))) throw conflict("Nobody has checked in. Closing now marks the whole group absent.", "NOBODY_PRESENT");
  await settlePlaces(ids); // all phones in the room are compared together, before any of its groups closes
  const r = await closeSession(s.id, req.actor);
  for (const x of ids) if (x !== s.id) await closeSession(x, req.actor);
  if (!r.already) await audit(req, "attendance.close", "AttendanceSession", s.id, `Closed attendance for ${room.map((x) => groupName(x.group)).join(" and ")}`);
  res.json(r);
});
attendance.post("/sessions/:id/cancel", allow("attendance.run"), async (req, res) => {
  const b = body(z.object({ reason }), req);
  const s = await runSession(req.actor, param(req));
  const ids = (await roomOf(s)).map((x) => x.id), n = await db.attendanceSession.updateMany({ where: { id: { in: ids }, status: { in: ["OPEN", "REVIEW"] } }, data: { status: "CANCELLED", closedAt: new Date() } });
  if (!n.count) throw conflict("Only an open session can be cancelled.");
  await db.checkInPosition.deleteMany({ where: { sessionId: { in: ids } } });
  await audit(req, "attendance.cancel", "AttendanceSession", s.id, `Cancelled attendance for ${groupName(s.group)}`, b);
  res.json({ ok: true });
});

/**
 * Removes one class's attendance, for a class taken by mistake or for the wrong day. What it held is kept in the
 * audit log, and the class shows again under "classes without attendance", ready to be taken or marked as not held.
 */
attendance.post("/sessions/:id/delete", allow("attendance.run"), async (req, res) => {
  const b = body(z.object({ reason }), req), s = await runSession(req.actor, param(req));
  if (["OPEN", "REVIEW"].includes(s.status)) throw conflict("This class is still open. Cancel it instead.", "SESSION_OPEN");
  const records = await db.attendanceRecord.findMany({ where: { sessionId: s.id }, select: { status: true, student: { select: { prn: true, userId: true } } } });
  await db.$transaction(async (tx) => {
    await tx.attendanceRecord.deleteMany({ where: { sessionId: s.id } });
    await tx.attendanceSession.delete({ where: { id: s.id } });
    await audit(req, "attendance.delete", "AttendanceSession", s.id, `Deleted attendance for ${groupName(s.group)} on ${dayStr(s.date)} at ${s.startTime}`, { reason: b.reason, records: records.map((r) => [r.student.prn, r.status]) }, tx);
  });
  await notify(records.map((r) => r.student.userId), { type: "ATTENDANCE", title: `Attendance for ${s.group.subject.name} on ${dayStr(s.date)} was removed`, body: `By ${req.actor.name}: ${b.reason}`, link: "/student/attendance", dedupeKey: `deleted:${s.id}` });
  res.json({ ok: true, removed: records.length });
});

/** Manual marking and correction. Always needs an authorised person and a reason. */
attendance.post("/sessions/:id/mark", allow("attendance.manual"), async (req, res) => {
  const b = body(z.object({ reason, marks: z.array(z.object({ studentId: id, status: z.enum(["PRESENT", "LATE", "ABSENT", "EXCUSED"]) })).min(1).max(1000) }), req);
  const s = await runSession(req.actor, param(req));
  if (s.status === "CANCELLED") throw conflict("This session was cancelled.");
  const ids = (await roomOf(s)).map((x) => x.id); for (const x of ids) await syncRoster(x);
  const changed = await db.$transaction(async (tx) => {
    const recs = await tx.attendanceRecord.findMany({ where: { sessionId: { in: ids }, studentId: { in: b.marks.map((m) => m.studentId) } } });
    if (recs.length !== new Set(b.marks.map((m) => m.studentId)).size) throw bad("One of those students wasn't enrolled in this group for this class.", "NOT_ENROLLED");
    let n = 0;
    for (const m of b.marks) { const r = recs.find((x) => x.studentId === m.studentId)!; if (r.status !== m.status) { await setStatus(tx, r, m.status, "MANUAL", req.actor, b.reason); n++; } }
    await audit(req, "attendance.manual", "AttendanceSession", s.id, `Marked ${n} students by hand in ${groupName(s.group)}`, { reason: b.reason, marks: b.marks }, tx);
    return n;
  });
  res.json({ changed });
});
attendance.get("/records/:id/history", allow("attendance.view"), async (req, res) => {
  const r = await db.attendanceRecord.findFirst({ where: { AND: [{ id: param(req) }, recordScope(req.actor, "session")] }, include: { audits: { orderBy: { at: "asc" } } } });
  if (!r) throw missing("That record");
  res.json({ items: r.audits });
});

// ───────────── Student check-in ─────────────
const attempts = limit("scan", 30, 60);

async function failed(req: { actor: Actor }, err: HttpError): Promise<never> {
  if (tooMany(`scanfail:${req.actor.id}`, 5, 600)) await flag("REPEATED_FAILURES", { studentId: req.actor.studentId, details: { last: err.code } });
  throw err;
}

/** Step 1: the scan. Proves nothing by itself; it only earns a one-time challenge for this student and device. */
attendance.post("/scan", studentOnly, attempts, async (req, res) => {
  const b = body(z.object({ token: z.string().min(20).max(100), device: z.string().length(64).nullish() }), req);
  const studentId = req.actor.studentId!;
  const t = await db.attendanceQrToken.findUnique({ where: { tokenHash: sha256(b.token) }, include: { session: { include: { group: { include: { subject: true } } } } } });
  if (!t) return failed(req, bad("That isn't a Campus Connect attendance code.", "QR_INVALID"));
  // Groups taught together share the code, so the student's own class may be another one in the same room.
  const s = (await theirs(t.session, studentId)) ?? t.session, now = new Date(), ref = { sessionId: s.id, studentId };
  if (s.status !== "OPEN" || s.autoCloseAt < now) {
    await flag("OUTSIDE_SESSION", ref);
    return failed(req, conflict("This attendance session is closed.", "SESSION_CLOSED"));
  }
  const record = await db.attendanceRecord.findUnique({ where: { sessionId_studentId: { sessionId: s.id, studentId } } });
  if (!record) {
    await flag("WRONG_GROUP", ref);
    return failed(req, denied("You're not enrolled in this group, so you can't check in here.", "NOT_ENROLLED"));
  }
  if (record.status !== "NOT_MARKED") throw conflict("Your attendance for this class is already recorded.", "ALREADY_MARKED");
  if (t.expiresAt < now) {
    // A few seconds late is a slow scan. Much later suggests the code was passed on.
    if (now.getTime() - t.expiresAt.getTime() > 45_000) await flag("STALE_QR", { ...ref, details: { secondsLate: Math.round((now.getTime() - t.expiresAt.getTime()) / 1000) } });
    return failed(req, new HttpError(410, "That code has expired. Scan the one on the screen now.", "QR_EXPIRED"));
  }
  const device = b.device ? await db.device.findUnique({ where: { thumbprint: b.device } }) : null;
  if (device && device.userId !== req.actor.id) {
    await flag("SHARED_DEVICE", { ...ref, deviceId: device.id, details: { note: "Checked in from another student's registered device" } });
    return failed(req, denied("This device belongs to another student.", "DEVICE_TAKEN"));
  }
  if (!device || device.status !== "APPROVED") {
    if (device) await flag("UNREGISTERED_DEVICE", { ...ref, deviceId: device.id, details: { status: device.status } });
    throw denied(device?.status === "PENDING" ? "This device is waiting for approval. Ask your teacher to approve it, or to mark you by hand." : "Register this device before you check in.", device?.status === "PENDING" ? "DEVICE_PENDING" : "DEVICE_UNREGISTERED");
  }
  const nonce = token(32);
  try {
    const c = await db.attendanceChallenge.create({ data: { tokenId: t.id, sessionId: s.id, studentId, deviceId: device.id, nonce, expiresAt: new Date(now.getTime() + 20_000) } });
    res.json({ challengeId: c.id, nonce, sessionId: s.id, className: groupName(s.group) });
  } catch (e) {
    if ((e as { code?: string }).code !== "P2002") throw e;
    await flag("REUSED_QR", ref);
    return failed(req, conflict("You've already used that code. Scan the next one.", "QR_REUSED"));
  }
});

/** Step 2: the registered device signs the challenge. Only now is attendance recorded. */
attendance.post("/check-in", studentOnly, attempts, async (req, res) => {
  const b = body(z.object({ challengeId: id, signature: z.string().max(200), position: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100_000) }).nullish() }), req);
  const studentId = req.actor.studentId!, now = new Date();
  const c = await db.attendanceChallenge.findUnique({ where: { id: b.challengeId }, include: { token: { include: { session: { include: { group: { include: { subject: true } } } } } } } });
  if (!c || c.studentId !== studentId) return failed(req, denied("This check-in isn't yours.", "WRONG_STUDENT"));
  const s = c.sessionId && c.sessionId !== c.token.sessionId ? await db.attendanceSession.findUniqueOrThrow({ where: { id: c.sessionId }, include: { group: { include: { subject: true } } } }) : c.token.session;
  if (c.usedAt) return failed(req, conflict("This check-in was already used.", "CHALLENGE_USED"));
  if (c.expiresAt < now) return failed(req, new HttpError(410, "That took too long. Scan the code again.", "CHALLENGE_EXPIRED"));
  const device = await db.device.findUnique({ where: { id: c.deviceId } });
  if (!device || device.userId !== req.actor.id || device.status !== "APPROVED" || !signatureOk(device.publicKey, `${c.id}.${c.nonce}.${s.id}`, b.signature)) return failed(req, denied("This device couldn't be verified.", "BAD_SIGNATURE"));
  const onCampus = campusNetwork(req.ip, (await policies())["attendance.campusNetworks"]);
  const status = s.lateAfter && now > s.lateAfter ? "LATE" : "PRESENT", { place, distance } = await placeOf(b.position);
  await db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ status: string; autoCloseAt: Date }[]>`SELECT status::text, "autoCloseAt" FROM "AttendanceSession" WHERE id = ${s.id} FOR SHARE`;
    if (row?.status !== "OPEN" || s.autoCloseAt < now) throw conflict("This attendance session is closed.", "SESSION_CLOSED");
    const used = await tx.attendanceChallenge.updateMany({ where: { id: c.id, usedAt: null }, data: { usedAt: now } });
    if (!used.count) throw conflict("This check-in was already used.", "CHALLENGE_USED");
    const rec = await tx.attendanceRecord.findUniqueOrThrow({ where: { sessionId_studentId: { sessionId: s.id, studentId } } });
    if (rec.status !== "NOT_MARKED") throw conflict("Your attendance for this class is already recorded.", "ALREADY_MARKED");
    await setStatus(tx, rec, status, "QR", { id: req.actor.id, name: req.actor.name }, null, { deviceId: device.id, onCampus, place, distance });
    if (place && b.position) await tx.checkInPosition.create({ data: { recordId: rec.id, sessionId: s.id, ...b.position } });
    await tx.device.update({ where: { id: device.id }, data: { lastUsedAt: now } });
  });
  if (place === "far") await flag("FAR_FROM_COLLEGE", { sessionId: s.id, studentId, details: { metres: distance } });
  const browser = browserId(req);
  if (browser) {
    const twins = await db.device.findMany({ where: { browserId: browser, userId: { not: req.actor.id } }, select: { id: true } });
    if (twins.length && (await db.attendanceRecord.count({ where: { sessionId: s.id, deviceId: { in: twins.map((x) => x.id) } } }))) await flag("SHARED_BROWSER", { sessionId: s.id, studentId, deviceId: device.id, details: { note: "Two students checked in to this class from one browser" } });
  }
  res.json({ status, className: groupName(s.group) });
});

// ───────────── Student's own attendance and correction requests ─────────────
attendance.get("/mine", studentOnly, async (req, res) => {
  const { termId } = query(z.object({ termId: id.optional() }), req), studentId = req.actor.studentId!;
  const now = await db.attendanceRecord.findMany({ where: { studentId, status: { not: "NOT_MARKED" }, session: { status: { in: ["OPEN", "REVIEW"] } } }, include: { session: { include: { group: { include: { subject: true } } } } } });
  const terms = await db.term.findMany({ where: { groups: { some: { sessions: { some: { records: { some: { studentId } } } } } } }, include: { academicYear: true }, orderBy: [{ isCurrent: "desc" }, { academicYear: { label: "desc" } }] });
  const recs = await db.attendanceRecord.findMany({ where: { studentId, session: { status: "CLOSED", group: termId ? { termId } : { term: { isCurrent: true } } } }, include: { session: { include: { group: { include: { subject: true } } } } }, orderBy: [{ session: { date: "desc" } }, { session: { startTime: "desc" } }], take: 300 });
  res.json({ ...(await studentSubjects(studentId, req.actor, termId)), terms: terms.map((t) => ({ id: t.id, name: `${t.name}, ${t.academicYear.label}`, current: t.isCurrent })), now: now.map((r) => ({ id: r.id, group: groupName(r.session.group), status: r.status, markedAt: r.markedAt })), threshold: (await policies())["attendance.threshold"], records: recs.map((r) => ({ id: r.id, sessionId: r.sessionId, date: dayStr(r.session.date), startTime: r.session.startTime, group: groupName(r.session.group), status: r.status, method: r.method })) });
});
/** A correction nobody has decided yet can be taken back by the student who asked. */
attendance.delete("/corrections/:id", studentOnly, async (req, res) => {
  const c = await db.correctionRequest.findFirst({ where: { id: param(req), studentId: req.actor.studentId! } }); if (!c) throw missing("That request");
  if (c.status !== "PENDING") throw conflict("This request has already been decided, so it stays on record.", "DECIDED");
  await db.correctionRequest.delete({ where: { id: c.id } }); await audit(req, "correction.withdraw", "CorrectionRequest", c.id, "Withdrew an attendance correction request");
  res.json({ ok: true });
});
attendance.post("/corrections", studentOnly, limit("correction", 20, 86400), async (req, res) => {
  const b = body(z.object({ sessionId: id, requested: z.enum(["PRESENT", "LATE", "EXCUSED"]), reason }), req);
  const studentId = req.actor.studentId!;
  const rec = await db.attendanceRecord.findFirst({ where: { sessionId: b.sessionId, studentId, session: { status: "CLOSED" } } });
  if (!rec) throw missing("That class");
  if (rec.status === b.requested) throw conflict(`You're already marked ${b.requested.toLowerCase()}.`);
  if (await db.correctionRequest.count({ where: { sessionId: b.sessionId, studentId, status: "PENDING" } })) throw conflict("You already have a request waiting for this class.", "DUPLICATE");
  const c = await db.correctionRequest.create({ data: { ...b, studentId } });
  await audit(req, "correction.request", "CorrectionRequest", c.id, "Asked for an attendance correction", { reason: b.reason, requested: b.requested });
  const teachers = await db.groupTeacher.findMany({ where: { endedAt: null, group: { sessions: { some: { id: b.sessionId } } } }, select: { teacher: { select: { userId: true } } } });
  await notify(teachers.map((t) => t.teacher.userId), { type: "ATTENDANCE", title: `${req.actor.name} asked for an attendance correction`, body: b.reason, link: "/teacher/requests?tab=corrections" });
  res.status(201).json({ id: c.id });
});
attendance.get("/corrections", async (req, res) => {
  const a = req.actor;
  if (!a.studentId && !a.permissions.has("attendance.review") && !a.permissions.has("attendance.manual")) throw denied();
  const rows = await db.correctionRequest.findMany({ where: recordScope(a, "session"), include: { student: { select: { id: true, fullName: true, prn: true, homeSection: { select: { number: true } } } }, session: { include: { group: { include: { subject: true } }, records: { select: { studentId: true, status: true } } } } }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 300 });
  res.json({ items: rows.map(({ session: s, ...r }) => ({ ...r, group: groupName(s.group), date: dayStr(s.date), startTime: s.startTime, current: s.records.find((x) => x.studentId === r.studentId)?.status })) });
});
attendance.post("/corrections/:id/decide", allow("attendance.review"), async (req, res) => {
  const b = body(z.object({ approve: z.boolean(), note: reason }), req);
  const a = req.actor;
  const c = await db.correctionRequest.findFirst({ where: { id: param(req), ...(a.isAdmin ? {} : { OR: [{ student: { homeSectionId: { in: a.sectionIds } } }, { session: { groupId: { in: a.groupIds } } }] }) }, include: { student: true, session: { include: { group: { include: { subject: true } } } } } });
  if (!c) throw missing("That request");
  await db.$transaction(async (tx) => {
    const n = await tx.correctionRequest.updateMany({ where: { id: c.id, status: "PENDING" }, data: { status: b.approve ? "APPROVED" : "REJECTED", decidedBy: a.name, decidedAt: new Date(), decisionNote: b.note } });
    if (!n.count) throw conflict("This request has already been decided.");
    if (b.approve) {
      const rec = await tx.attendanceRecord.findUniqueOrThrow({ where: { sessionId_studentId: { sessionId: c.sessionId, studentId: c.studentId } } });
      if (rec.status !== c.requested) await setStatus(tx, rec, c.requested, "CORRECTION", a, `Request approved: ${b.note}`);
    }
    await notify([c.student.userId], { type: "ATTENDANCE", title: `Your attendance correction was ${b.approve ? "approved" : "not approved"}`, body: `${groupName(c.session.group)}, ${dayStr(c.session.date)}. ${b.note}`, link: "/student/attendance" }, tx);
    await audit(req, "correction.decide", "CorrectionRequest", c.id, `${b.approve ? "Approved" : "Rejected"} an attendance correction for ${c.student.fullName}`, { note: b.note }, tx);
  });
  res.json({ ok: true });
});

attendance.get("/groups/:id/students", allow("attendance.view"), async (req, res) => {
  const g = await openGroup(req.actor, param(req));
  const pct = await percentage();
  const threshold = g.attendanceMin ?? (await policies())["attendance.threshold"], roster = await db.student.findMany({ where: { AND: [rosterScope(req.actor, g.id), { enrolments: { some: { groupId: g.id, status: "ACTIVE" } } }] }, select: { id: true, fullName: true, prn: true, homeSection: { select: { number: true } }, attendance: { where: { session: { groupId: g.id, status: "CLOSED" } }, select: { status: true } } }, orderBy: { fullName: "asc" } });
  res.json({ threshold, own: g.attendanceMin !== null, items: roster.map(({ attendance: list, ...s }) => { const c = noCounts(); for (const r of list) c[r.status]++; return { ...s, counts: c, ...pct(c) }; }) });
});
/** The teacher's own minimum for one group. Leaving it empty goes back to the college's. */
attendance.put("/groups/:id/minimum", allow("attendance.run"), async (req, res) => {
  const b = body(z.object({ minimum: z.number().int().min(0).max(100).nullable() }), req), g = await teachGroup(req.actor, param(req));
  await db.subjectGroup.update({ where: { id: g.id }, data: { attendanceMin: b.minimum } });
  await audit(req, "attendance.minimum", "SubjectGroup", g.id, b.minimum === null ? `${groupName(g)} uses the college's minimum attendance again` : `Set minimum attendance for ${groupName(g)} to ${b.minimum}%`, { before: g.attendanceMin });
  res.json({ ok: true });
});

/** Classes on the timetable in the last two weeks that have no attendance at all. */
attendance.get("/missed", allow("attendance.run"), async (req, res) => void res.json(await missedClasses(req.actor)));
export async function missedClasses(a: Actor) {
  const today = localDate(), groups = await db.subjectGroup.findMany({ where: { status: "ACTIVE", term: { isCurrent: true }, ...(a.isAdmin ? {} : { id: { in: a.groupIds } }) }, select: { id: true, enrolments: { where: { status: "ACTIVE" }, orderBy: { startedAt: "asc" }, take: 1, select: { startedAt: true } } } }), since = new Map(groups.flatMap((g) => (g.enrolments[0] ? [[g.id, localDate(g.enrolments[0].startedAt)] as const] : [])));
  const from = addDays(today, -14), [classes, had] = await Promise.all([classesBetween([...since.keys()], from, 15), db.attendanceSession.findMany({ where: { groupId: { in: [...since.keys()] }, date: { gte: day(from) } }, select: { groupId: true, date: true, startTime: true } })]);
  const done = new Set(had.map((s) => `${s.groupId}|${dayStr(s.date)}|${s.startTime}`)), clock = localTime();
  const items = classes.filter((c) => c.date >= since.get(c.groupId)! && (c.date < today || c.endTime < clock) && !done.has(`${c.groupId}|${c.date}|${c.startTime}`)).sort((x, y) => (y.date + y.startTime).localeCompare(x.date + x.startTime));
  return { total: items.length, items: items.slice(0, 300).map((c) => ({ groupId: c.groupId, group: groupName({ number: c.groupNumber, kind: c.kind, subject: { name: c.subject } }), date: c.date, startTime: c.startTime, endTime: c.endTime, room: c.room, teacher: c.teachers.join(", ") })) };
}
/** Says a class didn't happen, so nobody is asked about it again and no student is marked. */
attendance.post("/not-held", allow("attendance.run"), async (req, res) => {
  const b = body(z.object({ groupId: id, date: dateStr, startTime: timeStr, endTime: timeStr, reason }), req); await mayRun(req.actor, b.groupId, b.date, b.startTime); if (b.date > localDate()) throw bad("That class hasn't happened yet.");
  const g = await db.subjectGroup.findUnique({ where: { id: b.groupId }, include: { subject: true } }); if (!g) throw missing("That group"); if (await db.attendanceSession.count({ where: { groupId: b.groupId, date: day(b.date), startTime: b.startTime } })) throw conflict("This class already has attendance.");
  const s = await db.attendanceSession.create({ data: { groupId: b.groupId, teacherId: req.actor.teacherId, startedBy: req.actor.id, date: day(b.date), startTime: b.startTime, endTime: b.endTime, mode: "NOT_HELD", status: "CANCELLED", autoCloseAt: new Date(), closedAt: new Date(), rules: { reason: b.reason } } });
  await audit(req, "attendance.not-held", "AttendanceSession", s.id, `${groupName(g)} on ${b.date} at ${b.startTime} didn't take place`, { reason: b.reason }); res.status(201).json({ id: s.id });
});
