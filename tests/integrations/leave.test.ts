import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, in7, world, type Browser, type World } from "../world.js";

let w: World, asha: Browser, coord: Browser, s1: Browser, g: string;
const PAST = in7(-2);
const status = async (prn: string, sessionId: string) => (await db.attendanceRecord.findFirstOrThrow({ where: { sessionId, student: { prn } } })).status;
async function absentClass(start: string) {
  const id = (await asha.post("/attendance/sessions", { groupId: g, mode: "MANUAL", date: PAST, startTime: start, endTime: `${start.slice(0, 2)}:50`, reason: "Missed day" }).expect(201)).body.id;
  await asha.post(`/attendance/sessions/${id}/mark`, { reason: "Taken by hand", marks: [{ studentId: w.students["1a"]!.id, status: "ABSENT" }, { studentId: w.students["1b"]!.id, status: "PRESENT" }] }).expect(200);
  await asha.post(`/attendance/sessions/${id}/close`, {}); return id as string;
}
const ask = (b: Browser, url: string, f: Record<string, string>) => { let r = b.agent.post(`/api${url}`).set("x-campus-connect", "1"); for (const [k, v] of Object.entries(f)) r = r.field(k, v); return r; };
beforeAll(async () => {
  w = await world(); [asha, coord, s1] = [await browser("asha@test.edu"), await browser("coord1@test.edu"), await browser("PRN1A")];
  g = (await w.group((await w.subject("LEV", "Leave Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b"]);
  await db.enrolment.updateMany({ where: { groupId: g }, data: { startedAt: new Date(`${in7(-10)}T00:00:00Z`) } });
});

describe("a student's on-duty and medical leave", () => {
  it("OD: the coordinator is told, and approving it turns the missed class into present", async () => {
    const cls = await absentClass("08:00");
    const id = (await ask(s1, "/services/leave", { type: "ON_DUTY", fromDate: PAST, toDate: PAST, reason: "Hackathon for the college" }).expect(201)).body.id;
    expect(await db.notification.findFirst({ where: { user: { email: "coord1@test.edu" }, type: "LEAVE" } })).toMatchObject({ title: "Student 1a asked for on duty (od)", link: "/coordinator/requests" });
    await coord.post(`/services/leave/${id}/decide`, { approve: true }).expect(200);
    expect(await status("PRN1A", cls)).toBe("PRESENT"); expect(await status("PRN1B", cls)).toBe("PRESENT");
    expect((await db.notification.findFirstOrThrow({ where: { user: { student: { prn: "PRN1A" } }, type: "LEAVE" } })).body).toContain("1 missed class is now marked present");
    expect(await db.notification.count({ where: { user: { email: "asha@test.edu" }, type: "LEAVE" } })).toBe(1); // the subject teacher hears of it
    const hist = await db.attendanceAudit.findFirstOrThrow({ where: { record: { sessionId: cls, student: { prn: "PRN1A" } }, toStatus: "PRESENT", method: "SYSTEM" } }); expect(hist.reason).toBe("On duty (OD) approved by Coord One");
  });
  it("medical: missed classes stop counting against the student", async () => {
    await db.leaveRequest.deleteMany(); const cls = await absentClass("10:00"), before = (await s1.get("/attendance/mine")).body.overall;
    const id = (await ask(s1, "/services/leave", { type: "MEDICAL", fromDate: PAST, toDate: PAST, reason: "Fever, certificate attached" }).expect(201)).body.id;
    await coord.post(`/services/leave/${id}/decide`, { approve: true }).expect(200); expect(await status("PRN1A", cls)).toBe("EXCUSED");
    const after = (await s1.get("/attendance/mine")).body.overall; expect(after.eligible).toBe(before.eligible - 1); expect(after.percent).toBe(100);
  });
  it("a request approved before the class: OD counts present when the class closes", async () => {
    await db.leaveRequest.deleteMany(); const id = (await ask(s1, "/services/leave", { type: "ON_DUTY", fromDate: PAST, toDate: PAST, reason: "Sports meet for the college" }).expect(201)).body.id; await coord.post(`/services/leave/${id}/decide`, { approve: true }).expect(200);
    const cls = (await asha.post("/attendance/sessions", { groupId: g, mode: "MANUAL", date: PAST, startTime: "12:00", endTime: "12:50", reason: "Missed day" }).expect(201)).body.id; await asha.post(`/attendance/sessions/${cls}/mark`, { reason: "Taken by hand", marks: [{ studentId: w.students["1b"]!.id, status: "PRESENT" }] }).expect(200);
    await asha.post(`/attendance/sessions/${cls}/close`, { confirmEmpty: true }).expect(200); expect(await status("PRN1A", cls)).toBe("PRESENT");
  });
  it("can be withdrawn while waiting, not after a decision", async () => {
    await db.leaveRequest.deleteMany(); const id = (await ask(s1, "/services/leave", { type: "PERSONAL", fromDate: in7(3), toDate: in7(3), reason: "Family function at home" }).expect(201)).body.id;
    await s1.delete(`/services/leave/${id}`).expect(200); expect(await db.notification.count({ where: { dedupeKey: `leave:${id}` } })).toBe(0);
    const two = (await ask(s1, "/services/leave", { type: "PERSONAL", fromDate: in7(4), toDate: in7(4), reason: "Family function at home" }).expect(201)).body.id; await coord.post(`/services/leave/${two}/decide`, { approve: false, note: "Exam that day" }).expect(200);
    expect((await s1.delete(`/services/leave/${two}`).expect(409)).body.error.code).toBe("DECIDED");
  });
});

describe("a teacher's own leave and OD", () => {
  it("goes to Admin with the classes it would miss, and the teacher hears the decision", async () => {
    await w.slot(g, "09:00", "09:50", 1).expect(201);
    const id = (await ask(asha, "/services/staff-leave", { type: "MEDICAL", fromDate: in7(1), toDate: in7(1), reason: "Surgery, certificate attached" }).expect(201)).body.id;
    expect(await db.notification.findFirst({ where: { user: { email: "admin@test.edu" }, type: "LEAVE" } })).toMatchObject({ title: "Prof. Asha asked for medical leave", link: "/admin/requests?tab=staff" });
    const row = (await w.admin.get("/services/staff-leave").expect(200)).body.items.find((x: { id: string }) => x.id === id); expect(row.classes).toHaveLength(1); expect(row.classes[0]).toContain("Leave Subject");
    expect((await asha.get("/services/staff-leave?all=0")).body.items.map((x: { id: string }) => x.id)).toEqual([id]); await s1.get("/services/staff-leave").expect(403); // students have no staff leave to see
    await asha.post(`/services/staff-leave/${id}/decide`, { approve: true }).expect(403); await w.admin.post(`/services/staff-leave/${id}/decide`, { approve: true, note: "Get well soon" }).expect(200);
    expect(await db.notification.findFirst({ where: { user: { email: "asha@test.edu" }, title: { contains: "was approved" } } })).toMatchObject({ body: "Get well soon" });
    expect((await ask(s1, "/services/staff-leave", { type: "PERSONAL", fromDate: in7(2), toDate: in7(2), reason: "Trying the staff form" })).status).toBe(403);
  });
});

describe("medical reports", () => {
  it("can be added after the request is sent, and the coordinator is told", async () => {
    await db.leaveRequest.deleteMany(); const id = (await ask(s1, "/services/leave", { type: "MEDICAL", fromDate: in7(5), toDate: in7(6), reason: "Hospital tests next week" }).attach("files", Buffer.from("%PDF-1.4 certificate"), "certificate.pdf").expect(201)).body.id;
    await s1.agent.post(`/api/services/leave/${id}/files`).set("x-campus-connect", "1").attach("files", Buffer.from("%PDF-1.4 scan report"), "scan.pdf").attach("files", Buffer.from("%PDF-1.4 blood report"), "blood.pdf").expect(200);
    expect((await s1.get("/services/leave")).body.items[0].files.map((f: { name: string }) => f.name).sort()).toEqual(["blood.pdf", "certificate.pdf", "scan.pdf"]);
    expect(await db.notification.findFirst({ where: { user: { email: "coord1@test.edu" }, title: { contains: "added 2 reports" } } })).toBeTruthy();
    const coordSees = (await coord.get("/services/leave")).body.items.find((x: { id: string }) => x.id === id); expect(coordSees.files).toHaveLength(3);
    await (await browser("PRN1B")).agent.post(`/api/services/leave/${id}/files`).set("x-campus-connect", "1").attach("files", Buffer.from("%PDF-1.4 x"), "x.pdf").expect(404); // not their request
  });
});
