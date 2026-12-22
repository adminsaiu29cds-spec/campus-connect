import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { groupName } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { body, conflict, id, missing, param, reason } from "../../utils/http.js";
import { notify } from "../notifications/service.js";
import { admins } from "../services/leave.js";
import { checkEnrolment, enrol, move, withdraw } from "./service.js";

export const enrolments = Router();
const manage = allow("enrolments.manage");
const list = z.object({ groupId: id, studentIds: z.array(id).min(1).max(1000) });

enrolments.post("/check", manage, async (req, res) => {
  const b = body(list, req);
  const g = await db.subjectGroup.findUnique({ where: { id: b.groupId }, include: { subject: true, term: true } });
  if (!g) throw missing("That group");
  res.json({ results: await checkEnrolment(db, g, [...new Set(b.studentIds)]) });
});
enrolments.post("/", manage, async (req, res) => {
  const b = body(list.extend({ override: z.boolean().default(false), reason: z.string().max(500).nullish() }), req);
  res.status(201).json(await enrol(req, b.groupId, b.studentIds, b));
});
enrolments.post("/:id/withdraw", manage, async (req, res) => {
  await withdraw(req, param(req), body(z.object({ reason }), req).reason);
  res.json({ ok: true });
});
enrolments.post("/:id/move", manage, async (req, res) => {
  const b = body(z.object({ toGroupId: id, reason, override: z.boolean().default(false) }), req);
  res.json(await move(req, param(req), b.toGroupId, b.reason, b.override));
});

// ── Requests: students ask, staff decide ──
const withNames = { student: { select: { id: true, prn: true, fullName: true, userId: true, homeSection: { select: { number: true } } } }, group: { include: { subject: true, term: true } } } as const;

enrolments.get("/requests", async (req, res) => {
  const where = req.actor.permissions.has("enrolments.manage") ? {} : { studentId: req.actor.studentId ?? "none" };
  const rows = await db.enrolmentRequest.findMany({ where, include: withNames, orderBy: { createdAt: "desc" }, take: 200 });
  const from = await db.enrolment.findMany({ where: { id: { in: rows.map((r) => r.fromEnrolmentId).filter((x): x is string => !!x) } }, include: { group: { include: { subject: true } } } });
  res.json({ items: rows.map((r) => ({ ...r, groupName: groupName(r.group), fromName: from.find((f) => f.id === r.fromEnrolmentId) ? groupName(from.find((f) => f.id === r.fromEnrolmentId)!.group) : null })) });
});

/** Groups a student could join now, with anything that would stop them. */
enrolments.get("/open", studentOnly, async (req, res) => {
  const now = new Date();
  const groups = await db.subjectGroup.findMany({
    where: { status: "ACTIVE", term: { isCurrent: true }, subject: { active: true }, enrolOpensAt: { lte: now }, OR: [{ enrolClosesAt: null }, { enrolClosesAt: { gte: now } }] },
    include: { subject: true, term: true, teachers: { where: { endedAt: null }, include: { teacher: { select: { name: true } } } }, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } },
  });
  const items = [];
  for (const g of groups) {
    const [c] = await checkEnrolment(db, g, [req.actor.studentId!], { self: true });
    if (c!.issues.some((i) => i.type === "ALREADY_IN_GROUP")) continue;
    items.push({ id: g.id, name: groupName(g), subjectId: g.subjectId, credits: g.subject.credits, description: g.subject.description, teachers: g.teachers.map((t) => t.teacher.name), seats: g.capacityMax, taken: g._count.enrolments, closesAt: g.enrolClosesAt, issues: c!.issues });
  }
  res.json({ items });
});

enrolments.post("/requests", studentOnly, async (req, res) => {
  const b = body(z.object({ groupId: id, fromEnrolmentId: id.nullish(), reason: z.string().trim().max(500).nullish() }), req);
  const studentId = req.actor.studentId!;
  const g = await db.subjectGroup.findFirst({ where: { id: b.groupId, status: "ACTIVE" }, include: { subject: true, term: true } });
  if (!g) throw missing("That group");
  if (b.fromEnrolmentId && !(await db.enrolment.count({ where: { id: b.fromEnrolmentId, studentId, status: "ACTIVE" } }))) throw missing("That enrolment");
  const [c] = await checkEnrolment(db, g, [studentId], { self: true, ignoreEnrolmentId: b.fromEnrolmentId ?? undefined });
  const hard = c!.issues.filter((i) => !i.canOverride || i.type === "ELIGIBILITY");
  if (hard.length || !g.enrolOpensAt) throw conflict(hard[0]?.message ?? "Enrolment for this group isn't open.", "ENROLMENT_BLOCKED", c!.issues);
  if (await db.enrolmentRequest.count({ where: { studentId, groupId: g.id, status: "PENDING" } })) throw conflict("You've already asked to join this group.", "DUPLICATE");
  const r = await db.enrolmentRequest.create({ data: { studentId, groupId: g.id, fromEnrolmentId: b.fromEnrolmentId ?? null, reason: b.reason } });
  if (!g.requiresApproval && !c!.issues.length) {
    const why = "Open enrolment, no approval needed";
    if (b.fromEnrolmentId) await move(req, b.fromEnrolmentId, g.id, why); else await enrol(req, g.id, [studentId], { reason: why });
    await db.enrolmentRequest.update({ where: { id: r.id }, data: { status: "APPROVED", decidedBy: "Automatic", decidedAt: new Date() } });
    return void res.status(201).json({ status: "APPROVED" });
  }
  await notify(await admins(), { type: "ENROLMENT", title: `${req.actor.name} asked to join ${groupName(g)}`, body: b.reason ?? undefined, link: "/admin/requests", dedupeKey: `enrol-request:${r.id}` });
  res.status(201).json({ status: "PENDING" });
});

enrolments.post("/requests/:id/decide", manage, async (req, res) => {
  const b = body(z.object({ approve: z.boolean(), note: z.string().trim().max(500).nullish(), override: z.boolean().default(false) }), req);
  const r = await db.enrolmentRequest.findFirst({ where: { id: param(req), status: "PENDING" }, include: withNames });
  if (!r) throw conflict("This request has already been decided.");
  if (b.approve) {
    const why = b.note || r.reason || "Approved enrolment request";
    if (r.fromEnrolmentId) await move(req, r.fromEnrolmentId, r.groupId, why, b.override);
    else {
      const out = await enrol(req, r.groupId, [r.studentId], { reason: why, override: b.override });
      if (out.skipped.length) throw conflict(out.skipped[0]!.issues.map((i) => i.message).join(" "), "ENROLMENT_BLOCKED", out.skipped[0]);
    }
  }
  await db.enrolmentRequest.update({ where: { id: r.id }, data: { status: b.approve ? "APPROVED" : "REJECTED", decidedBy: req.actor.name, decidedAt: new Date(), decisionNote: b.note } });
  await audit(req, "enrolment.request", "EnrolmentRequest", r.id, `${b.approve ? "Approved" : "Rejected"} ${r.student.fullName}'s request to join ${groupName(r.group)}`, { note: b.note });
  if (!b.approve) await notify([r.student.userId], { type: "ENROLMENT", title: `Your request to join ${groupName(r.group)} wasn't approved`, body: b.note ?? undefined, link: "/student/subjects" });
  res.json({ ok: true });
});
enrolments.post("/requests/:id/cancel", studentOnly, async (req, res) => {
  const n = await db.enrolmentRequest.updateMany({ where: { id: param(req), studentId: req.actor.studentId!, status: "PENDING" }, data: { status: "CANCELLED" } });
  if (!n.count) throw missing("That request");
  res.json({ ok: true });
});
