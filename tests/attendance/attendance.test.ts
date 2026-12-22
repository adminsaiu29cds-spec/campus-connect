import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, in7, phone, TODAY, world, type Browser, type World } from "../world.js";
import { tick } from "../../backend/src/jobs.js";
import { resetLimits } from "../../backend/src/middleware/security.js";
import { sha256 } from "../../backend/src/utils/crypto.js";

let w: World, asha: Browser, group: string, a: Browser, b: Browser, pa: Awaited<ReturnType<typeof phone>>, pb: Awaited<ReturnType<typeof phone>>;
const sid = (k: string) => w.students[k]!.id;
const start = async (startTime: string, extra = {}) => (await asha.post("/attendance/sessions", { groupId: group, startTime, endTime: "23:59", reason: "Extra class", ...extra })).body.id as string;
const qr = async (s: string) => (await asha.post(`/attendance/sessions/${s}/qr`)).body.token as string;
const status = async (s: string, k: string) => (await db.attendanceRecord.findUnique({ where: { sessionId_studentId: { sessionId: s, studentId: sid(k) } } }))?.status;
const flags = (type: string) => db.suspiciousFlag.count({ where: { type } });
const expire = (raw: string, seconds: number) => db.attendanceQrToken.update({ where: { tokenHash: sha256(raw) }, data: { expiresAt: new Date(Date.now() - seconds * 1000) } });

beforeAll(async () => {
  w = await world();
  group = (await w.group((await w.subject("ATT", "Attendance Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id;
  await w.put(group, ["1a", "2a", "3a"]);
  asha = await browser("asha@test.edu"); a = await browser("PRN1A"); b = await browser("PRN2A");
  pa = await phone(a); pb = await phone(b);
  expect((await pa.register()).body.status).toBe("APPROVED"); expect((await pb.register()).body.status).toBe("APPROVED");
});

describe("attendance (acceptance tests 16 to 24)", () => {
  it("24. takes its roster from the group's enrolments, not from home sections", async () => {
    const s = await start("06:00"), d = (await asha.get(`/attendance/sessions/${s}`)).body;
    expect(d.records.map((r: { prn: string }) => r.prn).sort()).toEqual(["PRN1A", "PRN2A", "PRN3A"]); // 1b, 2b and 3b share those sections but not the group
    expect([d.groupId, d.group]).toEqual([group, "Attendance Subject, Group 1"]);
    await asha.post(`/attendance/sessions/${s}/cancel`, { reason: "Test only" }).expect(200);
  });
  it("records a real check-in, and scanning alone never marks anyone present", async () => {
    const s = await start("06:10"), t = await qr(s);
    expect((await pa.scan(t)).status).toBe(200); expect(await status(s, "1a")).toBe("NOT_MARKED");
    expect((await pa.checkIn(await qr(s))).body.status).toBe("PRESENT"); expect(await status(s, "1a")).toBe("PRESENT");
    expect(await db.attendanceQrToken.count({ where: { tokenHash: t } })).toBe(0); // the code itself is never stored
    await asha.post(`/attendance/sessions/${s}/close`).expect(200); expect(await status(s, "2a")).toBe("ABSENT");
  });
  it("16. student A can't check in for student B by any route", async () => {
    const s = await start("06:20");
    // A's phone, signed in as B: the device belongs to A.
    expect((await pa.checkIn(await qr(s), b)).body.error.code).toBe("DEVICE_TAKEN");
    // B's scan finished with A's signature.
    const scan = (await pb.scan(await qr(s))).body;
    expect((await b.post("/attendance/check-in", { challengeId: scan.challengeId, signature: await pa.sign(`${scan.challengeId}.${scan.nonce}.${scan.sessionId}`) })).body.error.code).toBe("BAD_SIGNATURE");
    // B's scan finished from A's login.
    expect((await a.post("/attendance/check-in", { challengeId: scan.challengeId, signature: await pb.sign(`${scan.challengeId}.${scan.nonce}.${scan.sessionId}`) })).body.error.code).toBe("WRONG_STUDENT");
    // Naming B in the request changes nothing.
    await a.post("/attendance/scan", { token: await qr(s), device: pa.thumbprint, studentId: sid("2a"), prn: "PRN2A" }).expect(200);
    expect(await status(s, "2a")).toBe("NOT_MARKED");
    // Registering A's phone to B's account.
    expect((await pa.register(b)).body.error.code).toBe("DEVICE_TAKEN");
    expect(await flags("SHARED_DEVICE")).toBeGreaterThan(0);
    await asha.post(`/attendance/sessions/${s}/cancel`, { reason: "Test only" });
  });
  it("17 and 18. rejects expired and reused codes", async () => {
    resetLimits();
    const s = await start("06:30"), old = await qr(s);
    await expire(old, 1); expect((await pa.scan(old)).body.error.code).toBe("QR_EXPIRED"); expect(await flags("STALE_QR")).toBe(0);
    await expire(old, 120); await pa.scan(old); expect(await flags("STALE_QR")).toBe(1); // long after: probably passed on
    const t = await qr(s); expect((await pa.scan(t)).status).toBe(200); expect((await pa.scan(t)).body.error.code).toBe("QR_REUSED");
    expect((await pa.scan("not-a-real-code-at-all")).body.error.code).toBe("QR_INVALID");
    const first = await qr(s); await qr(s); // a new code cuts the old one's life to seconds
    expect((await db.attendanceQrToken.findUniqueOrThrow({ where: { tokenHash: sha256(first) } })).expiresAt.getTime() - Date.now()).toBeLessThan(8500);
    await asha.post(`/attendance/sessions/${s}/cancel`, { reason: "Test only" });
  });
  it("19. turns away a student from outside the group", async () => {
    const s = await start("06:40"), c = await browser("PRN1B"), pc = await phone(c); await pc.register();
    expect((await pc.checkIn(await qr(s))).body.error.code).toBe("NOT_ENROLLED"); expect(await flags("WRONG_GROUP")).toBe(1);
    await asha.post(`/attendance/sessions/${s}/cancel`, { reason: "Test only" });
  });
  it("20. accepts one check-in, even when two arrive together", async () => {
    resetLimits();
    const s = await start("06:50"), x = (await pa.scan(await qr(s))).body, y = (await pa.scan(await qr(s))).body;
    const send = async (c: typeof x) => a.post("/attendance/check-in", { challengeId: c.challengeId, signature: await pa.sign(`${c.challengeId}.${c.nonce}.${c.sessionId}`) });
    const r = await Promise.all([send(x), send(x), send(y)]);
    expect(r.filter((q) => q.status === 200)).toHaveLength(1);
    expect((await pa.scan(await qr(s))).body.error.code).toBe("ALREADY_MARKED");
    const rec = await db.attendanceRecord.findUniqueOrThrow({ where: { sessionId_studentId: { sessionId: s, studentId: sid("1a") } }, include: { audits: true } }); expect(rec.audits).toHaveLength(1);
    await asha.post(`/attendance/sessions/${s}/close`);
  });
  it("21. refuses check-ins once the session closes", async () => {
    resetLimits();
    const s = await start("07:00"), scan = (await pa.scan(await qr(s))).body, t = await qr(s);
    await asha.post(`/attendance/sessions/${s}/close`, { confirmEmpty: true }).expect(200);
    expect((await a.post("/attendance/check-in", { challengeId: scan.challengeId, signature: await pa.sign(`${scan.challengeId}.${scan.nonce}.${scan.sessionId}`) })).body.error.code).toBe("SESSION_CLOSED");
    expect((await pa.scan(t)).body.error.code).toBe("SESSION_CLOSED"); expect(await flags("OUTSIDE_SESSION")).toBe(1);
  });
  it("22. flags a changed device and keeps it waiting for approval, without touching attendance", async () => {
    resetLimits();
    const p2 = await phone(a, "New phone"); expect((await p2.register()).body.status).toBe("PENDING"); expect(await flags("DEVICE_CHANGE")).toBe(1);
    const s = await start("07:10"); expect((await p2.checkIn(await qr(s))).body.error.code).toBe("DEVICE_PENDING");
    const d = (await w.admin.get("/devices")).body.items.find((x: { status: string }) => x.status === "PENDING");
    await a.post(`/devices/${d.id}/decide`, { approve: true, reason: "Self approval" }).expect(403);
    await w.admin.post(`/devices/${d.id}/decide`, { approve: true, reason: "Checked ID card" }).expect(200);
    expect((await p2.checkIn(await qr(s))).status).toBe(200);
    expect(await db.device.count({ where: { user: { student: { prn: "PRN1A" } }, status: "APPROVED" } })).toBe(1); // the old phone stopped working
    await asha.post(`/attendance/sessions/${s}/close`); pa = p2;
    expect((await pa.register(a, "wrong-password")).body.error.code).toBe("WRONG_PASSWORD");
  });
  it("23. needs an authorised person and a reason for manual changes, and logs both", async () => {
    const s = await start("07:20", { mode: "MANUAL" });
    expect((await asha.post(`/attendance/sessions/${s}/mark`, { marks: [{ studentId: sid("1a"), status: "PRESENT" }], reason: "" })).status).toBe(400);
    await a.post(`/attendance/sessions/${s}/mark`, { marks: [{ studentId: sid("1a"), status: "PRESENT" }], reason: "I was there" }).expect(403);
    await (await browser("bala@test.edu")).post(`/attendance/sessions/${s}/mark`, { marks: [{ studentId: sid("1a"), status: "PRESENT" }], reason: "Not my class" }).expect(403);
    await asha.post(`/attendance/sessions/${s}/mark`, { marks: [{ studentId: sid("1a"), status: "PRESENT" }, { studentId: sid("2a"), status: "ABSENT" }], reason: "Projector failed" }).expect(200);
    await asha.post(`/attendance/sessions/${s}/mark`, { marks: [{ studentId: sid("5a"), status: "PRESENT" }], reason: "Not in this group" }).expect(400);
    await asha.post(`/attendance/sessions/${s}/close`).expect(200);
    const log = await db.attendanceAudit.findFirstOrThrow({ where: { record: { sessionId: s, studentId: sid("1a") } } }); expect([log.actorName, log.reason, log.toStatus]).toEqual(["Prof. Asha", "Projector failed", "PRESENT"]);
  });
  it("handles a correction from request to decision", async () => {
    const rec = await db.attendanceRecord.findFirstOrThrow({ where: { studentId: sid("1a"), status: "ABSENT", session: { status: "CLOSED" } } });
    await a.post("/attendance/corrections", { sessionId: rec.sessionId, requested: "PRESENT", reason: "Phone battery died" }).expect(201);
    await a.post("/attendance/corrections", { sessionId: rec.sessionId, requested: "PRESENT", reason: "Asking again" }).expect(409);
    await b.post("/attendance/corrections", { sessionId: rec.sessionId.slice(0, -1) + "x", requested: "PRESENT", reason: "Wrong class" }).expect(404);
    const coord = await browser("coord1@test.edu"), c = (await coord.get("/attendance/corrections")).body.items[0];
    await a.post(`/attendance/corrections/${c.id}/decide`, { approve: true, note: "Approving myself" }).expect(403);
    await coord.post(`/attendance/corrections/${c.id}/decide`, { approve: true, note: "Teacher confirmed" }).expect(200);
    expect(await status(rec.sessionId, "1a")).toBe("PRESENT");
  });
  it("counts only the time a student was enrolled", async () => {
    const e = await db.enrolment.findFirstOrThrow({ where: { studentId: sid("3a"), groupId: group } }), before = await db.attendanceRecord.count({ where: { studentId: sid("3a") } });
    await w.admin.post(`/enrolments/${e.id}/withdraw`, { reason: "Left the group" }).expect(200);
    const s = await start("07:30", { mode: "MANUAL" }); await asha.post(`/attendance/sessions/${s}/mark`, { marks: [{ studentId: sid("1a"), status: "PRESENT" }], reason: "Roll call" }); await asha.post(`/attendance/sessions/${s}/close`);
    expect(await db.attendanceRecord.count({ where: { studentId: sid("3a") } })).toBe(before); // old records kept, no new ones
    expect((await w.admin.get(`/students/${sid("3a")}`)).body.attendance.subjects).toHaveLength(1);
  });
  it("doesn't mark a class absent when the teacher's connection drops, and resumes the same session", async () => {
    const s = await start("07:40"); expect(await start("07:40")).toBe(s);
    await db.attendanceSession.update({ where: { id: s }, data: { autoCloseAt: new Date(Date.now() - 1000) } }); await tick();
    expect((await db.attendanceSession.findUniqueOrThrow({ where: { id: s } })).status).toBe("CANCELLED"); expect(await db.attendanceRecord.count({ where: { sessionId: s, status: "ABSENT" } })).toBe(0);
    expect(await db.notification.count({ where: { title: { contains: "was not saved" } } })).toBe(1);
  });
  it("won't start for another day by QR, or twice for a closed class", async () => {
    expect((await asha.post("/attendance/sessions", { groupId: group, date: in7(-1), startTime: "09:00", endTime: "10:00", reason: "Yesterday" })).status).toBe(400);
    expect((await asha.post("/attendance/sessions", { groupId: group, date: TODAY, startTime: "06:10", endTime: "10:00", reason: "Again please" })).body.error.code).toBe("ALREADY_CLOSED");
  });
  it("reports add up", async () => {
    const r = (await asha.get("/reports/attendance-group")).body, [, held, p, late, abs, exc, pct] = r.rows[0];
    expect(held).toBe(await db.attendanceSession.count({ where: { status: "CLOSED" } })); expect(pct).toBeCloseTo(((p + late) / (p + late + abs)) * 100, 1); expect(exc).toBe(0);
    for (const k of ["attendance-daily", "attendance-monthly", "attendance-subject", "attendance-student", "attendance-shortage", "attendance-section"]) await asha.get(`/reports/${k}`).expect(200);
  });
});
