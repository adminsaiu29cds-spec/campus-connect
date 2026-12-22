import { Router } from "express";
import { z } from "zod";
import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { audit } from "../../utils/audit.js";
import { body, conflict, denied, id, missing, param, reason } from "../../utils/http.js";
import { notify } from "../notifications/service.js";

export const mentorship = Router();
const topics = z.array(z.string().trim().min(2).max(40)).min(1).max(12);
/** Mentors choose to be listed. Juniors see a name, year and topics, never a PRN, phone or email. */
const card = { id: true, headline: true, bio: true, topics: true, student: { select: { fullName: true, yearOfStudy: true, programme: { select: { name: true } } } }, resources: { select: { id: true, title: true, url: true } } } as const;

mentorship.get("/mentors", studentOnly, async (req, res) => {
  const rows = await db.mentorProfile.findMany({ where: { status: "APPROVED", visible: true, student: { status: "ACTIVE" }, studentId: { not: req.actor.studentId! } }, select: { ...card, requests: { where: { rating: { not: null } }, select: { rating: true } } } });
  res.json({ items: rows.map(({ requests, ...m }) => ({ ...m, ratings: requests.length, rating: requests.length ? Math.round((requests.reduce((n, r) => n + r.rating!, 0) / requests.length) * 10) / 10 : null })) });
});
mentorship.get("/me", studentOnly, async (req, res) => {
  const s = await db.student.findUniqueOrThrow({ where: { id: req.actor.studentId! }, include: { mentorProfile: { include: { resources: true } } } });
  const include = { student: { select: { fullName: true, userId: true } }, mentor: { include: { student: { select: { fullName: true, userId: true } } } }, messages: { orderBy: { createdAt: "asc" }, include: { sender: { select: { name: true } } } } } as const;
  const rows = await db.mentorshipRequest.findMany({ where: { OR: [{ studentId: s.id }, { mentor: { studentId: s.id } }] }, include, orderBy: { createdAt: "desc" } });
  res.json({ canMentor: (s.yearOfStudy ?? 0) >= (await policies())["mentorship.seniorFromYear"], profile: s.mentorProfile, requests: rows.map((r) => ({ id: r.id, topic: r.topic, message: r.message, status: r.status, rating: r.rating, createdAt: r.createdAt, asMentor: r.studentId !== s.id, other: r.studentId === s.id ? r.mentor.student.fullName : r.student.fullName, messages: r.messages.map((m) => ({ id: m.id, body: m.body, at: m.createdAt, mine: m.senderId === req.actor.id, from: m.sender.name })) })) });
});
mentorship.put("/profile", studentOnly, async (req, res) => {
  const b = body(z.object({ headline: z.string().trim().min(5).max(120), bio: z.string().trim().max(1500).nullish(), topics, visible: z.boolean().default(true) }), req), studentId = req.actor.studentId!;
  const s = await db.student.findUniqueOrThrow({ where: { id: studentId } }), from = (await policies())["mentorship.seniorFromYear"];
  if ((s.yearOfStudy ?? 0) < from) throw denied(`Mentoring is open to students from year ${from}.`);
  const p = await db.mentorProfile.upsert({ where: { studentId }, create: { ...b, studentId }, update: { ...b, status: "PENDING", decidedBy: null } });
  await notify((await db.userRole.findMany({ where: { role: "ADMIN" } })).map((u) => u.userId), { type: "MENTORSHIP", title: `${s.fullName} wants to be a mentor`, link: "/admin/mentorship" });
  res.json({ status: p.status });
});
mentorship.post("/resources", studentOnly, async (req, res) => {
  const b = body(z.object({ title: z.string().trim().min(3).max(120), url: z.string().url().startsWith("https://", "Use a link that starts with https://").max(500) }), req);
  const p = await db.mentorProfile.findFirst({ where: { studentId: req.actor.studentId!, status: "APPROVED" } });
  if (!p) throw denied("Only approved mentors can share resources.");
  res.status(201).json(await db.mentorshipResource.create({ data: { ...b, mentorId: p.id } }));
});
mentorship.post("/requests", studentOnly, limit("mentor", 10, 86400), async (req, res) => {
  const b = body(z.object({ mentorId: id, topic: z.string().trim().min(2).max(80), message: z.string().trim().min(10).max(1000) }), req), studentId = req.actor.studentId!;
  const m = await db.mentorProfile.findFirst({ where: { id: b.mentorId, status: "APPROVED", visible: true, studentId: { not: studentId } }, include: { student: true } });
  if (!m) throw missing("That mentor");
  if (await db.mentorshipRequest.count({ where: { mentorId: m.id, studentId, status: { in: ["PENDING", "APPROVED"] } } })) throw conflict("You already have an open request with this mentor.", "DUPLICATE");
  await db.mentorshipRequest.create({ data: { ...b, studentId } });
  await notify([m.student.userId], { type: "MENTORSHIP", title: "Someone asked for your mentorship", body: b.topic, link: "/student/mentorship" });
  res.status(201).json({ ok: true });
});
async function mine(req: import("express").Request) {
  const r = await db.mentorshipRequest.findFirst({ where: { id: param(req), OR: [{ studentId: req.actor.studentId! }, { mentor: { studentId: req.actor.studentId! } }] }, include: { student: true, mentor: { include: { student: true } } } });
  if (!r) throw missing("That request");
  return { r, asMentor: r.mentor.studentId === req.actor.studentId, other: r.mentor.studentId === req.actor.studentId ? r.student.userId : r.mentor.student.userId };
}
mentorship.post("/requests/:id/respond", studentOnly, async (req, res) => {
  const b = body(z.object({ action: z.enum(["ACCEPT", "DECLINE", "END"]) }), req), { r, asMentor, other } = await mine(req);
  if (b.action !== "END" && (!asMentor || r.status !== "PENDING")) throw conflict("Only the mentor can answer a waiting request.");
  const status = b.action === "ACCEPT" ? "APPROVED" : b.action === "DECLINE" ? "REJECTED" : "CANCELLED";
  await db.mentorshipRequest.update({ where: { id: r.id }, data: { status } });
  await notify([other], { type: "MENTORSHIP", title: { ACCEPT: "Your mentorship request was accepted", DECLINE: "Your mentorship request was declined", END: "A mentorship was ended" }[b.action], link: "/student/mentorship" });
  res.json({ ok: true });
});
mentorship.post("/requests/:id/messages", studentOnly, limit("mentor-msg", 60, 3600), async (req, res) => {
  const b = body(z.object({ body: z.string().trim().min(1).max(2000) }), req), { r, other } = await mine(req);
  if (r.status !== "APPROVED") throw conflict("You can write once the mentor accepts.");
  await db.mentorshipMessage.create({ data: { requestId: r.id, senderId: req.actor.id, body: b.body } });
  await notify([other], { type: "MENTORSHIP", title: `New mentorship message from ${req.actor.name}`, link: "/student/mentorship" });
  res.status(201).json({ ok: true });
});
mentorship.post("/requests/:id/feedback", studentOnly, async (req, res) => {
  const b = body(z.object({ rating: z.number().int().min(1).max(5), feedback: z.string().trim().max(1000).nullish() }), req), { r, asMentor } = await mine(req);
  if (asMentor || !["APPROVED", "CANCELLED"].includes(r.status)) throw denied("Only the student who was mentored can rate it.");
  await db.mentorshipRequest.update({ where: { id: r.id }, data: b });
  res.json({ ok: true });
});
mentorship.post("/requests/:id/report", studentOnly, async (req, res) => {
  const b = body(z.object({ reason }), req), { r } = await mine(req);
  await db.mentorshipReport.create({ data: { requestId: r.id, reporterId: req.actor.id, reason: b.reason } });
  await notify((await db.userRole.findMany({ where: { role: "ADMIN" } })).map((u) => u.userId), { type: "MENTORSHIP", title: "A mentorship conversation was reported", link: "/admin/mentorship" });
  res.status(201).json({ ok: true });
});

// ── Moderation ──
mentorship.get("/admin", allow("mentorship.moderate"), async (_req, res) => {
  const [mentors, reports] = await Promise.all([db.mentorProfile.findMany({ include: { student: { select: { id: true, fullName: true, prn: true, yearOfStudy: true } }, _count: { select: { requests: true } } }, orderBy: [{ status: "asc" }, { createdAt: "desc" }] }), db.mentorshipReport.findMany({ include: { request: { include: { student: { select: { fullName: true } }, mentor: { include: { student: { select: { fullName: true } } } }, messages: { include: { sender: { select: { name: true } } }, orderBy: { createdAt: "asc" } } } } }, orderBy: { createdAt: "desc" } })]);
  res.json({ mentors, reports: reports.map((r) => ({ id: r.id, reason: r.reason, status: r.status, note: r.note, createdAt: r.createdAt, mentor: r.request.mentor.student.fullName, student: r.request.student.fullName, messages: r.request.messages.map((m) => ({ from: m.sender.name, body: m.body, at: m.createdAt })) })) });
});
mentorship.post("/admin/mentors/:id", allow("mentorship.moderate"), async (req, res) => {
  const b = body(z.object({ approve: z.boolean() }), req);
  const p = await db.mentorProfile.update({ where: { id: param(req) }, data: { status: b.approve ? "APPROVED" : "REJECTED", decidedBy: req.actor.name }, include: { student: true } });
  await notify([p.student.userId], { type: "MENTORSHIP", title: b.approve ? "You're now a mentor" : "Your mentor profile wasn't approved", link: "/student/mentorship" });
  await audit(req, "mentor.decide", "MentorProfile", p.id, `${b.approve ? "Approved" : "Rejected"} ${p.student.fullName} as a mentor`);
  res.json({ ok: true });
});
mentorship.post("/admin/reports/:id", allow("mentorship.moderate"), async (req, res) => {
  const b = body(z.object({ status: z.enum(["CLEARED", "CONFIRMED"]), note: reason }), req);
  const r = await db.mentorshipReport.update({ where: { id: param(req) }, data: b });
  if (b.status === "CONFIRMED") await db.mentorshipRequest.update({ where: { id: r.requestId }, data: { status: "CANCELLED" } });
  await audit(req, "mentor.report", "MentorshipReport", r.id, `${b.status === "CLEARED" ? "Cleared" : "Confirmed"} a mentorship report`, b);
  res.json({ ok: true });
});
