import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { groupName, studentScope, type Actor } from "../../utils/access.js";
import { addDays, dayStr, localDate, localTime } from "../../utils/time.js";
import { missedClasses } from "../attendance/routes.js";
import { room, studentSubjects } from "../attendance/service.js";
import { mailVia } from "../notifications/service.js";
import { classesBetween, studentGroupIds, teacherClasses } from "../timetable/service.js";

export type Who = "STUDENT" | "TEACHER" | "COORDINATOR" | "ADMIN";
export interface Reply { text: string; items?: string[]; link?: { label: string; href: string } }
export interface Intent { ask: string; words: RegExp; roles: Who[]; run: (a: Actor, q: string) => Promise<Reply> }

const home = (a: Actor) => (a.isAdmin ? "/admin" : a.coordinatorId ? "/coordinator" : a.teacherId ? "/teacher" : "/student");
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const nice = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
/** A PRN or a college email typed in the question: staff ask about one student this way. */
export const PERSON = /\b(\d{9,12}|[a-z]{2,6}\d{2,}|[\w.+-]+@[\w.-]+\.[a-z]{2,})\b/i;


export const MORE: Intent[] = [
  // ── Students ──
  { ask: "How many classes can I miss?", words: /\b(miss|skip|bunk|absent more|need to attend|attend more|reach|safe)\b/, roles: ["STUDENT"], run: async (a) => {
    const [r, t] = await Promise.all([studentSubjects(a.studentId!, a), policies().then((p) => p["attendance.threshold"])]);
    const items = r.subjects.flatMap((s) => { const x = room(s.attended ?? 0, s.eligible ?? 0, s.threshold ?? t); return x ? [x.miss !== undefined ? `${s.subject}: you can miss ${n(x.miss, "more class", "more classes")} (${s.percent}% now)` : `${s.subject}: attend the next ${n(x.need!, "class", "classes")} to get back to ${s.threshold ?? t}% (${s.percent}% now)`] : []; });
    return { text: items.length ? `To stay at the minimum attendance:` : "No attendance has been recorded for you yet.", items, link: { label: "Open Attendance", href: "/student/attendance" } };
  } },
  { ask: "Where is my next class?", words: /\b(next class|where.*class|which room|room number|venue)\b/, roles: ["STUDENT", "TEACHER"], run: async (a) => {
    const today = localDate(), now = localTime();
    const c = (a.studentId ? await classesBetween(await studentGroupIds(a.studentId), today, 7) : await teacherClasses(a.teacherId!, today, 7)).filter((x) => x.date > today || x.endTime > now).sort((x, y) => (x.date + x.startTime).localeCompare(y.date + y.startTime))[0];
    return c ? { text: `${c.date === today ? (c.startTime <= now ? "Now" : "Today") : nice(c.date)} at ${c.startTime}: ${c.subject}, Group ${c.groupNumber}${c.room ? `, in ${c.room}` : ""}.`, link: { label: "Open Timetable", href: `${home(a)}/timetable` } } : { text: "There are no classes in the next 7 days." };
  } },
  { ask: "When are my exams?", words: /\b(exams?|hall ticket|test date|exam date|schedule of exam)\b/, roles: ["STUDENT"], run: async (a) => {
    const x = await db.exam.findMany({ where: { date: { gte: new Date(`${localDate()}T00:00:00Z`) }, term: { isCurrent: true }, subject: { groups: { some: { enrolments: { some: { studentId: a.studentId!, status: "ACTIVE" } } } } } }, orderBy: { date: "asc" }, take: 8, include: { subject: { select: { name: true } } } });
    return { text: x.length ? `You have ${n(x.length, "exam")} coming up.` : "No exams are scheduled for you yet.", items: x.map((e) => `${nice(dayStr(e.date))}: ${e.title}, ${e.subject.name}`), link: { label: "Open Exams", href: "/student/exams" } };
  } },
  { ask: "What are the latest announcements?", words: /\b(announce\w*|notices?|news|circular|latest|holiday)\b/, roles: ["STUDENT", "TEACHER", "COORDINATOR", "ADMIN"], run: async (a) => {
    const x = await db.notification.findMany({ where: { userId: a.id, type: "ANNOUNCEMENT" }, orderBy: { createdAt: "desc" }, take: 5, select: { title: true, createdAt: true, readAt: true } });
    return { text: x.length ? "The latest for you:" : "There are no announcements for you yet.", items: x.map((m) => `${m.title} (${nice(localDate(m.createdAt))})${m.readAt ? "" : ", new"}`), link: { label: "Open Announcements", href: "/announcements" } };
  } },
  { ask: "What happened to my leave request?", words: /\b(leave|on duty|\bod\b|medical|sick|permission)\b/, roles: ["STUDENT"], run: async (a) => {
    const x = await db.leaveRequest.findMany({ where: { studentId: a.studentId! }, orderBy: { createdAt: "desc" }, take: 5 });
    return { text: x.length ? "Your latest requests:" : "You haven't asked for leave yet. Open Requests, then Ask for leave.", items: x.map((l) => `${nice(dayStr(l.fromDate))}${dayStr(l.toDate) !== dayStr(l.fromDate) ? ` to ${nice(dayStr(l.toDate))}` : ""}: ${l.status === "PENDING" ? "waiting for a decision" : l.status.toLowerCase()}${l.decisionNote ? ` (${l.decisionNote})` : ""}`), link: { label: "Open Requests", href: "/student/requests" } };
  } },
  { ask: "Is my phone registered for attendance?", words: /\b(phone|device|mobile|registered|register)\b/, roles: ["STUDENT"], run: async (a) => {
    const d = await db.device.findMany({ where: { userId: a.id, status: { in: ["APPROVED", "PENDING"] } }, orderBy: { createdAt: "desc" } });
    const ok = d.find((x) => x.status === "APPROVED"), wait = d.find((x) => x.status === "PENDING");
    return { text: ok ? `Yes: ${ok.label} is registered.${wait ? ` ${wait.label} is waiting for your teacher's approval.` : ""}` : wait ? `${wait.label} is waiting for your teacher's approval. Until then, your teacher can mark you by hand.` : "No phone is registered yet. Open Check in on your own phone and press Register this phone.", link: { label: "Open Check in", href: "/student/check-in" } };
  } },
  { ask: "Who is my coordinator?", words: /\b(coordinator|class teacher|section incharge|in-charge|my section)\b/, roles: ["STUDENT"], run: async (a) => {
    const s = await db.student.findUniqueOrThrow({ where: { id: a.studentId! }, include: { homeSection: { include: { coordinators: { include: { coordinator: { select: { name: true, email: true, active: true } } } } } } } });
    const c = s.homeSection?.coordinators.map((x) => x.coordinator).filter((x) => x.active) ?? [];
    return { text: !s.homeSection ? "You don't have a home section, so ask the college office." : c.length ? `${s.homeSection.name}: your coordinator is ${c.map((x) => x.name).join(" and ")}.` : `${s.homeSection.name} has no coordinator set yet.`, items: c.flatMap((x) => (x.email ? [x.email] : [])) };
  } },
  // ── Teachers ──
  { ask: "Which phones are waiting for my approval?", words: /\b(phones?|devices?)\b.*\b(wait|approv|pending)|\b(approv|pending)\w*\b.*\b(phones?|devices?)\b/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], run: async (a) => {
    const x = await db.device.findMany({ where: { status: "PENDING", user: { student: a.isAdmin ? {} : { OR: [{ enrolments: { some: { groupId: { in: a.groupIds }, status: "ACTIVE" } } }, ...(a.sectionIds.length ? [{ homeSectionId: { in: a.sectionIds } }] : [])] } } }, include: { user: { include: { student: { select: { fullName: true, prn: true } } } } }, orderBy: { createdAt: "asc" }, take: 20 });
    return { text: x.length ? `${n(x.length, "phone")} waiting.` : "No phones are waiting for approval.", items: x.map((d) => `${d.user.student?.fullName} (${d.user.student?.prn}): ${d.label}`), link: { label: "Open Attendance", href: `${home(a)}/requests?tab=devices` } };
  } },
  { ask: "Which classes have no attendance?", words: /\b(no attendance|missed|not taken|forgot|without attendance|pending attendance)\b/, roles: ["TEACHER", "ADMIN"], run: async (a) => {
    const m = await missedClasses(a);
    return { text: m.total ? `${n(m.total, "class", "classes")} from the last two weeks have no attendance.` : "Every class in the last two weeks has attendance.", items: m.items.slice(0, 8).map((c) => `${nice(c.date)} ${c.startTime}: ${c.group}`), link: { label: "Open Attendance", href: `${home(a)}/attendance` } };
  } },
  { ask: "Which marks haven't been sent to students?", words: /\b(unsent|not sent|haven'?t sent|send marks|marks.*(sent|send|waiting|draft)|draft marks)\b/, roles: ["TEACHER", "ADMIN"], run: async (a) => {
    const x = await db.mark.groupBy({ by: ["assessmentId"], where: { state: { in: ["DRAFT", "SUBMITTED", "APPROVED"] }, groupId: a.isAdmin ? undefined : { in: a.groupIds } }, _count: { _all: true } });
    const t = await db.assessment.findMany({ where: { id: { in: x.map((y) => y.assessmentId) } }, include: { subject: { select: { name: true } } } }), c = new Map(x.map((y) => [y.assessmentId, y._count._all]));
    return { text: t.length ? "Saved but not sent yet:" : "All saved marks have been sent.", items: t.map((y) => `${y.subject.name}, ${y.name}: ${n(c.get(y.id) ?? 0, "mark")}`), link: { label: "Open Marks", href: `${home(a)}/marks` } };
  } },
  { ask: "How many students are in my groups?", words: /\b(my groups?|my students|students in my|group size|class strength|strength)\b/, roles: ["TEACHER"], run: async (a) => {
    const g = await db.subjectGroup.findMany({ where: { id: { in: a.groupIds }, status: "ACTIVE", term: { isCurrent: true } }, include: { subject: true, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } }, orderBy: [{ subject: { name: "asc" } }, { number: "asc" }] });
    return { text: g.length ? `You teach ${n(g.length, "group")}.` : "You don't have any groups this semester.", items: g.map((x) => `${groupName(x)}: ${n(x._count.enrolments, "student")}`), link: { label: "Open Subjects", href: `${home(a)}/subjects` } };
  } },
  // ── Admin ──
  { ask: "Is everything working?", words: /\b(working|status|health|backup|mail working|email working|jobs?|server)\b/, roles: ["ADMIN"], run: async () => {
    const [jobs, via, failed] = await Promise.all([db.jobRun.findMany({ orderBy: { name: "asc" } }), mailVia(), db.notificationDelivery.count({ where: { channel: "EMAIL", status: "FAILED" } })]);
    const broken = jobs.filter((j) => j.lastError), backup = jobs.find((j) => j.name === "hourly-backup");
    return { text: broken.length ? `${n(broken.length, "job")} had a problem.` : "Everything the app does by itself is working.", items: [`Mail: ${via ? "on" : "not set up yet"}${failed ? `, ${n(failed, "email")} failed` : ""}`, `Last backup: ${backup?.lastOkAt ? backup.lastOkAt.toLocaleString("en-IN") : "none yet"}`, ...broken.map((j) => `${j.name}: ${j.lastError}`)], link: { label: "Open Backups and files", href: "/admin/safety" } };
  } },
  { ask: "Which teachers don't have a login yet?", words: /\b(teachers?|staff|faculty)\b.*\b(no login|without login|login|password)\b/, roles: ["ADMIN"], run: async () => {
    const t = await db.teacher.findMany({ where: { active: true, OR: [{ userId: null }, { user: { passwordHash: null } }] }, orderBy: { name: "asc" }, select: { name: true, email: true } });
    return { text: t.length ? `${n(t.length, "teacher")} can't sign in yet.` : "Every active teacher can sign in.", items: t.slice(0, 20).map((x) => `${x.name}${x.email ? "" : " (no email yet)"}`), link: { label: "Open Teachers", href: "/admin/teachers" } };
  } },
];

/** One student, by PRN or email, for the staff who may see them. */
export async function lookup(a: Actor, q: string): Promise<Reply | null> {
  const key = PERSON.exec(q)?.[1]; if (!key) return null;
  const s = await db.student.findFirst({ where: { AND: [studentScope(a), { OR: [{ prn: { equals: key, mode: "insensitive" } }, { collegeEmail: { equals: key, mode: "insensitive" } }] }] }, include: { homeSection: true } });
  if (!s) return { text: `I can't find a student ${key} among the students you can see.` };
  const r = await studentSubjects(s.id, a), t = (await policies())["attendance.threshold"];
  return { text: `${s.fullName} (${s.prn})${s.homeSection ? `, ${s.homeSection.name}` : ""}: ${r.overall.percent === null ? "no attendance yet" : `${r.overall.percent}% attendance${r.overall.percent < t ? `, below ${t}%` : ""}`}.`, items: r.subjects.map((x) => `${x.subject}: ${x.percent ?? "–"}% (${x.attended} of ${x.eligible})`), link: { label: "Open their profile", href: `${home(a)}/students/${s.id}` } };
}

/** Short how-to answers, so nobody has to look for the right page. */
const HOW: { words: RegExp; roles: Who[]; text: string; link?: (a: Actor) => { label: string; href: string } }[] = [
  { words: /\b(qr|scan|check ?in|mark (my )?attendance)\b/, roles: ["STUDENT"], text: "When your teacher shows the QR code, open Check in on your registered phone and scan it within a few seconds. Allow location when the phone asks. If your camera doesn't work, tell the teacher: they can mark you by hand.", link: () => ({ label: "Open Check in", href: "/student/check-in" }) },
  { words: /\b(qr|take attendance|start attendance|show (the )?code)\b/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], text: "Open Attendance and press Take attendance. Choose the group and QR code on the screen, then show it to the class. It closes by itself at the end of the class. A student who can't scan is marked by hand from the same page.", link: (a) => ({ label: "Open Attendance", href: `${home(a)}/attendance` }) },
  { words: /\b(install|app on (my )?phone|home screen|download (the )?app)\b/, roles: ["STUDENT", "TEACHER", "COORDINATOR", "ADMIN"], text: "Press Install app on the sign-in page or in your menu. On an iPhone, tap Share in Safari, then Add to Home Screen. Then always open Campus Connect from your home screen." },
  { words: /\b(forgot|reset|change)\b.*\bpassword\b|\bpassword\b.*\b(forgot|reset|change)\b/, roles: ["STUDENT", "TEACHER", "COORDINATOR", "ADMIN"], text: "To change it, open Account and security. If you forgot it, sign out, press \"First time here, or forgot your password?\" on the sign-in page, and use the link in your college email. Admin can also give you a temporary password." },
  { words: /\b(notification|notify|alerts?)\b/, roles: ["STUDENT", "TEACHER", "COORDINATOR", "ADMIN"], text: "Open Account and security and turn on Notifications on this device. On an iPhone, install the app first and turn them on inside it.", link: () => ({ label: "Open Account and security", href: "/account" }) },
  { words: /\b(photo|picture|profile|linkedin|github|details)\b/, roles: ["STUDENT"], text: "Open My profile and press Add photo or Edit details. Everything there is optional, and your teachers and coordinator can see it.", link: () => ({ label: "Open My profile", href: "/student/profile" }) },
  { words: /\b(submit|upload)\b.*\b(assignment|work|file)\b|\bassignment\b.*\b(submit|upload)\b/, roles: ["STUDENT"], text: "Open Assignments, choose the assignment, attach your file and press Submit. You can replace it until the due time.", link: () => ({ label: "Open Assignments", href: "/student/assignments" }) },
  { words: /\b(send|publish|enter|upload|type)\b.*\bmarks?\b|\bmarks?\b.*\b(send|publish|enter|upload)\b/, roles: ["TEACHER"], text: "Open Marks, choose the group and the tests, type or paste the marks and press Save. Students see nothing until you press Send to students. You can also connect your own Google Sheet: changes there come in by themselves.", link: (a) => ({ label: "Open Marks", href: `${home(a)}/marks` }) },
  { words: /\bapprov\w*\b.*\b(phone|device)|\b(phone|device)\b.*\bapprov/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], text: "Open Requests, then Devices. Approve a new phone only when the student is in front of you with it. Approving it replaces their old phone.", link: (a) => ({ label: "Open Attendance", href: `${home(a)}/requests?tab=devices` }) },
  { words: /\b(give|create|issue|send)\b.*\blogins?\b|\blogins?\b.*\b(give|create|issue)\b/, roles: ["ADMIN"], text: "Open Students or Teachers, tick the people, and press Issue logins. Choose Email invitations (once mail is set up) or Create temporary passwords and download the list.", link: () => ({ label: "Open Students", href: "/admin/students" }) },
  { words: /\b(import|add)\b.*\bstudents?\b|\bstudents?\b.*\bimport/, roles: ["ADMIN"], text: "Open Imports and integrations and press Import students. Paste the Google Sheet link (shared with anyone who has the link) or upload the Excel file, check the preview, and save.", link: () => ({ label: "Open Imports and integrations", href: "/admin/integrations" }) },
  { words: /\b(mail|email|gmail)\b/, roles: ["ADMIN"], text: "Open Imports and integrations, press Set up Gmail and paste an app password from the college Gmail. Then press Send me a test.", link: () => ({ label: "Open Imports and integrations", href: "/admin/integrations" }) },
  { words: /\b(feedback|rate|rating)\b.*\b(teachers?|faculty|professors?)\b|\b(teachers?|faculty)\b.*\bfeedback\b/, roles: ["STUDENT"], text: "Open Teacher feedback. When the college asks for it, each of your teachers is listed: press Give feedback, rate from 1 to 5 and send. Your name is never stored with your answers.", link: () => ({ label: "Open Teacher feedback", href: "/student/feedback" }) },
  { words: /\b(feedback|rating)\b/, roles: ["ADMIN"], text: "Open Teacher feedback and press Start feedback. Students are asked to rate each of their teachers. Open the round to see each teacher's averages and comments, or press Download.", link: () => ({ label: "Open Teacher feedback", href: "/admin/feedback" }) },
  { words: /\b(my )?feedback\b/, roles: ["TEACHER"], text: "Open My feedback. Results show there after a feedback round closes, if the Admin shares them, and only when at least 3 students answered.", link: () => ({ label: "Open My feedback", href: "/teacher/feedback" }) },
  { words: /\b(leave|od|on duty|medical)\b/, roles: ["STUDENT", "TEACHER"], text: "Open Leave and services and press Ask for leave. Choose Personal, Medical or On duty (OD), pick the dates, and add reports if you have them (you can add more later).", link: (a) => ({ label: "Open Leave and services", href: `${home(a)}/services` }) },
  { words: /\b(message|text)\b.*\bstudents?\b|\bstudents?\b.*\bmessage\b/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], text: "Open Messages and press Message students. Search for students, add a whole group or section, or paste PRNs, then write and send.", link: (a) => ({ label: "Open Messages", href: `${home(a)}/messages` }) },
  { words: /\b(forms?|survey|google form)\b/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], text: "Open Forms and press New form. Add questions, choose who should answer and, if you like, a closing time. Results show as charts and can be downloaded.", link: (a) => ({ label: "Open Forms", href: `${home(a)}/forms` }) },
  { words: /\b(subject|dashboard|subject.wise|progress)\b/, roles: ["TEACHER", "COORDINATOR", "ADMIN"], text: "Open Subject dashboard. Each subject shows attendance, a week-by-week line, students below the minimum and the marks average. Choose a subject to compare sections and groups.", link: (a) => ({ label: "Open Subject dashboard", href: `${home(a)}/by-subject` }) },
  { words: /\b(progress|subject.wise|how am i doing)\b/, roles: ["STUDENT"], text: "Open Progress by subject: your attendance in each subject, how many classes you can still miss, and your marks next to the class average.", link: () => ({ label: "Open Progress by subject", href: "/student/progress" }) },
  { words: /\b(next|new) (semester|sem|term)\b/, roles: ["ADMIN"], text: "In Settings, Terms, add the new semester and press Make current. Then update the timetable link, add the new subjects, create the groups, and update the student sheet. The Admin guide has every step." },
];
export function howTo(a: Actor, q: string): Reply | null {
  const h = HOW.find((x) => x.roles.some((r) => a.roles.includes(r)) && x.words.test(q) && /\b(how|where|what do i|can i|steps?|help|way to)\b/.test(q));
  return h ? { text: h.text, link: h.link?.(a) } : null;
}
void addDays;
