import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, in7, PASSWORD, world, type World } from "../world.js";

let w: World;
beforeAll(async () => { w = await world(); });
const active = (studentKey: string) => db.enrolment.findMany({ where: { studentId: w.students[studentKey]!.id, status: "ACTIVE" }, include: { group: { include: { subject: true } } } });

describe("academic groups (acceptance tests 1 to 10)", () => {
  it("1. starts with seven numbered home sections, and Admin can add, rename and deactivate", async () => {
    const r = await w.admin.get("/sections").expect(200);
    expect(r.body.items.map((s: { number: number; name: string }) => [s.number, s.name])).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => [n, `Section ${n}`]));
    const s = (await w.admin.post("/sections", { number: 8 }).expect(201)).body;
    await w.admin.post("/sections", { number: 8 }).expect(409);
    await w.admin.patch(`/sections/${s.id}`, { name: "Section 8 (new)", active: false }).expect(200);
    expect((await w.admin.patch(`/sections/${w.sections[0]!.id}`, { active: false })).body.error.code).toBe("SECTION_IN_USE");
  });
  it("2. holds a subject for one section", async () => {
    const s = await w.subject("ONE", "One Section Subject"), g = await w.group(s.id);
    expect((await w.put(g.id, ["1a", "1b"]).expect(201)).body.enrolled).toHaveLength(2);
  });
  it("3 and 4. mixes sections in a group, and never reads a group number as a section number", async () => {
    const s = await w.subject("AIA", "AI Applications", { isElective: true }), g1 = await w.group(s.id), g2 = await w.group(s.id);
    expect([g1.name, g2.name]).toEqual(["AI Applications, Group 1", "AI Applications, Group 2"]);
    await w.put(g1.id, ["2a", "3a"]).expect(201); await w.put(g2.id, ["1a", "7a"]).expect(201);
    const roster = (await w.admin.get(`/groups/${g1.id}`)).body.enrolments.map((e: { student: { homeSection: { number: number } } }) => e.student.homeSection.number).sort();
    expect(roster).toEqual([2, 3]); // Group 1 holds nobody from Section 1
    expect((await db.student.findUniqueOrThrow({ where: { id: w.students["2a"]!.id }, include: { homeSection: true } })).homeSection!.number).toBe(2);
  });
  it("5. lets one student take several electives", async () => {
    for (const [c, n] of [["E1", "Elective One"], ["E2", "Elective Two"]] as const) await w.put((await w.group((await w.subject(c, n, { isElective: true })).id)).id, ["2b"]).expect(201);
    expect(await active("2b")).toHaveLength(2);
    const me = await (await browser("PRN2B")).get("/groups").expect(200);
    expect(me.body.items.map((g: { subject: string }) => g.subject).sort()).toEqual(["Elective One", "Elective Two"]);
  });
  it("6. changes an elective and keeps the old one on record", async () => {
    const [old] = await active("2b"), to = await w.group((await w.subject("CC", "Cloud Computing")).id);
    await w.admin.post(`/enrolments/${old!.id}/move`, { toGroupId: to.id, reason: "Changed elective" }).expect(200);
    const was = await db.enrolment.findUniqueOrThrow({ where: { id: old!.id }, include: { history: true } }), now = await db.enrolment.findFirstOrThrow({ where: { previousId: old!.id } });
    expect([was.status, now.status, now.groupId]).toEqual(["WITHDRAWN", "ACTIVE", to.id]);
    expect(was.endedAt).not.toBeNull(); expect(was.history).toHaveLength(2);
    expect(await db.auditLog.count({ where: { action: "enrolment.change", entityId: w.students["2b"]!.id } })).toBe(1);
  });
  it("7. transfers between groups of one subject", async () => {
    const e = (await active("2a"))[0]!, to = await db.subjectGroup.findFirstOrThrow({ where: { subjectId: e.subjectId, number: 2 } });
    expect((await w.admin.post(`/enrolments/${e.id}/move`, { toGroupId: to.id, reason: "Balancing groups" }).expect(200)).body.transfer).toBe(true);
    expect((await db.enrolment.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("TRANSFERRED");
  });
  it("8. prevents duplicates, also in the database and when two requests arrive together", async () => {
    const s = await w.subject("DUP", "Duplicate Check"), a = await w.group(s.id), b = await w.group(s.id);
    await w.put(a.id, ["6a"]).expect(201);
    expect((await w.put(a.id, ["6a"])).body.skipped[0].issues[0].type).toBe("ALREADY_IN_GROUP");
    const other = (await w.put(b.id, ["6a"], { override: true, reason: "Trying anyway" })).body;
    expect(other.skipped[0].issues[0].type).toBe("DUPLICATE_SUBJECT");
    const term = await db.term.findFirstOrThrow();
    await expect(db.enrolment.create({ data: { studentId: w.students["6a"]!.id, groupId: b.id, subjectId: s.id, termId: term.id, kind: "LECTURE" } })).rejects.toThrow();
    await Promise.all([w.put(a.id, ["6b"]), w.put(b.id, ["6b"])]);
    expect(await db.enrolment.count({ where: { studentId: w.students["6b"]!.id, subjectId: s.id, status: "ACTIVE" } })).toBe(1);
  });
  it("9. warns about clashes, and overrides only with a reason and an audit entry", async () => {
    const a = await w.group((await w.subject("CL1", "Clash One")).id), b = await w.group((await w.subject("CL2", "Clash Two")).id);
    await w.slot(a.id, "09:00", "10:00").expect(201); await w.slot(b.id, "09:30", "10:30").expect(201);
    await w.put(a.id, ["5a"]).expect(201);
    const blocked = (await w.put(b.id, ["5a"])).body;
    expect(blocked.enrolled).toEqual([]); expect(blocked.skipped[0].issues[0].type).toBe("CLASH");
    expect((await w.put(b.id, ["5a"], { override: true })).body.error.code).toBe("REASON_REQUIRED");
    expect((await w.put(b.id, ["5a"], { override: true, reason: "Dean approved" }).expect(201)).body.enrolled).toHaveLength(1);
    expect(await db.auditLog.count({ where: { action: "enrolment.override", entityId: b.id } })).toBe(1);
  });
  it("holds to capacity when the last seat is contested, then uses the waitlist", async () => {
    const g = await w.group((await w.subject("CAP", "Small Group")).id, { capacityMax: 1, waitlistEnabled: true });
    await Promise.all(["7a", "7b", "3b"].map((k) => w.put(g.id, [k])));
    expect(await db.enrolment.groupBy({ by: ["status"], where: { groupId: g.id }, _count: true, orderBy: { status: "asc" } })).toMatchObject([{ status: "ACTIVE", _count: 1 }, { status: "WAITLISTED", _count: 2 }]);
    const on = await db.enrolment.findFirstOrThrow({ where: { groupId: g.id, status: "ACTIVE" } });
    await w.admin.post(`/enrolments/${on.id}/withdraw`, { reason: "Dropped the course" }).expect(200);
    expect(await db.enrolment.count({ where: { groupId: g.id, status: "ACTIVE" } })).toBe(1);
  });
  it("cancels a group without losing its records, and tells people", async () => {
    const g = await w.group((await w.subject("CAN", "Cancelled Subject")).id, { teacherIds: [w.teachers[0]!.id] });
    await w.put(g.id, ["3a", "4a"]).expect(201);
    expect((await w.admin.post(`/groups/${g.id}/cancel`, { reason: "Too few students" }).expect(200)).body.affected).toBe(2);
    expect(await db.enrolment.count({ where: { groupId: g.id, status: "CANCELLED" } })).toBe(2);
    expect((await (await browser("asha@test.edu")).post("/attendance/sessions", { groupId: g.id, startTime: "09:00", endTime: "10:00", reason: "Extra class" })).body.error.code).toBe("GROUP_CLOSED");
    expect(await db.notification.count({ where: { title: { contains: "has been cancelled" } } })).toBe(3);
  });
  it("lets a student ask for an elective, which staff decide", async () => {
    const g = await w.group((await w.subject("REQ", "Requested Elective", { isElective: true })).id, { enrolOpensAt: new Date(Date.now() - 1000).toISOString() });
    const s = await browser("PRN7B"), open = (await s.get("/enrolments/open")).body.items as { id: string }[];
    expect(open.map((o) => o.id)).toContain(g.id);
    await s.post("/enrolments/requests", { groupId: g.id, reason: "Interested" }).expect(201);
    await s.post("/enrolments/requests", { groupId: g.id }).expect(409);
    const r = (await w.admin.get("/enrolments/requests")).body.items[0];
    await s.post(`/enrolments/requests/${r.id}/decide`, { approve: true }).expect(403);
    await w.admin.post(`/enrolments/requests/${r.id}/decide`, { approve: true }).expect(200);
    expect((await active("7b")).some((e) => e.groupId === g.id)).toBe(true);
  });
  it("moves a home section without touching subject groups", async () => {
    const before = (await active("5a")).map((e) => e.id).sort();
    await w.admin.post(`/sections/${w.sections[5]!.id}/assign`, { studentIds: [w.students["5a"]!.id], reason: "Wrong section at admission" }).expect(200);
    expect((await active("5a")).map((e) => e.id).sort()).toEqual(before);
    expect(await db.sectionMembership.count({ where: { studentId: w.students["5a"]!.id } })).toBe(2);
  });
  it("shows a changed teacher everywhere at once", async () => {
    const g = await w.group((await w.subject("TCH", "Teacher Change")).id, { teacherIds: [w.teachers[0]!.id] });
    await w.slot(g.id, "15:00", "16:00", 1).expect(201); await w.put(g.id, ["1b"]).expect(201);
    await w.admin.put(`/groups/${g.id}/teachers`, { teacherIds: [w.teachers[1]!.id] }).expect(200);
    const s = await browser("PRN1B", PASSWORD), t = (await s.get(`/timetable/mine?from=${in7(1)}&days=1`)).body.classes.find((c: { groupId: string }) => c.groupId === g.id);
    expect(t.teachers).toEqual(["Prof. Bala"]);
    expect((await s.get(`/groups/${g.id}`)).body.teachers[0].name).toBe("Prof. Bala");
    await (await browser("asha@test.edu")).get(`/groups/${g.id}`).expect(404);
  });
});
