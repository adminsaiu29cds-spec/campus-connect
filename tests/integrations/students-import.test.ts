import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db, world, type World } from "../world.js";
import { encrypt } from "../../backend/src/utils/crypto.js";
import { CAN } from "../../integrations/google-sheets/client.js";
import { guess, sectionNumber } from "../../backend/src/modules/imports/mapping.js";

let w: World;
beforeAll(async () => { w = await world(); });
afterEach(() => vi.unstubAllGlobals());
const up = (text: string, extra: Record<string, string> = {}) => { let r = w.admin.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "STUDENTS"); for (const [k, v] of Object.entries(extra)) r = r.field(k, v); return r.attach("file", Buffer.from(text), "students.csv"); };
const FILE = "S.No,Reg No,Name of the Student,Section,Email ID,Mobile\n1,0012301,Asha Rao,Section 1,asha.rao@x.edu,9876543210\n2,0012302,Ravi K,A,ravi@x.edu,12\n3,0012302,Dup Prn,2,dup@x.edu,\n4,,No Prn,2,np@x.edu,\n5,0012305,Bad Mail,2,not-an-email,\n6,0012306,No Mail,7,,\n";

describe("student import", () => {
  it("suggests columns from the headings colleges use", () => {
    expect(guess(["S.No", "Reg No", "Name of the Student", "Sec", "Mail ID", "Mobile Number"])).toMatchObject({ prn: "Reg No", fullName: "Name of the Student", section: "Sec", collegeEmail: "Mail ID", phone: "Mobile Number" });
    expect(["3", "Section 3", "Sec-03", "S3", "A", "CSE-A"].map(sectionNumber)).toEqual([3, 3, 3, 3, null, null]);
  });
  it("previews every row, asks about lettered sections, and saves only what Admin approves", async () => {
    const u = (await up(FILE)).body, map = { mapping: u.suggested }; expect(u.suggested).toMatchObject({ prn: "Reg No", section: "Section" });
    const p = (await w.admin.post(`/imports/${u.id}/preview`, map).expect(200)).body;
    expect(p.unknownSections).toEqual([{ value: "A", rows: 1 }]); expect(p.summary).toMatchObject({ total: 6, new: 2, errors: 4 });
    expect(await db.student.count()).toBe(14);
    const q = (await w.admin.post(`/imports/${u.id}/preview`, { ...map, sectionMap: { A: w.sections[2]!.id } })).body; expect(q.summary).toMatchObject({ new: 3, errors: 3 });
    expect((await w.admin.post(`/imports/${u.id}/commit`).expect(200)).body.errorRows).toHaveLength(3);
    const s = await db.student.findUniqueOrThrow({ where: { prn: "0012301" }, include: { homeSection: true } }); expect([s.fullName, s.homeSection!.number, s.phone]).toEqual(["Asha Rao", 1, "9876543210"]); // leading zeros survive
    expect((await db.student.findUniqueOrThrow({ where: { prn: "0012302" }, include: { homeSection: true } })).homeSection!.number).toBe(3);
    expect((await db.importJob.findUniqueOrThrow({ where: { id: u.id } })).rows).toEqual([]);
  });
  it("can be run again without copying anyone", async () => {
    const before = await db.student.count(), u = (await up(FILE.replace("Asha Rao", "Asha S Rao"))).body;
    const p = (await w.admin.post(`/imports/${u.id}/preview`, { mapping: u.suggested, sectionMap: { A: w.sections[2]!.id } })).body; expect(p.summary).toMatchObject({ new: 0, update: 1, unchanged: 2 });
    await w.admin.post(`/imports/${u.id}/commit`).expect(200); expect(await db.student.count()).toBe(before); expect((await db.student.findUniqueOrThrow({ where: { prn: "0012301" } })).fullName).toBe("Asha S Rao");
  });
  it("defuses formulas in exports", async () => {
    await db.student.update({ where: { prn: "0012306" }, data: { fullName: "=HYPERLINK(\"http://evil\")" } });
    expect((await w.admin.get("/reports/students?format=csv")).text).toContain("'=HYPERLINK");
    for (const f of ["xlsx", "pdf"]) { const r = await w.admin.get(`/reports/students?format=${f}`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); }); expect(r.status).toBe(200); expect((r.body as Buffer).subarray(0, 2).toString()).toBe(f === "pdf" ? "%P" : "PK"); }
  });
});

describe("Google Sheets, against a stand-in for Google", () => {
  const link = "https://docs.google.com/spreadsheets/d/1b3ASXP2q1o8XcCEOKbITT6X7HHCAqHb0TDN1ZfiYCDg/edit?usp=drivesdk";
  const ask = () => w.admin.post("/imports/link", { kind: "STUDENTS", link });
  const connect = (expiresAt: number, refresh?: string) => { const data = { status: "CONNECTED", scopes: Object.values(CAN), tokens: encrypt(JSON.stringify({ access: "old", refresh, expiresAt })), lastError: null }; return db.integration.upsert({ where: { kind: "GOOGLE" }, create: { kind: "GOOGLE", ...data }, update: data }); };
  const google = (o: { sheet?: number; token?: number } = {}) => { const calls: string[] = []; vi.stubGlobal("fetch", async (u: string, init: RequestInit) => { calls.push(`${u.split("?")[0]} ${new Headers(init.headers).get("authorization") ?? ""}`); const j = (b: object, s = 200) => new Response(JSON.stringify(b), { status: s }); if (u.includes("oauth2.googleapis.com")) return o.token ? j({ error: "invalid_grant" }, o.token) : j({ access_token: "fresh", expires_in: 3600 }); if (o.sheet) return j({}, o.sheet); return u.includes("/values/") ? j({ values: [["PRN", "Name", "Section"], ["G001", "Gita", "4"], ["G002", "Hari"]] }) : j({ properties: { title: "Students" }, sheets: [{ properties: { title: "Sheet1" } }] }); }); return calls; };
  it("with nothing connected, a private sheet says how to share it; connecting starts Google's own sign-in, read-only", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>Sign in</html>", { status: 200, headers: { "content-type": "text/html" } })); // what Google shows for a private sheet
    const r = (await ask()).body.error; expect(r.code).toBe("NO_ACCESS"); expect(r.message).toContain("Anyone with the link");
    const u = new URL((await w.admin.post("/integrations/google/connect").expect(200)).body.url); expect(u.host).toBe("accounts.google.com"); expect(u.searchParams.get("scope")).toContain("spreadsheets.readonly"); expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  });
  it("41. renews an expired sign-in by itself", async () => {
    await connect(Date.now() - 1000, "r1"); const calls = google(), r = await ask(); expect(r.status).toBe(201); expect(r.body).toMatchObject({ fileName: "Students", rowCount: 2, columns: ["PRN", "Name", "Section"] });
    expect(calls.some((c) => c.includes("sheets.googleapis.com") && c.endsWith("Bearer fresh"))).toBe(true);
    const row = await db.integration.findUniqueOrThrow({ where: { kind: "GOOGLE" } }); expect(row.tokens).not.toContain("fresh"); expect(JSON.stringify((await w.admin.get("/integrations")).body)).not.toContain(row.tokens!);
  });
  it("says clearly when access was revoked, the sheet isn't shared, or Google is down", async () => {
    await connect(Date.now() - 1000, "r1"); google({ token: 400 }); expect((await ask()).body.error.code).toBe("RECONNECT"); expect((await db.integration.findUniqueOrThrow({ where: { kind: "GOOGLE" } })).status).toBe("NEEDS_RECONNECT");
    await connect(Date.now() + 9e5); for (const [s, code] of [[403, "NO_ACCESS"], [404, "NOT_FOUND"], [429, "RATE_LIMITED"], [500, "UNAVAILABLE"]] as const) { google({ sheet: s }); expect((await ask()).body.error.code).toBe(code); }
  });
});
