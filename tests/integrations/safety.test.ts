import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { browser, db, in7, PASSWORD, world, type Browser, type World } from "../world.js";
import { lock, newCode, unlock } from "../../database/lock.js";
import { tick } from "../../backend/src/jobs.js";
import { keep, runBackup } from "../../backend/src/modules/safety/backups.js";
import { copyToDrive } from "../../backend/src/modules/safety/copies.js";
import { emptyBin } from "../../backend/src/modules/safety/files.js";
import { encrypt } from "../../backend/src/utils/crypto.js";
import { CAN } from "../../integrations/google-sheets/client.js";

let w: World, asha: Browser, s1: Browser, g1: string, subject: string; const real = globalThis.fetch;
/** An imitation of Google Drive, Sheets and Gmail that remembers what it was given. */
const drive = { files: new Map<string, { name: string; data: Buffer }>(), sheets: new Map<string, Record<string, unknown[][]>>(), mail: [] as string[], n: 0 };
beforeAll(async () => {
  process.env.BACKUP_DIR; vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
    const s = String(u); if (!/googleapis\.com/.test(s)) return real(u, init); const j = () => JSON.parse(String(init!.body)), id = `id${++drive.n}`;
    if (s.includes("gmail")) { drive.mail.push(Buffer.from(j().raw, "base64url").toString()); return Response.json({ id }); }
    if (s.includes("upload/drive")) { const b = Buffer.from(init!.body as Uint8Array), a = b.indexOf("octet-stream\r\n\r\n") + 16; drive.files.set(id, { name: /"name":"([^"]+)"/.exec(b.toString("latin1"))![1]!, data: b.subarray(a, b.lastIndexOf("\r\n--")) }); return Response.json({ id }); }
    if (s.includes("drive/v3/files")) { if (init?.method === "DELETE") { drive.files.delete(s.split("/").pop()!); return new Response(null, { status: 204 }); } return Response.json({ id }); }
    const m = /spreadsheets(?:\/([\w-]+))?(.*)/.exec(s)!; if (!m[1]) { drive.sheets.set(id, {}); return Response.json({ spreadsheetId: id }); } const book = drive.sheets.get(m[1]); if (!book) return new Response("{}", { status: 404 });
    if (m[2]!.startsWith(":batchUpdate")) for (const r of j().requests) book[r.addSheet.properties.title] = []; else if (m[2]!.includes("values:batchUpdate")) for (const d of j().data) book[d.range.slice(1, d.range.lastIndexOf("'"))] = d.values;
    return Response.json({ sheets: Object.keys(book).map((title) => ({ properties: { title } })) });
  });
  w = await world(); subject = (await w.subject("SAFE", "Safe Subject")).id; g1 = (await w.group(subject, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g1, ["1a", "2a"]); asha = await browser("asha@test.edu"); s1 = await browser("PRN1A");
  await db.integration.create({ data: { kind: "GOOGLE", status: "CONNECTED", accountEmail: "project@test.edu", scopes: Object.values(CAN), tokens: encrypt(JSON.stringify({ access: "a", refresh: "r", expiresAt: Date.now() + 36e5 })) } });
});
afterAll(() => void vi.unstubAllGlobals());

describe("copies outside the app", () => {
  it("writes attendance and sent marks to Google Sheets, and updates them after a correction", async () => {
    const s = (await asha.post("/attendance/sessions", { groupId: g1, startTime: "09:00", endTime: "10:00", mode: "MANUAL", reason: "Extra class" })).body.id, sid = (k: string) => w.students[k]!.id; await asha.post(`/attendance/sessions/${s}/mark`, { reason: "Seen in class", marks: [{ studentId: sid("1a"), status: "PRESENT" }] }); await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200);
    const [mid, two] = (await asha.post(`/marks/groups/${g1}/tests`, { tests: [{ name: "Mid 1", maxMarks: 30 }, { name: "Mid 2", maxMarks: 30 }] })).body.items; await asha.put(`/marks/groups/${g1}`, { submit: false, marks: [{ assessmentId: mid.id, studentId: sid("1a"), score: 24, status: "SCORED" }, { assessmentId: mid.id, studentId: sid("2a"), score: null, status: "ABSENT" }, { assessmentId: two.id, studentId: sid("1a"), score: 9, status: "SCORED" }] }); await asha.post("/marks/publish", { groupId: g1, assessmentIds: [mid.id] }).expect(200);
    await copyToDrive(); const books = (await w.admin.get("/safety")).body.copies as { kind: string; link: string; error: string | null }[], of = (k: string) => drive.sheets.get(/d\/(\w+)\//.exec(books.find((b) => b.kind === k)!.link)![1]!)!["SAFE Group 1"]!;
    expect(of("ATTENDANCE")[0]!.slice(-3)).toEqual(["Attended", "Classes", "Percentage"]); expect(of("ATTENDANCE").slice(1)).toEqual([["PRN1A", "Student 1a", "P", 1, 1, 100], ["PRN2A", "Student 2a", "A", 0, 1, 0]]);
    expect(of("MARKS")).toEqual([["PRN", "Name", "Mid 1 (30)"], ["PRN1A", "Student 1a", 24], ["PRN2A", "Student 2a", "AB"]]); // Mid 2 isn't sent yet, so it isn't copied
    const m = await db.mark.findFirstOrThrow({ where: { assessmentId: mid.id, studentId: sid("1a") } }); await asha.post(`/marks/${m.id}/correct`, { score: 26, status: "SCORED", reason: "Totalling error" }); await copyToDrive(); expect(of("MARKS")[1]![2]).toBe(26); expect(drive.sheets.size).toBe(2);
  });
  it("locks each backup, sends it to Drive, and only the recovery code opens it", async () => {
    const pdf = Buffer.from("%PDF-1.4 hello"); await w.admin.agent.post("/api/services/documents").set("x-campus-connect", "1").field("title", "Handbook").field("category", "OTHER").field("audience", "EVERYONE").attach("files", pdf, "handbook.pdf").expect(201);
    const r = await runBackup(false); expect(r).toMatchObject({ ok: true, cloudError: null }); const names = [...drive.files.values()].map((f) => f.name); expect(names).toHaveLength(2); expect(names[0]).toMatch(/^\d{4}-\d\d-\d\d_\d{6}(-\d+)?\.ccbackup$/);
    await s1.post("/safety/code", { password: PASSWORD }).expect(403); await w.admin.post("/safety/code", { password: "wrong-one" }).expect(400); const { code } = (await w.admin.post("/safety/code", { password: PASSWORD }).expect(200)).body; expect(code).toMatch(/^([A-Z2-9]{4}-){5}[A-Z2-9]{4}$/);
    const [dump, file] = [...drive.files.values()]; expect(unlock(dump!.data, code).subarray(0, 5).toString()).toBe("PGDMP"); expect(unlock(file!.data, code.toLowerCase().replace(/-/g, " "))).toEqual(pdf); expect(() => unlock(dump!.data, newCode())).toThrow("recovery code is wrong");
    const again = await w.admin.get(`/safety/backups/${r.id}/file`).buffer().parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); }); expect(unlock(again.body, code).subarray(0, 5).toString()).toBe("PGDMP");
    await runBackup(false); expect(drive.files.size).toBe(3); // the uploaded file went once
    expect((await w.admin.get("/safety")).body).toMatchObject({ late: false, drive: { on: true, error: null, filesWaiting: 0 } });
  });
  it("keeps two days of hourly backups, then one a day, then one a month", () => {
    const now = Date.parse("2026-12-21T12:00:00Z"), all = Array.from({ length: 24 * 90 }, (_, i) => ({ id: String(i), at: new Date(now - i * 36e5) })), k = keep(all, now); expect(k.has("0")).toBe(true); expect(k.has("47")).toBe(true); expect(k.size).toBeGreaterThan(48 + 27); expect(k.size).toBeLessThan(48 + 36); expect(keep([{ id: "old", at: new Date(0) }], now).size).toBe(1);
    expect(unlock(lock(Buffer.from("x"), "AB CD"), "ab-cd").toString()).toBe("x");
  });
  it("sends mail from the project account", async () => { expect((await w.admin.post("/integrations/email/test").expect(200)).body.to).toBe("admin@test.edu"); expect(drive.mail[0]).toContain("From: Campus Connect <project@test.edu>"); expect(drive.mail[0]).toContain("To: admin@test.edu"); });
});

describe("Admin's tools", () => {
  it("lists every upload, moves one to the recycle bin and brings it back", async () => {
    const f = (await w.admin.get("/safety/files")).body.items[0]; expect(f).toMatchObject({ name: "handbook.pdf", kind: "Document", belongsTo: "Handbook", uploader: "Admin" }); expect((await asha.get("/safety/files")).body.items).toEqual([]); await s1.get("/safety/files").expect(403); await asha.delete(`/safety/files/${f.id}`).expect(404);
    await w.admin.delete(`/safety/files/${f.id}`).expect(200); expect((await s1.get("/services/documents")).body.items).toEqual([]); await s1.get(`/services/files/${f.id}`).expect(404); expect((await w.admin.get("/safety/files?bin=1")).body.items[0].deletedBy).toBe("Admin");
    await emptyBin(); await w.admin.post(`/safety/files/${f.id}/restore`).expect(200); await s1.get(`/services/files/${f.id}`).expect(200);
    await w.admin.delete(`/safety/files/${f.id}`); await db.storedFile.update({ where: { id: f.id }, data: { deletedAt: new Date(Date.now() - 31 * 864e5) } }); await emptyBin(); expect(await db.storedFile.count()).toBe(0);
  });
  it("adds a second Admin, and never lets the last one go", async () => {
    await asha.get("/accounts/admins").expect(403); await w.admin.post("/accounts/admins", { name: "Backup Admin", email: "backup@test.edu", password: "wrong-one" }).expect(400);
    const r = (await w.admin.post("/accounts/admins", { name: "Backup Admin", email: "backup@test.edu", password: PASSWORD }).expect(201)).body; const b = await browser("backup@test.edu", r.password); await b.post("/auth/password", { current: r.password, next: "Blue-Kettle-77" }).expect(200); await b.get("/safety").expect(200);
    const me = (await w.admin.get("/accounts/admins")).body.items.find((x: any) => x.you); await w.admin.post(`/accounts/admins/${me.id}/remove`, { password: PASSWORD }).expect(409); await w.admin.post(`/accounts/admins/${r.id}/remove`, { password: PASSWORD }).expect(200); await b.get("/safety").expect(401);
    await w.admin.post("/accounts/admins", { name: "Student", email: "s1a@test.edu", password: PASSWORD }).expect(409);
  });
  it("lists classes nobody took attendance for, until they are taken or didn't happen", async () => {
    await db.enrolment.updateMany({ data: { startedAt: new Date(Date.now() - 10 * 864e5) } }); await w.slot(g1, "06:00", "06:50", -3).expect(201); const list = async () => (await asha.get("/attendance/missed")).body.items as { date: string; startTime: string }[], first = await list(); expect(first.map((x) => x.date)).toContain(in7(-3)); expect(first.length).toBeGreaterThan(0); expect((await (await browser("bala@test.edu")).get("/attendance/missed")).body.total).toBe(0);
    await asha.post("/attendance/not-held", { groupId: g1, date: in7(-3), startTime: "06:00", endTime: "06:50", reason: "College holiday" }).expect(201); expect((await list()).map((x) => x.date)).not.toContain(in7(-3)); await s1.post("/attendance/not-held", { groupId: g1, date: in7(-3), startTime: "06:00", endTime: "06:50", reason: "College holiday" }).expect(403);
  });
});
void tick; void mkdtempSync; void readFileSync; void writeFileSync; void tmpdir; void join;
