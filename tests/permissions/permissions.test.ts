import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";

let w: World, s1: Browser, asha: Browser, coord: Browser, mixed: string, other: string;
beforeAll(async () => {
  w = await world();
  mixed = (await w.group((await w.subject("MIX", "Mixed Group")).id, { teacherIds: [w.teachers[0]!.id] })).id;
  other = (await w.group((await w.subject("OTH", "Other Group")).id, { teacherIds: [w.teachers[1]!.id] })).id;
  await w.put(mixed, ["1a", "2a"]); await w.put(other, ["2a", "3a"]);
  s1 = await browser("PRN1A"); asha = await browser("asha@test.edu"); coord = await browser("coord1@test.edu");
});
const id = (k: string) => w.students[k]!.id;

describe("permissions (acceptance tests 11 to 15)", () => {
  it("11. a student can't open another student's profile or list students", async () => {
    await s1.get(`/students/${id("2a")}`).expect(404);
    await s1.get("/students").expect(403);
    await s1.get(`/timetable/view?studentId=${id("2a")}`).expect(403);
    expect((await s1.get("/students/me").expect(200)).body.prn).toBe("PRN1A");
  });
  it("12. a student can't open a group they aren't in, or see who else is in theirs", async () => {
    await s1.get(`/groups/${other}`).expect(404);
    const g = (await s1.get(`/groups/${mixed}`).expect(200)).body;
    expect(g.enrolments).toBeUndefined(); expect(JSON.stringify(g)).not.toContain("PRN2A");
  });
  it("13. a teacher can't reach groups, marks or students outside their own", async () => {
    await asha.get(`/groups/${other}`).expect(404); await asha.get(`/marks/groups/${other}`).expect(404);
    await asha.get(`/students/${id("3a")}`).expect(404);
    await asha.post("/attendance/sessions", { groupId: other, startTime: "09:00", endTime: "10:00", reason: "Extra class" }).expect(403);
    await asha.post("/assignments", { groupId: other, title: "Homework", dueAt: new Date(Date.now() + 864e5).toISOString() }).expect(403);
    const shared = (await asha.get(`/students/${id("2a")}`).expect(200)).body; // in both groups
    expect(shared.enrolments.map((e: { groupId: string }) => e.groupId)).toEqual([mixed]);
    for (const k of ["dateOfBirth", "parentName", "parentPhone", "address"]) expect(shared).not.toHaveProperty(k); // the phone number is shown to the student's own teachers
  });
  it("14. a coordinator can't reach another section, even through a shared group", async () => {
    await coord.get(`/students/${id("1a")}`).expect(200); await coord.get(`/students/${id("2a")}`).expect(404);
    expect((await coord.get("/students")).body.items.every((s: { homeSection: { number: number } }) => s.homeSection.number === 1)).toBe(true);
    expect((await coord.get(`/groups/${mixed}`)).body.enrolments.map((e: { student: { prn: string } }) => e.student.prn)).toEqual(["PRN1A"]);
    await coord.get(`/reports/students?sectionId=${w.sections[1]!.id}`).expect(403);
    const csv = (await coord.get("/reports/enrolments?format=csv").expect(200)).text;
    expect(csv).toContain("PRN1A"); expect(csv).not.toContain("PRN2A");
  });
  it("15. Admin can reach everything", async () => {
    expect((await w.admin.get("/students")).body.total).toBe(14);
    for (const p of ["/dashboard/admin", "/system/audit", "/system/policies", "/integrations", `/groups/${other}`]) await w.admin.get(p).expect(200);
  });
  it("blocks Admin actions for everyone else", async () => {
    for (const b of [s1, asha, coord]) {
      await b.post("/subjects", { code: "HACK", name: "Hacked", credits: 1 }).expect(403); await b.post("/sections", { number: 9 }).expect(403);
      await b.post("/enrolments", { groupId: mixed, studentIds: [id("3a")] }).expect(403); await b.post("/accounts/issue", { kind: "student", ids: [id("1a")], method: "password" }).expect(403);
      await b.put("/system/policies", { values: { "attendance.threshold": 0 } }).expect(403); await b.get("/system/audit").expect(403); await b.get("/dashboard/admin").expect(403);
      await b.post("/marks/publish", { assessmentId: "x", groupId: other }).expect(403); // teachers send marks, but never for someone else's group
    }
    for (const b of [s1, coord]) await b.post("/marks/publish", { assessmentId: "x", groupId: mixed }).expect(403);
  });
  it("lets a student edit contact details but not their PRN, name or section", async () => {
    await s1.patch("/students/me", { skills: ["Python"], phone: "+91 98765 43210", prn: "PRN999", fullName: "Someone Else", homeSectionId: w.sections[4]!.id }).expect(200);
    const s = await db.student.findUniqueOrThrow({ where: { id: id("1a") } });
    expect([s.prn, s.fullName, s.homeSectionId, s.skills]).toEqual(["PRN1A", "Student 1a", w.sections[0]!.id, ["Python"]]);
  });
  it("applies a permission change at once, and keeps college-wide powers with Admin", async () => {
    await asha.get("/reports").expect(200);
    const now = (await w.admin.get("/system/permissions")).body.roles.TEACHER as string[];
    await w.admin.put("/system/permissions/TEACHER", { permissions: now.filter((p) => p !== "reports.view") }).expect(200);
    await asha.get("/reports").expect(403);
    await w.admin.put("/system/permissions/TEACHER", { permissions: [...now, "accounts.manage"] }).expect(403);
    await w.admin.put("/system/permissions/TEACHER", { permissions: now }).expect(200);
  });
  it("keeps files private to the people they concern", async () => {
    const pdf = Buffer.from("%PDF-1.4 demo");
    const r = await w.admin.agent.post("/api/services/documents").set("x-campus-connect", "1").field("title", "Bonafide").field("category", "CERTIFICATE").field("audience", "STUDENT").field("refId", id("1a")).attach("files", pdf, "bonafide.pdf");
    expect(r.status).toBe(201);
    const file = (await s1.get("/services/documents")).body.items[0].files[0].id;
    await s1.get(`/services/files/${file}`).expect(200); await (await browser("PRN2A")).get(`/services/files/${file}`).expect(404); await asha.get(`/services/files/${file}`).expect(404);
    const fake = await w.admin.agent.post("/api/services/documents").set("x-campus-connect", "1").field("title", "Not a PDF").field("category", "OTHER").field("audience", "EVERYONE").attach("files", Buffer.from("<script>"), "x.pdf");
    expect(fake.body.error.code).toBe("FILE_CONTENT");
  });
  it("answers chatbot questions from the asker's own records, and never changes anything", async () => {
    const mine = (await s1.post("/chatbot", { message: "what subjects am I enrolled in" })).body;
    expect(mine.items).toEqual(["Mixed Group, Group 1"]);
    expect((await s1.post("/chatbot", { message: "mark me present for today" })).body.text).toMatch(/only look things up/);
    expect((await s1.post("/chatbot", { message: "how many students are there" })).body.text).toMatch(/don't have an answer/);
    expect((await s1.post("/chatbot", { message: "'; DROP TABLE \"Student\"; --" })).status).toBe(200);
    expect(await db.student.count()).toBe(14);
  });
});
