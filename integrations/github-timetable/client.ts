import { z } from "zod";
import { call, IntegrationError } from "../errors.js";

/**
 * Reads the SaiU Timetable site's published JSON (github.com/Y-bow/SaiU-Timetable, folder api/).
 * The site rebuilds that JSON from its own spreadsheet about every 15 minutes, and `data_signature`
 * changes only when the timetable does. So this is periodic, not real time.
 */
export const DEFAULT_BASE = "https://y-bow.github.io/SaiU-Timetable/api/";
/** The same files straight from the repository, for when GitHub Pages is down. */
export const FALLBACK_BASE = "https://raw.githubusercontent.com/Y-bow/SaiU-Timetable/main/api/";

const time = z.string().regex(/^\d{2}:\d{2}$/);
const klass = z.object({
  yearId: z.string().min(1), courseId: z.string().min(1), subject: z.string(), displayName: z.string().nullish(), courseName: z.string().nullish(),
  section: z.number().nullable(), faculty: z.string(), room: z.string(), day: z.enum(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
  startTime: time, endTime: time, lab: z.boolean(), offerings: z.array(z.object({ faculty: z.string(), room: z.string(), section: z.number().nullable() })).optional(),
});
const DAY = { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 };
export interface Entry { offeringKey: string; yearId: string; courseId: string; courseName: string; sourceNo: number | null; faculty: string | null; isLab: boolean; day: number; startTime: string; endTime: string; room: string | null }

/** "Prof. Dr.Mariya" and "Prof. Mariya" are the same person. */
export const facultySlug = (f: string) => f.toLowerCase().replace(/\b(prof|dr|mr|mrs|ms)\b\.?/g, " ").replace(/[^a-z]+/g, " ").trim().replace(/ /g, "-");
export const facultyName = (f: string) => f.replace(/\s+/g, " ").replace(/\.(?=\S)/g, ". ").trim().replace(/\b[a-z]/g, (c) => c.toUpperCase());

export function normalise(raw: unknown, expected: number) {
  const list = z.object({ classes: z.array(z.unknown()) }).safeParse(raw);
  if (!list.success) throw new IntegrationError("BAD_FORMAT", "The timetable site changed its format: there is no list of classes. The timetable you have now is unchanged.");
  const entries: Entry[] = [], warnings: string[] = [];
  let bad = 0;
  for (const item of list.data.classes) {
    const p = klass.safeParse(item);
    if (!p.success || p.data.startTime >= p.data.endTime) { bad++; continue; }
    const c = p.data, name = c.displayName || c.courseName || c.subject;
    const base = { yearId: c.yearId, courseId: c.courseId, courseName: name.trim(), isLab: c.lab, day: DAY[c.day], startTime: c.startTime, endTime: c.endTime };
    const options = c.offerings?.length ? c.offerings.map((o) => ({ ...o, tail: `:${facultySlug(o.faculty)}` })) : [{ faculty: c.faculty, room: c.room, section: c.section, tail: "" }];
    for (const o of options) entries.push({ ...base, offeringKey: `${c.yearId}|${c.courseId}|${o.section ?? "-"}${o.tail}`, sourceNo: o.section, faculty: o.faculty ? facultyName(o.faculty) : null, room: o.room ? o.room.replace(/\s*-\s*/, " - ").trim() : null });
  }
  const total = list.data.classes.length;
  if (!total || total !== expected) throw new IntegrationError("BAD_FORMAT", `The timetable site sent ${total} classes but says there should be ${expected}. The timetable you have now is unchanged.`);
  if (bad > total * 0.02) throw new IntegrationError("BAD_FORMAT", `${bad} of ${total} classes couldn't be read, so the site's format has probably changed. The timetable you have now is unchanged.`);
  if (bad) warnings.push(`${bad} classes couldn't be read and were left out.`);
  const noTeacher = entries.filter((e) => !e.faculty).length, noRoom = entries.filter((e) => !e.room).length;
  if (noTeacher) warnings.push(`${noTeacher} classes have no teacher on the timetable site.`);
  if (noRoom) warnings.push(`${noRoom} classes have no room on the timetable site.`);
  return { entries, warnings };
}

const meta = z.object({ data_signature: z.string().min(10), last_updated: z.string(), total_classes: z.number().int().positive() });
export async function fetchTimetable(base: string, knownSignature?: string | null) {
  const read = async (b: string) => {
    const get = async (f: string) => {
      const r = await call("The timetable site", `${b}${f}?t=${Date.now()}`, { cache: "no-store" });
      try { return await r.json(); } catch { throw new IntegrationError("BAD_FORMAT", `The timetable site's ${f} isn't valid. The timetable you have now is unchanged.`); }
    };
    const m = meta.safeParse(await get("metadata.json"));
    if (!m.success) throw new IntegrationError("BAD_FORMAT", "The timetable site's summary file changed its format. The timetable you have now is unchanged.");
    const info = { signature: m.data.data_signature, updatedAt: new Date(m.data.last_updated) };
    if (info.signature === knownSignature) return { ...info, changed: false as const };
    return { ...info, changed: true as const, ...normalise(await get("data.json"), m.data.total_classes) };
  };
  try { return await read(base); } catch (e) {
    if (base === DEFAULT_BASE && e instanceof IntegrationError && e.problem !== "BAD_FORMAT") return read(FALLBACK_BASE);
    throw e;
  }
}
