import type { Request } from "express";
import { db, Prisma, type Tx } from "../../database/client.js";
import { audit } from "../../utils/audit.js";
import { conflict, missing } from "../../utils/http.js";
import { DAYS } from "../../utils/time.js";
import { groupName } from "../../utils/access.js";
import { notify } from "../notifications/service.js";
import { facultySlug, fetchTimetable, type Entry } from "../../../../integrations/github-timetable/client.js";

export interface Change { offeringKey: string; name: string; type: "ADDED" | "REMOVED" | "CHANGED"; before: string[]; after: string[]; groups: string[] }
const slotText = (e: { day: number; startTime: string; endTime: string; faculty: string | null; room?: string | null | { name: string } }) =>
  `${DAYS[e.day]!.slice(0, 3)} ${e.startTime}–${e.endTime}${e.room ? `, ${typeof e.room === "string" ? e.room : e.room.name}` : ""}${e.faculty ? `, ${e.faculty}` : ""}`;

export function diff(before: Parameters<typeof slotText>[0][] & { offeringKey?: string | null }[], after: Entry[], linked: Map<string, string[]>): Change[] {
  const index = (list: { offeringKey?: string | null; courseName?: string; sourceNo?: number | null }[]) => {
    const m = new Map<string, { name: string; slots: string[] }>();
    for (const e of list) { const v = m.get(e.offeringKey!) ?? { name: `${e.courseName}${e.sourceNo ? ` ${e.sourceNo}` : ""}`, slots: [] }; v.slots.push(slotText(e as never)); m.set(e.offeringKey!, v); }
    for (const v of m.values()) v.slots.sort();
    return m;
  };
  const a = index(before as never), b = index(after), out: Change[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key), y = b.get(key);
    if (x && y && x.slots.join("|") === y.slots.join("|")) continue;
    out.push({ offeringKey: key, name: (y ?? x)!.name, type: !x ? "ADDED" : !y ? "REMOVED" : "CHANGED", before: x?.slots.filter((s) => !y?.slots.includes(s)) ?? [], after: y?.slots.filter((s) => !x?.slots.includes(s)) ?? [], groups: linked.get(key) ?? [] });
  }
  return out;
}

async function activate(tx: Tx, req: Request | null, versionId: string) {
  const v = await tx.timetableVersion.findUniqueOrThrow({ where: { id: versionId } });
  await tx.timetableVersion.updateMany({ where: { sourceId: v.sourceId, status: "ACTIVE" }, data: { status: "ARCHIVED" } });
  await tx.timetableVersion.update({ where: { id: v.id }, data: { status: "ACTIVE", appliedAt: new Date(), appliedBy: req?.actor.name ?? "Automatic" } });
  await tx.timetableVersion.updateMany({ where: { sourceId: v.sourceId, status: "PENDING" }, data: { status: "ARCHIVED" } });
  const hit = (v.diff as unknown as Change[]).filter((c) => c.groups.length && c.type !== "ADDED");
  const groups = await tx.subjectGroup.findMany({ where: { id: { in: hit.flatMap((c) => c.groups) }, status: "ACTIVE" }, include: { subject: true, enrolments: { where: { status: "ACTIVE" }, include: { student: { select: { userId: true } } } }, teachers: { where: { endedAt: null }, include: { teacher: { select: { userId: true } } } } } });
  for (const g of groups) {
    const c = hit.find((x) => x.groups.includes(g.id))!;
    await notify([...g.enrolments.map((e) => e.student.userId), ...g.teachers.map((t) => t.teacher.userId)], { type: "TIMETABLE", title: `Timetable changed: ${groupName(g)}`, body: c.type === "REMOVED" ? "This class is no longer on the timetable." : `Was: ${c.before.join("; ") || "nothing"}. Now: ${c.after.join("; ") || "removed"}.`, dedupeKey: `tt:${v.id}:${g.id}` }, tx);
  }
  await audit(req, "timetable.apply", "TimetableVersion", v.id, `Applied a timetable update with ${(v.diff as unknown as Change[]).length} changes`, undefined, tx);
}

/** Checks the source, and stores a new version if it changed. The live timetable is untouched unless a version is applied. */
export async function syncTimetable(req: Request | null, sourceId?: string, fetcher = fetchTimetable) {
  const src = sourceId ? await db.timetableSource.findUnique({ where: { id: sourceId } }) : await db.timetableSource.findFirst({ where: { enabled: true } });
  if (!src) throw missing("A timetable source");
  await db.timetableSource.update({ where: { id: src.id }, data: { lastCheckedAt: new Date() } });
  let r: Awaited<ReturnType<typeof fetchTimetable>>;
  try { r = await fetcher(src.baseUrl, src.lastSignature); } catch (e) {
    await db.timetableSource.update({ where: { id: src.id }, data: { lastError: (e as Error).message } });
    throw e;
  }
  const ok = { lastSuccessAt: new Date(), lastError: null };
  if (!r.changed) { await db.timetableSource.update({ where: { id: src.id }, data: ok }); return { status: "UNCHANGED" as const, updatedAt: r.updatedAt }; }
  const active = await db.timetableVersion.findFirst({ where: { sourceId: src.id, status: "ACTIVE" }, include: { entries: { include: { room: true } } } });
  // Back to exactly the live timetable, for example after an update nobody applied: nothing to review.
  // Updates still waiting describe a timetable the site no longer shows, so they are put aside.
  if (active?.signature === r.signature) {
    await db.$transaction(async (tx) => {
      const old = await tx.timetableVersion.updateMany({ where: { sourceId: src.id, status: "PENDING" }, data: { status: "ARCHIVED" } });
      await tx.timetableSource.update({ where: { id: src.id }, data: { ...ok, lastSignature: r.signature } });
      if (old.count) await audit(req, "timetable.fetch", "TimetableSource", src.id, `The timetable site went back to the live timetable; ${old.count} waiting ${old.count === 1 ? "update was" : "updates were"} put aside`, undefined, tx);
    });
    return { status: "UNCHANGED" as const, updatedAt: r.updatedAt };
  }
  const linked = new Map<string, string[]>();
  for (const l of await db.timetableLink.findMany()) linked.set(l.offeringKey, [...(linked.get(l.offeringKey) ?? []), l.groupId]);
  const changes = diff((active?.entries ?? []) as never, r.entries, linked);
  const apply = src.autoApply && !!active;
  const version = await db.$transaction(async (tx) => {
    await tx.room.createMany({ data: [...new Set(r.entries.map((e) => e.room).filter((x): x is string => !!x))].map((name) => ({ name })), skipDuplicates: true });
    const rooms = new Map((await tx.room.findMany()).map((x) => [x.name, x.id]));
    // The source can return to an earlier timetable: that signature is replaced instead of colliding.
    await tx.timetableVersion.deleteMany({ where: { sourceId: src.id, signature: r.signature, status: { not: "ACTIVE" } } });
    const v = await tx.timetableVersion.create({ data: { sourceId: src.id, signature: r.signature, sourceUpdatedAt: r.updatedAt, diff: changes as unknown as Prisma.InputJsonValue, warnings: r.warnings, entryCount: r.entries.length } });
    await tx.timetableEntry.createMany({ data: r.entries.map(({ room, ...e }) => ({ ...e, versionId: v.id, roomId: room ? rooms.get(room)! : null })) });
    await tx.timetableSource.update({ where: { id: src.id }, data: { ...ok, lastSignature: r.signature } });
    await audit(req, "timetable.fetch", "TimetableVersion", v.id, `Fetched a timetable update: ${changes.length} changes`, { warnings: r.warnings }, tx);
    if (apply) await activate(tx, req, v.id);
    else {
      const admins = await tx.userRole.findMany({ where: { role: "ADMIN" } });
      await notify(admins.map((a) => a.userId), { type: "TIMETABLE", title: "A timetable update is ready to review", body: `${changes.length} classes changed on the timetable site.`, link: "/admin/timetable", dedupeKey: `ttv:${v.id}` }, tx);
    }
    return v;
  });
  return { status: apply ? ("APPLIED" as const) : ("PENDING" as const), versionId: version.id, changes: changes.length, warnings: r.warnings, updatedAt: r.updatedAt };
}

export async function applyVersion(req: Request | null, id: string) {
  await db.$transaction(async (tx) => {
    const v = await tx.timetableVersion.findUnique({ where: { id } });
    if (!v) throw missing("That timetable version");
    if (v.status === "ACTIVE") throw conflict("That version is already live.");
    await activate(tx, req, id);
  });
}

/**
 * Creates groups from the live timetable for subjects linked to its courses, with the teacher it names.
 * Group numbers simply count up within each subject. They come from the class list, never from home sections.
 */
export async function groupsFromTimetable(req: Request | null, yearId: string) {
  const term = await db.term.findFirst({ where: { isCurrent: true } });
  if (!term) throw conflict("Set the current term first, under Settings.", "NO_TERM");
  const subjects = await db.subject.findMany({ where: { active: true, NOT: { sourceCourseIds: { isEmpty: true } } } });
  const entries = await db.timetableEntry.findMany({ where: { version: { status: "ACTIVE" }, yearId, courseId: { in: subjects.flatMap((s) => s.sourceCourseIds) } }, orderBy: { sourceNo: "asc" } });
  const taken = new Set((await db.timetableLink.findMany({ where: { group: { termId: term.id } } })).map((l) => l.offeringKey));
  const offerings = new Map<string, (typeof entries)[number]>();
  for (const e of entries) if (!taken.has(e.offeringKey!) && (!offerings.has(e.offeringKey!) || !offerings.get(e.offeringKey!)!.faculty)) offerings.set(e.offeringKey!, e);
  const made: string[] = [];
  await db.$transaction(async (tx) => {
    for (const e of offerings.values()) {
      const s = subjects.find((x) => x.sourceCourseIds.includes(e.courseId!))!, kind = e.isLab ? ("LAB" as const) : ("LECTURE" as const);
      const top = await tx.subjectGroup.aggregate({ where: { subjectId: s.id, termId: term.id, kind }, _max: { number: true } });
      const slug = e.faculty ? facultySlug(e.faculty) : null;
      const teacher = slug ? await tx.teacher.upsert({ where: { sourceKey: slug }, create: { sourceKey: slug, name: e.faculty! }, update: {} }) : null;
      const g = await tx.subjectGroup.create({ data: { subjectId: s.id, termId: term.id, kind, number: (top._max.number ?? 0) + 1, label: e.sourceNo ? `Timetable class ${e.sourceNo}` : null, links: { create: { offeringKey: e.offeringKey! } }, ...(teacher ? { teachers: { create: { teacherId: teacher.id } } } : {}) }, include: { subject: true } });
      made.push(groupName(g));
    }
    await audit(req, "group.fromTimetable", "SubjectGroup", null, `Created ${made.length} groups from the timetable`, { made }, tx);
  });
  return made;
}
