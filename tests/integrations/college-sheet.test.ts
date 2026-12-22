import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type World } from "../world.js";

/** A made-up workbook in the shape of the college's own: a master list, one tab per section, and a tab of people who left. */
let w: World, core: string, elective: string; const g: Record<string, string> = {};
const book = (rows: (string | number)[][], left: string[] = ["250200900"]) => execFileSync("python3", ["-c", `import sys,io,json\nfrom openpyxl import Workbook\nd=json.loads(sys.stdin.read())\nw=Workbook();a=w.active;a.title="Section1"\na.append(["S.No","ID","Name","Email","Lab Section","Remarks"])\nm=w.create_sheet("MasterList")\nm.append(["S.No","ID","Name","Email","Theory Section","Lab Section","","","THEORY"])\nfor i,r in enumerate(d["rows"]): m.append([i+1]+r+["","","Section 1" if i==0 else "", 84 if i==0 else ""])\nx=w.create_sheet("Withdrawn Or Break")\nfor p in d["left"]: x.append(["",1,p,"Someone","","Sec 4","WithDrawn"])\nb=io.BytesIO();w.save(b);sys.stdout.buffer.write(b.getvalue())`], { input: JSON.stringify({ rows, left }) });
const send = (file: Buffer) => w.admin.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "STUDENTS").field("tab", "MasterList").attach("file", file, "college.xlsx");
const load = async (rows: (string | number)[][], left?: string[]) => {
  const up = (await send(book(rows, left)).expect(201)).body, map = up.suggested, p = (await w.admin.post(`/imports/${up.id}/preview`, { mapping: map, fillGroups: true }).then((r) => { if (r.status !== 200) throw new Error(JSON.stringify([r.body, map, up.columns])); return r; })).body;
  return { up, map, p, id: up.id as string, save: async () => (await w.admin.post(`/imports/${up.id}/commit`).expect(200)).body };
};
const inGroups = async (prn: string) => (await db.enrolment.findMany({ where: { student: { prn }, status: "ACTIVE" }, include: { group: true } })).map((e) => `${e.kind === "LAB" ? "Lab " : ""}${e.group.number}`).sort();
const ROWS = [["250200014", "First Student", "first.s-29@scds.test.edu", "Section 1", "Section 1"], ["250200015", "Second Student", "second.s-29@ scds.test.edu", "Section 1", "Section 8"], ["250200053", "Third Student", "third.s-29@scds.test.edu", "Section 3", "Section 3"], ["250200900", "Left Already", "left.a-29@scds.test.edu", "Section 4", "Section 4"], ["", "No Id", "noid-29@scds.test.edu", "Section 7", "Section 8"]];
beforeAll(async () => {
  w = await world(); core = (await w.subject("CORE", "Core Subject")).id; elective = (await w.subject("ELEC", "Elective Subject", { isElective: true })).id;
  for (const n of [1, 2, 3, 4]) g[`${n}`] = (await w.group(core, { number: n })).id; for (const n of [1, 3, 8]) g[`L${n}`] = (await w.group(core, { number: n, kind: "LAB" })).id; g.E = (await w.group(elective, { number: 1 })).id;
});

describe("the college's own student sheet", () => {
  it("matches its headings by itself, cleans emails, and leaves out people who left", async () => {
    const { map, p, up, save } = await load(ROWS); expect(up.tabs).toContain("Withdrawn Or Break");
    expect(map).toMatchObject({ prn: "ID", fullName: "Name", collegeEmail: "Email", section: "Theory Section", labSection: "Lab Section" });
    expect(p.summary).toMatchObject({ total: 5, new: 3, errors: 2 }); expect(p.rows[3].errors[0]).toContain("Withdrawn Or Break"); expect(p.rows[4].errors[0]).toBe("PRN is missing.");
    const r = await save(); expect(r.groups).toMatchObject({ enrolled: 6, moved: 0, problems: [] });
    expect((await db.student.findUniqueOrThrow({ where: { prn: "250200015" } })).collegeEmail).toBe("second.s-29@scds.test.edu"); expect(await db.student.count({ where: { prn: "250200900" } })).toBe(0);
  });
  it("puts each student in Group n for theory and Lab Group n for the lab, never in an elective", async () => {
    expect(await inGroups("250200014")).toEqual(["1", "Lab 1"]); expect(await inGroups("250200015")).toEqual(["1", "Lab 8"]); expect(await inGroups("250200053")).toEqual(["3", "Lab 3"]); expect(await db.enrolment.count({ where: { groupId: g.E } })).toBe(0);
  });
  it("moves only the student whose section changed when the sheet is loaded again", async () => {
    const r = await (await load(ROWS.map((x) => (x[0] === "250200014" ? [...x.slice(0, 3), "Section 2", "Section 8"] : x)))).save(); expect(r).toMatchObject({ new: 0, update: 1 }); expect(r.groups).toMatchObject({ enrolled: 0, moved: 2, already: 4 });
    expect(await inGroups("250200014")).toEqual(["2", "Lab 8"]); expect(await db.enrolment.count({ where: { student: { prn: "250200014" }, status: "TRANSFERRED" } })).toBe(2);
  });
  it("adds an elective's list from pasted PRNs, and says which it doesn't know", async () => {
    const r = (await w.admin.post("/students/lookup", { text: "250200014\n250200053, 250400023\n" }).expect(200)).body; expect(r.items).toHaveLength(2); expect(r.unknown).toEqual(["250400023"]);
    const other = (await w.admin.post("/students", { prn: "250400023", fullName: "Other School", collegeEmail: "other-29@soai.test.edu", homeSectionId: null }).expect(201)).body.id;
    expect((await w.admin.post("/enrolments", { groupId: g.E, studentIds: [...r.items.map((x: any) => x.id), other] })).status).toBeLessThan(300); expect(await db.enrolment.count({ where: { groupId: g.E, status: "ACTIVE" } })).toBe(3);
  });
  it("undoes an upload, but keeps anyone who already has records", async () => {
    const extra = [["250200101", "Wrong One", "w1-29@scds.test.edu", "Section 1", "Section 1"], ["250200102", "Wrong Two", "w2-29@scds.test.edu", "Section 1", "Section 1"], ["250200053", "Third Renamed", "third.s-29@scds.test.edu", "Section 3", "Section 3"]], { id, save } = await load(extra); await save();
    const kept = await db.student.findUniqueOrThrow({ where: { prn: "250200102" } }), s = (await w.admin.post("/attendance/sessions", { groupId: g["1"], startTime: "09:00", endTime: "10:00", mode: "MANUAL", reason: "Extra class" }).expect(201)).body.id; await w.admin.post(`/attendance/sessions/${s}/mark`, { reason: "Present today", marks: [{ studentId: kept.id, status: "PRESENT" }] }).expect(200);
    const r = (await w.admin.post(`/imports/${id}/undo`).expect(200)).body; expect(r).toMatchObject({ removed: 1, restored: 1 }); expect(r.kept).toEqual([{ name: "Wrong Two (250200102)", why: "Has attendance" }]);
    expect(await db.student.count({ where: { prn: "250200101" } })).toBe(0); expect((await db.student.findUniqueOrThrow({ where: { prn: "250200053" } })).fullName).toBe("Third Student"); await w.admin.post(`/imports/${id}/undo`).expect(409);
    await (await browser("asha@test.edu")).post(`/imports/${id}/undo`).expect(404);
  });
});
