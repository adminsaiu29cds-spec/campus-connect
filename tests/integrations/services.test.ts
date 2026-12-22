import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, in7, PASSWORD, world, type Browser, type World } from "../world.js";

let w: World, s1: Browser, s2: Browser, asha: Browser, coord: Browser, group: string, subject: string;
beforeAll(async () => { w = await world(); subject = (await w.subject("SRV", "Service Subject")).id; group = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(group, ["1a", "2a"]); s1 = await browser("PRN1A"); s2 = await browser("PRN2A"); asha = await browser("asha@test.edu"); coord = await browser("coord1@test.edu"); });
const form = (b: Browser, url: string, fields: Record<string, string>, file?: [Buffer, string]) => { let r = b.agent.post(`/api${url}`).set("x-campus-connect", "1"); for (const [k, v] of Object.entries(fields)) r = r.field(k, v); return file ? r.attach("files", ...file) : r; };
const pdf: [Buffer, string] = [Buffer.from("%PDF-1.4 x"), "work.pdf"];

describe("student services", () => {
  it("runs an assignment from setting to feedback", async () => {
    const id = (await form(asha, "/assignments", { groupId: group, title: "Essay one", dueAt: new Date(Date.now() + 864e5).toISOString(), maxMarks: "10" }, pdf).expect(201)).body.id;
    await form(await browser("PRN3A"), `/assignments/${id}/submit`, { text: "Not my class" }).expect(404); await form(s1, `/assignments/${id}/submit`, {}, pdf).expect(201);
    const sub = (await asha.get(`/assignments/${id}/submissions`)).body.items.find((x: { student: { prn: string } }) => x.student.prn === "PRN1A").submission; await s2.get(`/services/files/${sub.files[0].id}`).expect(404); await asha.get(`/services/files/${sub.files[0].id}`).expect(200);
    await asha.post(`/assignments/submissions/${sub.id}/review`, { marks: 11, feedback: "Too many" }).expect(400); await asha.post(`/assignments/submissions/${sub.id}/review`, { marks: 9, feedback: "Clear work" }).expect(200);
    expect((await s1.get("/assignments")).body.items[0].submission).toMatchObject({ marks: 9, feedback: "Clear work" }); await form(s1, `/assignments/${id}/submit`, { text: "Again" }).expect(409);
    await db.assignment.update({ where: { id }, data: { dueAt: new Date(Date.now() - 1000) } }); expect((await form(s2, `/assignments/${id}/submit`, { text: "Late" })).body.error.code).toBe("LATE");
  });
  it("handles leave without changing attendance", async () => {
    await form(s1, "/services/leave", { fromDate: in7(1), toDate: in7(2), reason: "Family function" }).expect(201); await form(s1, "/services/leave", { fromDate: in7(2), toDate: in7(3), reason: "Overlapping days" }).expect(409);
    const l = (await coord.get("/services/leave")).body.items[0], before = await db.attendanceRecord.count(); await coord.post(`/services/leave/${l.id}/decide`, { approve: true }).expect(200); await coord.post(`/services/leave/${l.id}/decide`, { approve: false }).expect(409); expect(await db.attendanceRecord.count()).toBe(before);
  });
  it("tracks a support ticket, visible to its owner and its handlers only", async () => {
    const t = (await s1.post("/services/tickets", { category: "MARKS", title: "Marks missing", description: "My mid marks are missing" }).expect(201)).body; expect(t.number).toBeGreaterThan(0); await s2.post(`/services/tickets/${t.id}/comment`, { body: "Hi" }).expect(404); expect((await s2.get("/services/tickets")).body.items).toEqual([]);
    await coord.patch(`/services/tickets/${t.id}`, { status: "RESOLVED", assignToMe: true, note: "Uploaded now" }).expect(200); const mine = (await s1.get("/services/tickets")).body.items[0]; expect(mine).toMatchObject({ status: "RESOLVED" }); expect(mine.comments[0].body).toContain("Uploaded now");
  });
  it("keeps anonymous feedback anonymous", async () => {
    const f = (await w.admin.post("/services/feedback", { title: "Course feedback", anonymous: true, questions: [{ text: "How was it?", type: "RATING" }] }).expect(201)).body.id;
    await s1.post(`/services/feedback/${f}/answer`, { answers: [9] }).expect(400); await s1.post(`/services/feedback/${f}/answer`, { answers: [4] }).expect(201); await s1.post(`/services/feedback/${f}/answer`, { answers: [5] }).expect(409);
    expect((await db.feedbackResponse.findFirstOrThrow({ where: { formId: f } })).userId).toBeNull(); expect((await w.admin.get(`/services/feedback/${f}/results`)).body).toMatchObject({ hidden: true, questions: [] });
  });
  it("schedules exams with eligibility and stops clashing papers", async () => {
    await w.admin.post("/exams", { subjectId: subject, title: "End semester", date: in7(20), startTime: "10:00", endTime: "13:00", room: "Hall 1" }).expect(201);
    const s = (await w.subject("EX2", "Second Exam")).id; await w.put((await w.group(s)).id, ["1a"]); expect((await w.admin.post("/exams", { subjectId: s, title: "End semester", date: in7(20), startTime: "12:00", endTime: "14:00" })).body.error.code).toBe("EXAM_CLASH");
    expect((await s1.get("/exams")).body.items[0]).toMatchObject({ subject: "Service Subject", eligible: null }); expect((await (await browser("PRN5A")).get("/exams")).body.items).toEqual([]);
  });
  it("runs mentorship with approval, consent, private details hidden, and moderation", async () => {
    await s1.put("/mentorship/profile", { headline: "Happy to help with SQL", topics: ["SQL"] }).expect(403); await db.student.update({ where: { prn: "PRN7A" }, data: { yearOfStudy: 3 } }); const m = await browser("PRN7A"); await m.put("/mentorship/profile", { headline: "Happy to help with SQL", topics: ["SQL"] }).expect(200);
    expect((await s1.get("/mentorship/mentors")).body.items).toEqual([]); await w.admin.post(`/mentorship/admin/mentors/${(await w.admin.get("/mentorship/admin")).body.mentors[0].id}`, { approve: true }).expect(200);
    const list = (await s1.get("/mentorship/mentors")).body.items; expect(JSON.stringify(list)).not.toMatch(/PRN7A|test\.edu/); await s1.post("/mentorship/requests", { mentorId: list[0].id, topic: "Joins", message: "Could you explain joins?" }).expect(201);
    const r = (await m.get("/mentorship/me")).body.requests[0]; await s1.post(`/mentorship/requests/${r.id}/messages`, { body: "Hello" }).expect(409); await s2.post(`/mentorship/requests/${r.id}/messages`, { body: "Hello" }).expect(404); await m.post(`/mentorship/requests/${r.id}/respond`, { action: "ACCEPT" }).expect(200); await s1.post(`/mentorship/requests/${r.id}/messages`, { body: "Hello" }).expect(201);
    await s1.post(`/mentorship/requests/${r.id}/report`, { reason: "Asked for money" }).expect(201); const rep = (await w.admin.get("/mentorship/admin")).body.reports[0]; await w.admin.post(`/mentorship/admin/reports/${rep.id}`, { status: "CONFIRMED", note: "Reviewed the chat" }).expect(200); await m.post(`/mentorship/requests/${r.id}/messages`, { body: "Hi" }).expect(409);
  });
});

describe("reliability (acceptance tests 40 to 43)", () => {
  it("answers bad input with a clear message, never a crash", async () => {
    for (const [m, u, d] of [["post", "/subjects", { code: "!" }], ["post", "/groups", {}], ["get", "/students?page=-1", undefined], ["get", "/reports/none", undefined], ["post", "/enrolments", { groupId: "x", studentIds: ["y"] }], ["get", "/students/%27%20OR%201=1", undefined]] as const) { const r = await w.admin[m](u, d as object); expect(r.status, u).toBeGreaterThanOrEqual(400); expect(r.status, u).toBeLessThan(500); expect(r.body.error.message.length).toBeGreaterThan(5); }
    const r = await w.admin.agent.post("/api/subjects").set("x-campus-connect", "1").set("content-type", "application/json").send("{oops"); expect(r.status).toBe(400);
  });
  it("42. gives one result when the same request is sent twice at once", async () => {
    const r = await Promise.all([1, 2, 3].map(() => w.admin.post("/subjects", { code: "TWICE", name: "Sent Twice", credits: 2 }))); expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409]);
  });
  it("43. saves nothing when an import fails half way", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `R${100 + i},Row ${i},3`).join("\n"), u = (await w.admin.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "STUDENTS").attach("file", Buffer.from(`PRN,Name,Section\n${rows}`), "s.csv")).body; await w.admin.post(`/imports/${u.id}/preview`, { mapping: u.suggested }).expect(200);
    await db.$executeRawUnsafe(`ALTER TABLE "Student" ADD CONSTRAINT "test_break" CHECK (prn <> 'R120')`); const before = await db.student.count(); expect((await w.admin.post(`/imports/${u.id}/commit`)).status).toBe(500); expect(await db.student.count()).toBe(before);
    await db.$executeRawUnsafe(`ALTER TABLE "Student" DROP CONSTRAINT "test_break"`); await w.admin.post(`/imports/${u.id}/commit`).expect(200); expect(await db.student.count()).toBe(before + 30); // the same import can simply be retried
  });
  it("closes a term without losing anything", async () => {
    const t = (await w.admin.post("/system/terms", { name: "Next term", year: "2027-28" }).expect(201)).body.id, live = await db.enrolment.count({ where: { status: "ACTIVE" } }); expect((await w.admin.post(`/system/terms/${t}/current`)).body.error.code).toBe("CONFIRM");
    await w.admin.post(`/system/terms/${t}/current`, { confirm: true }).expect(200); expect(await db.enrolment.count({ where: { status: "COMPLETED" } })).toBe(live); expect((await s1.get("/groups")).body.items).toEqual([]); void PASSWORD;
  });
});
