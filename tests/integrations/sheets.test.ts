import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";
import { tick } from "../../backend/src/jobs.js";
import { encrypt } from "../../backend/src/utils/crypto.js";
import { CAN } from "../../integrations/google-sheets/client.js";

/** Google's own answers are imitated here; everything after them is the real thing. */
type Cell = string | number; const book: Record<string, Record<string, Cell[][]>> = {}; let down = false;
const url = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit?usp=sharing`, MARKS = "marks-sheet-0000000000000001", LIST = "student-list-000000000000002";
const real = globalThis.fetch;
beforeAll(() => { vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
  const m = /sheets\.googleapis\.com\/v4\/spreadsheets\/([\w-]+)(?:\/values\/([^?]+))?/.exec(String(u)); if (!m) return real(u, init); if (down || !book[m[1]!]) return new Response("{}", { status: 404 }); const s = book[m[1]!]!;
  return Response.json(m[2] ? { values: s[decodeURIComponent(m[2]).slice(1, -1)]!.map((r) => r.map(String)) } : { properties: { title: m[1] === MARKS ? "Asha marks" : "College list" }, sheets: Object.keys(s).map((title) => ({ properties: { title } })) });
}); });
afterAll(() => void vi.unstubAllGlobals());
let w: World, asha: Browser, bala: Browser, s1: Browser, g1: string, link: string; const t: Record<string, string> = {};
const every15 = async () => { await db.jobRun.deleteMany({ where: { name: "check-sheets" } }); await tick(); };
const seen = async (b: Browser) => Object.fromEntries((await b.get("/marks/mine")).body.subjects.flatMap((x: any) => x.assessments).map((a: any) => [a.name, a.score ?? a.status]));
const now = async () => (await asha.get(`/sheets?groupId=${g1}`)).body.items[0];
beforeAll(async () => {
  w = await world(); const subject = (await w.subject("SHT", "Sheet Subject")).id; g1 = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g1, ["1a", "2a", "3a"]); asha = await browser("asha@test.edu"); bala = await browser("bala@test.edu"); s1 = await browser("PRN1A");
  for (const x of (await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Mid 1", maxMarks: 30 }, { name: "Mid 2", maxMarks: 30 }] })).body.items) t[x.name] = x.id;
  await db.integration.create({ data: { kind: "GOOGLE", status: "CONNECTED", accountEmail: "project@test.edu", scopes: Object.values(CAN), tokens: encrypt(JSON.stringify({ access: "a", refresh: "r", expiresAt: Date.now() + 36e5 })) } });
  book[MARKS] = { Sheet1: [["Roll", "Name", "M1", "M2"], ["PRN1A", "x", 20, ""], ["PRN2A", "x", "AB", ""], ["PRN3A", "x", 25, ""]] };
});

describe("a teacher's own sheet", () => {
  it("connects, and waits for the teacher the first time", async () => {
    await bala.post("/sheets", { kind: "MARKS", groupId: g1, url: url(MARKS), mapping: { prn: "Roll", tests: { "Mid 1": "M1", "Mid 2": "M2" } } }).expect(403);
    const r = (await asha.post("/sheets", { kind: "MARKS", groupId: g1, url: url(MARKS), mapping: { prn: "Roll", tests: { "Mid 1": "M1", "Mid 2": "M2" } } }).expect(201)).body; link = r.id;
    expect(r).toMatchObject({ status: "WAITING", title: "Asha marks", pending: { summary: { total: 3 }, stop: [] } }); expect(JSON.stringify(r)).not.toContain("cells"); expect(await seen(s1)).toEqual({}); expect((await bala.get("/sheets")).body.items).toEqual([]);
    expect((await asha.post(`/sheets/${link}/accept`, { send: true }).expect(200)).body).toEqual({ saved: 3, sent: 3 }); expect(await seen(s1)).toEqual({ "Mid 1": 20 }); expect((await now()).status).toBe("OK");
  });
  it("shows the teacher what changed, and does nothing when nothing did", async () => {
    await every15(); expect((await now()).status).toBe("OK"); book[MARKS]!.Sheet1![1]![2] = 21; await every15();
    const l = await now(); expect(l.status).toBe("WAITING"); expect(l.pending.changes).toEqual([{ prn: "PRN1A", name: "Student 1a", test: "Mid 1", was: 20, now: "21", sent: true }]); expect(await seen(s1)).toEqual({ "Mid 1": 20 });
    expect(await db.notification.count({ where: { type: "SHEET", title: { contains: "1 mark changed" } } })).toBe(1); await asha.post(`/sheets/${link}/accept`, {}).expect(200); expect(await seen(s1)).toEqual({ "Mid 1": 21 }); expect(await db.markHistory.count()).toBe(1);
  });
  it("sends by itself once the teacher turns that on", async () => {
    await asha.patch(`/sheets/${link}`, { auto: true }).expect(200); for (const [i, v] of [[1, 28], [2, 15], [3, 30]] as const) book[MARKS]!.Sheet1![i]![3] = v; await every15();
    expect(await now()).toMatchObject({ status: "OK", message: "3 marks saved and sent." }); expect(await seen(s1)).toEqual({ "Mid 1": 21, "Mid 2": 28 });
  });
  it("still stops for a deleted mark, a mark over the maximum, and leaves them out if asked", async () => {
    book[MARKS]!.Sheet1![1]![3] = ""; book[MARKS]!.Sheet1![2]![3] = 99; await every15(); const l = await now();
    expect(l.status).toBe("WAITING"); expect(l.pending.stop).toEqual(["1 cell has a problem", "1 mark was deleted from the sheet"]); expect(l.pending.gone).toEqual([{ prn: "PRN1A", test: "Mid 2", was: "28" }]); expect(await seen(s1)).toEqual({ "Mid 1": 21, "Mid 2": 28 });
    await asha.post(`/sheets/${link}/ignore`).expect(200); await every15(); expect((await now()).status).toBe("OK"); expect(await seen(s1)).toEqual({ "Mid 1": 21, "Mid 2": 28 });
  });
  it("never undoes a correction made in the app because the sheet is older", async () => {
    const m = await db.mark.findFirstOrThrow({ where: { studentId: w.students["1a"]!.id, assessmentId: t["Mid 1"] } }); await asha.post(`/marks/${m.id}/correct`, { score: 29, status: "SCORED", reason: "Rechecked paper" }).expect(200);
    book[MARKS]!.Sheet1![3]![2] = 26; await every15(); expect(await seen(s1)).toMatchObject({ "Mid 1": 29 }); expect(await seen(await browser("PRN3A"))).toMatchObject({ "Mid 1": 26 });
  });
  it("says so when the sheet can't be opened or a column is renamed, and recovers by itself", async () => {
    down = true; await asha.post(`/sheets/${link}/check`).expect(200); expect((await now()).status).toBe("ERROR"); expect((await now()).message).toContain("not shared"); down = false; await every15(); expect((await now()).status).toBe("OK");
    book[MARKS]!.Sheet1![0]![2] = "First"; await every15(); expect((await now()).message).toContain('"M1" isn\'t in the sheet'); book[MARKS]!.Sheet1![0]![2] = "M1"; await every15(); expect((await now()).status).toBe("OK");
    await asha.delete(`/sheets/${link}`).expect(200); expect(await seen(s1)).toMatchObject({ "Mid 1": 29 });
  });
});

describe("the college's student sheet", () => {
  const row = (n: number, id: string, name: string, s: number) => [n, id, name, `${id}@scds.test.edu`, `Section ${s}`, `Section ${s}`], head = ["S.No", "ID", "Name", "Email", "Theory Section", "Lab Section"]; let id: string;
  it("adds and updates students by itself, but never touches what Admin changed later", async () => {
    await asha.post("/sheets", { kind: "STUDENTS", url: url(LIST), mapping: { columns: { prn: "ID" } } }).expect(403);
    book[LIST] = { MasterList: [head, row(1, "250200014", "One Student", 1), row(2, "250200015", "Two Student", 2)], "Withdrawn Or Break": [["", "1", "250200099", "Gone"]] };
    const r = (await w.admin.post("/sheets", { kind: "STUDENTS", url: url(LIST), tab: "MasterList", mapping: { columns: { prn: "ID", fullName: "Name", collegeEmail: "Email", section: "Theory Section", labSection: "Lab Section" }, fillGroups: true } }).expect(201)).body; id = r.id; expect(r).toMatchObject({ status: "OK", message: "2 added and 0 updated from the sheet." });
    const one = await db.student.findUniqueOrThrow({ where: { prn: "250200014" } }); expect(one.userId).toBeTruthy(); await w.admin.patch(`/students/${one.id}`, { fullName: "One Corrected" }).expect(200);
    book[LIST]!.MasterList!.push(row(3, "250200016", "Three Student", 3)); book[LIST]!.MasterList![2]![4] = "Section 4"; await every15();
    expect(await db.student.findUniqueOrThrow({ where: { prn: "250200016" }, include: { homeSection: true } })).toMatchObject({ homeSection: { number: 3 } }); expect(await db.student.findUniqueOrThrow({ where: { prn: "250200015" }, include: { homeSection: true } })).toMatchObject({ homeSection: { number: 4 } }); expect((await db.student.findUniqueOrThrow({ where: { prn: "250200014" } })).fullName).toBe("One Corrected");
  });
  it("asks Admin about anyone who disappears, and remembers the answer", async () => {
    book[LIST]!.MasterList!.splice(1, 1); book[LIST]!["Withdrawn Or Break"]!.push(["", "2", "250200016", "Three Student"]); await every15();
    const l = (await w.admin.get("/sheets")).body.items[0]; expect(l.status).toBe("WAITING"); expect(l.pending.gone.map((x: any) => [x.prn, x.why]).sort()).toEqual([["250200014", "Not in the sheet any more"], ["250200016", 'Listed in "Withdrawn Or Break"']]); expect(await db.student.count({ where: { status: "ACTIVE", prn: { startsWith: "2502" } } })).toBe(3);
    const left = l.pending.gone.find((x: any) => x.prn === "250200016").id; expect((await w.admin.post(`/sheets/${id}/gone`, { withdraw: [left] }).expect(200)).body).toEqual({ withdrawn: 1, kept: 1 }); expect((await db.student.findUniqueOrThrow({ where: { prn: "250200016" } })).status).toBe("WITHDRAWN");
    book[LIST]!.MasterList!.push(row(9, "250200030", "New Student", 5)); await every15(); expect((await w.admin.get("/sheets")).body.items[0].status).toBe("OK"); expect(await db.student.count({ where: { prn: "250200030" } })).toBe(1);
  });
});
