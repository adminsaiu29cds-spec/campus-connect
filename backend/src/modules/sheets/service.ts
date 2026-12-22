import type { Prisma } from "../../database/client.js";
import { db } from "../../database/client.js";
import { actorById } from "../../middleware/auth.js";
import { groupName, type Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { sha256 } from "../../utils/crypto.js";
import { conflict, missing } from "../../utils/http.js";
import { readSpreadsheet } from "../../utils/spreadsheet.js";
import { setLoginActive } from "../accounts/service.js";
import { checkMarks, commitMarks, mayCorrect, readMark, type MarksMapping } from "../imports/marks.js";
import { LEFT, leavers } from "../imports/left.js";
import { checkStudents, commitStudents, type Context, type Mapping } from "../imports/students.js";
import { IntegrationError } from "../../../../integrations/errors.js";
import { accessToken, google, googleCan } from "../integrations/service.js";
import { sendMarks } from "../marks/service.js";
import { groupTests } from "../marks/tests.js";
import { notify } from "../notifications/service.js";

const json = (v: unknown) => v as Prisma.InputJsonValue;
type Link = NonNullable<Awaited<ReturnType<typeof db.sheetLink.findUnique>>>;
type Cells = Record<string, string>;
export interface MarksMap { prn: string; tests: Record<string, string> }
export interface StudentsMap { columns: Mapping; sectionMap?: Record<string, string>; defaultSectionId?: string | null; noSection?: boolean; fillGroups?: boolean }

const PRIVATE = "This sheet is private. In Google Sheets press Share and set General access to \"Anyone with the link\" as Viewer. Or connect Google on the Imports and integrations page and share the sheet with that account.";
/**
 * One tab's cells: through the connected Google account, or straight from the link when the sheet is shared with
 * "Anyone with the link". So a teacher's or Admin's sheet works even before Google is connected.
 */
export async function sheetValues(url: string, tab?: string | null) {
  let first: unknown = null;
  if (await googleCan("sheets")) {
    try { return await google.readSheet(await accessToken("GOOGLE"), url, tab ?? undefined); }
    catch (e) { if (!(e instanceof IntegrationError) || !["NO_ACCESS", "NOT_FOUND"].includes(e.problem)) throw e; first = e; }
  }
  try {
    const x = await google.exportXlsx(url), sheets = await readSpreadsheet(x.data, "xlsx"), s = (tab ? sheets.find((t) => t.name === tab) : undefined) ?? sheets[0]!;
    return { title: x.title, tabs: sheets.map((t) => t.name), tab: s.name, values: [s.columns, ...s.rows] };
  } catch (e) {
    if (first) throw first;
    if (e instanceof IntegrationError && e.problem === "NO_ACCESS") throw new IntegrationError("NO_ACCESS", PRIVATE);
    throw e;
  }
}

/** One tab of a Google Sheet, through the same reader as uploaded files. */
export async function readGoogle(url: string, tab?: string | null) {
  const g = await sheetValues(url, tab), width = Math.max(0, ...g.values.map((r) => r.length));
  if (!width) throw conflict("This sheet is empty.", "SHEET_EMPTY");
  const csv = Buffer.from(g.values.map((r) => Array.from({ length: width }, (_, i) => `"${String(r[i] ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`).join(",")).join("\n")), [s] = await readSpreadsheet(csv, "csv");
  return { title: g.title, tab: g.tab, tabs: g.tabs, sheet: { ...s!, name: g.tab }, hash: sha256(csv) };
}

const busy = new Set<string>();
/** Reads one connected sheet and applies, or holds, what changed in it since last time. */
export async function checkSheet(id: string) {
  if (busy.has(id)) return; busy.add(id);
  try {
    const link = await db.sheetLink.findUnique({ where: { id } }); if (!link) throw missing("That sheet");
    const actor = await actorById(link.ownerId);
    try {
      if (!actor || (link.kind === "MARKS" ? !actor.permissions.has("marks.upload") : !actor.isAdmin)) throw conflict("The person who connected this sheet can't do this any more. Connect it again.", "OWNER");
      const g = await readGoogle(link.url, link.tab), now = new Date();
      if (link.signature === g.hash && link.status !== "ERROR") return void (await db.sheetLink.update({ where: { id }, data: { lastCheckedAt: now, title: g.title } }));
      await (link.kind === "MARKS" ? marksChanged(link, g, actor) : studentsChanged(link, g, actor));
      await db.sheetLink.update({ where: { id }, data: { lastCheckedAt: now, title: g.title, signature: g.hash } });
    } catch (e) {
      const message = (e as Error).message;
      if (link.status !== "ERROR") await notify([link.ownerId], { type: "SHEET", title: `Your sheet "${link.title ?? "Google Sheet"}" couldn't be read`, body: message, link: whereTo(link, actor) });
      await db.sheetLink.update({ where: { id }, data: { status: "ERROR", message, lastCheckedAt: new Date(), signature: null } });
    }
  } finally { busy.delete(id); }
}
const whereTo = (l: Link, a: Actor | null) => (l.kind === "MARKS" ? `/${a?.isAdmin ? "admin" : "teacher"}/marks?group=${l.groupId}` : "/admin/integrations");
const dropPending = async (l: Link) => { if (l.pendingJobId) await db.importJob.updateMany({ where: { id: l.pendingJobId, status: "PREVIEWED" }, data: { status: "REJECTED", rows: [], finishedAt: new Date() } }); };
const fine = (id: string, snapshot: Cells, message: string | null = null, changed = false) => db.sheetLink.update({ where: { id }, data: { status: "OK", message, snapshot, pendingJobId: null, pending: {}, ...(changed ? { lastChangedAt: new Date() } : {}) } });

// ───────────── Marks ─────────────
async function marksChanged(link: Link, g: Awaited<ReturnType<typeof readGoogle>>, actor: Actor) {
  const group = await db.subjectGroup.findUniqueOrThrow({ where: { id: link.groupId! }, include: { subject: true, term: true } }); if (group.status !== "ACTIVE" || !group.term.isCurrent) return;
  const map = link.mapping as unknown as MarksMap, { columns, rows, firstRow } = g.sheet, tests = await groupTests(group), use = Object.entries(map.tests).flatMap(([name, c]) => { const t = tests.find((x) => x.name === name); return t ? [{ t, c }] : []; });
  const lost = [map.prn, ...use.map((u) => u.c)].filter((c) => !columns.includes(c)); if (lost.length) throw conflict(`The column "${lost[0]}" isn't in the sheet any more. If it was renamed, connect the sheet again.`, "COLUMN_GONE");
  if (!use.length) throw conflict("None of this sheet's tests are in the group any more. Connect the sheet again.", "TESTS_GONE");
  const old = (link.snapshot ?? {}) as Cells, cells: Cells = {}, at = (c: string) => columns.indexOf(c), prnOf = (r: string[]) => (r[at(map.prn)] ?? "").replace(/\s+/g, "").toUpperCase();
  for (const r of rows) if (prnOf(r)) for (const { t, c } of use) cells[`${prnOf(r)}|${t.name}`] = (r[at(c)] ?? "").trim();
  // Only cells that changed in the sheet count. A mark corrected in the app stays, even though the sheet still shows the old one.
  const fresh = rows.flatMap((r, i) => { const p = prnOf(r), copy = [...r]; let any = false; for (const { t, c } of use) { const k = `${p}|${t.name}`; if (cells[k] === (old[k] ?? "")) copy[at(c)] = ""; else if (cells[k]) any = true; } return p && any ? [{ row: firstRow + i, cells: copy }] : []; });
  const gone = Object.keys(old).filter((k) => old[k] && readMark(old[k]!) !== "blank" && !cells[k] && use.some((u) => k.endsWith(`|${u.t.name}`)));
  await dropPending(link);
  if (!fresh.length && !gone.length) return void (await fine(link.id, cells));
  const mapping: MarksMapping = { prn: map.prn, assessments: Object.fromEntries(use.map((u) => [u.t.id, u.c])) }, ctx = { subjectId: group.subjectId, groupId: group.id, firstRow: 2, tab: g.tab };
  const r = await checkMarks(actor, columns, fresh.map((f) => f.cells), mapping, ctx), s = r.summary, total = s.new + s.update + s.changed;
  const seen = await db.mark.count({ where: { groupId: group.id, state: "PUBLISHED", assessmentId: { in: use.map((u) => u.t.id) } } }), many = Math.max(5, Math.ceil(seen * 0.2));
  const wrong = r.rows.flatMap((x, i) => [...x.errors, ...(x.errors.length ? [] : x.items.flatMap((c) => (c.error ? [`${c.assessment}: ${c.error}`] : [])))].map((why) => ({ row: fresh[i]!.row, prn: x.prn, name: x.name, why })));
  if (!total && !wrong.length && !gone.length) return void (await fine(link.id, cells));
  const stop = [...(wrong.length ? [`${wrong.length} ${wrong.length === 1 ? "cell has" : "cells have"} a problem`] : []), ...(gone.length ? [`${gone.length} ${gone.length === 1 ? "mark was" : "marks were"} deleted from the sheet`] : []), ...(s.changed > many ? [`${s.changed} marks that students can already see are different`] : [])];
  const job = await db.importJob.create({ data: { kind: "MARKS", source: "SHEET", fileName: g.title, status: "PREVIEWED", columns: json(columns), rows: json(fresh.map((f) => f.cells)), mapping: json(mapping), context: json(ctx), report: json(s), createdBy: actor.name, createdById: actor.id } });
  const pending = { summary: { ...s, total }, stop, wrong: wrong.slice(0, 50), gone: gone.slice(0, 50).map((k) => { const [prn, test] = k.split("|"); return { prn, test, was: old[k] }; }), changes: r.rows.flatMap((x) => (x.errors.length ? [] : x.items.filter((c) => ["NEW", "UPDATE", "CHANGED"].includes(c.result)).map((c) => ({ prn: x.prn, name: x.name, test: c.assessment, was: c.was ?? null, now: c.raw, sent: c.result === "CHANGED" })))).slice(0, 300), tests: use.map((u) => u.t.id), cells };
  if (link.auto && !stop.length && (await mayCorrect(actor))) { await db.sheetLink.update({ where: { id: link.id }, data: { pendingJobId: job.id, pending: json(pending) } }); return void (await acceptMarks(link.id, { actor }, true)); }
  await db.sheetLink.update({ where: { id: link.id }, data: { status: "WAITING", pendingJobId: job.id, pending: json(pending), message: stop.length ? `Waiting for you: ${stop.join(", ")}.` : `${total} new or changed ${total === 1 ? "mark is" : "marks are"} waiting for you.` } });
  await notify([link.ownerId], { type: "SHEET", title: total ? `${total} ${total === 1 ? "mark" : "marks"} changed in your sheet for ${group.subject.name}` : `Check your sheet for ${group.subject.name}`, body: stop.length ? `Nothing was changed yet, because ${stop.join(" and ")}.` : "Look at the changes, then send them.", link: whereTo(link, actor), dedupeKey: `sheet:${link.id}:${g.hash}` });
}

/** Saves what is waiting and, when asked, shows it to students. */
export async function acceptMarks(id: string, who: { actor: Actor; ip?: string }, send: boolean) {
  const link = await db.sheetLink.findUnique({ where: { id } }), p = link?.pending as unknown as { cells: Cells; tests: string[]; summary: { total: number } } | null;
  if (!link || !p?.cells) throw conflict("There's nothing waiting from this sheet.", "NOTHING_TO_DO");
  let saved = 0, sent = 0;
  if (link.pendingJobId && p.summary.total) saved = ((await commitMarks({ actor: who.actor, ip: who.ip }, link.pendingJobId)) as { saved: number }).saved;
  if (send && link.groupId && (await mayCorrect(who.actor))) sent = await sendMarks(who, link.groupId, p.tests);
  if (!p.summary.total) await dropPending(link);
  await fine(id, p.cells, `${saved} ${saved === 1 ? "mark" : "marks"} saved${send ? " and sent" : ""}.`, true);
  return { saved, sent };
}

// ───────────── Students ─────────────
type Gone = { id: string; prn: string; name: string; why: string };
async function studentsChanged(link: Link, g: Awaited<ReturnType<typeof readGoogle>>, actor: Actor) {
  const map = link.mapping as unknown as StudentsMap, { columns, rows, firstRow } = g.sheet, used = Object.entries(map.columns).filter((e): e is [string, string] => !!e[1]), lost = used.find(([, c]) => !columns.includes(c));
  if (lost) throw conflict(`The column "${lost[1]}" isn't in the sheet any more. If it was renamed, connect the sheet again.`, "COLUMN_GONE");
  const prnAt = columns.indexOf(map.columns.prn!), prnOf = (r: string[]) => (r[prnAt] ?? "").replace(/\s+/g, "").toUpperCase(), tab = g.tabs.find((t) => LEFT.test(t)), left = tab && tab !== g.tab ? leavers(tab, (await sheetValues(link.url, tab)).values) : undefined;
  const old = (link.snapshot ?? {}) as Cells, cells: Cells = Object.fromEntries(Object.entries(old).filter(([k]) => k.startsWith("~")));
  for (const r of rows) if (prnOf(r)) cells[prnOf(r)] = used.map(([, c]) => (r[columns.indexOf(c)] ?? "").trim()).join("\u0001");
  // Only rows that changed in the sheet are applied, so what Admin edits in the app isn't undone by an old sheet.
  const fresh = rows.filter((r) => prnOf(r) && cells[prnOf(r)] !== old[prnOf(r)]); let note: string | null = null, changed = false;
  if (fresh.length) {
    const ctx: Context = { firstRow, tab: g.tab, sectionMap: map.sectionMap, defaultSectionId: map.defaultSectionId, noSection: map.noSection, fillGroups: map.fillGroups, leftOut: left }, c = await checkStudents(columns, fresh, map.columns, ctx), s = c.summary;
    if (s.new || s.update || (map.fillGroups && s.unchanged)) {
      const job = await db.importJob.create({ data: { kind: "STUDENTS", source: "SHEET", fileName: g.title, status: "PREVIEWED", columns: json(columns), rows: json(fresh), mapping: json(map.columns), context: json(ctx), report: json(s), createdBy: actor.name, createdById: actor.id } });
      const r = await commitStudents({ actor, ip: undefined }, job.id); changed = !!(s.new || s.update); note = `${s.new} added and ${s.update} updated from the sheet${r.groups?.problems.length ? `, with ${r.groups.problems.length} group ${r.groups.problems.length === 1 ? "problem" : "problems"}` : ""}.`;
    }
    const bad = c.rows.filter((r) => r.status === "ERROR" && !r.errors.some((e) => e.startsWith("Listed in"))); for (const b of bad) if (b.prn) delete cells[b.prn]; // tried again next time
    if (bad.length) note = `${note ?? ""} ${bad.length} ${bad.length === 1 ? "row was" : "rows were"} left out: ${bad.slice(0, 5).map((b) => `row ${rows.findIndex((r) => prnOf(r) === b.prn) + firstRow}, ${b.errors[0]}`).join(" ")}`.trim();
  }
  // Someone gone from the sheet is never removed by the app. Admin is asked.
  const away = [...new Set([...Object.keys(old).filter((k) => !k.startsWith("~") && !(k in cells)), ...(left?.prns ?? [])])].filter((p) => !cells[`~${p}`]), listed = new Set(left?.prns ?? []);
  const gone: Gone[] = (await db.student.findMany({ where: { prn: { in: away }, status: "ACTIVE" }, select: { id: true, prn: true, fullName: true } })).map((s) => ({ id: s.id, prn: s.prn, name: s.fullName, why: listed.has(s.prn.toUpperCase()) ? `Listed in "${tab}"` : "Not in the sheet any more" }));
  await fine(link.id, cells, note, changed);
  if (!gone.length) return;
  await db.sheetLink.update({ where: { id: link.id }, data: { status: "WAITING", pending: json({ gone }), message: `${note ?? ""} ${gone.length} ${gone.length === 1 ? "student is" : "students are"} no longer in the sheet. Decide what to do.`.trim() } });
  await notify([link.ownerId], { type: "SHEET", title: `${gone.length} ${gone.length === 1 ? "student has" : "students have"} left the student sheet`, body: "Nobody was removed. Choose what to do with them.", link: whereTo(link, actor), dedupeKey: `gone:${link.id}:${sha256(gone.map((x) => x.prn).sort().join()).slice(0, 16)}` });
}
/** Admin's answer: these students left, or they are still here and shouldn't be asked about again. */
export async function answerGone(id: string, who: { actor: Actor; ip?: string }, leave: string[]) {
  const link = await db.sheetLink.findUnique({ where: { id } }), gone = ((link?.pending as unknown as { gone?: Gone[] } | null)?.gone ?? []); if (!link || !gone.length) throw conflict("There's nothing waiting from this sheet.", "NOTHING_TO_DO");
  const go = gone.filter((x) => leave.includes(x.id)), stay = gone.filter((x) => !leave.includes(x.id));
  for (const x of go) {
    const s = await db.student.findFirst({ where: { id: x.id, status: "ACTIVE" } }); if (!s) continue;
    await db.$transaction(async (tx) => {
      await tx.student.update({ where: { id: s.id }, data: { status: "WITHDRAWN" } });
      for (const e of await tx.enrolment.findMany({ where: { studentId: s.id, status: { in: ["ACTIVE", "WAITLISTED"] } } })) await tx.enrolment.update({ where: { id: e.id }, data: { status: "WITHDRAWN", endedAt: new Date(), history: { create: { fromStatus: e.status, toStatus: "WITHDRAWN", actorName: who.actor.name, reason: "Left the student sheet" } } } });
      await audit(who, "student.status", "Student", s.id, `${s.fullName} (${s.prn}) is now withdrawn`, { reason: x.why }, tx);
    });
    await setLoginActive({ actor: who.actor, ip: who.ip } as never, s.userId, false);
  }
  await fine(id, { ...((link.snapshot ?? {}) as Cells), ...Object.fromEntries(stay.map((x) => [`~${x.prn.toUpperCase()}`, "stays"])) }, `${go.length} withdrawn, ${stay.length} kept.`, go.length > 0);
  return { withdrawn: go.length, kept: stay.length };
}

export async function checkAllSheets() {
  if ((await db.integration.findUnique({ where: { kind: "GOOGLE" }, select: { status: true } }))?.status !== "CONNECTED") return;
  for (const l of await db.sheetLink.findMany({ select: { id: true }, orderBy: { lastCheckedAt: { sort: "asc", nulls: "first" } } })) await checkSheet(l.id);
}
export { groupName };
