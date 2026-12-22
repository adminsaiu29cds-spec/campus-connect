import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { browser, db, in7, phone, TODAY, world, type Browser, type World } from "../world.js";
import { tick } from "../../backend/src/jobs.js";
import { apart, metres } from "../../backend/src/modules/attendance/place.js";
import { resetLimits } from "../../backend/src/middleware/security.js";
import { sha256 } from "../../backend/src/utils/crypto.js";

/** What goes wrong in a real classroom, from the teacher's side and the student's. */
let w: World, asha: Browser, bala: Browser, g1: string, g2: string, st: Record<string, { b: Browser; p: Awaited<ReturnType<typeof phone>> }> = {};
const HERE = { lat: 12.653932, lng: 80.157731, accuracy: 20 }, sid = (k: string) => w.students[k]!.id;
const start = (startTime: string, extra: object = {}) => asha.post("/attendance/sessions", { groupId: g1, startTime, endTime: "23:59", reason: "Extra class", ...extra });
const qr = async (s: string) => (await asha.post(`/attendance/sessions/${s}/qr`)).body.token as string;
const status = async (s: string) => Object.fromEntries((await db.attendanceRecord.findMany({ where: { sessionId: s }, include: { student: true } })).map((r) => [r.student.prn, r.status]));
const checkIn = async (k: string, token: string, position?: object | null) => { const { b, p } = st[k]!, s = await p.scan(token); return s.status !== 200 ? s : b.post("/attendance/check-in", { challengeId: s.body.challengeId, signature: await p.sign(`${s.body.challengeId}.${s.body.nonce}.${s.body.sessionId}`), position }); };
const timeOut = async (s: string, shownFor: number, off: boolean) => {
  const end = Date.now() - 60_000; // the window ended a minute ago, after ten minutes
  await db.attendanceSession.update({ where: { id: s }, data: { openedAt: new Date(end - 600_000), autoCloseAt: new Date(end) } });
  await db.attendanceQrToken.updateMany({ where: { sessionId: s }, data: { issuedAt: new Date(end - 600_000 + shownFor * 1000) } });
  await db.jobRun.upsert({ where: { name: "close-attendance" }, create: { name: "close-attendance", lastRunAt: new Date(off ? end - 500_000 : end - 31_000) }, update: { lastRunAt: new Date(off ? end - 500_000 : end - 31_000) } });
  await tick();
};
beforeAll(async () => {
  w = await world(); const s = (await w.subject("CAS", "Case Subject")).id, t = [w.teachers[0]!.id];
  g1 = (await w.group(s, { teacherIds: t })).id; g2 = (await w.group(s, { teacherIds: t })).id;
  await w.put(g1, ["1a", "2a", "3a", "4a", "5a", "6a"]); await w.put(g2, ["7a", "7b"]);
  asha = await browser("asha@test.edu"); bala = await browser("bala@test.edu");
  for (const k of ["1a", "2a", "3a", "4a", "5a", "6a", "7a", "1b"]) { const b = await browser(`PRN${k.toUpperCase()}`), p = await phone(b); await p.register(); st[k] = { b, p }; }
});
beforeEach(() => resetLimits());

describe("a teacher's classroom", () => {
  it("offers to continue or close a class that is still open, and never just fails", async () => {
    const a = (await start("06:00")).body.id, r = await start("06:30");
    expect(r.status).toBe(409); expect(r.body.error).toMatchObject({ code: "SESSION_OPEN", details: { id: a, startTime: "06:00" } });
    await asha.post(`/attendance/sessions/${a}/cancel`, { reason: "Test only" }).expect(200);
    await asha.post(`/attendance/sessions/${(await start("06:30")).body.id}/cancel`, { reason: "Test only" }).expect(200);
  });
  it("marks nobody absent when the app was off, and lets the teacher finish the class", async () => {
    const s = (await start("07:00")).body.id; expect((await checkIn("1a", await qr(s))).status).toBe(200);
    await timeOut(s, 500, true);
    expect((await asha.get(`/attendance/sessions/${s}`)).body.status).toBe("REVIEW"); expect(await status(s)).toMatchObject({ PRN1A: "PRESENT", PRN2A: "NOT_MARKED" });
    expect((await st["1a"]!.b.get("/attendance/mine")).body.records).toHaveLength(0); // it doesn't count yet
    expect(await db.notification.count({ where: { dedupeKey: `review:${s}` } })).toBe(1);
    await asha.post(`/attendance/sessions/${s}/extend`).expect(200); expect((await checkIn("2a", await qr(s))).status).toBe(200); // open again
    await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200); expect(await status(s)).toMatchObject({ PRN1A: "PRESENT", PRN2A: "PRESENT", PRN3A: "ABSENT" });
  });
  it("holds the class when the code was on the screen for only a moment", async () => {
    const s = (await start("07:10")).body.id; await checkIn("1a", await qr(s)); await timeOut(s, 30, false);
    expect((await status(s)).PRN2A).toBe("NOT_MARKED"); await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200); expect((await status(s)).PRN2A).toBe("ABSENT");
  });
  it("closes by itself as usual when the code was on show the whole time", async () => {
    const s = (await start("07:20")).body.id; await checkIn("1a", await qr(s)); await timeOut(s, 580, false);
    expect(await status(s)).toMatchObject({ PRN1A: "PRESENT", PRN2A: "ABSENT" });
  });
  it("lets someone who joined the group after the class began check in, or be marked by hand", async () => {
    const s = (await start("07:30")).body.id; await w.put(g1, ["1b", "2b"]);
    expect((await checkIn("1b", await qr(s))).body.status).toBe("PRESENT");
    await asha.post(`/attendance/sessions/${s}/mark`, { reason: "Camera not working", marks: [{ studentId: sid("2b"), status: "PRESENT" }] }).expect(200);
    await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200); expect(await status(s)).toMatchObject({ PRN1B: "PRESENT", PRN2B: "PRESENT" });
  });
  it("takes a missed day from a paper list, without those who joined later", async () => {
    await db.enrolment.updateMany({ where: { groupId: g1, student: { prn: { in: ["PRN1A", "PRN2A"] } } }, data: { startedAt: new Date(Date.now() - 20 * 864e5) } });
    const s = (await start("09:00", { endTime: "10:00", mode: "MANUAL", date: in7(-2), reason: "The app was down" }).expect(201)).body.id;
    expect(Object.keys(await status(s)).sort()).toEqual(["PRN1A", "PRN2A"]);
    await asha.post(`/attendance/sessions/${s}/mark`, { reason: "From the paper list", marks: [{ studentId: sid("1a"), status: "PRESENT" }] }).expect(200); await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200);
    expect(await status(s)).toEqual({ PRN1A: "PRESENT", PRN2A: "ABSENT" });
  });
  it("teaches two groups in one room with one code, and keeps each group's own record", async () => {
    const s = (await start("10:00", { alsoGroupIds: [g2] }).expect(201)).body.id, t = await qr(s);
    expect((await checkIn("1a", t)).status).toBe(200); expect((await checkIn("7a", t)).body.className).toContain("Group 2");
    const d = (await asha.get(`/attendance/sessions/${s}`)).body; expect(d.records).toHaveLength(10); expect(d.group).toContain(" and ");
    await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200);
    const two = await db.attendanceSession.findFirstOrThrow({ where: { groupId: g2, startTime: "10:00" } }); expect(two.status).toBe("CLOSED"); expect(await status(two.id)).toEqual({ PRN7A: "PRESENT", PRN7B: "ABSENT" });
    await bala.post("/attendance/sessions", { groupId: g1, startTime: "10:30", endTime: "11:00", reason: "Not my group" }).expect(403);
  });
  it("sets a minimum for their own group, which that group's students see", async () => {
    await bala.put(`/attendance/groups/${g1}/minimum`, { minimum: 60 }).expect(403); await asha.put(`/attendance/groups/${g1}/minimum`, { minimum: 60 }).expect(200);
    expect((await st["1a"]!.b.get("/attendance/mine")).body.subjects[0].threshold).toBe(60);
    await asha.put(`/attendance/groups/${g1}/minimum`, { minimum: null }).expect(200); expect((await st["1a"]!.b.get("/attendance/mine")).body.subjects[0].threshold).toBe(75);
  });
  it("approves a new phone and decides a correction, for their own students only", async () => {
    const n = await phone(st["2a"]!.b, "New phone"); expect((await n.register()).body.status).toBe("PENDING"); const d = (await asha.get("/devices")).body.items.find((x: any) => x.label === "New phone");
    expect((await bala.get("/devices")).body.items).toHaveLength(0); await bala.post(`/devices/${d.id}/decide`, { approve: true, reason: "Saw the student" }).expect(404);
    await asha.post(`/devices/${d.id}/decide`, { approve: true, reason: "Saw the student" }).expect(200); st["2a"]!.p = n;
    const s = await db.attendanceSession.findFirstOrThrow({ where: { groupId: g1, startTime: "07:20", date: new Date(TODAY) } });
    const c = (await st["2a"]!.b.post("/attendance/corrections", { sessionId: s.id, requested: "PRESENT", reason: "I was in class" }).expect(201)).body.id;
    await bala.post(`/attendance/corrections/${c}/decide`, { approve: true, note: "I saw them" }).expect(404); await asha.post(`/attendance/corrections/${c}/decide`, { approve: true, note: "I saw them" }).expect(200); expect((await status(s.id)).PRN2A).toBe("PRESENT");
  });
});

describe("where the phone was", () => {
  const away = (m: number) => ({ ...HERE, lat: HERE.lat + m / 111_195 });
  it("measures distance and ignores a phone that isn't sure", () => {
    expect(Math.round(metres(HERE, away(400)))).toBe(400);
    const near = [0, 5, 12, 20, 30].map((m, i) => ({ recordId: `n${i}`, ...away(m) }));
    expect([...apart([...near, { recordId: "far", ...away(400) }, { recordId: "blurry", ...away(400), accuracy: 900 }], 150).keys()]).toEqual(["far"]);
    expect(apart(near.slice(0, 3).concat({ recordId: "x", ...away(900) }), 150).size).toBe(0); // too few phones to compare
  });
  it("warns the teacher, never changes attendance, and deletes every location when the class ends", async () => {
    const s = (await start("11:00")).body.id, at = async (k: string, p: object | null) => expect((await checkIn(k, await qr(s), p)).body.status).toBe("PRESENT");
    await at("1a", HERE); await at("2a", away(10)); await at("3a", away(25)); await at("4a", away(5)); await at("1b", away(15)); await at("5a", away(420)); await at("6a", { lat: 13.0827, lng: 80.2707, accuracy: 30 });
    const row = async (prn: string) => (await asha.get(`/attendance/sessions/${s}`)).body.records.find((r: any) => r.prn === prn);
    expect(await row("PRN1A")).toMatchObject({ place: "near", classDistance: null }); expect((await row("PRN5A")).classDistance).toBeGreaterThan(380);
    const chennai = await row("PRN6A"); expect(chennai).toMatchObject({ status: "PRESENT", place: "far" }); expect(chennai.distance).toBeGreaterThan(45_000);
    expect(await db.checkInPosition.count()).toBe(7);
    await asha.post(`/attendance/sessions/${s}/close`, {}).expect(200);
    expect(await db.checkInPosition.count()).toBe(0); expect((await status(s)).PRN6A).toBe("PRESENT"); expect((await row("PRN5A")).classDistance).toBeGreaterThan(380);
    expect((await db.suspiciousFlag.findMany({ where: { sessionId: s, type: { startsWith: "FAR" } } })).map((f) => f.type).sort()).toEqual(["FAR_FROM_CLASS", "FAR_FROM_COLLEGE"]);
  });
  it("lets a student check in without sharing it, and Admin can turn it off", async () => {
    let s = (await start("11:30")).body.id; await checkIn("1a", await qr(s), null); expect((await db.attendanceRecord.findFirstOrThrow({ where: { sessionId: s, status: "PRESENT" } })).place).toBe("none"); await asha.post(`/attendance/sessions/${s}/close`, {});
    await w.admin.put("/system/policies", { values: { "attendance.location": false } }).expect(200); s = (await start("11:40")).body.id; await checkIn("1a", await qr(s), HERE);
    expect((await db.attendanceRecord.findFirstOrThrow({ where: { sessionId: s, status: "PRESENT" } })).place).toBeNull(); expect(await db.checkInPosition.count()).toBe(0); await asha.post(`/attendance/sessions/${s}/close`, {});
    await w.admin.put("/system/policies", { values: { "attendance.campusPoint": "somewhere" } }).expect(400);
  });
});

describe("what the student sees", () => {
  it("shows a check-in at once, before the class is closed", async () => {
    const s = (await start("12:00")).body.id; await checkIn("1a", await qr(s)); expect((await st["1a"]!.b.get("/attendance/mine")).body.now[0]).toMatchObject({ status: "PRESENT" });
    await asha.post(`/attendance/sessions/${s}/close`, {}); expect((await st["1a"]!.b.get("/attendance/mine")).body.now).toEqual([]);
  });
  it("starts a new semester from zero and keeps the old one", async () => {
    const before = (await st["1a"]!.b.get("/attendance/mine")).body, old = await db.term.findFirstOrThrow({ where: { isCurrent: true } }), kept = await db.attendanceRecord.count();
    const t = (await w.admin.post("/system/terms", { name: "Even semester", year: "2026-27" }).expect(201)).body.id; await w.admin.post(`/system/terms/${t}/current`, { confirm: true }).expect(200);
    const now = (await st["1a"]!.b.get("/attendance/mine")).body; expect(now.overall.percent).toBeNull(); expect(now.records).toEqual([]);
    const past = (await st["1a"]!.b.get(`/attendance/mine?termId=${old.id}`)).body; expect(past.overall).toEqual(before.overall); expect(past.records).toHaveLength(before.records.length); expect(await db.attendanceRecord.count()).toBe(kept);
    void sha256;
  });
});
