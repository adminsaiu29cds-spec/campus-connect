import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, phone, world, type Browser, type World } from "../world.js";

let w: World, asha: Browser, bala: Browser, g: string;
beforeAll(async () => {
  w = await world(); [asha, bala] = [await browser("asha@test.edu"), await browser("bala@test.edu")];
  g = (await w.group((await w.subject("ATT", "Attendance Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b"]);
});

describe("a new phone waiting for approval", () => {
  it("tells the student's teachers and coordinator, once, and tells the student the decision", async () => {
    const s = await browser("PRN1A"), first = await phone(s, "Old phone"); expect((await first.register()).body.status).toBe("APPROVED");
    const second = await phone(s, "New phone"), r = (await second.register().then((x) => x.body)) as { id: string; status: string }; expect(r.status).toBe("PENDING"); await second.register();
    const told = await db.notification.findMany({ where: { type: "DEVICE" }, include: { user: { select: { email: true } } } });
    expect(told.map((n) => n.user.email).sort()).toEqual(["asha@test.edu", "coord1@test.edu"]); expect(told[0]!.title).toBe("Student 1a (PRN1A) is waiting for phone approval"); // not Prof. Bala, who doesn't teach them
    expect(told.find((n) => n.user.email === "asha@test.edu")!.link).toBe("/teacher/requests?tab=devices");
    await asha.post(`/devices/${r.id}/decide`, { approve: true, reason: "Saw the student with this phone" }).expect(200);
    expect(await db.notification.findFirst({ where: { user: { student: { prn: "PRN1A" } }, type: "SECURITY" } })).toMatchObject({ title: "\"New phone\" can now be used for attendance" });
  });
});

describe("deleting a class's attendance", () => {
  let sid: string;
  beforeAll(async () => { sid = (await asha.post("/attendance/sessions", { groupId: g, mode: "MANUAL", startTime: "08:00", endTime: "08:50", reason: "Extra class" }).expect(201)).body.id; await asha.post(`/attendance/sessions/${sid}/mark`, { reason: "By hand", marks: [{ studentId: w.students["1a"]!.id, status: "PRESENT" }, { studentId: w.students["1b"]!.id, status: "ABSENT" }] }).expect(200); await asha.post(`/attendance/sessions/${sid}/close`, {}); });
  it("needs a reason, and only the class's teacher or Admin can do it", async () => {
    await asha.post(`/attendance/sessions/${sid}/delete`, {}).expect(400); await bala.post(`/attendance/sessions/${sid}/delete`, { reason: "Not mine" }).expect(403); await (await browser("PRN1A")).post(`/attendance/sessions/${sid}/delete`, { reason: "x" }).expect(403);
  });
  it("removes it, keeps what it held in the audit log, and tells the students", async () => {
    expect((await asha.post(`/attendance/sessions/${sid}/delete`, { reason: "Taken for the wrong day" }).expect(200)).body).toEqual({ ok: true, removed: 2 });
    expect(await db.attendanceSession.count({ where: { id: sid } })).toBe(0); expect(await db.attendanceRecord.count({ where: { sessionId: sid } })).toBe(0);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "attendance.delete" } }); expect(log.details).toMatchObject({ reason: "Taken for the wrong day", records: expect.arrayContaining([["PRN1A", "PRESENT"], ["PRN1B", "ABSENT"]]) });
    expect(await db.notification.count({ where: { type: "ATTENDANCE", title: { contains: "was removed" } } })).toBe(2);
    expect((await (await browser("PRN1A")).get("/attendance/mine")).body.overall.percent).toBeNull();
  });
  it("won't delete a class that is still open", async () => {
    const r0 = await asha.post("/attendance/sessions", { groupId: g, startTime: "00:01", endTime: "23:59", reason: "Extra class" }); if (r0.status !== 201) throw new Error(JSON.stringify(r0.body)); const open = r0.body.id;
    expect((await asha.post(`/attendance/sessions/${open}/delete`, { reason: "Opened by mistake" }).expect(409)).body.error.code).toBe("SESSION_OPEN");
  });
});
