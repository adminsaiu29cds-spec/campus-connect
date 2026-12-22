import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, in7, world, type Browser, type World } from "../world.js";

// Subject DSH: Asha teaches group 1 (1a, 1b, 2a); Bala teaches group 2 (3a). Attendance: 1a 2/2, 1b 0/2, 2a 1/2, 3a 0/1.
let w: World, asha: Browser, bala: Browser, coord: Browser, s1: Browser, subject: string, g1: string, test: string;
const PAST = in7(-1);
async function take(b: Browser, groupId: string, start: string, marks: [string, string][]) {
  const id = (await b.post("/attendance/sessions", { groupId, mode: "MANUAL", date: PAST, startTime: start, endTime: `${start.slice(0, 2)}:50`, reason: "Taken on paper" }).expect(201)).body.id;
  await b.post(`/attendance/sessions/${id}/mark`, { reason: "Taken on paper", marks: marks.map(([k, status]) => ({ studentId: w.students[k]!.id, status })) }).expect(200);
  await b.post(`/attendance/sessions/${id}/close`, {}).expect(200);
}
const row = (b: { items: any[] }) => b.items.find((x) => x.id === subject);
beforeAll(async () => {
  w = await world(); [asha, bala, coord, s1] = [await browser("asha@test.edu"), await browser("bala@test.edu"), await browser("coord1@test.edu"), await browser("PRN1A")];
  subject = (await w.subject("DSH", "Dashboard Subject")).id;
  g1 = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g1, ["1a", "1b", "2a"]);
  const g2 = (await w.group(subject, { teacherIds: [w.teachers[1]!.id] })).id; await w.put(g2, ["3a"]);
  await db.enrolment.updateMany({ where: { groupId: { in: [g1, g2] } }, data: { startedAt: new Date(`${in7(-10)}T00:00:00Z`) } });
  await take(asha, g1, "08:00", [["1a", "PRESENT"], ["1b", "ABSENT"], ["2a", "PRESENT"]]);
  await take(asha, g1, "10:00", [["1a", "PRESENT"], ["1b", "ABSENT"], ["2a", "ABSENT"]]);
  await take(bala, g2, "08:00", [["3a", "ABSENT"]]);
  [test] = (await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Internal", maxMarks: 50 }] }).expect(201)).body.items.map((x: any) => x.id);
  await asha.put(`/marks/groups/${g1}`, { submit: false, marks: [["1a", 40], ["1b", 20], ["2a", 30]].map(([k, score]) => ({ assessmentId: test, studentId: w.students[k as string]!.id, score, status: "SCORED" })) }).expect(200);
});

describe("subject-wise dashboards", () => {
  it("a teacher sees only their own groups, with their own marks as they enter them", async () => {
    const r = row((await asha.get("/dashboard/subjects").expect(200)).body);
    expect(r).toMatchObject({ name: "Dashboard Subject", groups: 1, students: 3, percent: 50, classes: 6, below: 2, marks: 60, marksCount: 3 });
    expect(r.weeks.at(-1).percent).toBe(50);
    const d = (await asha.get(`/dashboard/subjects/${subject}`).expect(200)).body;
    expect(d.sections).toEqual([{ section: 1, students: 2, attendance: 50, marks: 60 }, { section: 2, students: 1, attendance: 50, marks: 60 }]);
    expect(d.marks.tests).toEqual([expect.objectContaining({ name: "Internal", outOf: 50, count: 3, average: 60, min: 40, median: 60, max: 80 })]);
    expect(d.belowList.map((x: any) => [x.prn, x.percent, x.need])).toEqual([["PRN1B", 0, 6], ["PRN2A", 50, 2]]);
    expect(d.groups).toHaveLength(1);
  });
  it("the Admin sees every group; Bala sees only his", async () => {
    expect(row((await w.admin.get("/dashboard/subjects").expect(200)).body)).toMatchObject({ groups: 2, students: 4, classes: 7, below: 3, percent: 42.9, marksCount: 0 }); // drafts aren't the Admin's to see yet
    expect(row((await bala.get("/dashboard/subjects").expect(200)).body)).toMatchObject({ groups: 1, students: 1, percent: 0, below: 1, marks: null });
  });
  it("a coordinator sees only students of their sections, and only approved marks", async () => {
    expect(row((await coord.get("/dashboard/subjects").expect(200)).body)).toMatchObject({ students: 2, percent: 50, classes: 4, below: 1, marks: null });
    const d = (await coord.get(`/dashboard/subjects/${subject}`).expect(200)).body;
    expect(d.sections.map((s: any) => s.section)).toEqual([1]); expect(d.belowList.map((x: any) => x.prn)).toEqual(["PRN1B"]);
  });
  it("students can't open the staff view; a subject outside the teacher's groups isn't found", async () => {
    await s1.get("/dashboard/subjects").expect(403); await s1.get(`/dashboard/subjects/${subject}`).expect(403);
    const other = (await w.subject("OTH", "Other Subject")).id; await w.group(other, { teacherIds: [w.teachers[1]!.id] });
    await asha.get(`/dashboard/subjects/${other}`).expect(404);
  });
  it("a student sees their attendance, what they can miss, the class total, and sent marks only", async () => {
    let me = (await s1.get("/dashboard/student/subjects").expect(200)).body.items.find((x: any) => x.id === subject);
    expect(me.attendance).toMatchObject({ percent: 100, attended: 2, classes: 2, miss: 0, classPercent: 50 }); expect(me.marks).toEqual([]);
    await asha.post("/marks/publish", { groupId: g1, assessmentIds: [test] }).expect(200);
    me = (await s1.get("/dashboard/student/subjects").expect(200)).body.items.find((x: any) => x.id === subject);
    expect(me.marks).toEqual([{ name: "Internal", outOf: 50, score: 40, status: "SCORED", percent: 80, classAverage: null }]); // three marks: too few for an average
    await w.admin.get("/dashboard/student/subjects").expect(403);
  });
  it("with five or more marks, the class average shows", async () => {
    const g = (await w.group(subject, { kind: "LAB", teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b", "2a", "2b", "3a"]);
    const [t] = (await asha.post(`/marks/groups/${g}/tests`, { tests: [{ name: "Practical", maxMarks: 20 }] }).expect(201)).body.items.map((x: any) => x.id);
    await asha.put(`/marks/groups/${g}`, { submit: false, marks: [["1a", 20], ["1b", 10], ["2a", 10], ["2b", 10], ["3a", 10]].map(([k, score]) => ({ assessmentId: t, studentId: w.students[k as string]!.id, score, status: "SCORED" })) }).expect(200);
    await asha.post("/marks/publish", { groupId: g, assessmentIds: [t] }).expect(200);
    const me = (await s1.get("/dashboard/student/subjects").expect(200)).body.items.find((x: any) => x.id === subject);
    expect(me.marks.find((m: any) => m.name === "Practical")).toMatchObject({ percent: 100, classAverage: 60 });
  });
});
