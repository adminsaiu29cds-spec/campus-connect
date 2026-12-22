import type { Request } from "express";
import { policies } from "../../config/settings.js";
import { db, type MarkStatus, type Prisma } from "../../database/client.js";
import { audit } from "../../utils/audit.js";
import { bad, conflict, denied, missing } from "../../utils/http.js";
import type { Actor } from "../../utils/access.js";
import { notify } from "../notifications/service.js";

export interface MarksMapping { prn: string; assessments: Record<string, string> }
export interface MarksContext { subjectId: string; groupId?: string | null; firstRow?: number; tab?: string }
interface Item { assessmentId: string; assessment: string; raw: string; score: number | null; status: MarkStatus; result: "NEW" | "UPDATE" | "CHANGED" | "UNCHANGED" | "MISSING" | "ERROR"; was?: number | string; error?: string }

/** Reads one marks cell: a number, AB for absent, or WH for withheld. */
export function readMark(raw: string): { score: number | null; status: MarkStatus } | "blank" | "invalid" {
  const s = raw.trim();
  if (!s || s === "-") return "blank";
  if (/^(ab|abs|absent)$/i.test(s)) return { score: null, status: "ABSENT" };
  if (/^(wh|withheld|withhold)$/i.test(s)) return { score: null, status: "WITHHELD" };
  return /^-?\d+(\.\d+)?$/.test(s) ? { score: Number(s), status: "SCORED" } : "invalid";
}

/** May this person change a mark that students can already see? Admin always, and teachers unless Admin approves marks. */
export const mayCorrect = async (a: Actor) => a.isAdmin || (a.permissions.has("marks.approve") && !(await policies())["marks.approvalRequired"]);

export async function checkMarks(a: Actor, columns: string[], rows: string[][], map: MarksMapping, ctx: MarksContext) {
  const chosen = Object.entries(map.assessments).filter(([, c]) => c);
  if (!map.prn || !chosen.length) throw bad("Choose the PRN column and at least one marks column.", "MAPPING_INCOMPLETE");
  const col = (c: string) => { const i = columns.indexOf(c); if (i < 0) throw bad(`The column "${c}" isn't in this file.`, "MAPPING_INCOMPLETE"); return i; };
  const assessments = await db.assessment.findMany({ where: { id: { in: chosen.map(([id]) => id) }, subjectId: ctx.subjectId, term: { isCurrent: true }, OR: [{ groupId: null }, { groupId: ctx.groupId ?? "none" }] } }), correct = await mayCorrect(a);
  if (assessments.length !== chosen.length) throw missing("One of those assessments");
  const enrolled = await db.enrolment.findMany({
    where: { subjectId: ctx.subjectId, status: "ACTIVE", term: { isCurrent: true }, ...(ctx.groupId ? { groupId: ctx.groupId } : {}) },
    include: { student: { select: { id: true, prn: true, fullName: true } } }, orderBy: { kind: "asc" }, // lecture groups first
  });
  const byPrn = new Map<string, (typeof enrolled)[number]>();
  for (const e of enrolled) if (!byPrn.has(e.student.prn.toUpperCase())) byPrn.set(e.student.prn.toUpperCase(), e);
  const known = new Map((await db.student.findMany({ where: { prn: { in: rows.map((r) => (r[col(map.prn)] ?? "").trim()), mode: "insensitive" } }, select: { prn: true } })).map((s) => [s.prn.toUpperCase(), true]));
  const old = new Map((await db.mark.findMany({ where: { assessmentId: { in: assessments.map((x) => x.id) } } })).map((m) => [`${m.assessmentId}:${m.studentId}`, m]));
  const seen = new Map<string, number>(), first = ctx.firstRow ?? 2;
  const out = rows.map((r, i) => {
    const row = first + i, prn = (r[col(map.prn)] ?? "").replace(/\s+/g, "").toUpperCase(), errors: string[] = [];
    const e = byPrn.get(prn);
    if (!prn) errors.push("PRN is missing.");
    else if (seen.has(prn)) errors.push(`The same PRN is also on row ${seen.get(prn)}.`);
    else if (!known.has(prn)) errors.push("No student has this PRN.");
    else if (!e) errors.push("This student isn't enrolled in this subject or group.");
    else if (!a.isAdmin && !a.groupIds.includes(e.groupId)) errors.push("This student isn't in one of your groups.");
    if (prn && !seen.has(prn)) seen.set(prn, row);
    const items: Item[] = chosen.map(([id, c]) => {
      const x = assessments.find((q) => q.id === id)!, raw = (r[col(c)] ?? "").trim(), m = readMark(raw);
      const base = { assessmentId: id, assessment: x.name, raw, score: null, status: "SCORED" as MarkStatus };
      if (m === "blank") return { ...base, result: "MISSING" as const };
      if (m === "invalid") return { ...base, result: "ERROR" as const, error: `"${raw}" isn't a mark. Use a number, AB or WH.` };
      if (m.score !== null && (m.score > x.maxMarks || m.score < x.minMarks)) return { ...base, ...m, result: "ERROR" as const, error: `${m.score} is outside ${x.minMarks}–${x.maxMarks}.` };
      const was = e && old.get(`${id}:${e.studentId}`);
      if (was && was.score === m.score && was.status === m.status) return { ...base, ...m, result: "UNCHANGED" as const };
      if (was && was.state === "PUBLISHED" && correct) return { ...base, ...m, was: was.score ?? was.status, result: "CHANGED" as const };
      if (was && (was.state === "PUBLISHED" || (was.state === "APPROVED" && !correct))) return { ...base, ...m, result: "ERROR" as const, error: `Already ${was.state.toLowerCase()} as ${was.score ?? was.status}. Use a correction to change it.` };
      return { ...base, ...m, result: was ? ("UPDATE" as const) : ("NEW" as const) };
    });
    return { row, prn, name: e?.student.fullName ?? "", studentId: e?.studentId, groupId: e?.groupId, errors, items };
  });
  const cells = out.flatMap((r) => (r.errors.length ? [] : r.items)), n = (k: Item["result"]) => cells.filter((c) => c.result === k).length;
  const inFile = new Set(out.map((r) => r.prn));
  return {
    rows: out, notInFile: [...byPrn.values()].filter((e) => !inFile.has(e.student.prn.toUpperCase()) && (a.isAdmin || a.groupIds.includes(e.groupId))).map((e) => ({ prn: e.student.prn, name: e.student.fullName })),
    summary: { rows: out.length, new: n("NEW"), update: n("UPDATE"), changed: n("CHANGED"), unchanged: n("UNCHANGED"), missing: n("MISSING"), errors: n("ERROR") + out.filter((r) => r.errors.length).length },
  };
}

export async function commitMarks(req: Pick<Request, "actor" | "ip">, jobId: string) {
  const job = await db.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "MARKS") throw missing("That import");
  if (!req.actor.isAdmin && job.createdById !== req.actor.id) throw denied("Only the person who uploaded this file can submit it.");
  if (job.status !== "PREVIEWED") throw conflict("This import was already saved, or hasn't been previewed.");
  const ctx = job.context as unknown as MarksContext;
  const c = await checkMarks(req.actor, job.columns as string[], job.rows as string[][], job.mapping as unknown as MarksMapping, ctx);
  if (!c.summary.new && !c.summary.update && !c.summary.changed) throw conflict("There are no new marks to save.", "NOTHING_VALID");
  const state = (await policies())["marks.approvalRequired"] ? "SUBMITTED" : "APPROVED";
  return db.$transaction(async (tx) => {
    const claim = await tx.importJob.updateMany({ where: { id: jobId, status: "PREVIEWED" }, data: { status: "COMMITTED", approvedBy: req.actor.name, finishedAt: new Date() } });
    if (!claim.count) throw conflict("This import was already saved.");
    let saved = 0; const undo: { id: string; before: { score: number | null; status: MarkStatus; state: string } | null }[] = [];
    for (const r of c.rows) {
      if (r.errors.length) continue;
      for (const m of r.items) {
        if (m.result === "CHANGED") { // students already see the old value: keep it in the history and tell them
          const o = await tx.mark.findUniqueOrThrow({ where: { assessmentId_studentId: { assessmentId: m.assessmentId, studentId: r.studentId! } }, include: { student: { select: { userId: true } }, assessment: { include: { subject: true } } } });
          undo.push({ id: o.id, before: { score: o.score, status: o.status, state: o.state } });
          await tx.mark.update({ where: { id: o.id }, data: { score: m.score, status: m.status, enteredBy: req.actor.name, importJobId: jobId } });
          await tx.markHistory.create({ data: { markId: o.id, fromScore: o.score, toScore: m.score, fromStatus: o.status, toStatus: m.status, actorName: req.actor.name, reason: `Changed in ${job.fileName}` } });
          await notify([o.student.userId], { type: "MARKS", title: `Your ${o.assessment.name} mark for ${o.assessment.subject.name} was corrected`, link: "/student/marks" }, tx);
          saved++; continue;
        }
        if (m.result !== "NEW" && m.result !== "UPDATE") continue;
        const data = { score: m.score, status: m.status, state, groupId: r.groupId!, importJobId: jobId, enteredBy: req.actor.name } as const;
        if (m.result === "NEW") undo.push({ id: (await tx.mark.create({ data: { ...data, assessmentId: m.assessmentId, studentId: r.studentId! }, select: { id: true } })).id, before: null });
        else {
          const o = await tx.mark.findUnique({ where: { assessmentId_studentId: { assessmentId: m.assessmentId, studentId: r.studentId! } }, select: { id: true, score: true, status: true, state: true } }); if (o) undo.push({ id: o.id, before: { score: o.score, status: o.status, state: o.state } });
          const n = await tx.mark.updateMany({ where: { assessmentId: m.assessmentId, studentId: r.studentId!, state: { in: ["DRAFT", "SUBMITTED", ...(state === "APPROVED" ? (["APPROVED"] as const) : [])] } }, data });
          if (!n.count) throw conflict(`Marks for ${r.prn} were approved while this was being saved. Preview again.`, "STALE");
        }
        saved++;
      }
    }
    const report = { ...c.summary, saved, state, errorRows: c.rows.flatMap((r) => [...r.errors, ...r.items.filter((i) => i.error).map((i) => `${i.assessment}: ${i.error}`)].map((error) => ({ row: r.row, prn: r.prn, error }))) };
    await tx.importJob.update({ where: { id: jobId }, data: { report: report as unknown as Prisma.InputJsonValue, undo: { marks: undo } as unknown as Prisma.InputJsonValue, rows: [] } });
    await audit(req, "import.marks", "ImportJob", jobId, `Imported ${saved} marks from ${job.fileName}`, c.summary, tx);
    return report;
  });
}
