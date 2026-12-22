import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";

let w: World, one: string, two: string, subjectId: string, asha: Browser, bala: Browser, me: Browser, student: string, session: string;
beforeAll(async () => {
  w = await world(); subjectId = (await w.subject("HIS", "History Subject")).id; student = w.students["1a"]!.id;
  one = (await w.group(subjectId, { teacherIds: [w.teachers[0]!.id] })).id; two = (await w.group(subjectId, { teacherIds: [w.teachers[1]!.id] })).id; await w.put(one, ["1a", "2a"]).expect(201); await w.put(two, ["3a"]).expect(201);
  asha = await browser("asha@test.edu"); bala = await browser("bala@test.edu"); me = await browser("PRN1A");
});
const hold = async (b: Browser, groupId: string, startTime: string, marks: [string, "PRESENT" | "ABSENT"][]) => {
  const id = (await b.post("/attendance/sessions", { groupId, startTime, endTime: `${startTime.slice(0, 3)}55`, mode: "MANUAL", reason: "Acceptance test 10" }).expect(201)).body.id as string;
  await b.post(`/attendance/sessions/${id}/mark`, { reason: "Acceptance test 10", marks: marks.map(([k, status]) => ({ studentId: w.students[k]!.id, status })) }).expect(200); await b.post(`/attendance/sessions/${id}/close`, {}).expect(200); return id;
};
const own = async () => ({ attendance: (await me.get("/attendance/mine").expect(200)).body.subjects, marks: (await me.get("/marks/mine").expect(200)).body.subjects });

describe("history after a transfer", () => {
  it("10. keeps old attendance and marks, where they were earned, and builds on them in the new group", async () => {
    session = await hold(asha, one, "06:00", [["1a", "PRESENT"], ["2a", "ABSENT"]]);
    const mid = (await w.admin.post("/marks/assessments", { subjectId, name: "Mid semester", type: "MID_SEMESTER", maxMarks: 30, weight: 100 }).expect(201)).body.id as string;
    await asha.put(`/marks/groups/${one}`, { assessmentId: mid, submit: true, marks: [{ studentId: student, score: 24, status: "SCORED" }, { studentId: w.students["2a"]!.id, score: 18, status: "SCORED" }] }).expect(200);
    await w.admin.post("/marks/publish", { assessmentId: mid, groupId: one }).expect(200);
    const before = await own(); expect(before.attendance[0]).toMatchObject({ attended: 1, eligible: 1, percent: 100 }); expect(before.marks[0].assessments[0].score).toBe(24);

    const e = await db.enrolment.findFirstOrThrow({ where: { studentId: student, groupId: one, status: "ACTIVE" } }); await w.admin.post(`/enrolments/${e.id}/move`, { toGroupId: two, reason: "Timetable clash" }).expect(200);
    expect(await own()).toEqual(before); // nothing the student had is lost or changed
    expect(await db.attendanceRecord.findUniqueOrThrow({ where: { sessionId_studentId: { sessionId: session, studentId: student } }, include: { session: true } })).toMatchObject({ status: "PRESENT", session: { groupId: one } });
    expect(await db.mark.findFirstOrThrow({ where: { studentId: student } })).toMatchObject({ score: 24, groupId: one, state: "PUBLISHED" });
    expect(await db.enrolment.findFirstOrThrow({ where: { studentId: student, status: "ACTIVE", subjectId } })).toMatchObject({ groupId: two, previousId: e.id });

    // From now on the student is on the new group's list only, and both groups count towards one subject.
    await hold(bala, two, "07:00", [["1a", "ABSENT"], ["3a", "PRESENT"]]); const later = await hold(asha, one, "08:00", [["2a", "PRESENT"]]);
    expect(await db.attendanceRecord.count({ where: { sessionId: later, studentId: student } })).toBe(0); expect((await own()).attendance).toHaveLength(1); expect((await own()).attendance[0]).toMatchObject({ attended: 1, eligible: 2, percent: 50, groups: ["Group 1", "Group 2"] });
  });
  it("lets neither teacher reach the other group's record of the student", async () => { await bala.get(`/attendance/sessions/${session}`).expect(404); expect((await bala.get(`/marks/groups/${one}`)).status).toBeGreaterThanOrEqual(403); });
});
