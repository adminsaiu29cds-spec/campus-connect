import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { studentScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { bad, body, denied, id, missing, param } from "../../utils/http.js";
import { notify } from "../notifications/service.js";

/** Staff write to the students they chose: a few, a pasted list of PRNs, or a whole group or section. */
export const messages = Router();

messages.post("/", allow("announcements.send"), limit("message", 60, 3600), async (req, res) => {
  const b = body(z.object({ title: z.string().trim().min(2).max(140), body: z.string().trim().min(1).max(5000), sendEmail: z.boolean().default(true), studentIds: z.array(id).min(1, "Choose at least one student.").max(1500) }), req);
  const ids = [...new Set(b.studentIds)];
  // A teacher writes only to students in their groups; a coordinator to their sections; Admin to anyone.
  const ok = await db.student.findMany({ where: { AND: [{ id: { in: ids } }, studentScope(req.actor)] }, select: { id: true, userId: true } });
  if (ok.length !== ids.length) throw denied(`${ids.length - ok.length} of these students aren't yours to message.`, "AUDIENCE");
  const m = await db.message.create({ data: { senderId: req.actor.id, senderName: req.actor.name, title: b.title, body: b.body, sendEmail: b.sendEmail, recipients: { create: ok.map((s) => ({ studentId: s.id })) } } });
  const reached = await notify(ok.map((s) => s.userId), { type: "MESSAGE", title: `${req.actor.name}: ${b.title}`, body: b.body, link: "/student/messages", dedupeKey: `message:${m.id}`, email: b.sendEmail });
  await audit(req, "message.send", "Message", m.id, `Sent "${b.title}" to ${ok.length} student${ok.length === 1 ? "" : "s"}`, { email: b.sendEmail });
  res.status(201).json({ id: m.id, students: ok.length, reached });
});

/** What you sent, with how many have read it. Admin sees everyone's. */
messages.get("/sent", allow("announcements.send"), async (req, res) => {
  const rows = await db.message.findMany({ where: req.actor.isAdmin ? {} : { senderId: req.actor.id }, orderBy: { createdAt: "desc" }, take: 200, include: { _count: { select: { recipients: true } }, recipients: { take: 6, select: { student: { select: { fullName: true, prn: true } } } } } });
  const read = await db.notification.groupBy({ by: ["dedupeKey"], where: { dedupeKey: { in: rows.map((r) => `message:${r.id}`) }, readAt: { not: null } }, _count: { _all: true } }), seen = new Map(read.map((r) => [r.dedupeKey, r._count._all]));
  res.json({ items: rows.map((r) => ({ id: r.id, title: r.title, body: r.body, sendEmail: r.sendEmail, createdAt: r.createdAt, sender: r.senderName, mine: r.senderId === req.actor.id, students: r._count.recipients, read: seen.get(`message:${r.id}`) ?? 0, some: r.recipients.map((x) => `${x.student.fullName} (${x.student.prn})`) })) });
});

/** A student's own messages, newest first. Opening the list marks them read. */
messages.get("/mine", studentOnly, async (req, res) => {
  const rows = await db.messageRecipient.findMany({ where: { studentId: req.actor.studentId! }, orderBy: { message: { createdAt: "desc" } }, take: 200, select: { message: { select: { id: true, title: true, body: true, senderName: true, createdAt: true } } } });
  const unread = new Set((await db.notification.findMany({ where: { userId: req.actor.id, dedupeKey: { in: rows.map((r) => `message:${r.message.id}`) }, readAt: null }, select: { dedupeKey: true } })).map((n) => n.dedupeKey));
  await db.notification.updateMany({ where: { userId: req.actor.id, type: "MESSAGE", readAt: null }, data: { readAt: new Date() } });
  res.json({ items: rows.map((r) => ({ ...r.message, new: unread.has(`message:${r.message.id}`) })) });
});

/** Gone for every student who got it. What it said stays in the audit log. */
messages.delete("/:id", allow("announcements.send"), async (req, res) => {
  const m = await db.message.findUnique({ where: { id: param(req) }, include: { _count: { select: { recipients: true } } } });
  if (!m || (!req.actor.isAdmin && m.senderId !== req.actor.id)) throw missing("That message");
  await db.$transaction(async (tx) => {
    await tx.notification.deleteMany({ where: { dedupeKey: `message:${m.id}` } }); // queued emails go with them
    await tx.message.delete({ where: { id: m.id } });
    await audit(req, "message.delete", "Message", m.id, `Deleted "${m.title}", sent to ${m._count.recipients} students`, { title: m.title, body: m.body }, tx);
  });
  res.json({ ok: true });
});
void bad;
