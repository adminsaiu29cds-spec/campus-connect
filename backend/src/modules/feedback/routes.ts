import { Router } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { studentOnly } from "../../middleware/auth.js";
import { groupName } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { sendFile } from "../../utils/files.js";
import { bad, body, conflict, denied, missing, param } from "../../utils/http.js";
import { exportTable } from "../../utils/spreadsheet.js";
import { notify } from "../notifications/service.js";

/** Students rate each of their teachers. Answers are stored with the teacher and group only, never with the student or a time. */
export const feedback = Router();

const MIN = 3; // a teacher sees their own results only from three answers up, so no single student stands out
export const DEFAULT_QUESTIONS = [
  { id: "clear", label: "Explains the subject clearly", kind: "SCALE", required: true },
  { id: "prepared", label: "Comes prepared and starts on time", kind: "SCALE", required: true },
  { id: "doubts", label: "Answers doubts and is easy to approach", kind: "SCALE", required: true },
  { id: "time", label: "Uses class time well", kind: "SCALE", required: true },
  { id: "overall", label: "Overall, how would you rate this teacher?", kind: "SCALE", required: true },
  { id: "comment", label: "What should this teacher keep doing, or change?", kind: "TEXT", required: false },
] as const;
type Q = { id: string; label: string; kind: "SCALE" | "TEXT"; required: boolean };
const question = z.object({ id: z.string().trim().min(1).max(40).regex(/^[\w-]+$/), label: z.string().trim().min(3).max(200), kind: z.enum(["SCALE", "TEXT"]), required: z.boolean().default(true) });
const qs = (r: { questions: unknown }) => r.questions as Q[];
const isOpen = (r: { closedAt: Date | null; closesAt: Date | null }) => !r.closedAt && (!r.closesAt || r.closesAt > new Date());
const adminOnly = (a: Express.Request["actor"]) => { if (!a.permissions.has("feedback.manage")) throw denied(); }; // the Admin, unless given to someone else
const round = async (id: string) => { const r = await db.feedbackRound.findUnique({ where: { id } }); if (!r) throw missing("That feedback round"); return r; };

/** Each student's teachers this term: one pair per group and teacher. */
export async function pairsOf(studentIds?: string[]) {
  const rows = await db.enrolment.findMany({ where: { status: "ACTIVE", ...(studentIds ? { studentId: { in: studentIds } } : { student: { status: "ACTIVE" } }), group: { status: "ACTIVE", term: { isCurrent: true } } }, select: { studentId: true, student: { select: { userId: true } }, group: { select: { id: true, number: true, kind: true, label: true, subject: { select: { name: true } }, teachers: { where: { endedAt: null }, select: { teacher: { select: { id: true, name: true } } } } } } } });
  return rows.flatMap((e) => e.group.teachers.map((t) => ({ studentId: e.studentId, userId: e.student.userId, groupId: e.group.id, group: groupName(e.group), subject: e.group.subject.name, teacherId: t.teacher.id, teacher: t.teacher.name })));
}

/** One teacher's numbers: per question, the average and how many gave each score; and the written answers. */
function summarise(questions: Q[], answers: { answers: Prisma.JsonValue }[]) {
  const scale = questions.filter((q) => q.kind === "SCALE"), all: number[] = [];
  const per = scale.map((q) => { const xs = answers.map((a) => (a.answers as Record<string, unknown>)[q.id]).filter((v): v is number => typeof v === "number"); all.push(...xs); return { id: q.id, label: q.label, average: xs.length ? Math.round((xs.reduce((n, x) => n + x, 0) / xs.length) * 100) / 100 : null, counts: [1, 2, 3, 4, 5].map((k) => xs.filter((x) => x === k).length) }; });
  const comments = questions.filter((q) => q.kind === "TEXT").flatMap((q) => answers.map((a) => (a.answers as Record<string, unknown>)[q.id]).filter((v): v is string => typeof v === "string" && !!v.trim()).map((text) => ({ question: q.label, text })));
  return { responses: answers.length, average: all.length ? Math.round((all.reduce((n, x) => n + x, 0) / all.length) * 100) / 100 : null, questions: per, comments: comments.sort((x, y) => x.text.localeCompare(y.text)) }; // in no particular order of arrival
}

feedback.get("/questions", (req, res) => { adminOnly(req.actor); res.json({ items: DEFAULT_QUESTIONS }); });

feedback.post("/rounds", async (req, res) => {
  adminOnly(req.actor);
  const b = body(z.object({ title: z.string().trim().min(3).max(140), questions: z.array(question).min(1).max(20).optional(), closesAt: z.coerce.date().nullish(), showTeachers: z.boolean().default(false) }), req);
  const questions = b.questions ?? [...DEFAULT_QUESTIONS];
  if (!questions.some((q) => q.kind === "SCALE")) throw bad("Add at least one rating question.");
  if (new Set(questions.map((q) => q.id)).size !== questions.length) throw bad("Two questions have the same id.");
  if (b.closesAt && b.closesAt <= new Date()) throw bad("The closing time must be in the future.");
  const term = await db.term.findFirst({ where: { isCurrent: true } }); if (!term) throw conflict("Set the current term first, under Settings.", "NO_TERM");
  const r = await db.feedbackRound.create({ data: { title: b.title, termId: term.id, questions, closesAt: b.closesAt ?? null, showTeachers: b.showTeachers, creatorName: req.actor.name } });
  const who = [...new Set((await pairsOf()).map((p) => p.userId))];
  await notify(who, { type: "FEEDBACK", title: `Teacher feedback is open: ${b.title}`, body: "Rate each of your teachers. Your name is never stored with your answers.", link: "/student/feedback", dedupeKey: `feedback:${r.id}` });
  await audit(req, "feedback.open", "FeedbackRound", r.id, `Opened teacher feedback "${b.title}" for ${who.length} students`);
  res.status(201).json({ id: r.id, students: who.length });
});

feedback.get("/rounds", async (req, res) => {
  adminOnly(req.actor);
  const rows = await db.feedbackRound.findMany({ orderBy: { createdAt: "desc" }, include: { term: { select: { name: true } }, _count: { select: { answers: true } } } });
  const students = await db.feedbackDone.groupBy({ by: ["roundId", "studentId"], where: { roundId: { in: rows.map((r) => r.id) } } }), expected = rows.some(isOpen) ? new Set((await pairsOf()).map((p) => p.studentId)).size : null;
  res.json({ items: rows.map((r) => ({ id: r.id, title: r.title, term: r.term.name, open: isOpen(r), closesAt: r.closesAt, closedAt: r.closedAt, showTeachers: r.showTeachers, createdAt: r.createdAt, creatorName: r.creatorName, answers: r._count.answers, students: students.filter((s) => s.roundId === r.id).length, expected: isOpen(r) ? expected : null })) });
});

feedback.get("/rounds/:id", async (req, res) => {
  adminOnly(req.actor);
  const r = await round(param(req)), q = qs(r);
  const answers = await db.feedbackAnswer.findMany({ where: { roundId: r.id }, select: { teacherId: true, groupId: true, answers: true, teacher: { select: { name: true } }, group: { select: { number: true, kind: true, label: true, subject: { select: { name: true } } } } } });
  const teachers = new Map<string, typeof answers>(); for (const a of answers) (teachers.get(a.teacherId) ?? teachers.set(a.teacherId, []).get(a.teacherId)!).push(a);
  const students = (await db.feedbackDone.groupBy({ by: ["studentId"], where: { roundId: r.id } })).length;
  res.json({
    round: { id: r.id, title: r.title, open: isOpen(r), closesAt: r.closesAt, closedAt: r.closedAt, showTeachers: r.showTeachers, questions: q }, students, answers: answers.length,
    teachers: [...teachers].map(([id, list]) => {
      const groups = new Map<string, { name: string; responses: number }>(); for (const a of list) { const g = groups.get(a.groupId) ?? { name: groupName(a.group), responses: 0 }; g.responses++; groups.set(a.groupId, g); }
      return { id, name: list[0]!.teacher.name, ...summarise(q, list), groups: [...groups.values()].map((g) => (g.responses >= MIN ? g : { name: g.name, responses: null })) };
    }).sort((x, y) => x.name.localeCompare(y.name)),
  });
});

feedback.patch("/rounds/:id", async (req, res) => {
  adminOnly(req.actor);
  const r = await round(param(req)), b = body(z.object({ showTeachers: z.boolean().optional(), closesAt: z.coerce.date().nullish() }), req);
  await db.feedbackRound.update({ where: { id: r.id }, data: { ...(b.showTeachers !== undefined ? { showTeachers: b.showTeachers } : {}), ...(b.closesAt !== undefined ? { closesAt: b.closesAt } : {}) } });
  await audit(req, "feedback.update", "FeedbackRound", r.id, `Changed teacher feedback "${r.title}"`, b);
  if (b.showTeachers && !r.showTeachers && !isOpen(r)) await tellTeachers(r.id, r.title);
  res.json({ ok: true });
});
feedback.post("/rounds/:id/close", async (req, res) => {
  adminOnly(req.actor);
  const r = await round(param(req)), closing = isOpen(r);
  await db.feedbackRound.update({ where: { id: r.id }, data: closing ? { closedAt: new Date() } : { closedAt: null, closesAt: r.closesAt && r.closesAt <= new Date() ? null : r.closesAt } });
  await audit(req, closing ? "feedback.close" : "feedback.reopen", "FeedbackRound", r.id, `${closing ? "Closed" : "Opened again"} teacher feedback "${r.title}"`);
  if (closing && r.showTeachers) await tellTeachers(r.id, r.title);
  res.json({ ok: true, open: !closing });
});
feedback.delete("/rounds/:id", async (req, res) => {
  adminOnly(req.actor);
  const r = await round(param(req));
  await db.feedbackRound.delete({ where: { id: r.id } });
  await audit(req, "feedback.delete", "FeedbackRound", r.id, `Deleted teacher feedback "${r.title}" and its answers`);
  res.json({ ok: true });
});
/** Teachers with enough answers hear that their results are ready. */
async function tellTeachers(roundId: string, title: string) {
  const n = await db.feedbackAnswer.groupBy({ by: ["teacherId"], where: { roundId }, _count: { _all: true } }), ok = n.filter((x) => x._count._all >= MIN).map((x) => x.teacherId);
  const users = (await db.teacher.findMany({ where: { id: { in: ok } }, select: { userId: true } })).map((t) => t.userId);
  await notify(users, { type: "FEEDBACK", title: `Your feedback results are ready: ${title}`, body: "Only averages and comments are shown. Nobody's name is stored with them.", link: "/teacher/feedback", dedupeKey: `feedback-results:${roundId}` });
}
feedback.get("/rounds/:id/download", async (req, res) => {
  adminOnly(req.actor);
  const r = await round(param(req)), q = qs(r), scale = q.filter((x) => x.kind === "SCALE");
  const answers = await db.feedbackAnswer.findMany({ where: { roundId: r.id }, select: { teacherId: true, answers: true, teacher: { select: { name: true } } } });
  const by = new Map<string, typeof answers>(); for (const a of answers) (by.get(a.teacherId) ?? by.set(a.teacherId, []).get(a.teacherId)!).push(a);
  const rows = [...by.values()].map((list) => { const s = summarise(q, list); return [list[0]!.teacher.name, s.responses, ...scale.map((x) => s.questions.find((y) => y.id === x.id)?.average ?? ""), s.average ?? "", s.comments.map((c) => c.text).join(" | ")]; }).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  const out = await exportTable({ title: r.title, subtitle: `Ratings from 1 to 5. ${answers.length} answers. No student names are stored.`, columns: ["Teacher", "Answers", ...scale.map((x) => x.label), "Overall", "Comments"], rows }, req.query.format === "csv" ? "csv" : "xlsx");
  await audit(req, "feedback.download", "FeedbackRound", r.id, `Downloaded teacher feedback "${r.title}"`);
  sendFile(res, out.data, out.name, out.mime);
});

// ── Students ──
feedback.get("/mine", studentOnly, async (req, res) => {
  const sid = req.actor.studentId!, rounds = (await db.feedbackRound.findMany({ where: { closedAt: null, term: { isCurrent: true } }, orderBy: { createdAt: "desc" } })).filter(isOpen);
  if (!rounds.length) return void res.json({ items: [] });
  const [pairs, done] = await Promise.all([pairsOf([sid]), db.feedbackDone.findMany({ where: { studentId: sid, roundId: { in: rounds.map((r) => r.id) } } })]);
  const key = (x: { roundId?: string; groupId: string; teacherId: string }, roundId: string) => `${roundId}|${x.groupId}|${x.teacherId}`, finished = new Set(done.map((d) => key(d, d.roundId)));
  res.json({ items: rounds.map((r) => ({ id: r.id, title: r.title, closesAt: r.closesAt, questions: qs(r), items: pairs.map((p) => ({ groupId: p.groupId, teacherId: p.teacherId, teacher: p.teacher, subject: p.subject, group: p.group, done: finished.has(key(p, r.id)) })).sort((x, y) => x.subject.localeCompare(y.subject) || x.teacher.localeCompare(y.teacher)) })) });
});
feedback.post("/rounds/:id/answer", studentOnly, async (req, res) => {
  const r = await round(param(req)), sid = req.actor.studentId!, q = qs(r);
  if (!isOpen(r)) throw conflict("This feedback has closed.", "CLOSED");
  const b = body(z.object({ groupId: z.string().min(1), teacherId: z.string().min(1), answers: z.record(z.string(), z.union([z.number(), z.string().max(1000)])) }), req);
  if (!(await pairsOf([sid])).some((p) => p.groupId === b.groupId && p.teacherId === b.teacherId)) throw denied("You can only give feedback on your own teachers.");
  const clean: Record<string, number | string> = {};
  for (const x of q) {
    const v = b.answers[x.id];
    if (x.kind === "SCALE") { if (v === undefined || v === "") { if (x.required) throw bad(`Rate "${x.label}".`); continue; } if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 5) throw bad(`Rate "${x.label}" from 1 to 5.`); clean[x.id] = v; }
    else { const t = typeof v === "string" ? v.trim() : ""; if (!t) { if (x.required) throw bad(`Answer "${x.label}".`); continue; } clean[x.id] = t.slice(0, 1000); }
  }
  try {
    await db.$transaction([db.feedbackDone.create({ data: { roundId: r.id, studentId: sid, groupId: b.groupId, teacherId: b.teacherId } }), db.feedbackAnswer.create({ data: { roundId: r.id, groupId: b.groupId, teacherId: b.teacherId, answers: clean } })]);
  } catch (e) { if ((e as { code?: string }).code === "P2002") throw conflict("You've already given feedback on this teacher.", "DONE"); throw e; }
  res.status(201).json({ ok: true }); // no audit entry: it would tie the student to the answer
});

// ── Teachers ──
feedback.get("/teacher", async (req, res) => {
  const tid = req.actor.teacherId; if (!tid) throw denied();
  const rounds = (await db.feedbackRound.findMany({ where: { showTeachers: true }, orderBy: { createdAt: "desc" } })).filter((r) => !isOpen(r));
  const answers = await db.feedbackAnswer.findMany({ where: { teacherId: tid, roundId: { in: rounds.map((r) => r.id) } }, select: { roundId: true, answers: true } });
  res.json({ min: MIN, items: rounds.map((r) => { const list = answers.filter((a) => a.roundId === r.id); return { id: r.id, title: r.title, closedAt: r.closedAt ?? r.closesAt, ...(list.length >= MIN ? summarise(qs(r), list) : { responses: list.length, tooFew: true }) }; }).filter((x) => x.responses > 0) });
});
