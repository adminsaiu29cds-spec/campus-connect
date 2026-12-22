import type { Request } from "express";
import { db } from "../../database/client.js";
import { groupName } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { enrol, move } from "./service.js";

export interface Place { studentId: string; section: number | null; lab: number | null }
type Who = Pick<Request, "actor" | "ip">;
const WHY = "From the student sheet";

/**
 * Puts students in their compulsory classes from two columns of the college's sheet: theory section n sits in Group n,
 * and lab section n in Lab Group n. Electives are chosen, so they are never filled here. Someone already in the right
 * group is left alone; someone in another group of the same subject is moved, and their record there stays.
 */
export async function fillGroups(req: Who, list: Place[]) {
  const groups = await db.subjectGroup.findMany({ where: { status: "ACTIVE", term: { isCurrent: true }, kind: { in: ["LECTURE", "LAB"] }, subject: { active: true, isElective: false } }, include: { subject: true }, orderBy: [{ subject: { name: "asc" } }, { kind: "asc" }, { number: "asc" }] });
  const now = await db.enrolment.findMany({ where: { studentId: { in: list.map((p) => p.studentId) }, status: "ACTIVE", term: { isCurrent: true } }, select: { id: true, studentId: true, subjectId: true, kind: true, groupId: true } }), of = new Map(now.map((e) => [`${e.studentId}:${e.subjectId}:${e.kind}`, e]));
  const out = { enrolled: 0, moved: 0, already: 0, problems: [] as { studentId: string; group: string; why: string }[] };
  for (const g of groups) {
    const fresh: string[] = [];
    for (const p of list) {
      if ((g.kind === "LAB" ? p.lab ?? p.section : p.section) !== g.number) continue;
      const e = of.get(`${p.studentId}:${g.subjectId}:${g.kind}`);
      if (!e) fresh.push(p.studentId); else if (e.groupId === g.id) out.already++;
      else try { await move(req as Request, e.id, g.id, WHY, true); out.moved++; } catch (x) { out.problems.push({ studentId: p.studentId, group: groupName(g), why: (x as Error).message }); }
    }
    if (!fresh.length) continue;
    try {
      const r = await enrol(req as Request, g.id, fresh, { override: true, reason: WHY });
      out.enrolled += r.enrolled.length + r.waitlisted.length; for (const s of r.skipped) out.problems.push({ studentId: s.studentId, group: groupName(g), why: s.issues.map((i) => i.message).join(" ") });
    } catch (x) { for (const studentId of fresh) out.problems.push({ studentId, group: groupName(g), why: (x as Error).message }); }
  }
  if (out.enrolled || out.moved) await audit(req, "enrolment.fill", "Term", null, `Filled groups from the student sheet: ${out.enrolled} added, ${out.moved} moved`, { problems: out.problems.length });
  return out;
}
