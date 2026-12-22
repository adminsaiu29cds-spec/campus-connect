import { Router } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { can, teachGroup } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { sha256 } from "../../utils/crypto.js";
import { checkFile, SHEETS, upload } from "../../utils/files.js";
import { bad, body, conflict, denied, id, missing, param } from "../../utils/http.js";
import { readSpreadsheet, type Sheet } from "../../utils/spreadsheet.js";
import { accessToken, google, microsoft, outside } from "../integrations/service.js";
import { checkMarks, commitMarks, type MarksContext, type MarksMapping } from "./marks.js";
import { checkStudents, commitStudents, suggestions, visible, type Context, type Mapping } from "./students.js";
import { guessTests } from "../marks/tests.js";
import { STUDENT_FIELDS } from "./mapping.js";
import { LEFT, leavers } from "./left.js";
import { undoImport } from "./undo.js";
import { readGoogle, sheetValues } from "../sheets/service.js";

export const imports = Router();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const target = z.object({ kind: z.enum(["STUDENTS", "MARKS"]), subjectId: id.optional(), groupId: id.nullish(), tab: z.string().max(120).nullish(), again: z.enum(["true", "false"]).or(z.boolean()).default(false).transform((v) => v === true || v === "true") });
type Target = z.infer<typeof target>;

async function guard(req: import("express").Request, t: Target) {
  if (t.kind === "STUDENTS") { if (!can(req.actor, "students.import")) throw denied(); return; }
  if (!can(req.actor, "marks.upload")) throw denied();
  if (!t.subjectId) throw bad("Choose the subject first.");
  if (t.groupId) { const g = await teachGroup(req.actor, t.groupId); if (g.subjectId !== t.subjectId) throw bad("That group belongs to another subject."); }
  else if (!req.actor.isAdmin && !(await db.subjectGroup.count({ where: { id: { in: req.actor.groupIds }, subjectId: t.subjectId } }))) throw denied("You don't teach this subject.");
}

async function start(req: import("express").Request, t: Target, source: string, name: string, hash: string, sheet: Sheet, tabs: string[], leftOut?: ReturnType<typeof leavers>) {
  if (sheet.truncated) throw bad("This sheet has more than 20,000 rows. Split it and import each part.", "TOO_LARGE");
  const same = await db.importJob.findFirst({ where: { kind: t.kind, fileHash: hash, status: "COMMITTED" }, orderBy: { createdAt: "desc" } });
  if (same && !t.again) throw conflict(`This exact file was already imported on ${same.finishedAt?.toISOString().slice(0, 10)} by ${same.approvedBy}.`, "SAME_FILE");
  const ctx = { firstRow: sheet.firstRow, tab: sheet.name, subjectId: t.subjectId, groupId: t.groupId, ...(leftOut?.prns.length && leftOut.tab !== sheet.name ? { leftOut } : {}) };
  const job = await db.importJob.create({ data: { kind: t.kind, source, fileName: name, fileHash: hash, columns: json(sheet.columns), rows: json(sheet.rows), context: json(ctx), createdBy: req.actor.name, createdById: req.actor.id } });
  await audit(req, "import.upload", "ImportJob", job.id, `Opened ${name} for import`, { rows: sheet.rows.length, source });
  const memory = ((await db.columnMemory.findUnique({ where: { userId_kind: { userId: req.actor.id, kind: t.kind } } }))?.mapping ?? {}) as Record<string, string>, remembered = Object.fromEntries(Object.entries(memory).filter(([, c]) => sheet.columns.includes(c)));
  const samples = Object.fromEntries(sheet.columns.map((c, i) => [c, sheet.rows.slice(0, 40).map((r) => r[i]).filter(Boolean).slice(0, 2)]));
  return { id: job.id, fileName: name, tabs, tab: sheet.name, columns: sheet.columns, samples, rowCount: sheet.rows.length, ...(t.kind === "STUDENTS" ? { fields: STUDENT_FIELDS, suggested: { ...suggestions(sheet.columns), ...remembered } } : { suggested: { prn: remembered.prn ?? suggestions(sheet.columns).prn }, tests: { ...guessTests(sheet.columns), ...Object.fromEntries(Object.entries(remembered).filter(([k]) => k !== "prn")) } }) };
}
/** What a person matched last time is offered first next time. */
const remember = (userId: string, kind: string, mapping: Record<string, string>) => db.columnMemory.upsert({ where: { userId_kind: { userId, kind } }, create: { userId, kind, mapping }, update: { mapping } });
const pick = (sheets: Sheet[], tab?: string | null) => sheets.find((s) => s.name === tab) ?? sheets[0]!;

imports.post("/upload", limit("import", 30, 600), upload.single("file"), async (req, res) => {
  const t = body(target, req);
  await guard(req, t);
  const f = checkFile(req.file, SHEETS), sheets = await readSpreadsheet(req.file!.buffer, f.ext), s = pick(sheets, t.tab);
  res.status(201).json(await start(req, t, "FILE", f.name, sha256(Buffer.concat([req.file!.buffer, Buffer.from(s.name + (t.subjectId ?? "") + (t.groupId ?? ""))])), s, sheets.map((x) => x.name), gone(sheets)));
});
const gone = (sheets: Sheet[]) => { const s = sheets.find((x) => LEFT.test(x.name)); return s && leavers(s.name, [s.columns, ...s.rows]); };
imports.post("/link", limit("import", 30, 600), async (req, res) => {
  const t = body(target.extend({ link: z.string().url().max(2000) }), req);
  await guard(req, t);
  if (/docs\.google\.com\/spreadsheets/.test(t.link)) {
    const g = await outside("GOOGLE", () => readGoogle(t.link, t.tab)), tab = t.kind === "STUDENTS" ? g.tabs.find((x) => LEFT.test(x) && x !== g.tab) : undefined, left = tab ? leavers(tab, (await outside("GOOGLE", () => sheetValues(t.link, tab))).values) : undefined;
    return void res.status(201).json(await start(req, t, "GOOGLE", g.title, sha256(g.hash + g.tab + (t.subjectId ?? "") + (t.groupId ?? "")), g.sheet, g.tabs, left));
  }
  const m = await outside("MICROSOFT", async () => microsoft.readFile(await accessToken("MICROSOFT"), t.link));
  const f = checkFile({ originalname: Buffer.from(m.name).toString("latin1"), buffer: m.data, size: m.data.length } as Express.Multer.File, SHEETS), sheets = await readSpreadsheet(m.data, f.ext), s = pick(sheets, t.tab);
  res.status(201).json(await start(req, t, "MICROSOFT", f.name, sha256(Buffer.concat([m.data, Buffer.from(s.name)])), s, sheets.map((x) => x.name), gone(sheets)));
});

async function mine(req: import("express").Request) {
  const j = await db.importJob.findUnique({ where: { id: param(req) } });
  if (!j || (!req.actor.isAdmin && j.createdById !== req.actor.id)) throw missing("That import");
  return j;
}
imports.post("/:id/preview", allow("students.import", "marks.upload"), async (req, res) => {
  const j = await mine(req);
  if (j.status !== "UPLOADED" && j.status !== "PREVIEWED") throw conflict("This import is finished.");
  if (j.kind === "STUDENTS") {
    if (!can(req.actor, "students.import")) throw denied();
    const b = body(z.object({ mapping: z.record(z.string(), z.string().nullable()), sectionMap: z.record(z.string(), id).default({}), defaultSectionId: id.nullish(), noSection: z.boolean().default(false), fillGroups: z.boolean().default(false) }), req);
    const ctx = { ...(j.context as Context), sectionMap: b.sectionMap, defaultSectionId: b.defaultSectionId, noSection: b.noSection, fillGroups: b.fillGroups };
    const r = await checkStudents(j.columns as string[], j.rows as string[][], b.mapping as Mapping, ctx);
    await remember(req.actor.id, "STUDENTS", Object.fromEntries(Object.entries(b.mapping).filter((e): e is [string, string] => !!e[1])));
    await db.importJob.update({ where: { id: j.id }, data: { mapping: json(b.mapping), context: json(ctx), status: "PREVIEWED", report: json(r.summary) } });
    return void res.json(visible(r));
  }
  const b = body(z.object({ mapping: z.object({ prn: z.string(), assessments: z.record(id, z.string()) }) }), req);
  const r = await checkMarks(req.actor, j.columns as string[], j.rows as string[][], b.mapping as MarksMapping, j.context as unknown as MarksContext);
  const names = new Map((await db.assessment.findMany({ where: { id: { in: Object.keys(b.mapping.assessments) } }, select: { id: true, name: true } })).map((x) => [x.id, x.name])), before = ((await db.columnMemory.findUnique({ where: { userId_kind: { userId: req.actor.id, kind: "MARKS" } } }))?.mapping ?? {}) as Record<string, string>;
  await remember(req.actor.id, "MARKS", { ...before, prn: b.mapping.prn, ...Object.fromEntries(Object.entries(b.mapping.assessments).filter(([k, c]) => c && names.has(k)).map(([k, c]) => [names.get(k)!, c])) });
  await db.importJob.update({ where: { id: j.id }, data: { mapping: json(b.mapping), status: "PREVIEWED", report: json(r.summary) } });
  res.json(r);
});
imports.post("/:id/commit", allow("students.import", "marks.upload"), limit("commit", 20, 600), async (req, res) => {
  const j = await mine(req);
  if (j.kind === "STUDENTS" && !can(req.actor, "students.import")) throw denied();
  res.json(j.kind === "STUDENTS" ? await commitStudents(req, j.id) : await commitMarks(req, j.id));
});
/** Takes back one upload. Whatever has been used since is kept, and named, so nothing with history disappears. */
imports.post("/:id/undo", allow("students.import", "marks.upload"), async (req, res) => {
  const j = await mine(req);
  if (j.kind === "STUDENTS" && !can(req.actor, "students.import")) throw denied();
  if (j.status !== "COMMITTED" || !j.undo) throw conflict("This upload can't be undone.");
  if (j.undoneAt) throw conflict("This upload was already undone.");
  if (j.finishedAt && j.finishedAt < new Date(Date.now() - 14 * 864e5)) throw conflict("Uploads can be undone for 14 days.");
  res.json(await undoImport(req, j));
});
imports.post("/:id/discard", async (req, res) => {
  const j = await mine(req);
  const n = await db.importJob.updateMany({ where: { id: j.id, status: { in: ["UPLOADED", "PREVIEWED"] } }, data: { status: "REJECTED", rows: [], finishedAt: new Date() } });
  if (!n.count) throw conflict("This import is finished.");
  res.json({ ok: true });
});
/** Removes an entry from the history. What it saved stays; it just can't be undone any more. */
imports.delete("/:id", allow("students.import", "marks.upload"), async (req, res) => {
  const j = await mine(req);
  await db.importJob.delete({ where: { id: j.id } });
  await audit(req, "import.remove", "ImportJob", j.id, `Removed "${j.fileName}" from the import history`, { status: j.status, report: j.report });
  res.json({ ok: true });
});
imports.get("/", allow("students.import", "marks.upload"), async (req, res) => {
  const items = await db.importJob.findMany({ where: req.actor.isAdmin ? {} : { createdById: req.actor.id }, select: { id: true, kind: true, source: true, fileName: true, status: true, undoneAt: true, undoneBy: true, report: true, createdBy: true, approvedBy: true, createdAt: true, finishedAt: true }, orderBy: { createdAt: "desc" }, take: 100 });
  res.json({ items });
});
