import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";

// Asha teaches group G (1a, 1b, 2a, 2b). Bala teaches group H (1a only).
let w: World, asha: Browser, bala: Browser, students: Record<string, Browser>, g: string, h: string, round: string;
const rate = (k: string, groupId: string, teacher: number, n: number, comment?: string) => students[k]!.post(`/feedback/rounds/${round}/answer`, { groupId, teacherId: w.teachers[teacher]!.id, answers: { clear: n, prepared: n, doubts: n, time: n, overall: n, ...(comment ? { comment } : {}) } });
beforeAll(async () => {
  w = await world(); [asha, bala] = [await browser("asha@test.edu"), await browser("bala@test.edu")];
  students = Object.fromEntries(await Promise.all(["1a", "1b", "2a", "2b", "3a"].map(async (k) => [k, await browser(`PRN${k.toUpperCase()}`)])));
  const s = (await w.subject("FBK", "Feedback Subject")).id;
  g = (await w.group(s, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b", "2a", "2b"]);
  h = (await w.group((await w.subject("FB2", "Second Subject")).id, { teacherIds: [w.teachers[1]!.id] })).id; await w.put(h, ["1a"]);
});

describe("teacher feedback", () => {
  it("only the Admin opens a round; students with teachers are told", async () => {
    await asha.post("/feedback/rounds", { title: "Mid-term feedback" }).expect(403); await students["1a"]!.post("/feedback/rounds", { title: "Mine" }).expect(403);
    const r = (await w.admin.post("/feedback/rounds", { title: "Mid-term feedback", showTeachers: true }).expect(201)).body; round = r.id;
    expect(r.students).toBe(4); // 3a has no teacher this term
    expect(await db.notification.count({ where: { dedupeKey: `feedback:${round}` } })).toBe(4);
  });
  it("a student sees each of their teachers once, and can answer each once", async () => {
    const mine = (await students["1a"]!.get("/feedback/mine").expect(200)).body.items[0];
    expect(mine.items.map((x: any) => [x.teacher, x.subject, x.done])).toEqual([["Prof. Asha", "Feedback Subject", false], ["Prof. Bala", "Second Subject", false]]);
    await rate("1a", g, 0, 5, "Very clear").expect(201); await rate("1a", g, 0, 4).expect(409);
    await rate("1a", g, 1, 4).expect(403); // Bala doesn't teach group G
    await students["1b"]!.post(`/feedback/rounds/${round}/answer`, { groupId: g, teacherId: w.teachers[0]!.id, answers: { clear: 6 } }).expect(400);
    await students["1b"]!.post(`/feedback/rounds/${round}/answer`, { groupId: g, teacherId: w.teachers[0]!.id, answers: { clear: 3 } }).expect(400); // the rest are required
    expect((await students["1a"]!.get("/feedback/mine")).body.items[0].items.find((x: any) => x.teacher === "Prof. Asha").done).toBe(true);
  });
  it("answers are stored without the student", async () => {
    const a = await db.feedbackAnswer.findFirstOrThrow({ where: { roundId: round } });
    expect(Object.keys(a).sort()).toEqual(["answers", "groupId", "id", "roundId", "teacherId"]);
    expect(await db.auditLog.count({ where: { action: { startsWith: "feedback.answer" } } })).toBe(0);
  });
  it("the Admin sees averages and comments per teacher; small groups aren't broken down", async () => {
    await rate("1b", g, 0, 3).expect(201); await rate("2a", g, 0, 4, "More examples please").expect(201); await rate("1a", h, 1, 2).expect(201);
    const d = (await w.admin.get(`/feedback/rounds/${round}`).expect(200)).body;
    expect(d).toMatchObject({ students: 3, answers: 4 });
    const a = d.teachers.find((t: any) => t.name === "Prof. Asha");
    expect(a).toMatchObject({ responses: 3, average: 4, groups: [{ name: "Feedback Subject, Group 1", responses: 3 }] });
    expect(a.questions.find((q: any) => q.id === "overall")).toMatchObject({ average: 4, counts: [0, 0, 1, 1, 1] });
    expect(a.comments.map((c: any) => c.text).sort()).toEqual(["More examples please", "Very clear"]);
    expect(d.teachers.find((t: any) => t.name === "Prof. Bala").groups).toEqual([{ name: "Second Subject, Group 1", responses: null }]);
    const list = (await w.admin.get("/feedback/rounds").expect(200)).body.items[0]; expect(list).toMatchObject({ open: true, answers: 4, students: 3, expected: 4 });
    const file = await w.admin.get(`/feedback/rounds/${round}/download?format=csv`).expect(200); expect(file.text).toContain("Prof. Asha"); expect(file.text).not.toContain("Student 1a");
  });
  it("teachers see their own results only after it closes, if allowed, and with three answers or more", async () => {
    expect((await asha.get("/feedback/teacher").expect(200)).body.items).toEqual([]); // still open
    await w.admin.post(`/feedback/rounds/${round}/close`).expect(200);
    await students["2b"]!.post(`/feedback/rounds/${round}/answer`, { groupId: g, teacherId: w.teachers[0]!.id, answers: { clear: 5, prepared: 5, doubts: 5, time: 5, overall: 5 } }).expect(409);
    expect((await asha.get("/feedback/teacher").expect(200)).body.items[0]).toMatchObject({ responses: 3, average: 4 });
    expect((await bala.get("/feedback/teacher").expect(200)).body.items[0]).toEqual(expect.objectContaining({ responses: 1, tooFew: true }));
    expect((await bala.get("/feedback/teacher")).body.items[0].comments).toBeUndefined();
    expect(await db.notification.count({ where: { dedupeKey: `feedback-results:${round}` } })).toBe(1); // Asha only
    await asha.get(`/feedback/rounds/${round}`).expect(403); await students["1a"]!.get("/feedback/teacher").expect(403);
  });
  it("the Admin can delete a round with its answers", async () => {
    await w.admin.delete(`/feedback/rounds/${round}`).expect(200);
    expect(await db.feedbackAnswer.count()).toBe(0); expect(await db.feedbackDone.count()).toBe(0);
  });
});

describe("teacher feedback reminders", () => {
  it("students with teachers left to rate hear before it closes", async () => {
    const { sendReminders } = await import("../../backend/src/modules/notifications/reminders.js");
    const r = (await w.admin.post("/feedback/rounds", { title: "Quick round", closesAt: new Date(Date.now() + 3 * 3600e3).toISOString() }).expect(201)).body.id;
    round = r; await rate("1b", g, 0, 4).expect(201);
    await sendReminders();
    expect(await db.notification.count({ where: { dedupeKey: `feedback-due:${r}` } })).toBe(3); // 1a (two teachers), 2a, 2b; 1b has finished
  });
});
