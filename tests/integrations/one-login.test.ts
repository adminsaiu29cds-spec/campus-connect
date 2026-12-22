import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, PASSWORD, world, type World } from "../world.js";
import { preparePeople } from "../../backend/src/modules/accounts/service.js";
import { resetLimits } from "../../backend/src/middleware/security.js";

let w: World, sec: string;
const issue = async (kind: string, id: string) => (await w.admin.post("/accounts/issue", { kind, ids: [id], method: "password" }).expect(200)).body;
const roles = async (email: string) => (await db.user.findUniqueOrThrow({ where: { email }, include: { roles: true } })).roles.map((r) => r.role).sort();
const teacher = async (name: string) => (await w.admin.post("/teachers", { name }).expect(201)).body.id as string;
const coordinator = async (name: string, email: string) => (await w.admin.post("/coordinators", { name, email, sectionIds: [sec] }).expect(201)).body.id as string;
beforeAll(async () => { w = await world(); sec = w.sections[1]!.id; });

describe("one person who teaches and coordinates has one login", () => {
  it("joins the teacher to the coordinator's login when the email is added, and keeps her password", async () => {
    const t = await teacher("Prof. Dr. Angel"), c = await coordinator("V Angel Petricia", "angel@test.edu"); await preparePeople();
    const pw = (await issue("coordinator", c)).issued[0].password, me = await browser("angel@test.edu", pw); await me.post("/auth/password", { current: pw, next: "Quiet-Harbour-77" }).expect(200);
    const placeholder = (await db.teacher.findUniqueOrThrow({ where: { id: t } })).userId!;
    await w.admin.patch(`/teachers/${t}`, { email: "angel@test.edu" }).expect(200);
    const [tt, cc] = await Promise.all([db.teacher.findUniqueOrThrow({ where: { id: t } }), db.coordinator.findUniqueOrThrow({ where: { id: c } })]);
    expect(tt.userId).toBe(cc.userId); expect(await db.user.findUnique({ where: { id: placeholder } })).toBeNull(); expect(await roles("angel@test.edu")).toEqual(["COORDINATOR", "TEACHER"]);
    expect((await w.admin.get("/teachers")).body.items.find((x: { id: string }) => x.id === t)).toMatchObject({ email: "angel@test.edu", login: "ACTIVE" }); // already has a login: no second one is needed
    resetLimits(); const again = await browser("angel@test.edu", "Quiet-Harbour-77"); await again.get("/dashboard/teacher").expect(200); await again.get("/dashboard/coordinator").expect(200);
  });
  it("mends a teacher whose email was saved but whose login didn't get it (as an older version could leave it)", async () => {
    const t = await teacher("Prof. Mala"), c = await coordinator("Mala R", "mala@test.edu"); await preparePeople(); await issue("coordinator", c);
    await db.teacher.update({ where: { id: t }, data: { email: "mala@test.edu" } }); // the old state: email on the teacher, not on the login
    expect(await issue("teacher", t)).toMatchObject({ failed: [], issued: [{ login: "mala@test.edu (existing login, password unchanged)" }] }); expect(await roles("mala@test.edu")).toEqual(["COORDINATOR", "TEACHER"]);
  });
  it("gives a password when neither role had one yet", async () => {
    const t = await teacher("Prof. Nila"); await coordinator("Nila S", "nila@test.edu"); await preparePeople(); await w.admin.patch(`/teachers/${t}`, { email: "nila@test.edu" }).expect(200);
    const r = await issue("teacher", t); expect(r.failed).toEqual([]); expect(r.issued[0]).toMatchObject({ login: "nila@test.edu" }); expect(r.issued[0].password).toBeTruthy();
    resetLimits(); const b = await browser("nila@test.edu", r.issued[0].password); expect((await b.get("/auth/me")).body.roles.sort()).toEqual(["COORDINATOR", "TEACHER"]);
  });
  it("never shares a student's email, and says plainly when a teacher is listed twice", async () => {
    const t = await teacher("Prof. New"); await preparePeople();
    expect((await w.admin.patch(`/teachers/${t}`, { email: "s1a@test.edu" }).expect(409)).body.error.message).toContain("student's email"); expect((await db.teacher.findUniqueOrThrow({ where: { id: t } })).email).toBeNull();
    expect((await w.admin.patch(`/teachers/${t}`, { email: "asha@test.edu" }).expect(409)).body.error.message).toBe("Prof. Asha already uses this email. If it's the same person listed twice, deactivate one of them.");
    const asha = await browser("asha@test.edu", PASSWORD); await asha.get("/auth/me").expect(200); // nothing happened to the real Prof. Asha
  });
  it("keeps preparing everyone else when one email clashes", async () => {
    await db.coordinator.create({ data: { name: "Clash", email: "s2a@test.edu" } }); await teacher("Prof. Later");
    await expect(preparePeople()).resolves.toBeTruthy(); expect(await db.teacher.findFirstOrThrow({ where: { name: "Prof. Later" } })).toMatchObject({ userId: expect.any(String) });
    expect((await db.coordinator.findFirstOrThrow({ where: { name: "Clash" } })).userId).not.toBe((await db.student.findFirstOrThrow({ where: { prn: "PRN2A" } })).userId);
  });
});

describe("Admin changes a student's email from the sheet", () => {
  it("moves their login and password links to the new email", async () => {
    const id = w.students["4a"]!.id; await w.admin.patch(`/students/${id}`, { collegeEmail: "New.Mail@Test.edu" }).expect(200);
    const s = await db.student.findUniqueOrThrow({ where: { id }, include: { user: true } }); expect([s.collegeEmail, s.user?.email]).toEqual(["new.mail@test.edu", "new.mail@test.edu"]);
  });
  it("says whose email it already is, and changes nothing", async () => {
    const id = w.students["4b"]!.id;
    expect((await w.admin.patch(`/students/${id}`, { collegeEmail: "s5a@test.edu", fullName: "Should Not Save" }).expect(409)).body.error.message).toBe("Student 5a (PRN5A) already has this email.");
    expect((await w.admin.patch(`/students/${id}`, { collegeEmail: "asha@test.edu" }).expect(409)).body.error.message).toBe("This email is already used by Prof. Asha's login.");
    expect(await db.student.findUniqueOrThrow({ where: { id } })).toMatchObject({ collegeEmail: "s4b@test.edu", fullName: "Student 4b" });
  });
});
