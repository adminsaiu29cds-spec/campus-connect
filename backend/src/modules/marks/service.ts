import { db, type MarkState, type Tx } from "../../database/client.js";
import type { Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { notify } from "../notifications/service.js";
import { forStudent } from "./tests.js";

export interface Band { min: number; grade: string; points: number; pass: boolean }
const round = (n: number, d = 2) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d;

export async function gradeBands(): Promise<Band[]> {
  const s = await db.gradeScale.findFirst({ where: { isDefault: true } });
  return ((s?.bands as unknown as Band[]) ?? []).sort((a, b) => b.min - a.min);
}
export const gradeFor = (bands: Band[], percent: number) => bands.find((b) => percent >= b.min) ?? null;

interface Options { publishedOnly: boolean; groupIds?: string[] }
/** Everything the calculation needs, for one student or for many, in the same few queries. */
async function load(studentId: string | { in: string[] }, o: Options) {
  const states: MarkState[] = o.publishedOnly ? ["PUBLISHED"] : ["SUBMITTED", "APPROVED", "PUBLISHED"], only = o.groupIds ? { groupId: { in: o.groupIds } } : {};
  const [bands, enrolments, marks, past, all] = await Promise.all([
    gradeBands(),
    db.enrolment.findMany({ where: { studentId, status: { in: ["ACTIVE", "COMPLETED"] }, term: { isCurrent: true }, ...only }, select: { studentId: true, subjectId: true, groupId: true } }),
    db.mark.findMany({ where: { studentId, state: { in: states }, assessment: { term: { isCurrent: true } }, ...only }, select: { id: true, studentId: true, assessmentId: true, score: true, status: true, state: true } }),
    o.groupIds ? [] : db.termResult.findMany({ where: { studentId }, orderBy: { label: "asc" } }),
    db.assessment.findMany({ where: { term: { isCurrent: true } }, orderBy: { createdAt: "asc" } }),
  ]);
  const subjectOf = new Map(all.map((a) => [a.id, a.subjectId])), ids = new Set([...enrolments.map((e) => e.subjectId), ...marks.map((m) => subjectOf.get(m.assessmentId)!)]);
  return { bands, enrolments, marks, past, all, subjectOf, info: new Map((await db.subject.findMany({ where: { id: { in: [...ids] } } })).map((x) => [x.id, x])) };
}
type Loaded = Awaited<ReturnType<typeof load>>;

/**
 * A student's results for the current term. A subject gets a grade only once every weighted
 * assessment has a visible mark, and an SGPA only appears once every credit subject has a grade.
 */
export const studentResults = async (studentId: string, o: Options) => work(await load(studentId, o), o);
/** The same calculation for a whole report. */
export async function manyResults(studentIds: string[], o: Options) {
  const d = await load({ in: studentIds }, o), split = <T extends { studentId: string }>(l: T[]) => { const g = new Map<string, T[]>(); for (const x of l) { const v = g.get(x.studentId); if (v) v.push(x); else g.set(x.studentId, [x]); } return g; };
  const enrolments = split(d.enrolments), marks = split(d.marks), past = split(d.past);
  return new Map(studentIds.map((id) => [id, work({ ...d, enrolments: enrolments.get(id) ?? [], marks: marks.get(id) ?? [], past: past.get(id) ?? [] }, o)]));
}
function work({ bands, enrolments, marks, past, all, subjectOf, info }: Loaded, o: Options) {
  const live = new Set(enrolments.map((e) => e.subjectId)), subjects = [...new Set([...live, ...marks.map((m) => subjectOf.get(m.assessmentId)!)])].map((x) => info.get(x)!);
  const rows = subjects.map((s) => {
    const got = marks.filter((m) => subjectOf.get(m.assessmentId) === s.id), list = forStudent(all.filter((x) => x.subjectId === s.id), new Set(enrolments.filter((e) => e.subjectId === s.id).map((e) => e.groupId)), new Set(got.map((m) => m.assessmentId))), weighted = list.filter((x) => x.weight > 0);
    const withheld = got.some((m) => m.status === "WITHHELD");
    const complete = weighted.length > 0 && weighted.every((x) => got.some((m) => m.assessmentId === x.id));
    const weight = weighted.reduce((n, x) => n + x.weight, 0);
    const percent = complete && !withheld ? round((weighted.reduce((n, x) => n + ((got.find((m) => m.assessmentId === x.id)!.score ?? 0) / x.maxMarks) * x.weight, 0) / weight) * 100) : null;
    const band = percent === null ? null : gradeFor(bands, percent);
    return {
      subjectId: s.id, subject: s.name, code: s.code, credits: s.credits, current: live.has(s.id), percent, grade: band?.grade ?? null, points: band?.points ?? null, pass: band?.pass ?? null,
      state: withheld ? "WITHHELD" : complete ? "COMPLETE" : "IN_PROGRESS",
      assessments: list.flatMap((x) => { const m = got.find((q) => q.assessmentId === x.id); return m || !o.publishedOnly ? [{ id: x.id, name: x.name, type: x.type, max: x.maxMarks, weight: x.weight, score: m?.score ?? null, status: m?.status ?? null, state: m?.state ?? null, markId: m?.id ?? null }] : []; }),
    };
  }).sort((a, b) => a.subject.localeCompare(b.subject));
  const credit = rows.filter((r) => r.current && r.credits > 0), done = credit.length > 0 && credit.every((r) => r.points !== null);
  const credits = credit.reduce((n, r) => n + r.credits, 0);
  const sgpa = done ? round(credit.reduce((n, r) => n + r.credits * r.points!, 0) / credits) : null;
  const history = past.map((p) => ({ label: p.label, sgpa: p.sgpa, credits: p.credits, backlogs: p.backlogs }));
  const terms = [...history, ...(sgpa !== null ? [{ sgpa, credits }] : [])], total = terms.reduce((n, t) => n + t.credits, 0);
  return { subjects: rows, sgpa, sgpaPending: credit.filter((r) => r.points === null).length, cgpa: o.groupIds || !total ? null : round(terms.reduce((n, t) => n + t.sgpa * t.credits, 0) / total), history };
}

const joined = (n: string[]) => (n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`);
type Told = { assessmentId: string; student: { userId: string | null }; assessment: { name: string; subject: { name: string } } };
/** One message for each student, naming only the tests they have marks in. */
export async function tellMarks(list: Told[], ids: string[], tx: Tx) {
  const order = new Map(ids.map((x, i) => [x, i])), of = new Map<string, string[]>(), same = new Map<string, string[]>();
  for (const m of [...list].sort((p, q) => order.get(p.assessmentId)! - order.get(q.assessmentId)!)) if (m.student.userId) of.set(m.student.userId, [...(of.get(m.student.userId) ?? []), m.assessment.name]);
  for (const [u, n] of of) { const k = joined(n); same.set(k, [...(same.get(k) ?? []), u]); }
  for (const [k, users] of same) await notify(users, { type: "MARKS", title: `${k} marks are out for ${list[0]!.assessment.subject.name}`, link: "/student/marks", email: true }, tx);
}
/** Shows a group's saved marks to its students. */
export async function sendMarks(who: { actor: Actor; ip?: string }, groupId: string, ids: string[]) {
  return db.$transaction(async (tx) => {
    const where = { assessmentId: { in: ids }, groupId, state: { in: ["DRAFT", "SUBMITTED", "APPROVED"] as MarkState[] } }, list = await tx.mark.findMany({ where, include: { student: { select: { userId: true } }, assessment: { include: { subject: true } } } });
    if (!list.length) return 0;
    await tx.mark.updateMany({ where, data: { state: "PUBLISHED", publishedAt: new Date() } });
    await audit({ actor: who.actor, ip: who.ip }, "marks.published", "SubjectGroup", groupId, `${list.length} marks published for ${list[0]!.assessment.subject.name} from a Google Sheet`, { ids }, tx);
    await tellMarks(list, ids, tx);
    return list.length;
  });
}
