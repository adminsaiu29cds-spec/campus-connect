import { Router } from "express";
import { fetchTimetable } from "../../../../integrations/github-timetable/client.js";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { groupName, groupScope, openGroup, openStudent } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { body, conflict, dateStr, denied, id, missing, param, query } from "../../utils/http.js";
import { localDate, overlaps, DAYS } from "../../utils/time.js";
import { outside } from "../integrations/service.js";
import { classesBetween, overlapsWithin, studentGroupIds, teacherClasses } from "./service.js";
import { applyVersion, groupsFromTimetable, syncTimetable, type Change } from "./sync.js";

export const timetable = Router();
const range = z.object({ from: dateStr.default(localDate()), days: z.coerce.number().int().min(1).max(31).default(7) });
const view = (classes: Awaited<ReturnType<typeof classesBetween>>) => ({ classes, clashes: overlapsWithin(classes) });

/** A student's classes from all their groups, or a teacher's from everything they teach or cover. */
timetable.get("/mine", async (req, res) => {
  const q = query(range, req), a = req.actor;
  if (a.studentId) return void res.json(view(await classesBetween(await studentGroupIds(a.studentId), q.from, q.days)));
  if (a.teacherId) return void res.json(view(await teacherClasses(a.teacherId, q.from, q.days)));
  throw denied("This account has no personal timetable.");
});
timetable.get("/view", async (req, res) => {
  const q = query(range.extend({ sectionId: id.optional(), groupId: id.optional(), teacherId: id.optional(), studentId: id.optional(), subjectId: id.optional() }), req), a = req.actor;
  if (q.groupId) return void res.json(view(await classesBetween([(await openGroup(a, q.groupId)).id], q.from, q.days)));
  if (q.studentId) {
    if (!a.isAdmin && !a.sectionIds.length && q.studentId !== a.studentId) throw denied();
    const s = await openStudent(a, q.studentId);
    if (!a.isAdmin && s.id !== a.studentId && !a.sectionIds.includes(s.homeSectionId ?? "")) throw missing("That student");
    return void res.json(view(await classesBetween(await studentGroupIds(s.id), q.from, q.days)));
  }
  if (q.teacherId) { if (!a.isAdmin && q.teacherId !== a.teacherId) throw denied(); return void res.json(view(await teacherClasses(q.teacherId, q.from, q.days))); }
  if (q.sectionId) {
    if (!a.isAdmin && !a.sectionIds.includes(q.sectionId)) throw denied();
    const groups = await db.subjectGroup.findMany({ where: { status: "ACTIVE", enrolments: { some: { status: "ACTIVE", student: { homeSectionId: q.sectionId } } } }, select: { id: true } });
    return void res.json({ classes: await classesBetween(groups.map((g) => g.id), q.from, q.days), clashes: [] });
  }
  if (q.subjectId || a.isAdmin) {
    const groups = await db.subjectGroup.findMany({ where: { AND: [groupScope(a), { status: "ACTIVE", term: { isCurrent: true }, subjectId: q.subjectId }] }, select: { id: true } });
    return void res.json({ classes: await classesBetween(groups.map((g) => g.id), q.from, q.days), clashes: [] });
  }
  throw denied();
});

const manage = allow("timetable.manage");
timetable.get("/versions", manage, async (_req, res) => {
  const [sources, versions] = await Promise.all([db.timetableSource.findMany(), db.timetableVersion.findMany({ orderBy: { fetchedAt: "desc" }, take: 30 })]);
  res.json({ sources, versions: versions.map((v) => { const d = v.diff as unknown as Change[]; return { ...v, diff: d.slice(0, 200), changes: d.length, affects: new Set(d.flatMap((c) => c.groups)).size }; }) });
});
timetable.post("/sync", manage, limit("sync", 10, 300), async (req, res) => void res.json(await outside("TIMETABLE", () => syncTimetable(req))));
timetable.post("/versions/:id/apply", manage, async (req, res) => { await applyVersion(req, param(req)); res.json({ ok: true }); });
timetable.post("/versions/:id/reject", manage, async (req, res) => {
  const n = await db.timetableVersion.updateMany({ where: { id: param(req), status: "PENDING" }, data: { status: "REJECTED" } });
  if (!n.count) throw conflict("Only a waiting update can be rejected.");
  await audit(req, "timetable.reject", "TimetableVersion", param(req), "Rejected a timetable update");
  res.json({ ok: true });
});
const tidy = (u: string) => { const v = u.trim(), pages = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)/.exec(v); return pages ? `https://${pages[1]!.toLowerCase()}.github.io/${pages[2]!.replace(/\.git$/, "")}/api/` : v.replace(/\/?(index\.html)?([?#].*)?$/, "/").replace(/(github\.io\/[^/]+\/)$/, "$1api/"); };
/** Reads a link without changing anything, so Admin sees what is behind it first. */
timetable.post("/sources/test", manage, limit("sync", 10, 300), async (req, res) => {
  const b = body(z.object({ link: z.string().trim().url().startsWith("https://", "The link must start with https://").max(300).refine((v) => /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}$/i.test(new URL(v).hostname), "Use the public address of the timetable") }), req), base = tidy(b.link), r = await outside("TIMETABLE", () => fetchTimetable(base));
  if (!("entries" in r) || !r.entries) throw conflict("This link has no classes in it.", "EMPTY");
  const years = new Map<string, number>(); for (const e of r.entries) years.set(e.yearId, (years.get(e.yearId) ?? 0) + 1);
  res.json({ baseUrl: base, classes: r.entries.length, years: [...years].map(([id, classes]) => ({ id, classes })).sort((x, y) => x.id.localeCompare(y.id)) });
});
timetable.patch("/sources/:id", manage, async (req, res) => {
  const b = body(z.object({ autoApply: z.boolean().optional(), enabled: z.boolean().optional(), baseUrl: z.string().url().startsWith("https://").endsWith("/").optional(), yearFilter: z.array(z.string().trim().min(1).max(60)).max(20).optional() }), req);
  await db.timetableSource.update({ where: { id: param(req) }, data: { ...b, ...(b.baseUrl || b.yearFilter ? { lastSignature: null } : {}) } });
  await audit(req, "timetable.source", "TimetableSource", param(req), "Changed the timetable source", b);
  res.json({ ok: true });
});

/** Every class on the live timetable, and which groups it feeds. */
timetable.get("/offerings", manage, async (req, res) => {
  const q = query(z.object({ yearId: z.string().default("scds-2") }), req);
  const [entries, links, years] = await Promise.all([
    db.timetableEntry.findMany({ where: { version: { status: "ACTIVE" }, yearId: q.yearId }, include: { room: true }, orderBy: [{ courseName: "asc" }, { sourceNo: "asc" }, { day: "asc" }, { startTime: "asc" }] }),
    db.timetableLink.findMany({ include: { group: { include: { subject: true } } } }),
    db.timetableEntry.groupBy({ by: ["yearId"], where: { version: { status: "ACTIVE" } }, _count: true }),
  ]);
  const out = new Map<string, { offeringKey: string; courseId: string; courseName: string; sourceNo: number | null; isLab: boolean; faculty: string | null; slots: string[]; groups: { id: string; name: string }[] }>();
  for (const e of entries) {
    const o = out.get(e.offeringKey!) ?? { offeringKey: e.offeringKey!, courseId: e.courseId!, courseName: e.courseName, sourceNo: e.sourceNo, isLab: e.isLab, faculty: e.faculty, slots: [], groups: links.filter((l) => l.offeringKey === e.offeringKey).map((l) => ({ id: l.groupId, name: groupName(l.group) })) };
    o.slots.push(`${DAYS[e.day]!.slice(0, 3)} ${e.startTime}–${e.endTime}${e.room ? `, ${e.room.name}` : ""}`); out.set(e.offeringKey!, o);
  }
  res.json({ years: years.map((y) => y.yearId).sort(), items: [...out.values()] });
});
timetable.put("/links/:groupId", manage, async (req, res) => {
  const b = body(z.object({ offeringKeys: z.array(z.string().max(200)).max(20) }), req), gid = param(req, "groupId");
  const g = await db.subjectGroup.findUnique({ where: { id: gid }, include: { subject: true } });
  if (!g) throw missing("That group");
  if (b.offeringKeys.length !== (await db.timetableEntry.groupBy({ by: ["offeringKey"], where: { version: { status: "ACTIVE" }, offeringKey: { in: b.offeringKeys } } })).length) throw missing("One of those timetable classes");
  await db.$transaction([db.timetableLink.deleteMany({ where: { groupId: gid } }), db.timetableLink.createMany({ data: b.offeringKeys.map((offeringKey) => ({ groupId: gid, offeringKey })) })]);
  await audit(req, "timetable.link", "SubjectGroup", gid, `Linked ${groupName(g)} to ${b.offeringKeys.length} timetable classes`, b);
  res.json({ ok: true });
});
timetable.post("/create-groups", allow("groups.manage"), async (req, res) => void res.json({ created: await groupsFromTimetable(req, body(z.object({ yearId: z.string().max(60) }), req).yearId) }));

/** Clashes worth a person's attention: rooms, teachers and students booked twice. */
timetable.get("/conflicts", manage, async (_req, res) => {
  const groups = await db.subjectGroup.findMany({ where: { status: "ACTIVE", term: { isCurrent: true } }, include: { subject: true, teachers: { where: { endedAt: null }, include: { teacher: true } } } });
  const week = await classesBetween(groups.map((g) => g.id), localDate(), 7), rooms: string[] = [], teachers: string[] = [];
  for (let i = 0; i < week.length; i++) for (let j = i + 1; j < week.length && week[j]!.date === week[i]!.date; j++) {
    const a = week[i]!, b = week[j]!;
    if (a.groupId === b.groupId || !overlaps(a, b)) continue;
    const what = `${a.day} ${a.startTime}: ${a.subject} Group ${a.groupNumber} and ${b.subject} Group ${b.groupNumber}`;
    if (a.room && a.room === b.room) rooms.push(`${a.room}, ${what}`);
    for (const t of a.teachers) if (b.teachers.includes(t)) teachers.push(`${t}, ${what}`);
  }
  const live = await db.enrolment.findMany({ where: { status: "ACTIVE", group: { status: "ACTIVE" } }, select: { groupId: true, student: { select: { id: true, fullName: true, prn: true } } } });
  const by = new Map<string, { s: { fullName: string; prn: string }; g: string[] }>();
  for (const e of live) { const v = by.get(e.student.id) ?? { s: e.student, g: [] }; v.g.push(e.groupId); by.set(e.student.id, v); }
  const students: string[] = [];
  for (const v of by.values()) { const c = overlapsWithin(week.filter((w) => v.g.includes(w.groupId))); if (c.length) students.push(`${v.s.fullName} (${v.s.prn}): ${c[0]!.first.subject} and ${c[0]!.second.subject}, ${c[0]!.first.day} ${c[0]!.first.startTime}`); }
  res.json({ rooms: [...new Set(rooms)], teachers: [...new Set(teachers)], students });
});
