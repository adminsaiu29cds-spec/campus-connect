import { beforeAll, describe, expect, it } from "vitest";
import { toXlsx } from "../../backend/src/utils/spreadsheet.js";
import { browser, db, world, type World } from "../world.js";

let w: World;
beforeAll(async () => { w = await world(); });

describe("Admin removes things from history", () => {
  it("an announcement goes for everyone who got it; what it said stays in the audit log", async () => {
    const id = (await w.admin.post("/announcements", { title: "Wrong date", body: "Exam on the 5th", category: "GENERAL", targets: [{ type: "COLLEGE" }] }).expect(201)).body.id;
    expect(await db.notification.count({ where: { announcementId: id } })).toBeGreaterThan(5);
    await (await browser("asha@test.edu")).delete(`/announcements/${id}`).expect(404); // not hers
    await w.admin.delete(`/announcements/${id}`).expect(200); expect(await db.notification.count({ where: { announcementId: id } })).toBe(0);
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "announcement.delete" } })).details).toMatchObject({ title: "Wrong date" });
  });
  it("an import entry leaves the history, and what it saved stays", async () => {
    const file = await toXlsx({ title: "List", columns: ["PRN", "Name", "Email", "Section"], rows: [["HIST1", "History Student", "hist1@test.edu", "1"]] });
    const up = (await w.admin.agent.post("/api/imports/upload").set("x-campus-connect", "1").field("kind", "STUDENTS").attach("file", file, "list.xlsx").expect(201)).body;
    await w.admin.post(`/imports/${up.id}/preview`, { mapping: up.suggested }).expect(200); await w.admin.post(`/imports/${up.id}/commit`).expect(200);
    await w.admin.delete(`/imports/${up.id}`).expect(200); expect(await db.importJob.count({ where: { id: up.id } })).toBe(0); expect(await db.student.count({ where: { prn: "HIST1" } })).toBe(1);
  });
  it("a support ticket and its replies", async () => {
    const s = await browser("PRN1A"), t = (await s.post("/services/tickets", { category: "TECHNICAL", title: "Test ticket", description: "Please ignore", priority: "NORMAL" }).expect(201)).body;
    await s.post(`/services/tickets/${t.id}/comment`, { body: "More detail" }).expect(201); await s.delete(`/services/tickets/${t.id}`).expect(403);
    await w.admin.delete(`/services/tickets/${t.id}`).expect(200); expect(await db.ticketComment.count({ where: { ticketId: t.id } })).toBe(0);
  });
  it("each person clears their own notifications, never someone else's", async () => {
    await w.admin.post("/announcements", { title: "Library open late", body: "Until 9 pm.", category: "GENERAL", targets: [{ type: "STUDENTS" }] }).expect(201);
    const s = await browser("PRN1A"), mine = await db.notification.findFirstOrThrow({ where: { user: { student: { prn: "PRN1A" } } } }), theirs = await db.notification.findFirstOrThrow({ where: { user: { student: { prn: "PRN1B" } } } });
    await s.delete(`/notifications/${theirs.id}`).expect(404); await s.delete(`/notifications/${mine.id}`).expect(200); expect(await db.notification.count({ where: { id: mine.id } })).toBe(0);
  });
});

describe("Admin edits a student's profile", () => {
  it("changes what the student can, and the student is told", async () => {
    const id = w.students["2a"]!.id;
    await w.admin.patch(`/students/${id}/profile`, { about: "Class representative", skills: ["Python"], parentPhone: "+91 90000 11111", linkedin: "linkedin.com/in/two" }).expect(200);
    expect(await db.student.findUniqueOrThrow({ where: { id } })).toMatchObject({ about: "Class representative", skills: ["Python"], parentPhone: "+91 90000 11111", linkedin: "https://linkedin.com/in/two" });
    expect(await db.notification.findFirst({ where: { user: { student: { prn: "PRN2A" } }, title: "Admin updated your profile" } })).toBeTruthy();
    await (await browser("PRN2B")).patch(`/students/${id}/profile`, { about: "hacked" }).expect(403); await (await browser("asha@test.edu")).patch(`/students/${id}/profile`, { about: "x" }).expect(403);
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
    const p = (await w.admin.agent.post(`/api/students/${id}/photo`).set("x-campus-connect", "1").attach("file", png, "p.png").expect(200)).body.id; expect((await db.student.findUniqueOrThrow({ where: { id } })).photoFileId).toBe(p);
  });
});
