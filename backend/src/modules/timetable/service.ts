import { db, type Tx } from "../../database/client.js";
import { addDays, day, DAYS, dayStr, overlaps, weekday } from "../../utils/time.js";

export interface Slot { day: number; startTime: string; endTime: string; room: string | null; faculty: string | null }
export interface ClassOn {
  groupId: string; date: string; day: string; startTime: string; endTime: string; room: string | null;
  subject: string; subjectCode: string; groupNumber: number; kind: string; teachers: string[];
  /** Set when an approved request changed this class. */
  change: null | { note: string; originalDate: string; originalStart: string };
}

/** Weekly slots per group: linked classes from the live timetable, plus slots Admin added by hand. */
export async function slotsFor(groupIds: string[], tx: Tx | typeof db = db) {
  const out = new Map<string, Slot[]>(groupIds.map((g) => [g, []]));
  if (!groupIds.length) return out;
  const links = await tx.timetableLink.findMany({ where: { groupId: { in: groupIds } } });
  const byKey = new Map<string, string[]>();
  for (const l of links) byKey.set(l.offeringKey, [...(byKey.get(l.offeringKey) ?? []), l.groupId]);
  const entries = await tx.timetableEntry.findMany({
    where: { OR: [{ version: { status: "ACTIVE" }, offeringKey: { in: [...byKey.keys()] } }, { groupId: { in: groupIds } }] },
    include: { room: true }, orderBy: [{ day: "asc" }, { startTime: "asc" }],
  });
  for (const e of entries) {
    const slot = { day: e.day, startTime: e.startTime, endTime: e.endTime, room: e.room?.name ?? null, faculty: e.faculty };
    for (const g of e.groupId ? [e.groupId] : byKey.get(e.offeringKey!) ?? []) out.get(g)?.push(slot);
  }
  return out;
}

export const slotClashes = (a: Slot[], b: Slot[]) =>
  a.flatMap((x) => b.filter((y) => x.day === y.day && overlaps(x, y)).map((y) => ({ day: DAYS[x.day]!, a: `${x.startTime}–${x.endTime}`, b: `${y.startTime}–${y.endTime}` })));

/** Real dated classes for these groups, with approved exchanges and substitutions applied. */
export async function classesBetween(groupIds: string[], from: string, days: number): Promise<ClassOn[]> {
  if (!groupIds.length) return [];
  const to = addDays(from, days - 1);
  const [slots, groups, overrides] = await Promise.all([
    slotsFor(groupIds),
    db.subjectGroup.findMany({ where: { id: { in: groupIds } }, include: { subject: true, term: true, teachers: { where: { endedAt: null }, include: { teacher: { select: { name: true } } } } } }),
    db.scheduleOverride.findMany({
      where: { groupId: { in: groupIds }, OR: [{ date: { gte: day(from), lte: day(to) } }, { newDate: { gte: day(from), lte: day(to) } }] },
      include: { substituteTeacher: { select: { name: true } }, request: { select: { type: true } } },
    }),
  ]);
  const out: ClassOn[] = [];
  for (const g of groups) {
    if (g.status !== "ACTIVE") continue;
    const base = { groupId: g.id, subject: g.subject.name, subjectCode: g.subject.code, groupNumber: g.number, kind: g.kind, teachers: g.teachers.map((t) => t.teacher.name) };
    const mine = overrides.filter((o) => o.groupId === g.id);
    const changed = new Set(mine.map((o) => `${dayStr(o.date)} ${o.startTime}`));
    for (let i = 0; i < days; i++) {
      const date = addDays(from, i);
      if ((g.term.startsOn && date < dayStr(g.term.startsOn)) || (g.term.endsOn && date > dayStr(g.term.endsOn))) continue;
      for (const s of slots.get(g.id) ?? []) {
        if (s.day !== weekday(date) || changed.has(`${date} ${s.startTime}`)) continue;
        out.push({ ...base, date, day: DAYS[s.day]!, startTime: s.startTime, endTime: s.endTime, room: s.room, change: null });
      }
    }
    for (const o of mine) {
      const date = dayStr(o.newDate);
      if (date < from || date > to) continue;
      const orig = (slots.get(g.id) ?? []).find((s) => s.day === weekday(dayStr(o.date)) && s.startTime === o.startTime);
      out.push({
        ...base, date, day: DAYS[weekday(date)]!, startTime: o.newStart, endTime: o.newEnd, room: o.newRoom ?? orig?.room ?? null,
        teachers: o.substituteTeacher ? [o.substituteTeacher.name] : base.teachers,
        change: { note: { EXCHANGE: "Exchanged class", SUBSTITUTION: "Substitute teacher", RESCHEDULE: "Rescheduled", ROOM_CHANGE: "Room changed" }[o.request.type] ?? "Changed", originalDate: dayStr(o.date), originalStart: o.startTime },
      });
    }
  }
  return out.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
}

export async function studentGroupIds(studentId: string) {
  return (await db.enrolment.findMany({ where: { studentId, status: "ACTIVE" }, select: { groupId: true } })).map((e) => e.groupId);
}

/** A teacher's own classes, minus those handed to a substitute, plus those they cover. */
export async function teacherClasses(teacherId: string, from: string, days: number) {
  const own = (await db.groupTeacher.findMany({ where: { teacherId, endedAt: null }, select: { groupId: true } })).map((g) => g.groupId);
  const cover = await db.scheduleOverride.findMany({ where: { substituteTeacherId: teacherId, newDate: { gte: day(from), lte: day(addDays(from, days - 1)) } } });
  const name = (await db.teacher.findUniqueOrThrow({ where: { id: teacherId } })).name;
  const all = await classesBetween([...new Set([...own, ...cover.map((c) => c.groupId)])], from, days);
  const covered = new Set(cover.map((c) => `${c.groupId} ${dayStr(c.newDate)} ${c.newStart}`));
  return all.filter((c) => covered.has(`${c.groupId} ${c.date} ${c.startTime}`) || (own.includes(c.groupId) && (c.change?.note !== "Substitute teacher" || c.teachers.includes(name))));
}

/** Overlaps inside one person's list of classes. */
export function overlapsWithin(list: ClassOn[]) {
  const out: { date: string; first: ClassOn; second: ClassOn }[] = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length && list[j]!.date === list[i]!.date; j++)
      if (list[i]!.groupId !== list[j]!.groupId && overlaps(list[i]!, list[j]!)) out.push({ date: list[i]!.date, first: list[i]!, second: list[j]! });
  return out;
}
