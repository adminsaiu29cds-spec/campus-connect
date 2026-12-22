import { Router } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { audit } from "../../utils/audit.js";
import { sendFile } from "../../utils/files.js";
import { bad, body, conflict, missing, param } from "../../utils/http.js";
import { exportTable } from "../../utils/spreadsheet.js";
import { audience, label, TARGETS } from "../announcements/routes.js";
import { notify } from "../notifications/service.js";

/** Forms staff make for students or staff: questions, who must answer, and until when. Answers can be downloaded. */
export const forms = Router();
const KINDS = ["SHORT", "LONG", "CHOICE", "CHECKBOXES", "NUMBER", "DATE", "SCALE"] as const;
const question = z.object({ id: z.string().min(1).max(40), label: z.string().trim().min(1, "Every question needs a question.").max(300), kind: z.enum(KINDS), options: z.array(z.string().trim().min(1).max(200)).max(30).default([]), required: z.boolean().default(false) })
  .refine((q) => !["CHOICE", "CHECKBOXES"].includes(q.kind) || q.options.length >= 2, "A choice question needs at least two options.");
type Question = z.infer<typeof question>;
const qs = (f: { questions: Prisma.JsonValue }) => f.questions as unknown as Question[];
const isOpen = (f: { closedAt: Date | null; closesAt: Date | null }) => !f.closedAt && (!f.closesAt || f.closesAt > new Date());
const owns = (a: Express.Request["actor"], f: { creatorId: string | null }) => a.isAdmin || f.creatorId === a.id;

forms.post("/", allow("announcements.send"), limit("form", 30, 3600), async (req, res) => {
  const b = body(z.object({ title: z.string().trim().min(2).max(140), description: z.string().trim().max(2000).nullish(), questions: z.array(question).min(1, "Add at least one question.").max(60), targets: z.array(z.object({ type: z.enum(TARGETS), refId: z.string().max(60).nullish() })).min(1, "Choose who should answer.").max(50), anonymous: z.boolean().default(false), closesAt: z.string().datetime({ offset: true }).nullish(), sendEmail: z.boolean().default(true) }), req);
  if (new Set(b.questions.map((q) => q.id)).size !== b.questions.length) throw bad("Two questions have the same id.");
  if (b.closesAt && new Date(b.closesAt) <= new Date()) throw bad("The closing time must be in the future.");
  const labels: string[] = []; for (const t of b.targets) labels.push(await label(req.actor, t));
  const who = (await audience(b.targets)).filter((x) => x !== req.actor.id);
  if (!who.length) throw bad("Nobody would get this form. If you chose a group, add its students first.", "NOBODY");
  const f = await db.form.create({ data: { title: b.title, description: b.description ?? null, creatorId: req.actor.id, creatorName: req.actor.name, questions: b.questions as unknown as Prisma.InputJsonValue, audience: labels, recipientIds: who, anonymous: b.anonymous, closesAt: b.closesAt ? new Date(b.closesAt) : null } });
  const by = b.closesAt ? ` Please answer by ${new Date(b.closesAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}.` : "";
  await notify(who, { type: "FORM", title: `Please fill in: ${b.title}`, body: `From ${req.actor.name}.${by}`, link: `/forms/${f.id}`, dedupeKey: `form:${f.id}`, email: b.sendEmail });
  await audit(req, "form.create", "Form", f.id, `Sent the form "${b.title}" to ${labels.join(", ")} (${who.length} people)`);
  res.status(201).json({ id: f.id, people: who.length });
});

/** Forms waiting for you, and the forms you made with how many have answered. */
forms.get("/", async (req, res) => {
  const a = req.actor;
  const [mine, made] = await Promise.all([
    db.form.findMany({ where: { recipientIds: { has: a.id } }, orderBy: { createdAt: "desc" }, take: 100, include: { responses: { where: { userId: a.id }, select: { updatedAt: true } } } }),
    a.permissions.has("announcements.send") ? db.form.findMany({ where: a.isAdmin ? {} : { creatorId: a.id }, orderBy: { createdAt: "desc" }, take: 200, include: { _count: { select: { responses: true } } } }) : [],
  ]);
  res.json({
    toAnswer: mine.map((f) => ({ id: f.id, title: f.title, from: f.creatorName, createdAt: f.createdAt, closesAt: f.closesAt, open: isOpen(f), answeredAt: f.responses[0]?.updatedAt ?? null })),
    made: made.map((f) => ({ id: f.id, title: f.title, audience: f.audience, createdAt: f.createdAt, closesAt: f.closesAt, open: isOpen(f), answers: f._count.responses, people: f.recipientIds.length, mine: f.creatorId === a.id, by: f.creatorName })),
  });
});

async function open(req: import("express").Request) {
  const f = await db.form.findUnique({ where: { id: param(req) } });
  if (!f || (!owns(req.actor, f) && !f.recipientIds.includes(req.actor.id))) throw missing("That form");
  return f;
}
/** People who may see the answers by name: not for an anonymous form. */
async function names(ids: string[]) {
  const u = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, student: { select: { prn: true, homeSection: { select: { number: true } } } } } });
  return new Map(u.map((x) => [x.id, { name: x.name, who: x.student ? `${x.student.prn}${x.student.homeSection ? `, Section ${x.student.homeSection.number}` : ""}` : x.email ?? "" }]));
}
const show = (q: Question, v: unknown) => (v === undefined || v === null || v === "" ? "" : Array.isArray(v) ? v.join(", ") : String(v));

forms.get("/:id", async (req, res) => {
  const f = await open(req), mine = await db.formResponse.findUnique({ where: { formId_userId: { formId: f.id, userId: req.actor.id } } });
  const base = { id: f.id, title: f.title, description: f.description, from: f.creatorName, questions: qs(f), anonymous: f.anonymous, closesAt: f.closesAt, open: isOpen(f), audience: f.audience, mayAnswer: f.recipientIds.includes(req.actor.id), myAnswers: mine?.answers ?? null, answeredAt: mine?.updatedAt ?? null };
  if (!owns(req.actor, f)) return void res.json(base);
  const rs = await db.formResponse.findMany({ where: { formId: f.id }, orderBy: { updatedAt: "desc" } }), who = f.anonymous ? new Map() : await names(rs.map((r) => r.userId));
  // A count for each option of a choice question; every answer for the others.
  const summary = qs(f).map((q) => {
    const vals = rs.map((r) => (r.answers as Record<string, unknown>)[q.id]).filter((v) => v !== undefined && v !== null && v !== "");
    if (["CHOICE", "CHECKBOXES", "SCALE"].includes(q.kind)) { const opts = q.kind === "SCALE" ? ["1", "2", "3", "4", "5"] : q.options; return { id: q.id, counts: opts.map((o) => ({ option: o, n: vals.filter((v) => (Array.isArray(v) ? v.includes(o) : String(v) === o)).length })), answered: vals.length }; }
    return { id: q.id, answered: vals.length };
  });
  res.json({ ...base, owner: true, people: f.recipientIds.length, answered: rs.length, waiting: f.anonymous ? null : (await names(f.recipientIds.filter((x) => !rs.some((r) => r.userId === x)).slice(0, 300))).size, summary, responses: rs.slice(0, 500).map((r) => ({ id: r.id, at: r.updatedAt, ...(f.anonymous ? {} : who.get(r.userId) ?? { name: "Someone", who: "" }), answers: r.answers })) });
});

forms.post("/:id/answer", limit("answer", 30, 600), async (req, res) => {
  const f = await open(req); if (!f.recipientIds.includes(req.actor.id)) throw missing("That form");
  if (!isOpen(f)) throw conflict("This form is closed now.", "CLOSED");
  const raw = body(z.object({ answers: z.record(z.string(), z.union([z.string().max(5000), z.array(z.string().max(200)).max(30), z.number()]).nullable()) }), req).answers, out: Record<string, unknown> = {};
  for (const q of qs(f)) {
    let v = raw[q.id]; if (typeof v === "string") v = v.trim();
    const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
    if (empty) { if (q.required) throw bad(`Answer "${q.label}".`, "REQUIRED"); continue; }
    if (q.kind === "CHOICE" && (typeof v !== "string" || !q.options.includes(v))) throw bad(`Choose one of the options for "${q.label}".`);
    if (q.kind === "CHECKBOXES" && (!Array.isArray(v) || v.some((x) => !q.options.includes(x)))) throw bad(`Choose from the options for "${q.label}".`);
    if (q.kind === "NUMBER" && !Number.isFinite(Number(v))) throw bad(`"${q.label}" needs a number.`);
    if (q.kind === "SCALE" && !["1", "2", "3", "4", "5"].includes(String(v))) throw bad(`Choose 1 to 5 for "${q.label}".`);
    if (q.kind === "DATE" && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad(`"${q.label}" needs a date.`);
    if (["SHORT", "LONG", "DATE"].includes(q.kind) && typeof v !== "string") throw bad(`"${q.label}" needs text.`);
    out[q.id] = q.kind === "NUMBER" ? Number(v) : q.kind === "SCALE" ? String(v) : v;
  }
  await db.formResponse.upsert({ where: { formId_userId: { formId: f.id, userId: req.actor.id } }, create: { formId: f.id, userId: req.actor.id, answers: out as Prisma.InputJsonValue }, update: { answers: out as Prisma.InputJsonValue } });
  await db.notification.updateMany({ where: { userId: req.actor.id, dedupeKey: `form:${f.id}`, readAt: null }, data: { readAt: new Date() } });
  res.json({ ok: true });
});

forms.get("/:id/download", async (req, res) => {
  const f = await open(req); if (!owns(req.actor, f)) throw missing("That form");
  const rs = await db.formResponse.findMany({ where: { formId: f.id }, orderBy: { createdAt: "asc" } }), who = f.anonymous ? new Map() : await names(rs.map((r) => r.userId)), q = qs(f);
  const out = await exportTable({ title: f.title, subtitle: `${rs.length} of ${f.recipientIds.length} answered${f.anonymous ? ", anonymous" : ""}`, columns: [...(f.anonymous ? [] : ["Name", "PRN or email"]), "Answered at", ...q.map((x) => x.label)], rows: rs.map((r) => [...(f.anonymous ? [] : [who.get(r.userId)?.name ?? "", who.get(r.userId)?.who ?? ""]), r.updatedAt.toISOString().replace("T", " ").slice(0, 16), ...q.map((x) => show(x, (r.answers as Record<string, unknown>)[x.id]))]) }, req.query.format === "csv" ? "csv" : "xlsx");
  await audit(req, "form.download", "Form", f.id, `Downloaded the answers to "${f.title}"`);
  sendFile(res, out.data, out.name, out.mime);
});

forms.post("/:id/close", async (req, res) => {
  const f = await open(req); if (!owns(req.actor, f)) throw missing("That form");
  await db.form.update({ where: { id: f.id }, data: { closedAt: f.closedAt ? null : new Date() } });
  await audit(req, f.closedAt ? "form.reopen" : "form.close", "Form", f.id, `${f.closedAt ? "Opened again" : "Closed"} "${f.title}"`); res.json({ ok: true, open: !!f.closedAt });
});
forms.delete("/:id", async (req, res) => {
  const f = await open(req); if (!owns(req.actor, f)) throw missing("That form");
  const n = await db.formResponse.count({ where: { formId: f.id } });
  await db.$transaction(async (tx) => { await tx.notification.deleteMany({ where: { dedupeKey: `form:${f.id}` } }); await tx.form.delete({ where: { id: f.id } }); await audit(req, "form.delete", "Form", f.id, `Deleted the form "${f.title}" and its ${n} answers`, undefined, tx); });
  res.json({ ok: true });
});
