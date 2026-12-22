import { Router } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { studentScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { body, missing, param, reason } from "../../utils/http.js";

export const FLAG_TYPES = {
  SHARED_DEVICE: "One device used for two students", SHARED_BROWSER: "One browser used for two students", DEVICE_CHANGE: "Changed device",
  STALE_QR: "Used an old QR code", REUSED_QR: "Scanned the same QR code twice", OUTSIDE_SESSION: "Tried after the session closed",
  WRONG_GROUP: "Tried to check in to a group they aren't in", REPEATED_FAILURES: "Repeated failed attempts", OFF_CAMPUS: "Checked in from outside the campus network",
  FAR_FROM_COLLEGE: "Checked in far from the college", FAR_FROM_CLASS: "Checked in away from the rest of the class",
  UNREGISTERED_DEVICE: "Tried with a device that isn't approved",
} as const;

/** Raises a flag for a person to review. A flag never changes attendance by itself. */
export async function flag(type: keyof typeof FLAG_TYPES, d: { sessionId?: string | null; studentId?: string | null; deviceId?: string | null; details?: Prisma.InputJsonValue }) {
  const recent = await db.suspiciousFlag.findFirst({ where: { type, sessionId: d.sessionId ?? null, studentId: d.studentId ?? null, status: "OPEN", createdAt: { gte: new Date(Date.now() - 36e5) } } });
  if (recent) return recent;
  return db.suspiciousFlag.create({ data: { type, sessionId: d.sessionId, studentId: d.studentId, deviceId: d.deviceId, details: d.details ?? {} } });
}

export const flags = Router();
flags.get("/", allow("flags.review", "attendance.run"), async (req, res) => {
  const a = req.actor;
  const where: Prisma.SuspiciousFlagWhereInput = a.isAdmin ? {} : { OR: [{ session: { groupId: { in: a.groupIds } } }, ...(a.sectionIds.length ? [{ student: { AND: [studentScope({ ...a, groupIds: [], studentId: null })] } }] : [])] };
  const rows = await db.suspiciousFlag.findMany({ where, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 300, include: { student: { select: { id: true, fullName: true, prn: true, homeSection: { select: { number: true } } } }, session: { select: { date: true, startTime: true, group: { select: { number: true, kind: true, subject: { select: { name: true } } } } } } } });
  res.json({ items: rows.map((r) => ({ ...r, label: FLAG_TYPES[r.type as keyof typeof FLAG_TYPES] ?? r.type })) });
});
flags.post("/:id/decide", allow("flags.review"), async (req, res) => {
  const b = body(z.object({ status: z.enum(["CLEARED", "CONFIRMED"]), note: reason }), req);
  const f = await db.suspiciousFlag.findFirst({ where: { id: param(req), ...(req.actor.isAdmin ? {} : { OR: [{ student: { homeSectionId: { in: req.actor.sectionIds } } }, { session: { groupId: { in: req.actor.groupIds } } }] }) } });
  if (!f) throw missing("That flag");
  await db.suspiciousFlag.update({ where: { id: f.id }, data: { status: b.status, reviewNote: b.note, reviewedBy: req.actor.name, reviewedAt: new Date() } });
  await audit(req, "flag.review", "SuspiciousFlag", f.id, `${b.status === "CLEARED" ? "Cleared" : "Confirmed"} a flag: ${FLAG_TYPES[f.type as keyof typeof FLAG_TYPES]}`, { note: b.note });
  res.json({ ok: true });
});
