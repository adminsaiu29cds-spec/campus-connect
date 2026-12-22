import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";

/** The usual way: teachers set up, enter, send and correct marks for their own groups, without Admin. */
let w: World, asha: Browser, bala: Browser, s1: Browser, s2: Browser, subject: string, g1: string, g2: string, t: Record<string, string>;
const sid = (k: string) => w.students[k]!.id, mark = (a: string, k: string, score: number | null, status = "SCORED") => ({ assessmentId: t[a]!, studentId: sid(k), score, status });
const seen = async (b: Browser) => Object.fromEntries((await b.get("/marks/mine")).body.subjects.flatMap((s: any) => s.assessments).map((a: any) => [a.name, a.score ?? a.status]));
const file = async (b: Browser, rows: string[][], name: string) => b.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "MARKS").field("subjectId", subject).field("groupId", g1).attach("file", Buffer.from(rows.map((r) => r.join(",")).join("\n")), name);
beforeAll(async () => {
  w = await world(); subject = (await w.subject("TMK", "Teacher Marks", { credits: 4 })).id;
  g1 = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; g2 = (await w.group(subject, { teacherIds: [w.teachers[1]!.id] })).id;
  await w.put(g1, ["1a", "2a", "3a"]); await w.put(g2, ["4a"]); asha = await browser("asha@test.edu"); bala = await browser("bala@test.edu"); s1 = await browser("PRN1A"); s2 = await browser("PRN2A");
});

describe("a teacher's own marks", () => {
  it("offers the same fixed names everywhere, and each teacher decides what they are out of", async () => {
    expect((await asha.get("/marks/tests")).body.items.map((x: any) => x.name)).toEqual(["Mid 1", "Mid 2", "Internal", "Assignment 1", "Assignment 2", "Quiz", "Practical", "End semester"]);
    const r = await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Mid 2", maxMarks: 30 }, { name: "Mid 1", maxMarks: 30 }] }).expect(201); t = Object.fromEntries(r.body.items.map((x: any) => [x.name, x.id]));
    await bala.post(`/marks/groups/${g2}/tests`, { tests: [{ name: "Mid 1", maxMarks: 20 }] }).expect(201);
    expect((await asha.get(`/marks/groups/${g1}`)).body.assessments.map((x: any) => [x.name, x.maxMarks])).toEqual([["Mid 1", 30], ["Mid 2", 30]]); expect((await bala.get(`/marks/groups/${g2}`)).body.assessments.map((x: any) => [x.name, x.maxMarks])).toEqual([["Mid 1", 20]]);
    await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "My own test", maxMarks: 5 }] }).expect(400);
    await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Mid 1", maxMarks: 99 }] }).expect(201); expect(await db.assessment.count({ where: { groupId: g1 } })).toBe(2); // asking twice adds nothing
  });
  it("keeps every teacher out of the others' groups", async () => {
    await bala.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Quiz", maxMarks: 10 }] }).expect(403); await bala.patch(`/marks/assessments/${t["Mid 1"]}`, { maxMarks: 50 }).expect(403); await bala.delete(`/marks/assessments/${t["Mid 1"]}`).expect(403);
    await bala.post("/marks/publish", { groupId: g1, assessmentIds: [t["Mid 1"]] }).expect(403); await asha.post("/marks/assessments", { subjectId: subject, name: "For everyone", type: "OTHER", maxMarks: 10, weight: 0 }).expect(403);
  });
  it("types two tests side by side and sends only one", async () => {
    await asha.put(`/marks/groups/${g1}`, { submit: false, marks: [mark("Mid 1", "1a", 24), mark("Mid 1", "2a", null, "ABSENT"), mark("Mid 1", "3a", 21), mark("Mid 2", "1a", 27)] }).expect(200);
    expect(await seen(s1)).toEqual({}); // saved is not sent
    expect((await asha.put(`/marks/groups/${g1}`, { submit: false, marks: [mark("Mid 2", "2a", 31)] })).body.error.message).toContain("Mid 2");
    expect((await asha.post("/marks/publish", { groupId: g1, assessmentIds: [t["Mid 1"]] }).expect(200)).body.changed).toBe(3);
    expect(await seen(s1)).toEqual({ "Mid 1": 24 }); expect(await seen(s2)).toEqual({ "Mid 1": "ABSENT" });
  });
  it("sends everything that is ready together, with one message for each student", async () => {
    await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Quiz", maxMarks: 10 }] }).expect(201).then((r) => (t.Quiz = r.body.items[0].id)); await db.notification.deleteMany();
    await asha.put(`/marks/groups/${g1}`, { submit: true, marks: [mark("Mid 2", "2a", 18), mark("Quiz", "1a", 9), mark("Quiz", "2a", 7)] }).expect(200);
    await asha.post("/marks/publish", { groupId: g1, assessmentIds: [t["Mid 1"], t["Mid 2"], t.Quiz] }).expect(200);
    expect(await seen(s1)).toEqual({ "Mid 1": 24, "Mid 2": 27, Quiz: 9 });
    const n = await db.notification.findMany(); expect(n).toHaveLength(2); expect(n[0]!.title).toBe("Mid 2 and Quiz marks are out for Teacher Marks");
  });
  it("corrects a mark after sending, keeps the old one and tells the student", async () => {
    const m = await db.mark.findFirstOrThrow({ where: { studentId: sid("1a"), assessmentId: t["Mid 1"] } }); await bala.post(`/marks/${m.id}/correct`, { score: 30, status: "SCORED", reason: "Not my student" }).expect(403);
    await asha.post(`/marks/${m.id}/correct`, { score: 26, status: "SCORED", reason: "Totalling error" }).expect(200); expect((await seen(s1))["Mid 1"]).toBe(26);
    expect(await db.markHistory.findFirstOrThrow({ where: { markId: m.id } })).toMatchObject({ fromScore: 24, toScore: 26, actorName: "Prof. Asha" }); expect(await db.notification.count({ where: { title: { contains: "corrected" } } })).toBe(1);
  });
  it("matches a sheet's own headings to the fixed names, and remembers what the teacher chose", async () => {
    let up = (await file(asha, [["Roll No", "Student", "M1", "Second Mid", "Viva"], ["PRN1A", "x", "26", "28", "9"], ["PRN2A", "x", "AB", "18", "8"]], "a.csv")).body; expect(up.tests).toEqual({ "Mid 1": "M1", "Mid 2": "Second Mid" }); expect(up.suggested.prn).toBe("Roll No");
    const r = (await asha.post(`/imports/${up.id}/preview`, { mapping: { prn: "Roll No", assessments: { [t["Mid 1"]!]: "M1", [t["Mid 2"]!]: "Second Mid", [t.Quiz!]: "Viva" } } }).expect(200)).body; expect(r.summary).toMatchObject({ changed: 2, unchanged: 4, errors: 0 });
    expect(r.rows[0].items.find((i: any) => i.assessment === "Mid 2")).toMatchObject({ result: "CHANGED", was: 27, score: 28 });
    await asha.post(`/imports/${up.id}/commit`).expect(200); expect(await seen(s1)).toEqual({ "Mid 1": 26, "Mid 2": 28, Quiz: 9 }); expect(await seen(s2)).toMatchObject({ Quiz: 8 });
    up = (await file(asha, [["Roll No", "M1", "Second Mid", "Viva"], ["PRN3A", "20", "20", "5"]], "b.csv")).body; expect(up.tests).toEqual({ "Mid 1": "M1", "Mid 2": "Second Mid", Quiz: "Viva" });
  });
  it("goes back to Admin's approval when the college asks for it", async () => {
    await w.admin.put("/system/policies", { values: { "marks.approvalRequired": true } }).expect(200); expect((await asha.get(`/marks/groups/${g1}`)).body).toMatchObject({ approval: true, canSend: false });
    await asha.post("/marks/publish", { groupId: g1, assessmentIds: [t.Quiz] }).expect(403); await w.admin.put("/system/policies", { values: { "marks.approvalRequired": false } }).expect(200);
  });
  it("keeps a student's marks when they move to a group with its own tests", async () => {
    const e = await db.enrolment.findFirstOrThrow({ where: { studentId: sid("1a"), status: "ACTIVE" } }), before = await seen(s1); await w.admin.post(`/enrolments/${e.id}/move`, { toGroupId: g2, reason: "Balancing groups" }).expect(200); expect(await seen(s1)).toEqual(before);
  });
});

describe("what a test is out of is the teacher's choice", () => {
  it("can change after sending, if every mark still fits, and students are told", async () => {
    const tg = (await w.group((await w.subject("OUT", "Out Of Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(tg, ["1a"]);
    const t = await browser("asha@test.edu"), [a] = (await t.post(`/marks/groups/${tg}/tests`, { tests: [{ name: "Internal", maxMarks: 70 }] }).expect(201)).body.items;
    await t.put(`/marks/groups/${tg}`, { submit: false, marks: [{ studentId: w.students["1a"]!.id, assessmentId: a.id, score: 35, status: "SCORED" }] }).expect(200); await t.post("/marks/publish", { groupId: tg, assessmentIds: [a.id] }).expect(200);
    await t.patch(`/marks/assessments/${a.id}`, { maxMarks: 30 }).expect(409); // 35 wouldn't fit
    await t.patch(`/marks/assessments/${a.id}`, { maxMarks: 50 }).expect(200); expect((await db.assessment.findUniqueOrThrow({ where: { id: a.id } })).maxMarks).toBe(50);
    expect(await db.notification.findFirst({ where: { user: { student: { prn: "PRN1A" } }, title: "Out Of Subject: Internal is now out of 50" } })).toBeTruthy();
  });
});
