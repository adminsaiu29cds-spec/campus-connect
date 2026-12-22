import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { limit } from "../../middleware/security.js";
import { groupName, groupScope, studentScope, type Actor } from "../../utils/access.js";
import { body } from "../../utils/http.js";
import { localDate, addDays, dayStr } from "../../utils/time.js";
import { countable, noCounts, percentage, perStudent, studentSubjects, add } from "../attendance/service.js";
import { studentResults } from "../marks/service.js";
import { classesBetween, studentGroupIds, teacherClasses } from "../timetable/service.js";

export const chatbot = Router();
import { howTo, lookup, MORE, PERSON, type Intent, type Reply } from "./more.js";
import { log as logger } from "../../middleware/security.js";
const home = (a: Actor) => (a.isAdmin ? "/admin" : a.coordinatorId ? "/coordinator" : a.teacherId ? "/teacher" : "/student");

/**
 * Fixed questions, each tied to one read-only query that uses the same access scopes as every screen.
 * The typed text only chooses the question. It never becomes part of a query, and nothing here can write.
 */
const INTENTS: Intent[] = [
  { ask: "How do I request an attendance correction?", words: /correct|wrong.*attend|attend.*wrong|marked absent|fix.*attend/, roles: ["STUDENT"], run: async () => ({ text: "Open Attendance, find the class, and choose Request correction. Say what happened. Your coordinator decides, and you'll get a notification.", link: { label: "Open Attendance", href: "/student/attendance" } }) },
  { ask: "What is my attendance?", words: /attend|present|absent|shortage|percent/, roles: ["STUDENT"], run: async (a) => {
    const r = await studentSubjects(a.studentId!, a);
    return r.overall.percent === null ? { text: "No attendance has been recorded for you yet." } : { text: `Your overall attendance is ${r.overall.percent}%.`, items: r.subjects.map((s) => `${s.subject}: ${s.percent ?? "–"}% (${s.attended} of ${s.eligible})`), link: { label: "Open Attendance", href: "/student/attendance" } };
  } },
  { ask: "What is my timetable today?", words: /time ?table|schedule|class(es)?\b.*(today|tomorrow)|today|tomorrow|next class/, roles: ["STUDENT", "TEACHER"], run: async (a, q) => {
    const d = /tomorrow/.test(q) ? addDays(localDate(), 1) : localDate(), when = /tomorrow/.test(q) ? "tomorrow" : "today";
    const c = a.studentId ? await classesBetween(await studentGroupIds(a.studentId), d, 1) : await teacherClasses(a.teacherId!, d, 1);
    return { text: c.length ? `You have ${c.length} class${c.length === 1 ? "" : "es"} ${when}.` : `You have no classes ${when}.`, items: c.map((x) => `${x.startTime}–${x.endTime}: ${x.subject}, Group ${x.groupNumber}${x.room ? `, ${x.room}` : ""}${x.change ? ` (${x.change.note.toLowerCase()})` : ""}`), link: { label: "Open Timetable", href: `${home(a)}/timetable` } };
  } },
  { ask: "Who are my teachers?", words: /who.*(teach|professor|faculty|sir|madam)|my (teacher|professor)s?/, roles: ["STUDENT"], run: async (a) => {
    const g = await db.subjectGroup.findMany({ where: { AND: [groupScope(a), { status: "ACTIVE" }] }, include: { subject: true, teachers: { where: { endedAt: null }, include: { teacher: { select: { name: true } } } } } });
    return { text: g.length ? "Here is who teaches each of your groups." : "You aren't enrolled in any groups yet.", items: g.map((x) => `${groupName(x)}: ${x.teachers.map((t) => t.teacher.name).join(", ") || "not assigned yet"}`) };
  } },
  { ask: "What subjects am I enrolled in?", words: /subject|enrol|elective|course/, roles: ["STUDENT"], run: async (a) => {
    const g = await db.subjectGroup.findMany({ where: { AND: [groupScope(a), { status: "ACTIVE" }] }, include: { subject: true } });
    return { text: g.length ? `You're in ${g.length} group${g.length === 1 ? "" : "s"}.` : "You aren't enrolled in any groups yet.", items: g.map(groupName), link: { label: "Open Subjects", href: "/student/subjects" } };
  } },
  { ask: "What are my published marks?", words: /mark|result|grade|sgpa|cgpa|score/, roles: ["STUDENT"], run: async (a) => {
    const r = await studentResults(a.studentId!, { publishedOnly: true }), items = r.subjects.flatMap((s) => s.assessments.map((m) => `${s.subject}, ${m.name}: ${m.score ?? m.status?.toLowerCase()} of ${m.max}`));
    return { text: items.length ? [`Here are your published marks.`, r.sgpa !== null && `SGPA ${r.sgpa}.`, r.cgpa !== null && `CGPA ${r.cgpa}.`].filter(Boolean).join(" ") : "No marks have been published for you yet.", items, link: { label: "Open Marks", href: "/student/marks" } };
  } },
  { ask: "Which assignments are pending?", words: /assignment|homework|submission|deadline|due/, roles: ["STUDENT", "TEACHER"], run: async (a) => {
    if (a.studentId) { const x = await db.assignment.findMany({ where: { group: groupScope(a), cancelled: false, dueAt: { gte: new Date() }, submissions: { none: { studentId: a.studentId } } }, include: { group: { include: { subject: true } } }, orderBy: { dueAt: "asc" } }); return { text: x.length ? `You have ${x.length} to hand in.` : "Nothing is waiting to be handed in.", items: x.map((i) => `${i.title} (${i.group.subject.name}), due ${localDate(i.dueAt)}`), link: { label: "Open Assignments", href: "/student/assignments" } }; }
    const n = await db.submission.count({ where: { reviewedAt: null, assignment: { groupId: { in: a.groupIds } } } });
    return { text: n ? `${n} submission${n === 1 ? " is" : "s are"} waiting for your review.` : "You have nothing left to review.", link: { label: "Open Assignments", href: "/teacher/assignments" } };
  } },
  { ask: "When are my exams?", words: /exam|hall ticket/, roles: ["STUDENT"], run: async (a) => {
    const x = await db.exam.findMany({ where: { term: { isCurrent: true }, date: { gte: new Date(localDate()) }, subject: { groups: { some: groupScope(a) } } }, include: { subject: true }, orderBy: { date: "asc" } });
    return { text: x.length ? "Your upcoming exams:" : "No exams are scheduled for your subjects yet.", items: x.map((e) => `${e.subject.name}, ${e.title}: ${dayStr(e.date)} at ${e.startTime}${e.room ? `, ${e.room}` : ""}`), link: { label: "Open Exams", href: "/student/exams" } };
  } },
  { ask: "What announcements are relevant to me?", words: /announce|notice|news/, roles: ["STUDENT", "TEACHER", "COORDINATOR", "ADMIN"], run: async (a) => {
    const n = await db.notification.findMany({ where: { userId: a.id, announcement: { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }, orderBy: { createdAt: "desc" }, take: 5 });
    return { text: n.length ? "Your latest announcements:" : "You have no current announcements.", items: n.map((x) => x.title), link: { label: "Open Announcements", href: "/announcements" } };
  } },
  { ask: "Which groups do I teach?", words: /group|teach|class|subject/, roles: ["TEACHER"], run: async (a) => {
    const g = await db.subjectGroup.findMany({ where: { id: { in: a.groupIds }, status: "ACTIVE" }, include: { subject: true, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } } });
    return { text: g.length ? `You teach ${g.length} group${g.length === 1 ? "" : "s"}.` : "No groups are assigned to you yet.", items: g.map((x) => `${groupName(x)}: ${x._count.enrolments} students`), link: { label: "Open My groups", href: "/teacher/groups" } };
  } },
  { ask: "Who is short of attendance?", words: /shortage|short|low attend|below|attend/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], run: async (a) => {
    const by = await perStudent(countable(a)), pct = await percentage(), { policies } = await import("../../config/settings.js"), t = (await policies())["attendance.threshold"];
    const low = [...by].map(([id, c]) => ({ id, p: pct(c).percent })).filter((x) => x.p !== null && x.p < t).sort((x, y) => x.p! - y.p!), all = noCounts(); for (const c of by.values()) add(all, c);
    const names = new Map((await db.student.findMany({ where: { AND: [{ id: { in: low.slice(0, 10).map((l) => l.id) } }, studentScope(a)] }, select: { id: true, fullName: true, prn: true } })).map((s) => [s.id, s]));
    return { text: by.size ? `${low.length} of ${by.size} students are below ${t}%. Overall attendance is ${pct(all).percent}%.` : "No attendance has been recorded yet.", items: low.slice(0, 10).flatMap((l) => names.has(l.id) ? [`${names.get(l.id)!.fullName} (${names.get(l.id)!.prn}): ${l.p}%`] : []), link: { label: "Open Reports", href: `${home(a)}/reports` } };
  } },
  { ask: "How many students are there?", words: /how many|total|count|student/, roles: ["COORDINATOR", "ADMIN"], run: async (a) => {
    const s = await db.homeSection.findMany({ where: a.isAdmin ? {} : { id: { in: a.sectionIds } }, orderBy: { number: "asc" }, include: { _count: { select: { students: { where: { status: "ACTIVE" } } } } } });
    return { text: `${s.reduce((n, x) => n + x._count.students, 0)} active students.`, items: s.map((x) => `${x.name}: ${x._count.students}`) };
  } },
  { ask: "What is waiting for a decision?", words: /pending|waiting|approve|request|decision/, roles: ["COORDINATOR", "ADMIN"], run: async (a) => {
    const mine = a.isAdmin ? {} : { student: { homeSectionId: { in: a.sectionIds } } };
    const [c, l, f] = await Promise.all([db.correctionRequest.count({ where: { status: "PENDING", ...mine } }), db.leaveRequest.count({ where: { status: "PENDING", ...mine } }), db.suspiciousFlag.count({ where: { status: "OPEN", ...mine } })]);
    return { text: "Waiting now:", items: [`${c} attendance corrections`, `${l} leave requests`, `${f} attendance flags`], link: { label: "Open Requests", href: `${home(a)}/requests` } };
  } },
];
INTENTS.push(...MORE);
const forMe = (a: Actor) => INTENTS.filter((i) => i.roles.some((r) => a.roles.includes(r)));
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9@.\s'-]/g, " ").replace(/\s+/g, " ").trim();
const STOP = new Set(["what", "is", "my", "the", "a", "an", "are", "i", "me", "of", "in", "for", "to", "do", "how", "which", "who", "when", "where", "can", "have", "has", "there", "any", "please", "tell", "show", "and", "or", "it", "on", "at", "be", "yet"]);
/** The closest offered questions, by words in common: for a typo or an unusual way of asking. */
function closest(list: Intent[], q: string) {
  const w = new Set(squash(q).split(" ").filter((x) => x.length > 2 && !STOP.has(x)).map((x) => x.replace(/s$/, "")));
  return list.map((i) => ({ i, n: squash(i.ask).split(" ").filter((x) => w.has(x.replace(/s$/, ""))).length, of: w.size })).filter((x) => x.n).sort((x, y) => y.n - x.n);
}
/** Only a close guess is answered straight away: most of the asker's own words must be in the question. Otherwise the asker chooses. */
const sure = (x: { n: number; of: number } | undefined) => !!x && x.n >= 2 && x.n * 2 >= x.of;

chatbot.get("/", async (req, res) => void res.json({ questions: forMe(req.actor).map((i) => i.ask) }));
chatbot.post("/", limit("chat", 40, 60), async (req, res) => {
  const { message } = body(z.object({ message: z.string().trim().min(1).max(300) }), req), q = message.toLowerCase(), list = forMe(req.actor);
  if (/\b(change|update|edit|delete|remove|set|mark me|make me|increase)\b/.test(q) && !/how|correct/.test(q)) return void res.json({ text: "I can only look things up. I can't change marks, attendance or enrolments. Use the matching page, where the right person approves the change." });
  try {
    const exact = list.find((i) => i.ask.toLowerCase() === q);
    if (exact) return void res.json(await exact.run(req.actor, q));
    const how = howTo(req.actor, squash(q)); if (how) return void res.json(how);
    if (!req.actor.studentId && PERSON.test(q)) { const one = await lookup(req.actor, q); if (one) return void res.json(one); }
    // The most specific match wins: "attendance not taken" is about missed classes, not about attendance in general.
    const guess = closest(list, q)[0], hit = list.map((i) => ({ i, n: q.match(i.words)?.[0].length ?? 0 })).filter((x) => x.n).sort((x, y) => y.n - x.n)[0]?.i ?? (sure(guess) ? guess!.i : undefined);
    if (hit) return void res.json(await hit.run(req.actor, q));
    const near = closest(list, q).slice(0, 4).map((x) => x.i.ask);
    res.json({ text: "I'm not sure what you mean, so I don't have an answer for that. Try asking one of these:", items: near.length ? near : list.slice(0, 6).map((i) => i.ask) });
  } catch (e) {
    // A lookup that fails must never look like a broken page: say what to do instead.
    logger.error({ err: e, q: q.slice(0, 80) }, "assistant answer failed");
    res.json({ text: "I couldn't look that up just now. Try again in a moment, or open the page from the menu." });
  }
});
