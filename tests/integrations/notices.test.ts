import { beforeAll, describe, expect, it } from "vitest";
import { sendReminders } from "../../backend/src/modules/notifications/reminders.js";
import { browser, db, in7, world, type Browser, type World } from "../world.js";

// The notices that make "everything sends a notification" true. Each test checks who hears of it, and that it isn't sent twice.
let w: World, asha: Browser, coord: Browser, s1: Browser, s2: Browser, g: string, subject: string;
const got = (login: string, title: string | RegExp) => db.notification.findMany({ where: { user: login.includes("@") ? { email: login } : { student: { prn: login } }, title: typeof title === "string" ? title : undefined } }).then((r) => r.filter((n) => typeof title === "string" || title.test(n.title)));
const form = (b: Browser, url: string, fields: Record<string, string>) => { let r = b.agent.post(`/api${url}`).set("x-campus-connect", "1"); for (const [k, v] of Object.entries(fields)) r = r.field(k, v); return r; };
beforeAll(async () => {
  w = await world(); [asha, coord, s1, s2] = [await browser("asha@test.edu"), await browser("coord1@test.edu"), await browser("PRN1A"), await browser("PRN1B")];
  subject = (await w.subject("NTC", "Notice Subject")).id; g = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b"]);
  await db.enrolment.updateMany({ where: { groupId: g }, data: { startedAt: new Date(`${in7(-10)}T00:00:00Z`) } });
});

describe("notices for requests that need someone", () => {
  it("a student's ticket goes to their section's coordinator", async () => {
    await s1.post("/services/tickets", { category: "TECHNICAL", title: "Wi-Fi in lab 2", description: "It keeps dropping", priority: "HIGH" }).expect(201);
    expect(await got("coord1@test.edu", /^New ticket #\d+: Wi-Fi in lab 2$/)).toEqual([expect.objectContaining({ body: "From Student 1a, high priority", link: "/coordinator/services" })]);
  });
  it("asking to join a group tells the Admins", async () => {
    const e = await w.group((await w.subject("ELE", "Open Elective", { isElective: true })).id, { enrolOpensAt: new Date(Date.now() - 1000).toISOString(), requiresApproval: true });
    await s2.post("/enrolments/requests", { groupId: e.id, reason: "I like it" }).expect(201);
    expect(await got("admin@test.edu", /^Student 1b asked to join Open Elective/)).toHaveLength(1);
  });
  it("marks sent for approval tell the Admins; approving or sending back tells the teacher", async () => {
    await w.admin.put("/system/policies", { values: { "marks.approvalRequired": true } }).expect(200);
    const [t] = (await asha.post(`/marks/groups/${g}/tests`, { tests: [{ name: "Quiz", maxMarks: 10 }] }).expect(201)).body.items.map((x: any) => x.id);
    await asha.put(`/marks/groups/${g}`, { submit: true, marks: [{ assessmentId: t, studentId: w.students["1a"]!.id, score: 7, status: "SCORED" }] }).expect(200);
    expect(await got("admin@test.edu", "Prof. Asha sent marks for approval")).toHaveLength(1);
    await w.admin.post("/marks/return", { groupId: g, assessmentId: t, reason: "Check the quiz total" }).expect(200);
    expect(await got("asha@test.edu", "Notice Subject marks sent back: Quiz")).toEqual([expect.objectContaining({ body: "Admin: Check the quiz total" })]);
    await asha.put(`/marks/groups/${g}`, { submit: true, marks: [{ assessmentId: t, studentId: w.students["1a"]!.id, score: 8, status: "SCORED" }] }).expect(200);
    await w.admin.post("/marks/approve", { groupId: g, assessmentId: t }).expect(200);
    expect(await got("asha@test.edu", "Notice Subject marks approved: Quiz")).toHaveLength(1);
    await w.admin.put("/system/policies", { values: { "marks.approvalRequired": false } }).expect(200);
  });
});

describe("notices for classes, work and exams", () => {
  it("handing in work tells the teacher once a day per assignment", async () => {
    const a = (await form(asha, "/assignments", { groupId: g, title: "Essay", dueAt: new Date(Date.now() + 3 * 864e5).toISOString(), maxMarks: "10" }).expect(201)).body.id;
    await form(s1, `/assignments/${a}/submit`, { text: "Mine" }).expect(201); await form(s2, `/assignments/${a}/submit`, { text: "Mine too" }).expect(201);
    expect(await got("asha@test.edu", 'Work is coming in for "Essay"')).toEqual([expect.objectContaining({ body: "Student 1a handed in. Open it to see everyone's work." })]);
  });
  it("opening QR attendance tells the class to check in", async () => {
    const id = (await asha.post("/attendance/sessions", { groupId: g, mode: "QR", startTime: "00:01", endTime: "23:59", reason: "Extra class" }).expect(201)).body.id;
    expect(await got("PRN1A", "Attendance is open: Notice Subject")).toEqual([expect.objectContaining({ link: "/student/check-in" })]);
    await db.attendanceSession.delete({ where: { id } }).catch(async () => { await db.attendanceRecord.deleteMany({ where: { sessionId: id } }); await db.attendanceSession.delete({ where: { id } }); });
  });
  it("missing classes below the minimum tells the student, once a week per subject", async () => {
    for (const start of ["08:00", "09:00"]) {
      const id = (await asha.post("/attendance/sessions", { groupId: g, mode: "MANUAL", date: in7(-1), startTime: start, endTime: `${start.slice(0, 2)}:50`, reason: "On paper" }).expect(201)).body.id;
      await asha.post(`/attendance/sessions/${id}/mark`, { reason: "On paper", marks: [{ studentId: w.students["1a"]!.id, status: "ABSENT" }, { studentId: w.students["1b"]!.id, status: "PRESENT" }] }).expect(200);
      await asha.post(`/attendance/sessions/${id}/close`, {}).expect(200);
    }
    expect(await got("PRN1A", "Notice Subject: your attendance is 0%")).toEqual([expect.objectContaining({ link: "/student/progress", body: "The minimum is 75%. Attend the next 3 classes to get back to it." })]);
    expect(await got("PRN1A", /your attendance is/)).toHaveLength(1); expect(await got("PRN1B", /your attendance is/)).toHaveLength(0);
  });
  it("reminders: work due within a day, forms closing, exams tomorrow; each sent once", async () => {
    const a = (await form(asha, "/assignments", { groupId: g, title: "Short task", dueAt: new Date(Date.now() + 6 * 3600e3).toISOString(), maxMarks: "5" }).expect(201)).body.id;
    await form(s2, `/assignments/${a}/submit`, { text: "Done" }).expect(201);
    const f = (await asha.post("/forms", { title: "Lab feedback", questions: [{ id: "q", label: "Rate it", kind: "SCALE", required: true }], targets: [{ type: "GROUP", refId: g }], closesAt: new Date(Date.now() + 5 * 3600e3).toISOString() }).expect(201)).body.id;
    await s2.post(`/forms/${f}/answer`, { answers: { q: 4 } }).expect(200);
    await w.admin.post("/exams", { subjectId: subject, title: "Mid 1", date: in7(1), startTime: "10:00", endTime: "11:30", room: "Hall 2" }).expect(201);
    await sendReminders(); await sendReminders();
    expect(await got("PRN1A", "Due soon: Short task")).toHaveLength(1); expect(await got("PRN1B", "Due soon: Short task")).toHaveLength(0);
    expect(await got("PRN1A", "Closing soon: Lab feedback")).toHaveLength(1); expect(await got("PRN1B", "Closing soon: Lab feedback")).toHaveLength(0);
    expect(await got("PRN1A", "Exam tomorrow: Notice Subject")).toEqual([expect.objectContaining({ body: "Mid 1, 10:00 to 11:30, Hall 2." })]);
  });
  it("cancelling an exam tells its students", async () => {
    const e = await db.exam.findFirstOrThrow({ where: { subjectId: subject } });
    await w.admin.delete(`/exams/${e.id}`).expect(200);
    expect(await got("PRN1B", "Exam cancelled: Notice Subject")).toHaveLength(1);
  });
});
