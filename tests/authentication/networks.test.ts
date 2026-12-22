import { createHash } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256Head, solve } from "../../frontend/src/utils/proof.js";
import { resetLimits } from "../../backend/src/middleware/security.js";
import { resetPressure } from "../../backend/src/modules/authentication/protection.js";
import { browser, db, PASSWORD, phone, world, type Browser, type World } from "../world.js";

/** Four separate campus Wi-Fi networks, two mobile carriers and an IPv6 connection. */
const NET = { hostel: "103.21.10.4", library: "103.22.40.9", lab: "14.139.7.2", office: "117.200.3.3", jio: "49.36.18.77", airtel: "223.187.4.12", ipv6: "2401:4900:1c2a:9f00::51" };
const nets = Object.values(NET);
let w: World;
const wrong = (b: Browser, login: string, password = "Wrong-Guess-1") => b.post("/auth/login", { login, password });
beforeAll(async () => { w = await world(); });
beforeEach(async () => { resetLimits(); resetPressure(); await db.user.updateMany({ data: { failedLogins: 0, lockedUntil: null } }); });

describe("signing in from shared and changing networks", () => {
  it("one person's wrong passwords never affect anyone else on the same Wi-Fi", async () => {
    const careless = await browser(undefined, PASSWORD, NET.hostel); for (let i = 0; i < 60; i++) await wrong(careless, "PRN1A");
    const others = await Promise.all(["PRN1B", "PRN2A", "PRN2B", "PRN3A", "PRN3B", "PRN4A"].map((p) => browser(p, PASSWORD, NET.hostel)));
    for (const o of others) await o.get("/auth/me").expect(200);
  });
  it("counts wrong passwords per account, whichever network they come from", async () => {
    for (let i = 0; i < 5; i++) await wrong(await browser(undefined, PASSWORD, nets[i]), "PRN5A").expect(401);
    expect((await wrong(await browser(undefined, PASSWORD, NET.ipv6), "PRN5A", PASSWORD)).body.error.code).toBe("LOCKED"); // a sixth network doesn't reset it
    expect(await db.auditLog.count({ where: { action: "auth.lock", summary: { contains: "Student 5a" } } })).toBe(1);
  });
  it("an attacker can't lock a student out of the phone they already use", async () => {
    const own = await browser("PRN5B", PASSWORD, NET.library); await own.post("/auth/logout").expect(200);
    const attacker = await browser(undefined, PASSWORD, NET.jio); for (let i = 0; i < 8; i++) await wrong(attacker, "PRN5B"); expect((await wrong(attacker, "PRN5B", PASSWORD)).body.error.code).toBe("LOCKED");
    own.move(NET.airtel); await own.post("/auth/login", { login: "PRN5B", password: PASSWORD }).expect(200); // their own phone, now on mobile data
    expect((await wrong(attacker, "PRN5B", PASSWORD)).body.error.code).toBe("LOCKED"); // still paused for everyone else
  });
  it("a remembered phone has its own limit, belongs to one account, and is forgotten when the password changes", async () => {
    const own = await browser("PRN6B"); await own.post("/auth/logout"); for (let i = 0; i < 10; i++) await wrong(own, "PRN6B").expect(401); expect((await wrong(own, "PRN6B")).status).toBe(429);
    for (let i = 0; i < 5; i++) await wrong(own, "PRN7A").expect(401); expect((await wrong(own, "PRN7A", PASSWORD)).body.error.code).toBe("LOCKED"); // no privilege on someone else's account
    resetLimits(); const r = await w.admin.post("/accounts/issue", { kind: "student", ids: [w.students["6b"]!.id], method: "password" }); expect(r.status).toBe(200); for (let i = 0; i < 5; i++) await wrong(own, "PRN6B").expect(401); expect((await wrong(own, "PRN6B")).body.error.code).toBe("LOCKED");
    const { passwordHash } = await db.user.findFirstOrThrow({ where: { student: { prn: "PRN1A" } } }); await db.user.updateMany({ where: { student: { prn: "PRN6B" } }, data: { passwordHash, mustChangePassword: false } }); // put it back for the next tests
  });
  it("answers the same for accounts that exist and ones that don't", async () => {
    const b = await browser(), run = async (login: string) => { const out = []; for (let i = 0; i < 6; i++) { const r = await wrong(b, login); out.push([r.status, r.body.error.code, r.body.error.message.replace(/\d+/, "n")]); } return out; };
    expect(await run("PRN7B")).toEqual(await run("NOSUCHPRN"));
  });
  it("slows a machine trying many accounts, without blocking any network", async () => {
    const bot = await browser(undefined, PASSWORD, NET.lab), regular = await browser("PRN2A", PASSWORD, NET.lab); await regular.post("/auth/logout");
    for (let i = 0; i < 150; i++) await wrong(bot, `GUESS${i}`); const held = await wrong(bot, "PRN3A", PASSWORD); expect([held.status, held.body.error.code]).toEqual([428, "PROOF_REQUIRED"]);
    await regular.post("/auth/login", { login: "PRN2A", password: PASSWORD }).expect(200); // a known phone on that same network notices nothing
    const fresh = await browser(undefined, PASSWORD, NET.lab), ask = await wrong(fresh, "PRN3B", PASSWORD), proof = await solve(ask.body.error.details); await fresh.post("/auth/login", { login: "PRN3B", password: PASSWORD, proof }).expect(200); // a new phone gets in after the puzzle
    expect((await (await browser()).post("/auth/login", { login: "PRN3B", password: PASSWORD, proof })).status).toBe(428); // a solution works once
    const other = await wrong(bot, "PRN4A", PASSWORD); expect((await bot.post("/auth/login", { login: "PRN4B", password: PASSWORD, proof: await solve(other.body.error.details) })).status).toBe(428); // and for one account only
  }, 60_000);
  it("the browser's puzzle code agrees with a standard SHA-256", () => { for (const s of ["", "abc", "x".repeat(55), "x".repeat(56), "x".repeat(130)]) expect(sha256Head(new TextEncoder().encode(s))).toBe(createHash("sha256").update(s).digest().readUInt32BE(0)); });
});

describe("many people, networks and devices at once", () => {
  it("signs in 84 devices together: 14 students on 6 networks each", async () => {
    const all = await Promise.all(Object.values(w.students).flatMap((s) => nets.slice(0, 6).map((n) => browser(s.prn, PASSWORD, n)))); expect(all).toHaveLength(84);
    const who = await Promise.all(all.map(async (b) => (await b.get("/auth/me")).body.student.prn)); expect(new Set(who).size).toBe(14); // nobody ends up in someone else's account
  }, 60_000);
  it("keeps a session while the phone moves between Wi-Fi networks, mobile data and IPv6", async () => { const b = await browser("PRN4B", PASSWORD, NET.hostel); for (const n of [...nets, NET.hostel]) { b.move(n); expect((await b.get("/auth/me").expect(200)).body.student.prn).toBe("PRN4B"); await b.post("/auth/preferences", { emailNotifications: true }).expect(200); } });
  it("treats devices on one shared address as separate sessions", async () => { const a = await browser("PRN1A", PASSWORD, NET.library), b = await browser("PRN1A", PASSWORD, NET.library); await a.post("/auth/logout").expect(200); await a.get("/auth/me").expect(401); await b.get("/auth/me").expect(200); });
});

describe("QR attendance across networks", () => {
  it("checks in a class spread over four Wi-Fi networks, two carriers and IPv6, at the same moment", async () => {
    const g = (await w.group((await w.subject("NET", "Network Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id, keys = ["1a", "1b", "2a", "2b", "3a", "3b", "4a"]; await w.put(g, keys).expect(201);
    await w.admin.put("/system/policies", { values: { "attendance.campusNetworks": ["103.21.0.0/16", "103.22.0.0/16", "14.139.0.0/16"] } }).expect(200); await w.admin.put("/system/policies", { values: { "attendance.campusNetworks": ["103.21.0.0"] } }).expect(400);
    const teacher = await browser("asha@test.edu", PASSWORD, NET.office), s = (await teacher.post("/attendance/sessions", { groupId: g, startTime: "06:00", endTime: "23:59", reason: "Extra class" })).body.id;
    const class_ = await Promise.all(keys.map(async (k, i) => { const b = await browser(`PRN${k.toUpperCase()}`, PASSWORD, nets[i]), p = await phone(b); await p.register(); return { b, p }; })), t = (await teacher.post(`/attendance/sessions/${s}/qr`)).body.token;
    const done = await Promise.all(class_.map(({ p }) => p.checkIn(t))); expect(done.map((r) => r.body.status)).toEqual(keys.map(() => "PRESENT"));
    const rec = await db.attendanceRecord.findMany({ where: { sessionId: s }, orderBy: { student: { prn: "asc" } } }); expect(rec.map((r) => [r.status, r.onCampus])).toEqual([["PRESENT", true], ["PRESENT", true], ["PRESENT", true], ["PRESENT", false], ["PRESENT", false], ["PRESENT", false], ["PRESENT", false]]);
    expect(await db.suspiciousFlag.count({ where: { sessionId: s } })).toBe(0); // mobile data is normal, so nobody is flagged
    await teacher.post(`/attendance/sessions/${s}/close`).expect(200);
  });
  it("finishes a check-in when the phone switches network between scanning and confirming", async () => {
    const g = (await db.subjectGroup.findFirstOrThrow({ where: { subject: { code: "NET" } } })).id, teacher = await browser("asha@test.edu"), s = (await teacher.post("/attendance/sessions", { groupId: g, startTime: "06:30", endTime: "23:59", reason: "Extra class" })).body.id; await db.device.deleteMany();
    const b = await browser("PRN1A", PASSWORD, NET.hostel), p = await phone(b); await p.register(); const c = (await p.scan((await teacher.post(`/attendance/sessions/${s}/qr`)).body.token)).body; b.move(NET.jio);
    expect((await b.post("/attendance/check-in", { challengeId: c.challengeId, signature: await p.sign(`${c.challengeId}.${c.nonce}.${c.sessionId}`) })).body.status).toBe("PRESENT");
  });
});
