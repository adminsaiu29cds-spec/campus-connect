/**
 * Fills a brand-new database for browser tests through the real API: the live timetable, invented students
 * and some activity. The database is created here; an existing one is refused.
 */
import { assertDisposable, create } from "../database.js";
assertDisposable(process.env.DATABASE_URL);
await create(new URL(process.env.DATABASE_URL!).pathname.slice(1));

const { world, browser, db, TODAY, in7, weekday, PASSWORD } = await import("../world.js"), { hashPassword } = await import("../../backend/src/utils/crypto.js"), { resetLimits } = await import("../../backend/src/middleware/security.js"), { clearPolicyCache } = await import("../../backend/src/config/settings.js");
const { preparePeople } = await import("../../backend/src/modules/accounts/service.js");
const w = await world(), a = w.admin, hash = await hashPassword(PASSWORD);
const ok = async (r: PromiseLike<{ status: number; body: any }>) => { resetLimits(); const x = await r; if (x.status >= 400) throw new Error(`${x.status} ${JSON.stringify(x.body)}`); return x.body; };

await ok(a.post("/timetable/sync")); await ok(a.post(`/timetable/versions/${(await db.timetableVersion.findFirstOrThrow()).id}/apply`)); await ok(a.post("/timetable/create-groups", { yearId: "scds-2" }));
const FIRST = ["Aarav", "Diya", "Kabir", "Meera", "Rohan", "Isha", "Vikram", "Nila", "Arjun", "Tara"];
const csv = ["PRN,Full Name,Section,College Email,Year", ...Array.from({ length: 70 }, (_, i) => { const s = Math.floor(i / 10) + 1, n = i % 10; return `TEST${s}${String(n + 1).padStart(2, "0")},${FIRST[n]} Test-${s},Section ${s},test${s}${n + 1}@test.edu,${n === 9 ? 3 : 2}`; })].join("\n");
const up = (await a.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "STUDENTS").attach("file", Buffer.from(csv), "test-students.csv")).body;
await ok(a.post(`/imports/${up.id}/preview`, { mapping: up.suggested })); await ok(a.post(`/imports/${up.id}/commit`));
await db.student.deleteMany({ where: { prn: { startsWith: "PRN" } } }).catch(() => {});
const students = await db.student.findMany({ where: { prn: { startsWith: "TEST" } }, include: { homeSection: true }, orderBy: { prn: "asc" } });
// The import gives everyone an account without a password. Here each one gets a test password.
await preparePeople(); await db.user.updateMany({ where: { student: { prn: { startsWith: "TEST" } } }, data: { passwordHash: hash, status: "ACTIVE", mustChangePassword: false } });
for (const [slug, email] of [["arjun", "arjun@test.edu"], ["tamilarasi", "tamilarasi@test.edu"]] as const) { const t = await db.teacher.findUniqueOrThrow({ where: { sourceKey: slug } }); await db.teacher.update({ where: { id: t.id }, data: { email, user: { create: { name: t.name, email, passwordHash: hash, status: "ACTIVE", mustChangePassword: false, roles: { create: { role: "TEACHER" } } } } } }); }
await db.subject.updateMany({ data: { credits: 4 } });

const groups = await db.subjectGroup.findMany({ include: { subject: true, links: true } }), eta = groups.filter((g) => g.subject.code === "ETA").sort((x, y) => x.number - y.number);
for (const g of groups.filter((x) => x.subject.code !== "ETA" && x.number <= 7)) await ok(a.post("/enrolments", { groupId: g.id, studentIds: students.filter((s) => s.homeSection!.number === g.number).map((s) => s.id), override: true, reason: "Browser test fixture" }));
for (const g of eta) await ok(a.post("/enrolments", { groupId: g.id, studentIds: students.filter((_, i) => i % 3 === g.number - 1).map((s) => s.id), override: true, reason: "Browser test fixture" }));

for (const g of groups.filter((x) => x.kind === "LECTURE")) {
  const ids = (await db.enrolment.findMany({ where: { groupId: g.id, status: "ACTIVE" }, select: { studentId: true, student: { select: { prn: true } } } }));
  if (!ids.length) continue;
  const slots = (await ok(a.get(`/groups/${g.id}`))).slots as { day: number; startTime: string; endTime: string }[];
  for (let back = 21; back >= 1; back--) for (const s of slots.filter((x) => x.day === weekday(in7(-back)))) {
    const id = (await ok(a.post("/attendance/sessions", { groupId: g.id, date: in7(-back), startTime: s.startTime, endTime: s.endTime, mode: "MANUAL", reason: "Browser test fixture" }))).id;
    await ok(a.post(`/attendance/sessions/${id}/mark`, { reason: "Browser test fixture", marks: ids.map((x, i) => ({ studentId: x.studentId, status: (i * 7 + back * 3) % (x.student.prn.endsWith("03") ? 3 : 9) === 0 ? "ABSENT" : "PRESENT" })) })); await ok(a.post(`/attendance/sessions/${id}/close`));
  }
}
for (const code of ["LA", "WT", "FDE"]) {
  const subject = await db.subject.findUniqueOrThrow({ where: { code } }), mid = (await ok(a.post("/marks/assessments", { subjectId: subject.id, name: "Mid 1", type: "MID_SEMESTER", maxMarks: 30, weight: 40 }))).id; await ok(a.post("/marks/assessments", { subjectId: subject.id, name: "End semester", type: "END_SEMESTER", maxMarks: 60, weight: 60 }));
  for (const g of groups.filter((x) => x.subjectId === subject.id && x.kind === "LECTURE")) {
    const list = await db.enrolment.findMany({ where: { groupId: g.id, status: "ACTIVE" } });
    await ok(a.put(`/marks/groups/${g.id}`, { assessmentId: mid, submit: true, marks: list.map((e, i) => ({ studentId: e.studentId, score: 15 + ((i * 5 + g.number * 4) % 15), status: "SCORED" })) }));
    if (code === "LA") await ok(a.post("/marks/publish", { assessmentId: mid, groupId: g.id }));
  }
}
await ok(a.post("/announcements", { title: "End semester exam schedule released", body: "The schedule is on the Exams page. Check your rooms before you travel.", category: "EXAMINATION", priority: "HIGH", requiresAck: true, targets: [{ type: "COLLEGE" }] }));
await ok(a.post("/announcements", { title: "Lab 2 closed on Friday", body: "Use the AB1 computer lab instead.", category: "GENERAL", targets: [{ type: "GROUP", refId: eta[0]!.id }] }));
await ok(a.post("/exams", { subjectId: groups.find((g) => g.subject.code === "LA")!.subjectId, title: "End semester", date: in7(21), startTime: "10:00", endTime: "13:00", room: "AB2 - 101" }));
const s1 = await browser("TEST101"), rec = await db.attendanceRecord.findFirst({ where: { student: { prn: "TEST101" }, status: "ABSENT" } });
if (rec) await ok(s1.post("/attendance/corrections", { sessionId: rec.sessionId, requested: "PRESENT", reason: "I was in class but arrived after roll call" }));
await s1.agent.post("/api/services/leave").set("x-campus-connect", "1").field("fromDate", in7(3)).field("toDate", in7(4)).field("reason", "Family function");
await ok(s1.post("/services/tickets", { category: "TECHNICAL", title: "Can't open the lab file", description: "The download stops half way." }));
await ok((await browser("arjun@test.edu")).post("/assignments", { groupId: groups.find((g) => g.subject.code === "FDE" && g.kind === "LECTURE" && g.number === 1)!.id, title: "Build a small ETL pipeline", description: "Load two CSV files, clean them and write one table.", dueAt: new Date(Date.now() + 5 * 864e5).toISOString(), maxMarks: "20" }));
clearPolicyCache();
console.log(`Browser fixture ready for ${TODAY}: ${students.length} students, ${groups.length} groups. Password for every test login: ${PASSWORD}`);
await db.$disconnect();
