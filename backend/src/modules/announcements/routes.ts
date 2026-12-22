import { Router } from "express";
import { z } from "zod";
import { policies } from "../../config/settings.js";
import { db, type Prisma, type Tx } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { groupName, type Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { filesOf, storeFile, upload } from "../../utils/files.js";
import { bad, body, conflict, denied, missing, param } from "../../utils/http.js";
import { preparePeople } from "../accounts/service.js";
import { mailReady, notify } from "../notifications/service.js";

export const announcements = Router();
export const TARGETS = ["COLLEGE", "STUDENTS", "TEACHERS", "COORDINATORS", "SENIORS", "JUNIORS", "SECTION", "GROUP", "SUBJECT", "STUDENT", "TEACHER"] as const;
export type Target = { type: (typeof TARGETS)[number]; refId?: string | null };
const REF = ["SECTION", "GROUP", "SUBJECT", "STUDENT", "TEACHER"];

/** Who may address whom: Admin anyone; a coordinator their sections; a teacher the groups they teach. */
export async function label(a: Actor, t: Target): Promise<string> {
  const no = () => denied("You can't send to that audience.", "AUDIENCE");
  if (!REF.includes(t.type)) { if (!a.isAdmin) throw no(); return { COLLEGE: "Entire college", STUDENTS: "All students", TEACHERS: "All teachers", COORDINATORS: "All coordinators", SENIORS: "Senior students", JUNIORS: "Junior students" }[t.type as string]!; }
  if (!t.refId) throw bad("Choose who this is for.");
  if (t.type === "SECTION") { const s = await db.homeSection.findUnique({ where: { id: t.refId } }); if (!s) throw missing("That section"); if (!a.isAdmin && !a.sectionIds.includes(s.id)) throw no(); return s.name; }
  if (t.type === "GROUP") { const g = await db.subjectGroup.findUnique({ where: { id: t.refId }, include: { subject: true } }); if (!g) throw missing("That group"); if (!a.isAdmin && !a.groupIds.includes(g.id)) throw no(); return groupName(g); }
  if (t.type === "SUBJECT") { if (!a.isAdmin) throw no(); return `Everyone in ${(await db.subject.findUniqueOrThrow({ where: { id: t.refId } })).name}`; }
  if (t.type === "TEACHER") { if (!a.isAdmin) throw no(); return (await db.teacher.findUniqueOrThrow({ where: { id: t.refId } })).name; }
  const s = await db.student.findUnique({ where: { id: t.refId }, include: { enrolments: { where: { status: "ACTIVE" } } } });
  if (!s) throw missing("That student");
  if (!a.isAdmin && !a.sectionIds.includes(s.homeSectionId ?? "") && !s.enrolments.some((e) => a.groupIds.includes(e.groupId))) throw no();
  return s.fullName;
}
/** The exact accounts an audience reaches. Subject and group audiences follow enrolments, not home sections. */
export async function audience(targets: Target[], tx: Tx | typeof db = db) {
  const senior = (await policies())["mentorship.seniorFromYear"], out = new Set<string>(), or: Prisma.StudentWhereInput[] = [];
  const add = (rows: { userId: string | null }[]) => rows.forEach((r) => r.userId && out.add(r.userId));
  for (const t of targets) {
    const ref = t.refId ?? "none";
    if (t.type === "COLLEGE" || t.type === "TEACHERS") add(await tx.teacher.findMany({ where: { active: true }, select: { userId: true } }));
    if (t.type === "COLLEGE" || t.type === "COORDINATORS") add(await tx.coordinator.findMany({ where: { active: true }, select: { userId: true } }));
    if (t.type === "TEACHER") add(await tx.teacher.findMany({ where: { id: ref }, select: { userId: true } }));
    if (t.type === "COLLEGE" || t.type === "STUDENTS") or.push({ status: "ACTIVE" }); // an empty filter inside OR matches nobody
    if (t.type === "SENIORS") or.push({ yearOfStudy: { gte: senior } });
    if (t.type === "JUNIORS") or.push({ yearOfStudy: { lt: senior } });
    if (t.type === "SECTION") or.push({ homeSectionId: ref });
    if (t.type === "GROUP") or.push({ enrolments: { some: { groupId: ref, status: "ACTIVE" } } });
    if (t.type === "SUBJECT") or.push({ enrolments: { some: { subjectId: ref, status: "ACTIVE" } } });
    if (t.type === "STUDENT") or.push({ id: ref });
  }
  if (or.length) add(await tx.student.findMany({ where: { status: "ACTIVE", OR: or }, select: { userId: true } }));
  return [...out];
}

export async function publish(id: string) {
  await preparePeople(); // so nobody is missed for not having a login yet
  return db.$transaction(async (tx) => {
    const claim = await tx.announcement.updateMany({ where: { id, publishedAt: null }, data: { publishedAt: new Date() } });
    if (!claim.count) return 0;
    const a = await tx.announcement.findUniqueOrThrow({ where: { id }, include: { targets: true } });
    return notify(await audience(a.targets as Target[], tx), { type: "ANNOUNCEMENT", title: a.title, body: a.body, announcementId: a.id, link: "/announcements", email: a.sendEmail }, tx);
  });
}

/** Someone added later still gets whatever is current: announcements of the last 30 days that haven't ended. */
export async function catchUp(userIds: string[]) {
  if (!userIds.length) return;
  const mine = new Set(userIds), live = await db.announcement.findMany({ where: { publishedAt: { gte: new Date(Date.now() - 30 * 864e5) }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, include: { targets: true } });
  for (const a of live) await notify((await audience(a.targets as Target[])).filter((x) => mine.has(x)), { type: "ANNOUNCEMENT", title: a.title, body: a.body, announcementId: a.id, link: "/announcements" });
}

const form = z.object({
  title: z.string().trim().min(3).max(150), body: z.string().trim().min(3).max(5000), category: z.enum(["ACADEMIC", "EXAMINATION", "ATTENDANCE", "EVENTS", "PLACEMENT", "EMERGENCY", "GENERAL"]), priority: z.enum(["NORMAL", "HIGH", "URGENT"]).default("NORMAL"),
  requiresAck: z.boolean().default(false), sendEmail: z.boolean().default(false), publishAt: z.string().datetime({ offset: true }).nullish(), expiresAt: z.string().datetime({ offset: true }).nullish(),
  targets: z.array(z.object({ type: z.enum(TARGETS), refId: z.string().max(60).nullish() })).min(1, "Choose at least one audience").max(50),
});
const parse = (req: import("express").Request) => form.parse(typeof req.body?.data === "string" ? JSON.parse(req.body.data) : req.body);

announcements.post("/preview", allow("announcements.send"), async (req, res) => {
  const b = body(form.pick({ targets: true }), req);
  const labels = []; for (const t of b.targets) labels.push(await label(req.actor, t));
  await preparePeople();
  const ids = await audience(b.targets);
  res.json({ labels, reaches: ids.length, waiting: await db.user.count({ where: { id: { in: ids }, passwordHash: null } }), noEmail: await db.user.count({ where: { id: { in: ids }, email: null } }), mail: await mailReady() });
});
announcements.post("/", allow("announcements.send"), limit("announce", 30, 3600), upload.array("files", 5), async (req, res) => {
  const b = parse(req), publishAt = b.publishAt ? new Date(b.publishAt) : new Date(), expiresAt = b.expiresAt ? new Date(b.expiresAt) : null;
  if (expiresAt && expiresAt <= publishAt) throw bad("The expiry must be after the publish time.");
  const targets = [];
  for (const t of b.targets) targets.push({ type: t.type, refId: t.refId ?? null, label: await label(req.actor, t) });
  const { targets: _t, ...data } = b;
  const a = await db.announcement.create({ data: { ...data, publishAt, expiresAt, creatorId: req.actor.id, targets: { create: targets } } });
  try { for (const f of (req.files as Express.Multer.File[]) ?? []) await storeFile(f, "announcement", a.id, req.actor.id); } catch (e) { await db.announcement.delete({ where: { id: a.id } }); throw e; }
  const reached = publishAt <= new Date() ? await publish(a.id) : null;
  await audit(req, "announcement.create", "Announcement", a.id, `${reached === null ? "Scheduled" : "Sent"} "${a.title}" to ${targets.map((t) => t.label).join(", ")}`, { reached });
  res.status(201).json({ id: a.id, reached });
});
/** What was sent to me. Only a stored recipient row makes an announcement visible. */
announcements.get("/", async (req, res) => {
  const rows = await db.notification.findMany({ where: { userId: req.actor.id, announcement: { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }, include: { announcement: { include: { creator: { select: { name: true } }, targets: { select: { label: true } } } } }, orderBy: { createdAt: "desc" }, take: 100 });
  const files = await filesOf("announcement", rows.map((r) => r.announcementId!));
  res.json({ items: rows.map((r) => ({ notificationId: r.id, readAt: r.readAt, ackAt: r.ackAt, files: files.filter((f) => f.ownerId === r.announcementId), id: r.announcement!.id, title: r.announcement!.title, body: r.announcement!.body, category: r.announcement!.category, priority: r.announcement!.priority, requiresAck: r.announcement!.requiresAck, publishedAt: r.announcement!.publishedAt, from: r.announcement!.creator?.name })) });
});
announcements.get("/sent", allow("announcements.send"), async (req, res) => {
  const rows = await db.announcement.findMany({ where: req.actor.isAdmin ? {} : { creatorId: req.actor.id }, include: { creator: { select: { name: true } }, targets: true, notifications: { select: { readAt: true, ackAt: true } } }, orderBy: { createdAt: "desc" }, take: 100 });
  res.json({ items: rows.map(({ notifications: n, targets, creator, ...a }) => ({ ...a, from: creator?.name, audience: targets.map((t) => t.label), reached: n.length, read: n.filter((x) => x.readAt).length, acknowledged: n.filter((x) => x.ackAt).length })) });
});
announcements.post("/:id/withdraw", allow("announcements.send"), async (req, res) => {
  const a = await db.announcement.findFirst({ where: { id: param(req), ...(req.actor.isAdmin ? {} : { creatorId: req.actor.id }) } });
  if (!a) throw missing("That announcement");
  if (a.expiresAt && a.expiresAt < new Date()) throw conflict("This announcement has already ended.");
  await db.announcement.update({ where: { id: a.id }, data: { expiresAt: new Date(), publishedAt: a.publishedAt ?? new Date() } });
  await audit(req, "announcement.withdraw", "Announcement", a.id, `Withdrew "${a.title}"`);
  res.json({ ok: true });
});
/** Gone for everyone who received it, waiting emails included. What it said stays in the audit log; its files go to the recycle bin. */
announcements.delete("/:id", allow("announcements.send"), async (req, res) => {
  const a = await db.announcement.findFirst({ where: { id: param(req), ...(req.actor.isAdmin ? {} : { creatorId: req.actor.id }) }, include: { _count: { select: { notifications: true } } } });
  if (!a) throw missing("That announcement");
  await db.$transaction(async (tx) => {
    await tx.storedFile.updateMany({ where: { ownerType: "announcement", ownerId: a.id, deletedAt: null }, data: { deletedAt: new Date(), deletedBy: req.actor.name } });
    await tx.announcement.delete({ where: { id: a.id } }); // its notifications and queued emails go with it
    await audit(req, "announcement.delete", "Announcement", a.id, `Deleted "${a.title}", which had reached ${a._count.notifications} people`, { title: a.title, body: a.body }, tx);
  });
  res.json({ ok: true, removed: a._count.notifications });
});
announcements.post("/:id/acknowledge", async (req, res) => {
  const n = await db.notification.updateMany({ where: { announcementId: param(req), userId: req.actor.id }, data: { ackAt: new Date(), readAt: new Date() } });
  if (!n.count) throw missing("That announcement");
  res.json({ ok: true });
});
