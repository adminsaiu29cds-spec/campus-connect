import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { browser, db, in7, weekday, world, type World } from "../world.js";
import { DAYS } from "../../backend/src/utils/time.js";
import { facultySlug } from "../../integrations/github-timetable/client.js";
import { resetLimits } from "../../backend/src/middleware/security.js";

let w: World, sig = 0;
const k = (o: object) => ({ yearId: "scds-2", courseId: "linear-algebra", subject: "Linear Algebra", displayName: "", courseName: "", section: 1, faculty: "Prof. Dr.Beaula", room: "AB2 - 203", day: "Monday", startTime: "09:15", endTime: "10:10", lab: false, elective: null, ...o });
const DAY = DAYS[weekday(in7(1))]!;
const BASE = [k({ day: DAY }), k({ day: DAY, section: 2, faculty: "Prof. Beaula", startTime: "11:15", endTime: "12:10" }), k({ day: DAY, courseId: "emerging-tools-and-applications", subject: "Emerging Tools and Applications", section: 2, faculty: "Prof. Sonar", room: "AB1-101", startTime: "14:00", endTime: "14:55" })];
const site = (classes: unknown, o: { total?: number; down?: boolean; raw?: string; sig?: string } = {}) => { const s = o.sig ?? `sha256:test-${++sig}`; vi.stubGlobal("fetch", async (u: string) => { if (o.down) throw new TypeError("network"); if (u.includes("metadata")) return new Response(JSON.stringify({ data_signature: s, last_updated: "2026-12-01T00:00:00Z", total_classes: o.total ?? (classes as unknown[]).length })); return new Response(o.raw ?? JSON.stringify({ classes })); }); };
const sync = () => { resetLimits(); return w.admin.post("/timetable/sync"); };
const pending = () => db.timetableVersion.findFirstOrThrow({ where: { status: "PENDING" } });
beforeAll(async () => { w = await world(); });
afterEach(() => vi.unstubAllGlobals());

describe("timetable (acceptance tests 31 to 35)", () => {
  it("31. imports the source, waits for Admin, then builds groups with its teachers", async () => {
    site(BASE); expect((await sync().expect(200)).body).toMatchObject({ status: "PENDING", changes: 3 });
    expect(await db.timetableVersion.count({ where: { status: "ACTIVE" } })).toBe(0);
    await w.admin.post(`/timetable/versions/${(await pending()).id}/apply`).expect(200);
    const made = (await w.admin.post("/timetable/create-groups", { yearId: "scds-2" }).expect(200)).body.created; expect(made).toHaveLength(3);
    expect((await w.admin.post("/timetable/create-groups", { yearId: "scds-2" })).body.created).toEqual([]); // safe to press twice
    expect(await db.subjectGroup.findFirstOrThrow({ where: { subject: { code: "ETA" } } })).toMatchObject({ number: 1 }); // the site calls it 2; our group numbers are our own
    expect(facultySlug("Prof. Dr.Beaula")).toBe(facultySlug("Prof. Beaula")); expect(await db.teacher.count({ where: { sourceKey: "beaula" } })).toBe(1);
  });
  it("34. shows one student's classes from every group, with a mixed-section group", async () => {
    const la1 = await db.subjectGroup.findFirstOrThrow({ where: { subject: { code: "LA" }, number: 1 } }), eta = await db.subjectGroup.findFirstOrThrow({ where: { subject: { code: "ETA" } } });
    await w.put(la1.id, ["1a", "2a"]).expect(201); await w.put(eta.id, ["1a", "3a", "7a"]).expect(201);
    const r = (await (await browser("PRN1A")).get(`/timetable/mine?from=${in7(1)}&days=1`)).body; expect(r.classes.map((c: { startTime: string; subject: string; room: string }) => [c.startTime, c.subject, c.room])).toEqual([["09:15", "Linear Algebra", "AB2 - 203"], ["14:00", "Emerging Tools and Applications", "AB1 - 101"]]); expect(r.clashes).toEqual([]);
    expect((await (await browser("PRN3A")).get(`/timetable/mine?from=${in7(1)}&days=1`)).body.classes).toHaveLength(1);
  });
  it("35. shows a teacher their own classes", async () => {
    const t = await db.teacher.findFirstOrThrow({ where: { sourceKey: "beaula" } }); await w.admin.patch(`/teachers/${t.id}`, { email: "beaula@test.edu" }).expect(200);
    const pw = (await w.admin.post("/accounts/issue", { kind: "teacher", ids: [t.id], method: "password" })).body.issued[0].password, b = await browser("beaula@test.edu", pw); await b.post("/auth/password", { current: pw, next: "Quiet-Harbour-77" }).expect(200);
    const r = (await b.get(`/timetable/mine?from=${in7(1)}&days=1`)).body.classes; expect(r.map((c: { startTime: string }) => c.startTime)).toEqual(["09:15", "11:15"]);
  });
  it("32. detects a change, shows what moved, keeps links, and tells only the people affected", async () => {
    site([k({ day: DAY, room: "AB1 - 101", startTime: "10:15", endTime: "11:10" }), ...BASE.slice(1)]); expect((await sync()).body).toMatchObject({ status: "PENDING", changes: 1 });
    const v = await pending(), old = async () => (await (await browser("PRN1A")).get(`/timetable/mine?from=${in7(1)}&days=1`)).body.classes[0].startTime; expect(await old()).toBe("09:15");
    await db.notification.deleteMany(); await w.admin.post(`/timetable/versions/${v.id}/apply`).expect(200); expect(await old()).toBe("10:15");
    const told = await db.notification.findMany({ where: { type: "TIMETABLE" }, include: { user: { include: { student: true } } } }); expect(told.map((n) => n.user.student?.prn).filter(Boolean).sort()).toEqual(["PRN1A", "PRN2A"]);
  });
  it("33. keeps the working timetable when the site is down, changes format or sends half its data", async () => {
    const live = await db.timetableVersion.findFirstOrThrow({ where: { status: "ACTIVE" } });
    for (const f of [() => site([], { down: true }), () => site([{ nope: 1 }]), () => site(BASE, { total: 600 }), () => site([], { total: 0 }), () => site([], { total: 3, raw: "<html>" })]) { f(); expect((await sync()).status).toBeGreaterThanOrEqual(400); }
    expect((await db.timetableVersion.findFirstOrThrow({ where: { status: "ACTIVE" } })).id).toBe(live.id); expect(await db.timetableEntry.count({ where: { versionId: live.id } })).toBe(3); expect((await db.timetableSource.findFirstOrThrow()).lastError).toBeTruthy();
  });
  it("an update nobody applied is put aside when the site goes back to the live timetable", async () => {
    const live = await db.timetableVersion.findFirstOrThrow({ where: { status: "ACTIVE" } }), now = [k({ day: DAY, room: "AB1 - 101", startTime: "10:15", endTime: "11:10" }), ...BASE.slice(1)];
    site([k({ day: DAY, room: "AB2 - 101", startTime: "10:15", endTime: "11:10" }), ...BASE.slice(1)]); expect((await sync().expect(200)).body.status).toBe("PENDING");
    site(now, { sig: live.signature }); expect((await sync().expect(200)).body.status).toBe("UNCHANGED");
    expect(await db.timetableVersion.count({ where: { status: "PENDING" } })).toBe(0); expect((await db.timetableVersion.findFirstOrThrow({ where: { status: "ACTIVE" } })).id).toBe(live.id); expect((await db.timetableSource.findFirstOrThrow()).lastSignature).toBe(live.signature);
    site(now, { sig: live.signature }); expect((await sync().expect(200)).body.status).toBe("UNCHANGED");
  });
  it("runs a class exchange from request to changed timetable", async () => {
    const [la1, la2] = await db.subjectGroup.findMany({ where: { subject: { code: "LA" } }, orderBy: { number: "asc" } }), b = await browser("beaula@test.edu", "Quiet-Harbour-77");
    const ask = { type: "SUBSTITUTION", groupId: la1!.id, date: in7(1), startTime: "10:15", replacementTeacherId: w.teachers[0]!.id, reason: "Conference travel" };
    const r = (await b.post("/class-changes", ask).expect(201)).body; await b.post("/class-changes", ask).expect(409); await b.post(`/class-changes/${r.id}/decide`, { approve: true }).expect(403);
    const asha = await browser("asha@test.edu"), day = `/timetable/mine?from=${in7(1)}&days=1`; expect((await asha.get(day)).body.classes).toHaveLength(0); // nothing changes before approval
    await w.admin.post(`/class-changes/${r.id}/decide`, { approve: true }).expect(200);
    expect((await asha.get(day)).body.classes[0]).toMatchObject({ groupId: la1!.id, teachers: ["Prof. Asha"] }); expect((await b.get(day)).body.classes.map((c: { groupId: string }) => c.groupId)).toEqual([la2!.id]);
    expect((await (await browser("PRN1A")).get(day)).body.classes[0].change.note).toBe("Substitute teacher"); expect((await asha.get(`/timetable/mine?from=${in7(8)}&days=1`)).body.classes).toHaveLength(0); // one date only
    const x = await b.post("/class-changes", { type: "RESCHEDULE", groupId: la2!.id, date: in7(1), startTime: "11:15", newDate: in7(1), newStart: "10:30", newEnd: "11:25", reason: "Lab maintenance" }); expect(x.status).toBe(201);
    await w.admin.post(`/class-changes/${x.body.id}/decide`, { approve: false, note: "Too short notice" }).expect(200);
  });
});
