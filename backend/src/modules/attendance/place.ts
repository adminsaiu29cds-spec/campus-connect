import { parsePoint, policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { flag } from "./flags.js";

export interface Point { lat: number; lng: number }
export interface Position extends Point { accuracy: number }

/** Metres between two points on the ground. */
export function metres(a: Point, b: Point) {
  const r = Math.PI / 180, x = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(x)));
}
const middle = (n: number[]) => { const s = [...n].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

/**
 * How far each phone is from the middle of its class. The median is used, so a few phones far away can't move it.
 * A phone's own margin of error always counts in the student's favour. Too few clear phones means no comparison.
 */
export function apart(list: (Position & { recordId: string })[], limit: number) {
  const clear = list.filter((p) => p.accuracy <= 100), out = new Map<string, number>();
  if (clear.length < 5) return out;
  const c = { lat: middle(clear.map((p) => p.lat)), lng: middle(clear.map((p) => p.lng)) };
  for (const p of clear) { const d = metres(p, c); if (d - p.accuracy > limit) out.set(p.recordId, Math.round(d)); }
  return out;
}

/** The first comparison, at the moment of check-in: is the phone near the college at all? */
export async function placeOf(p: Position | null | undefined): Promise<{ place: string | null; distance: number | null }> {
  const s = await policies(), home = parsePoint(s["attendance.campusPoint"]);
  if (!s["attendance.location"] || !home) return { place: null, distance: null };
  if (!p) return { place: "none", distance: null };
  const d = metres(p, home), over = d - s["attendance.campusRadius"];
  if (over > p.accuracy) return { place: "far", distance: Math.round(d) };
  return { place: p.accuracy > 500 ? "unsure" : "near", distance: Math.round(d) };
}
/** The second comparison, against classmates. Worked out live while the class is open. */
export async function classApart(sessionIds: string[]) {
  const s = await policies();
  return s["attendance.location"] ? apart(await db.checkInPosition.findMany({ where: { sessionId: { in: sessionIds } } }), s["attendance.classRadius"]) : new Map<string, number>();
}
/** When a class ends: keep the distances that matter, then delete every location. */
export async function settlePlaces(sessionIds: string[]) {
  const far = await classApart(sessionIds);
  for (const [recordId, classDistance] of far) {
    const r = await db.attendanceRecord.update({ where: { id: recordId }, data: { classDistance }, select: { sessionId: true, studentId: true, place: true } });
    if (r.place !== "far") await flag("FAR_FROM_CLASS", { sessionId: r.sessionId, studentId: r.studentId, details: { metres: classDistance } });
  }
  await db.checkInPosition.deleteMany({ where: { sessionId: { in: sessionIds } } });
}
