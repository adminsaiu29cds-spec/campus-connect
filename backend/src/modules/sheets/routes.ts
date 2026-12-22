import { Router, type Request } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { groupName, teachGroup } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { body, conflict, denied, id, missing, param, query } from "../../utils/http.js";
import { outside } from "../integrations/service.js";
import { acceptMarks, answerGone, checkSheet, readGoogle } from "./service.js";

/** Google Sheets that stay connected. Teachers connect their own marks; Admin connects the student list. */
export const sheets = Router();
sheets.use(allow("marks.upload", "students.import"));
async function mine(req: Request) {
  const l = await db.sheetLink.findUnique({ where: { id: param(req) } });
  if (!l || (!req.actor.isAdmin && (l.kind !== "MARKS" || !req.actor.groupIds.includes(l.groupId ?? "")))) throw missing("That sheet");
  return l;
}
const view = async (l: Awaited<ReturnType<typeof mine>>) => {
  const { cells: _c, tests: _t, ...pending } = (l.pending ?? {}) as Record<string, unknown>, g = l.groupId ? await db.subjectGroup.findUnique({ where: { id: l.groupId }, include: { subject: true } }) : null;
  return { id: l.id, kind: l.kind, groupId: l.groupId, group: g && groupName(g), url: l.url, tab: l.tab, title: l.title, auto: l.auto, status: l.status, message: l.message, lastCheckedAt: l.lastCheckedAt, lastChangedAt: l.lastChangedAt, pending: Object.keys(pending).length ? pending : null };
};
sheets.get("/", async (req, res) => {
  const { groupId } = query(z.object({ groupId: id.optional() }), req), a = req.actor;
  const rows = await db.sheetLink.findMany({ where: { groupId, ...(a.isAdmin ? {} : { kind: "MARKS", groupId: groupId && a.groupIds.includes(groupId) ? groupId : { in: a.groupIds } }) }, orderBy: { createdAt: "asc" } });
  const google = await db.integration.findUnique({ where: { kind: "GOOGLE" }, select: { accountEmail: true, status: true } });
  res.json({ items: await Promise.all(rows.map(view)), account: google?.status === "CONNECTED" ? google.accountEmail : null });
});
const text = z.string().min(1).max(300);
sheets.post("/", limit("sheet", 20, 600), async (req, res) => {
  const b = body(z.object({ kind: z.enum(["MARKS", "STUDENTS"]), groupId: id.nullish(), url: z.string().url().max(2000), tab: z.string().max(120).nullish(), auto: z.boolean().default(false), mapping: z.union([z.object({ prn: text, tests: z.record(text, text) }), z.object({ columns: z.record(text, text.nullable()), sectionMap: z.record(text, id).optional(), defaultSectionId: id.nullish(), noSection: z.boolean().optional(), fillGroups: z.boolean().optional() })]) }), req);
  if (!/docs\.google\.com\/spreadsheets/.test(b.url)) throw conflict("Only Google Sheets can stay connected.", "NOT_GOOGLE");
  if (b.kind === "STUDENTS" && !req.actor.isAdmin) throw denied();
  if (b.kind === "MARKS") await teachGroup(req.actor, b.groupId ?? "none");
  const g = await outside("GOOGLE", () => readGoogle(b.url, b.tab)), groupId = b.kind === "MARKS" ? b.groupId! : null;
  await db.sheetLink.deleteMany({ where: { kind: b.kind, groupId } });
  const l = await db.sheetLink.create({ data: { kind: b.kind, groupId, ownerId: req.actor.id, url: b.url, tab: g.tab, title: g.title, auto: b.auto, mapping: b.mapping } });
  await audit(req, "sheet.connect", "SheetLink", l.id, `Connected the Google Sheet "${g.title}"${b.kind === "STUDENTS" ? " as the student list" : ""}`, { groupId });
  await checkSheet(l.id);
  res.status(201).json(await view((await db.sheetLink.findUniqueOrThrow({ where: { id: l.id } }))));
});
sheets.patch("/:id", async (req, res) => {
  const l = await mine(req), b = body(z.object({ auto: z.boolean() }), req);
  await db.sheetLink.update({ where: { id: l.id }, data: { auto: b.auto } });
  await audit(req, "sheet.auto", "SheetLink", l.id, b.auto ? `Changes in "${l.title}" now go to students automatically` : `Changes in "${l.title}" now wait for the teacher`);
  res.json({ ok: true });
});
sheets.post("/:id/check", limit("sheet-check", 30, 600), async (req, res) => { const l = await mine(req); await db.sheetLink.update({ where: { id: l.id }, data: { signature: l.status === "WAITING" ? l.signature : null } }); await checkSheet(l.id); res.json(await view(await mine(req))); });
sheets.post("/:id/accept", async (req, res) => { const l = await mine(req), b = body(z.object({ send: z.boolean().default(true) }), req); if (l.kind !== "MARKS") throw conflict("This isn't a marks sheet."); res.json(await acceptMarks(l.id, { actor: req.actor, ip: req.ip }, b.send)); });
sheets.post("/:id/gone", async (req, res) => { const l = await mine(req), b = body(z.object({ withdraw: z.array(id).max(2000) }), req); if (!req.actor.isAdmin || l.kind !== "STUDENTS") throw denied(); res.json(await answerGone(l.id, { actor: req.actor, ip: req.ip }, b.withdraw)); });
/** Leaves what is waiting out, and doesn't ask about it again unless the sheet changes there. */
sheets.post("/:id/ignore", async (req, res) => {
  const l = await mine(req), p = l.pending as { cells?: Record<string, string> } | null; if (!p?.cells) throw conflict("There's nothing waiting from this sheet.", "NOTHING_TO_DO");
  if (l.pendingJobId) await db.importJob.updateMany({ where: { id: l.pendingJobId, status: "PREVIEWED" }, data: { status: "REJECTED", rows: [], finishedAt: new Date() } });
  await db.sheetLink.update({ where: { id: l.id }, data: { status: "OK", message: "The last changes were left out.", snapshot: p.cells, pending: {}, pendingJobId: null } });
  await audit(req, "sheet.ignore", "SheetLink", l.id, `Left out the waiting changes from "${l.title}"`); res.json({ ok: true });
});
sheets.delete("/:id", async (req, res) => { const l = await mine(req); await db.sheetLink.delete({ where: { id: l.id } }); await audit(req, "sheet.disconnect", "SheetLink", l.id, `Disconnected the Google Sheet "${l.title}". Marks and students already saved stay.`); res.json({ ok: true }); });
