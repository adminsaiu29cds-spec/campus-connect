import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";

let w: World, asha: Browser, subject: string, g1: string, mid: string, end: string, s1: Browser;
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(",")).join("\n"));
const send = (b: Browser, file: Buffer, name = "marks.csv", extra: Record<string, string> = {}) => { let r = b.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "MARKS").field("subjectId", subject); for (const [k, v] of Object.entries(extra)) r = r.field(k, v); return r.attach("file", file, name); };
const preview = (b: Browser, id: string, assessments: Record<string, string>) => b.post(`/imports/${id}/preview`, { mapping: { prn: "PRN", assessments } });
beforeAll(async () => {
  w = await world(); subject = (await w.subject("MRK", "Marks Subject", { credits: 4 })).id;
  g1 = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; const g2 = (await w.group(subject, { teacherIds: [w.teachers[1]!.id] })).id;
  await w.put(g1, ["1a", "2a", "3a"]); await w.put(g2, ["4a"]);
  mid = (await w.admin.post("/marks/assessments", { subjectId: subject, name: "Mid semester", type: "MID_SEMESTER", maxMarks: 30, weight: 40 }).expect(201)).body.id;
  end = (await w.admin.post("/marks/assessments", { subjectId: subject, name: "End semester", type: "END_SEMESTER", maxMarks: 60, weight: 60 }).expect(201)).body.id;
  await w.admin.put("/system/policies", { values: { "marks.approvalRequired": true } }).expect(200); // the stricter of the two ways
  asha = await browser("asha@test.edu"); s1 = await browser("PRN1A");
});

describe("marks (acceptance tests 25 to 30)", () => {
  it("26 to 28. names every problem: unknown PRN, not enrolled, duplicate row, over the maximum, not a number, blank", async () => {
    const up = await send(asha, csv([["PRN", "Name", "Mid"], ["PRN1A", "x", "25"], ["PRN2A", "x", "31"], ["NOPE99", "x", "10"], ["PRN5A", "x", "10"], ["PRN4A", "x", "10"], ["PRN1A", "x", "26"], ["PRN3A", "x", "abc"]])); expect(up.status).toBe(201);
    const r = (await preview(asha, up.body.id, { [mid]: "Mid" }).expect(200)).body, text = JSON.stringify(r.rows);
    for (const m of ["31 is outside 0–30", "No student has this PRN", "isn't enrolled in this subject", "isn't in one of your groups", "The same PRN is also on row 2", "isn't a mark"]) expect(text).toContain(m);
    expect(r.summary).toMatchObject({ rows: 7, new: 1 });
  });
  it("25. imports a real Excel file whose header isn't on the first row", async () => {
    const py = `import sys,io\nfrom openpyxl import Workbook\nw=Workbook();s=w.active\nfor r in [["Sai University"],["Mid semester marks"],["PRN","Student Name","Mid (30)"],["PRN1A","A",24],["PRN2A","B","AB"],["PRN3A","C",18.5]]: s.append(r)\nb=io.BytesIO();w.save(b);sys.stdout.buffer.write(b.getvalue())`;
    const up = await send(asha, execFileSync("python3", ["-c", py]), "mid.xlsx"); expect(up.body.columns).toEqual(["PRN", "Student Name", "Mid (30)"]);
    const r = (await preview(asha, up.body.id, { [mid]: "Mid (30)" })).body; expect(r.summary).toMatchObject({ new: 3, errors: 0 });
    expect((await asha.post(`/imports/${up.body.id}/commit`).expect(200)).body).toMatchObject({ saved: 3, state: "SUBMITTED" });
    await asha.post(`/imports/${up.body.id}/commit`).expect(409);
    const m = await db.mark.findMany({ orderBy: { student: { prn: "asc" } } }); expect(m.map((x) => [x.score, x.status])).toEqual([[24, "SCORED"], [null, "ABSENT"], [18.5, "SCORED"]]);
  });
  it("reads legacy .xls files", async () => {
    const py = `import sys,io,xlwt\nw=xlwt.Workbook();s=w.add_sheet("M")\nfor i,r in enumerate([["PRN","End"],["PRN1A",48]]):\n  [s.write(i,j,c) for j,c in enumerate(r)]\nb=io.BytesIO();w.save(b);sys.stdout.buffer.write(b.getvalue())`;
    const up = await send(asha, execFileSync("python3", ["-c", py]), "end.xls"); expect(up.status).toBe(201); expect(up.body.columns).toEqual(["PRN", "End"]); await asha.post(`/imports/${up.body.id}/discard`).expect(200);
  });
  it("29. only an authorised person can approve or publish, and students see nothing before that", async () => {
    const batch = { assessmentId: mid, groupId: g1 }, seen = async () => (await s1.get("/marks/mine")).body.subjects[0].assessments;
    expect(await seen()).toEqual([]);
    await asha.post("/marks/approve", batch).expect(403); await asha.post("/marks/publish", batch).expect(403); await s1.post("/marks/publish", batch).expect(403);
    expect((await w.admin.post("/marks/publish", batch)).body.error.code).toBe("NOTHING_TO_DO"); // not approved yet
    await w.admin.post("/marks/approve", batch).expect(200); expect(await seen()).toEqual([]);
    expect(JSON.stringify((await s1.get("/students/me")).body.results)).not.toContain("24");
    await w.admin.post("/marks/publish", batch).expect(200); expect((await seen())[0]).toMatchObject({ name: "Mid semester", score: 24 });
    expect(await db.notification.count({ where: { type: "MARKS", user: { student: { isNot: null } } } })).toBe(3); // the students
    expect(await db.notification.count({ where: { type: "MARKS", user: { email: "asha@test.edu" } } })).toBe(1); // and the teacher hears it was approved
  });
  it("30. protects approved marks from re-upload and typing, and keeps the old value on correction", async () => {
    const up = await send(asha, csv([["PRN", "Mid"], ["PRN1A", "30"], ["PRN2A", "AB"]])), r = (await preview(asha, up.body.id, { [mid]: "Mid" })).body;
    expect(r.rows[0].items[0].error).toContain("Already published as 24"); expect(r.rows[1].items[0].result).toBe("UNCHANGED");
    expect((await asha.post(`/imports/${up.body.id}/commit`)).body.error.code).toBe("NOTHING_VALID");
    await asha.put(`/marks/groups/${g1}`, { assessmentId: mid, submit: true, marks: [{ studentId: w.students["1a"]!.id, score: 30, status: "SCORED" }] }).expect(409);
    const m = await db.mark.findFirstOrThrow({ where: { studentId: w.students["1a"]!.id } });
    await asha.post(`/marks/${m.id}/correct`, { score: 27, status: "SCORED", reason: "Totalling error" }).expect(403);
    await w.admin.post(`/marks/${m.id}/correct`, { score: 27, status: "SCORED", reason: "Totalling error" }).expect(200);
    expect(await db.markHistory.findFirstOrThrow({ where: { markId: m.id } })).toMatchObject({ fromScore: 24, toScore: 27, reason: "Totalling error", actorName: "Admin" });
  });
  it("won't import the same file twice by accident", async () => {
    const f = csv([["PRN", "End"], ["PRN1A", "48"], ["PRN2A", "30"], ["PRN3A", "42"]]), up = await send(asha, f, "end.csv"); await preview(asha, up.body.id, { [end]: "End" }); await asha.post(`/imports/${up.body.id}/commit`).expect(200);
    expect((await send(asha, f, "end.csv")).body.error.code).toBe("SAME_FILE");
  });
  it("works out the grade, SGPA and CGPA once every assessment is out", async () => {
    expect((await s1.get("/marks/mine")).body).toMatchObject({ sgpa: null, sgpaPending: 1 });
    const batch = { assessmentId: end, groupId: g1 }; await w.admin.post("/marks/approve", batch); await w.admin.post("/marks/publish", batch);
    const r = (await s1.get("/marks/mine")).body; // 27/30 of 40 + 48/60 of 60 = 36 + 48 = 84
    expect(r.subjects[0]).toMatchObject({ percent: 84, grade: "A+", points: 9 }); expect(r.sgpa).toBe(9);
    await w.admin.put(`/students/${w.students["1a"]!.id}/results`, { label: "Semester 1", sgpa: 8, credits: 20 }).expect(200);
    expect((await s1.get("/marks/mine")).body.cgpa).toBe(8.17); // (8*20 + 9*4) / 24
  });
  it("keeps marks after a transfer", async () => {
    const e = await db.enrolment.findFirstOrThrow({ where: { studentId: w.students["1a"]!.id, status: "ACTIVE" } }), to = await db.subjectGroup.findFirstOrThrow({ where: { subjectId: subject, number: 2 } });
    await w.admin.post(`/enrolments/${e.id}/move`, { toGroupId: to.id, reason: "Balancing groups" }).expect(200);
    expect((await s1.get("/marks/mine")).body.subjects[0].percent).toBe(84);
  });
  it("rejects damaged and disguised files", async () => {
    expect((await send(asha, Buffer.from("hello"), "marks.xlsx")).body.error.code).toBe("FILE_CONTENT");
    expect((await send(asha, Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.alloc(200)]), "marks.xlsx")).body.error.code).toBe("SHEET_UNREADABLE");
    expect((await send(asha, Buffer.from("x"), "marks.exe")).body.error.code).toBe("FILE_TYPE");
  });
});
