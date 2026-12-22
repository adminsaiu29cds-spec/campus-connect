import type { Prisma } from "../../database/client.js";
import { db } from "../../database/client.js";

/** The names never change. Teachers match their own column headings to them once, and the app remembers. */
export const TESTS = [
  { name: "Mid 1", type: "MID_SEMESTER", max: 30, hints: ["mid1", "m1", "midi", "firstmid", "mid1marks", "midterm1", "midsem1", "midsemester1", "midexam1", "1stmid", "mt1"] },
  { name: "Mid 2", type: "MID_SEMESTER", max: 30, hints: ["mid2", "m2", "midii", "secondmid", "mid2marks", "midterm2", "midsem2", "midsemester2", "midexam2", "2ndmid", "mt2"] },
  { name: "Internal", type: "INTERNAL", max: 20, hints: ["internal", "internals", "internalmarks", "internalassessment", "ia", "cia"] },
  { name: "Assignment 1", type: "ASSIGNMENT", max: 10, hints: ["assignment1", "asg1", "a1", "assign1", "hw1", "assignment"] },
  { name: "Assignment 2", type: "ASSIGNMENT", max: 10, hints: ["assignment2", "asg2", "a2", "assign2", "hw2"] },
  { name: "Quiz", type: "INTERNAL", max: 10, hints: ["quiz", "quiz1", "quizmarks", "quizzes"] },
  { name: "Practical", type: "PRACTICAL", max: 50, hints: ["practical", "practicals", "lab", "labexam", "labmarks", "practicalexam"] },
  { name: "End semester", type: "END_SEMESTER", max: 100, hints: ["endsemester", "endsem", "endsemesterexam", "ese", "final", "finalexam", "endterm", "semend"] },
] as const;
const squash = (s: string) => s.toLowerCase().replace(/\(.*?\)|out of \d+/g, "").replace(/[^a-z0-9]/g, "");
/** Which heading in a sheet most likely means which test. The teacher sees and can change every one. */
export function guessTests(columns: string[]) {
  const used = new Set<string>(), out: Record<string, string> = {};
  for (const t of TESTS) for (const h of t.hints) { const c = columns.find((x) => !used.has(x) && squash(x) === h); if (c) { out[t.name] = c; used.add(c); break; } }
  return out;
}

type Test = { id: string; name: string; groupId: string | null };
/** A group's own test replaces the subject's test of the same name. */
export const forGroup = <T extends Test>(all: T[], groupId: string) => { const own = new Set(all.filter((x) => x.groupId === groupId).map((x) => x.name)); return all.filter((x) => x.groupId === groupId || (x.groupId === null && !own.has(x.name))); };
export async function groupTests(g: { id: string; subjectId: string; termId: string }, tx: Prisma.TransactionClient | typeof db = db) {
  const order = new Map<string, number>(TESTS.map((t, i) => [t.name, i])), all = await tx.assessment.findMany({ where: { subjectId: g.subjectId, termId: g.termId, OR: [{ groupId: null }, { groupId: g.id }] }, orderBy: { createdAt: "asc" } });
  return forGroup(all, g.id).sort((a, b) => (order.get(a.name) ?? 99) - (order.get(b.name) ?? 99));
}
/** The tests that belong to one student: any with a mark, then those of the groups they are in now, one per name. */
export function forStudent<T extends Test>(all: T[], groups: Set<string>, marked: Set<string>) {
  const got = all.filter((x) => marked.has(x.id)), names = new Set(got.map((x) => x.name)), own = all.filter((x) => !marked.has(x.id) && x.groupId && groups.has(x.groupId) && !names.has(x.name)), ownNames = new Set(own.map((x) => x.name));
  return all.filter((x) => got.includes(x) || own.includes(x) || (x.groupId === null && !names.has(x.name) && !ownNames.has(x.name)));
}
