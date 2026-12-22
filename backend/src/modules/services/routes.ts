import { Router } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { groupScope, studentScope, type Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { filesOf, sendStored, storeFile, upload } from "../../utils/files.js";
import { bad, blank, body, conflict, dateStr, denied, id, missing, param, reason } from "../../utils/http.js";
import { day, dayStr } from "../../utils/time.js";
import { notify } from "../notifications/service.js";
import { admins, applyLeave, LEAVE_WORDS, reviewers, teachersOf } from "./leave.js";

export const services = Router();
const files = (req: import("express").Request) => (req.files as Express.Multer.File[]) ?? [];

// ───────────── Leave ─────────────
const leaveScope = (a: Actor): Prisma.LeaveRequestWhereInput => (a.isAdmin ? {} : { student: studentScope(a) });
services.post("/leave", studentOnly, upload.array("files", 5), async (req, res) => {
  const b = body(z.object({ type: z.enum(["PERSONAL", "MEDICAL", "ON_DUTY"]).default("PERSONAL"), fromDate: dateStr, toDate: dateStr, reason }), req);
  if (b.toDate < b.fromDate) throw bad("The last day can't be before the first.");
  const studentId = req.actor.studentId!;
  if (await db.leaveRequest.count({ where: { studentId, status: { in: ["PENDING", "APPROVED"] }, fromDate: { lte: day(b.toDate) }, toDate: { gte: day(b.fromDate) } } })) throw conflict("You already have a leave request for some of those days.", "DUPLICATE");
  const l = await db.leaveRequest.create({ data: { studentId, type: b.type, fromDate: day(b.fromDate), toDate: day(b.toDate), reason: b.reason } });
  try { for (const f of files(req)) await storeFile(f, "leave", l.id, req.actor.id, ["pdf", "png", "jpg", "jpeg"]); } catch (e) { await db.leaveRequest.delete({ where: { id: l.id } }); throw e; }
  const r = await reviewers(studentId), days = b.toDate === b.fromDate ? b.fromDate : `${b.fromDate} to ${b.toDate}`;
  await notify(r.users, { type: "LEAVE", title: `${req.actor.name} asked for ${LEAVE_WORDS[b.type].toLowerCase()}`, body: `${days}: ${b.reason}`, link: r.link, dedupeKey: `leave:${l.id}` });
  res.status(201).json({ id: l.id });
});
services.get("/leave", async (req, res) => {
  if (!req.actor.studentId && !req.actor.permissions.has("leave.review")) throw denied();
  const rows = await db.leaveRequest.findMany({ where: leaveScope(req.actor), include: { student: { select: { id: true, fullName: true, prn: true, homeSection: { select: { number: true } } } } }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 200 });
  const f = await filesOf("leave", rows.map((r) => r.id));
  res.json({ items: rows.map((r) => ({ ...r, fromDate: dayStr(r.fromDate), toDate: dayStr(r.toDate), files: f.filter((x) => x.ownerId === r.id) })) });
});
services.post("/leave/:id/decide", allow("leave.review"), async (req, res) => {
  const b = body(z.object({ approve: z.boolean(), note: z.string().trim().max(500).nullish() }), req);
  const l = await db.leaveRequest.findFirst({ where: { AND: [{ id: param(req) }, leaveScope(req.actor)] }, include: { student: true } });
  if (!l) throw missing("That request");
  const changed = await db.$transaction(async (tx) => {
    const n = await tx.leaveRequest.updateMany({ where: { id: l.id, status: "PENDING" }, data: { status: b.approve ? "APPROVED" : "REJECTED", decidedBy: req.actor.name, decidedAt: new Date(), decisionNote: b.note } });
    if (!n.count) throw conflict("This request has already been decided.");
    return b.approve ? applyLeave(tx, l, { id: req.actor.id, name: req.actor.name }) : 0;
  });
  const what = LEAVE_WORDS[l.type], days = dayStr(l.toDate) === dayStr(l.fromDate) ? dayStr(l.fromDate) : `${dayStr(l.fromDate)} to ${dayStr(l.toDate)}`;
  await notify([l.student.userId], { type: "LEAVE", title: `Your ${what.toLowerCase()} request was ${b.approve ? "approved" : "not approved"}`, body: [b.note, changed && `${changed} missed ${changed === 1 ? "class is" : "classes are"} now marked ${l.type === "ON_DUTY" ? "present" : "excused"}.`].filter(Boolean).join(" ") || undefined, link: "/student/services" });
  if (b.approve) await notify(await teachersOf(l.studentId), { type: "LEAVE", title: `${l.student.fullName} (${l.student.prn}): ${what}, ${days}`, body: l.type === "ON_DUTY" ? "They count as present for your classes on these days." : "Their missed classes on these days don't count against them.", dedupeKey: `leave-ok:${l.id}` });
  await audit(req, "leave.decide", "LeaveRequest", l.id, `${b.approve ? "Approved" : "Rejected"} leave for ${l.student.fullName}`, b);
  res.json({ ok: true });
});

/** A request nobody has decided yet can be taken back by whoever sent it. */
async function withdraw(req: import("express").Request, kind: "leave" | "staffleave") {
  const row = kind === "leave" ? await db.leaveRequest.findFirst({ where: { id: param(req), studentId: req.actor.studentId ?? "none" } }) : await db.staffLeave.findFirst({ where: { id: param(req), userId: req.actor.id } });
  if (!row) throw missing("That request");
  if (row.status !== "PENDING") throw conflict("This request has already been decided, so it stays on record.", "DECIDED");
  await db.$transaction(async (tx) => {
    await tx.storedFile.updateMany({ where: { ownerType: kind, ownerId: row.id, deletedAt: null }, data: { deletedAt: new Date(), deletedBy: req.actor.name } });
    if (kind === "leave") await tx.leaveRequest.delete({ where: { id: row.id } }); else await tx.staffLeave.delete({ where: { id: row.id } });
    await tx.notification.deleteMany({ where: { dedupeKey: `${kind}:${row.id}` } }); // the reviewers' "waiting" notice goes too
    await audit(req, `${kind}.withdraw`, kind === "leave" ? "LeaveRequest" : "StaffLeave", row.id, `Withdrew a request for ${dayStr(row.fromDate)}`, undefined, tx);
  });
}
/** A report that arrives later (a scan result, a discharge summary) is added to the same request. Reviewers are told. */
async function addReports(req: import("express").Request, kind: "leave" | "staffleave") {
  const row = kind === "leave" ? await db.leaveRequest.findFirst({ where: { id: param(req), studentId: req.actor.studentId ?? "none" } }) : await db.staffLeave.findFirst({ where: { id: param(req), userId: req.actor.id } });
  if (!row) throw missing("That request");
  if (row.status === "REJECTED") throw conflict("This request wasn't approved. Send a new one with the reports.", "DECIDED");
  const list = files(req); if (!list.length) throw bad("Choose at least one file.");
  if ((await db.storedFile.count({ where: { ownerType: kind, ownerId: row.id, deletedAt: null } })) + list.length > 10) throw bad("A request can hold at most 10 files.");
  for (const f of list) await storeFile(f, kind, row.id, req.actor.id, ["pdf", "png", "jpg", "jpeg"]);
  const who = kind === "leave" ? await reviewers(req.actor.studentId!) : { users: (await admins()).filter((x) => x !== req.actor.id), link: "/admin/requests?tab=staff" };
  await notify(who.users, { type: "LEAVE", title: `${req.actor.name} added ${list.length === 1 ? "a report" : `${list.length} reports`} to their ${LEAVE_WORDS[row.type].toLowerCase()} request`, link: who.link });
  await audit(req, `${kind}.files`, kind === "leave" ? "LeaveRequest" : "StaffLeave", row.id, `Added ${list.length} file(s) to a request for ${dayStr(row.fromDate)}`);
  return list.length;
}
services.post("/leave/:id/files", studentOnly, upload.array("files", 5), async (req, res) => void res.json({ added: await addReports(req, "leave") }));
services.post("/staff-leave/:id/files", upload.array("files", 5), async (req, res) => void res.json({ added: await addReports(req, "staffleave") }));
services.delete("/leave/:id", studentOnly, async (req, res) => { await withdraw(req, "leave"); res.json({ ok: true }); });
services.delete("/staff-leave/:id", async (req, res) => { await withdraw(req, "staffleave"); res.json({ ok: true }); });

// ───────────── Staff leave: teachers and coordinators ask, Admin decides ─────────────
services.post("/staff-leave", upload.array("files", 5), async (req, res) => {
  const a = req.actor; if (a.studentId && !a.teacherId && !a.coordinatorId && !a.isAdmin) throw denied("Students ask for leave on the Leave requests card.");
  const b = body(z.object({ type: z.enum(["PERSONAL", "MEDICAL", "ON_DUTY"]).default("PERSONAL"), fromDate: dateStr, toDate: dateStr, reason }), req);
  if (b.toDate < b.fromDate) throw bad("The last day can't be before the first.");
  if (await db.staffLeave.count({ where: { userId: a.id, status: { in: ["PENDING", "APPROVED"] }, fromDate: { lte: day(b.toDate) }, toDate: { gte: day(b.fromDate) } } })) throw conflict("You already have a request for some of those days.", "DUPLICATE");
  const l = await db.staffLeave.create({ data: { userId: a.id, type: b.type, fromDate: day(b.fromDate), toDate: day(b.toDate), reason: b.reason } });
  try { for (const f of files(req)) await storeFile(f, "staffleave", l.id, a.id, ["pdf", "png", "jpg", "jpeg"]); } catch (e) { await db.staffLeave.delete({ where: { id: l.id } }); throw e; }
  const days = b.toDate === b.fromDate ? b.fromDate : `${b.fromDate} to ${b.toDate}`;
  await notify((await admins()).filter((x) => x !== a.id), { type: "LEAVE", title: `${a.name} asked for ${LEAVE_WORDS[b.type].toLowerCase()}`, body: `${days}: ${b.reason}`, link: "/admin/requests?tab=staff", dedupeKey: `staffleave:${l.id}` });
  await audit(req, "staffleave.create", "StaffLeave", l.id, `Asked for ${LEAVE_WORDS[b.type].toLowerCase()}, ${days}`);
  res.status(201).json({ id: l.id });
});
/** Your own requests; Admin sees everyone's, with the classes each one would miss. */
services.get("/staff-leave", async (req, res) => {
  if (req.actor.studentId && !req.actor.roles.some((r) => r !== "STUDENT")) throw denied();
  const a = req.actor, all = a.isAdmin && req.query.all !== "0";
  const rows = await db.staffLeave.findMany({ where: all ? {} : { userId: a.id }, include: { user: { select: { name: true, email: true, teacher: { select: { id: true } } } } }, orderBy: [{ status: "asc" }, { fromDate: "desc" }], take: 300 });
  const f = await filesOf("staffleave", rows.map((r) => r.id)), { teacherClasses } = await import("../timetable/service.js");
  const items = await Promise.all(rows.map(async (r) => ({ id: r.id, type: r.type, fromDate: dayStr(r.fromDate), toDate: dayStr(r.toDate), reason: r.reason, status: r.status, decidedBy: r.decidedBy, decisionNote: r.decisionNote, createdAt: r.createdAt, mine: r.userId === a.id, name: r.user.name, email: r.user.email, files: f.filter((x) => x.ownerId === r.id),
    classes: all && r.status !== "REJECTED" && r.user.teacher ? (await teacherClasses(r.user.teacher.id, dayStr(r.fromDate), Math.min(31, Math.round((r.toDate.getTime() - r.fromDate.getTime()) / 864e5) + 1))).map((c) => `${c.date} ${c.startTime}: ${c.subject}, Group ${c.groupNumber}`) : [] })));
  res.json({ items });
});
services.post("/staff-leave/:id/decide", allow("leave.review"), async (req, res) => {
  if (!req.actor.isAdmin) throw denied("Only Admin decides staff leave.");
  const b = body(z.object({ approve: z.boolean(), note: z.string().trim().max(500).nullish() }), req);
  const l = await db.staffLeave.findUnique({ where: { id: param(req) }, include: { user: { select: { name: true } } } }); if (!l) throw missing("That request");
  if (l.userId === req.actor.id) throw denied("Another Admin decides your own request.");
  const n = await db.staffLeave.updateMany({ where: { id: l.id, status: "PENDING" }, data: { status: b.approve ? "APPROVED" : "REJECTED", decidedBy: req.actor.name, decidedAt: new Date(), decisionNote: b.note } });
  if (!n.count) throw conflict("This request has already been decided.");
  const days = dayStr(l.toDate) === dayStr(l.fromDate) ? dayStr(l.fromDate) : `${dayStr(l.fromDate)} to ${dayStr(l.toDate)}`;
  await notify([l.userId], { type: "LEAVE", title: `Your ${LEAVE_WORDS[l.type].toLowerCase()} request for ${days} was ${b.approve ? "approved" : "not approved"}`, body: b.note ?? undefined, link: "/services" });
  await audit(req, "staffleave.decide", "StaffLeave", l.id, `${b.approve ? "Approved" : "Rejected"} ${LEAVE_WORDS[l.type].toLowerCase()} for ${l.user.name}`, b);
  res.json({ ok: true });
});

// ───────────── Support tickets ─────────────
const PRIORITY = z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]);
/** Everyone sees their own tickets. Handlers see their sections'; Admin sees all. */
const ticketScope = (a: Actor): Prisma.SupportTicketWhereInput => (a.isAdmin ? {} : { OR: [{ raisedById: a.id }, { assignedToId: a.id }, ...(a.permissions.has("tickets.manage") && a.sectionIds.length ? [{ raisedBy: { student: { homeSectionId: { in: a.sectionIds } } } }] : [])] });
services.post("/tickets", limit("ticket", 20, 86400), async (req, res) => {
  const b = body(z.object({ category: z.enum(["TECHNICAL", "ACADEMIC", "ATTENDANCE", "MARKS", "ADMINISTRATIVE"]), priority: PRIORITY.default("NORMAL"), title: z.string().trim().min(3).max(150), description: z.string().trim().min(5).max(5000) }), req);
  const t = await db.supportTicket.create({ data: { ...b, raisedById: req.actor.id } });
  // A student's ticket goes to their section's coordinators (or the Admins if there are none); staff tickets go to the Admins.
  const to = req.actor.studentId ? await reviewers(req.actor.studentId) : { users: await admins(), link: "/admin/requests" };
  await notify(to.users.filter((u) => u !== req.actor.id), { type: "TICKET", title: `New ticket #${t.number}: ${b.title}`, body: `From ${req.actor.name}${b.priority === "URGENT" || b.priority === "HIGH" ? `, ${b.priority.toLowerCase()} priority` : ""}`, link: to.link.startsWith("/coordinator") ? "/coordinator/services" : "/admin/services", dedupeKey: `ticket:${t.id}` });
  res.status(201).json({ id: t.id, number: t.number });
});
services.get("/tickets", async (req, res) => {
  const rows = await db.supportTicket.findMany({ where: ticketScope(req.actor), include: { raisedBy: { select: { name: true, student: { select: { prn: true, homeSection: { select: { number: true } } } } } }, assignedTo: { select: { id: true, name: true } }, comments: { include: { author: { select: { name: true } } }, orderBy: { createdAt: "asc" } } }, orderBy: { createdAt: "desc" }, take: 200 });
  res.json({ items: rows.map((r) => ({ ...r, mine: r.raisedById === req.actor.id })) });
});
services.delete("/tickets/:id", allow("tickets.manage"), async (req, res) => {
  const t = await db.supportTicket.findFirst({ where: { AND: [{ id: param(req) }, ticketScope(req.actor)] } }); if (!t) throw missing("That ticket");
  await db.supportTicket.delete({ where: { id: t.id } }); // replies go with it
  await audit(req, "ticket.delete", "SupportTicket", t.id, `Deleted ticket #${t.number} "${t.title}"`, { title: t.title, description: t.description });
  res.json({ ok: true });
});
services.post("/tickets/:id/comment", async (req, res) => {
  const b = body(z.object({ body: z.string().trim().min(1).max(3000) }), req);
  const t = await db.supportTicket.findFirst({ where: { AND: [{ id: param(req) }, ticketScope(req.actor)] } });
  if (!t) throw missing("That ticket");
  await db.ticketComment.create({ data: { ticketId: t.id, authorId: req.actor.id, body: b.body } });
  await notify([t.raisedById, t.assignedToId].filter((x) => x !== req.actor.id), { type: "TICKET", title: `New reply on ticket #${t.number}`, body: t.title });
  res.status(201).json({ ok: true });
});
services.patch("/tickets/:id", allow("tickets.manage"), async (req, res) => {
  const b = body(z.object({ status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]).optional(), priority: PRIORITY.optional(), assignToMe: z.boolean().optional(), note: z.string().trim().max(1000).nullish() }), req);
  const t = await db.supportTicket.findFirst({ where: { AND: [{ id: param(req) }, ticketScope(req.actor)] } });
  if (!t) throw missing("That ticket");
  const said = [b.status && b.status !== t.status && `Status changed to ${b.status.toLowerCase().replace("_", " ")}`, b.priority && b.priority !== t.priority && `Priority changed to ${b.priority.toLowerCase()}`, b.assignToMe && `Assigned to ${req.actor.name}`, b.note].filter(Boolean).join(". ");
  await db.supportTicket.update({ where: { id: t.id }, data: { status: b.status, priority: b.priority, assignedToId: b.assignToMe ? req.actor.id : undefined, resolvedAt: b.status === "RESOLVED" ? new Date() : undefined, ...(said ? { comments: { create: { authorId: req.actor.id, body: said, isStatus: true } } } : {}) } });
  if (b.status && t.raisedById !== req.actor.id) await notify([t.raisedById], { type: "TICKET", title: `Ticket #${t.number} is ${b.status.toLowerCase().replace("_", " ")}`, body: b.note ?? undefined });
  await audit(req, "ticket.update", "SupportTicket", t.id, `Updated ticket #${t.number}`, b);
  res.json({ ok: true });
});

// ───────────── Documents ─────────────
async function docScope(a: Actor): Promise<Prisma.DocumentWhereInput> {
  if (a.isAdmin) return {};
  const groups = (await db.subjectGroup.findMany({ where: groupScope(a), select: { id: true } })).map((g) => g.id);
  const me = a.studentId ? await db.student.findUniqueOrThrow({ where: { id: a.studentId }, select: { homeSectionId: true } }) : null;
  return { OR: [{ audience: "EVERYONE" }, { audience: "GROUP", refId: { in: groups } }, { audience: "SECTION", refId: { in: [...a.sectionIds, me?.homeSectionId ?? "none"] } }, ...(a.studentId ? [{ audience: "STUDENTS" }, { audience: "STUDENT", refId: a.studentId }] : [{ audience: "STAFF" }]), ...(a.sectionIds.length ? [{ audience: "STUDENT", refId: { in: (await db.student.findMany({ where: { homeSectionId: { in: a.sectionIds } }, select: { id: true } })).map((s) => s.id) } }] : [])] };
}
services.get("/documents", async (req, res) => {
  const rows = await db.document.findMany({ where: await docScope(req.actor), orderBy: { createdAt: "desc" }, take: 300 }), f = await filesOf("document", rows.map((r) => r.id));
  res.json({ items: rows.map((r) => ({ ...r, files: f.filter((x) => x.ownerId === r.id) })).filter((r) => r.files.length) });
});
services.post("/documents", allow("documents.manage"), upload.array("files", 5), async (req, res) => {
  const b = body(z.object({ title: z.string().trim().min(3).max(150), category: z.enum(["ACADEMIC", "CERTIFICATE", "HALL_TICKET", "RESOURCE", "OTHER"]), audience: z.enum(["EVERYONE", "STUDENTS", "STAFF", "SECTION", "GROUP", "STUDENT"]), refId: blank(id) }), req);
  if (["SECTION", "GROUP", "STUDENT"].includes(b.audience) && !b.refId) throw bad("Choose who this document is for.");
  if (!files(req).length) throw bad("Choose a file first.", "NO_FILE");
  const d = await db.document.create({ data: { ...b, createdBy: req.actor.id } });
  try { for (const f of files(req)) await storeFile(f, "document", d.id, req.actor.id); } catch (e) { await db.document.delete({ where: { id: d.id } }); throw e; }
  if (b.audience === "STUDENT") await notify([(await db.student.findUnique({ where: { id: b.refId! } }))?.userId], { type: "DOCUMENT", title: `New document: ${d.title}`, link: "/student/services" });
  await audit(req, "document.create", "Document", d.id, `Published "${d.title}"`, b);
  res.status(201).json({ id: d.id });
});
services.delete("/documents/:id", allow("documents.manage"), async (req, res) => {
  const d = await db.document.findUnique({ where: { id: param(req) } }); if (!d) throw missing("That document");
  // It stays in the recycle bin for 30 days. Restoring its file brings the document back.
  await db.storedFile.updateMany({ where: { ownerType: "document", ownerId: d.id, deletedAt: null }, data: { deletedAt: new Date(), deletedBy: req.actor.name } });
  await audit(req, "document.delete", "Document", d.id, `Moved "${d.title}" to the recycle bin`);
  res.json({ ok: true });
});

/** One door for every file. Access follows whatever the file is attached to. */
services.get("/files/:id", async (req, res) => {
  const f = await db.storedFile.findUnique({ where: { id: param(req) } }), a = req.actor;
  if (!f || (f.deletedAt && !a.isAdmin && f.uploadedBy !== a.id)) throw missing("That file");
  const ok = async () => {
    switch (f.ownerType) {
      case "assignment": return !!(await db.assignment.findFirst({ where: { id: f.ownerId, group: groupScope(a) } }));
      case "submission": { const s = await db.submission.findUnique({ where: { id: f.ownerId }, include: { assignment: true } }); return !!s && (a.isAdmin || s.studentId === a.studentId || a.groupIds.includes(s.assignment.groupId)); }
      case "staffleave": return a.isAdmin || !!(await db.staffLeave.findFirst({ where: { id: f.ownerId, userId: a.id } }));
      case "leave": return !!(await db.leaveRequest.findFirst({ where: { AND: [{ id: f.ownerId }, a.isAdmin ? {} : a.studentId ? { studentId: a.studentId } : leaveScope(a)] } }));
      case "document": return !!(await db.document.findFirst({ where: { AND: [{ id: f.ownerId }, await docScope(a)] } }));
      case "announcement": return a.isAdmin || !!(await db.announcement.findFirst({ where: { id: f.ownerId, OR: [{ creatorId: a.id }, { notifications: { some: { userId: a.id } } }] } }));
      case "photo": return !!(await db.student.findFirst({ where: { AND: [{ id: f.ownerId }, studentScope(a)] } }));
      default: return false;
    }
  };
  if (!(await ok())) throw missing("That file");
  await sendStored(res, f, req.query.inline === "1");
});

// ───────────── Feedback ─────────────
const question = z.object({ text: z.string().trim().min(3).max(300), type: z.enum(["RATING", "TEXT", "CHOICE"]), options: z.array(z.string().trim().min(1).max(100)).max(10).default([]), required: z.boolean().default(true) });
type Question = z.infer<typeof question>;
services.get("/feedback", async (req, res) => {
  const a = req.actor, staff = a.permissions.has("feedback.manage");
  if (!staff && !a.studentId) throw denied();
  const rows = await db.feedbackForm.findMany({ where: staff ? {} : { open: true }, include: { _count: { select: { participants: true } }, participants: { where: { userId: a.id } } }, orderBy: { createdAt: "desc" } });
  res.json({ items: rows.map(({ participants, _count, ...f }) => ({ ...f, answered: participants.length > 0, ...(staff ? { responses: _count.participants } : {}) })) });
});
services.post("/feedback", allow("feedback.manage"), async (req, res) => {
  const b = body(z.object({ title: z.string().trim().min(3).max(150), description: z.string().trim().max(1000).nullish(), anonymous: z.boolean(), questions: z.array(question).min(1).max(30) }), req);
  if (b.questions.some((q) => q.type === "CHOICE" && q.options.length < 2)) throw bad("A choice question needs at least two options.");
  const f = await db.feedbackForm.create({ data: b });
  await audit(req, "feedback.create", "FeedbackForm", f.id, `Opened feedback form "${f.title}"${f.anonymous ? " (anonymous)" : ""}`);
  res.status(201).json({ id: f.id });
});
services.patch("/feedback/:id", allow("feedback.manage"), async (req, res) => { const b = body(z.object({ open: z.boolean() }), req); await db.feedbackForm.update({ where: { id: param(req) }, data: b }); res.json({ ok: true }); });
services.post("/feedback/:id/answer", studentOnly, async (req, res) => {
  const f = await db.feedbackForm.findFirst({ where: { id: param(req), open: true } });
  if (!f) throw missing("That form");
  const { answers } = body(z.object({ answers: z.array(z.union([z.string().max(3000), z.number(), z.null()])) }), req);
  (f.questions as Question[]).forEach((q, i) => {
    const v = answers[i];
    if (v === undefined || v === null || v === "") { if (q.required) throw bad(`Answer question ${i + 1}.`); return; }
    if ((q.type === "RATING" && !(typeof v === "number" && v >= 1 && v <= 5 && Number.isInteger(v))) || (q.type === "CHOICE" && !q.options.includes(String(v)))) throw bad(`The answer to question ${i + 1} isn't valid.`);
  });
  await db.$transaction([db.feedbackParticipation.create({ data: { formId: f.id, userId: req.actor.id } }), db.feedbackResponse.create({ data: { formId: f.id, userId: f.anonymous ? null : req.actor.id, answers: answers as Prisma.InputJsonValue } })]);
  res.status(201).json({ ok: true });
});
services.get("/feedback/:id/results", allow("feedback.manage"), async (req, res) => {
  const f = await db.feedbackForm.findUnique({ where: { id: param(req) }, include: { responses: { orderBy: { id: "asc" } } } });
  if (!f) throw missing("That form");
  // With only a few answers, an "anonymous" result could still point to a person.
  if (f.anonymous && f.responses.length < 5) return void res.json({ title: f.title, anonymous: true, count: f.responses.length, hidden: true, questions: [] });
  res.json({ title: f.title, anonymous: f.anonymous, count: f.responses.length, hidden: false, questions: (f.questions as Question[]).map((q, i) => ({ ...q, answers: f.responses.map((r) => (r.answers as unknown[])[i]).filter((x) => x !== null && x !== "" && x !== undefined) })) });
});
