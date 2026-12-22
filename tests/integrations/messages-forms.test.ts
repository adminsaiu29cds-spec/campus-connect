import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";

let w: World, asha: Browser, g: string;
beforeAll(async () => { w = await world(); asha = await browser("asha@test.edu"); g = (await w.group((await w.subject("MSG", "Message Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a", "1b", "2a"]); });

describe("messages to chosen students", () => {
  it("a teacher writes to students in her groups only; each gets it once", async () => {
    const ids = ["1a", "2a"].map((k) => w.students[k]!.id);
    expect((await asha.post("/messages", { title: "Bring your lab record", body: "Tomorrow, without fail.", studentIds: [...ids, w.students["3a"]!.id] }).expect(403)).body.error.message).toBe("1 of these students aren't yours to message.");
    const m = (await asha.post("/messages", { title: "Bring your lab record", body: "Tomorrow, without fail.", studentIds: [...ids, ids[0]] }).expect(201)).body; expect(m.students).toBe(2);
    const s = await browser("PRN1A"), mine = (await s.get("/messages/mine").expect(200)).body.items; expect(mine).toMatchObject([{ title: "Bring your lab record", senderName: "Prof. Asha", new: true }]);
    expect((await s.get("/messages/mine")).body.items[0].new).toBe(false); await (await browser("PRN1B")).get("/messages/mine").then((r) => expect(r.body.items).toEqual([]));
    expect((await asha.get("/messages/sent")).body.items[0]).toMatchObject({ students: 2, read: 1 });
    expect(await db.notificationDelivery.count({ where: { channel: "EMAIL", notification: { dedupeKey: `message:${m.id}` } } })).toBe(2);
  });
  it("can be deleted by the sender or Admin, and goes for the students too", async () => {
    const m = (await w.admin.post("/messages", { title: "Fee reminder", body: "Pay by Friday.", studentIds: [w.students["3a"]!.id] }).expect(201)).body;
    await asha.delete(`/messages/${m.id}`).expect(404); await w.admin.delete(`/messages/${m.id}`).expect(200);
    expect((await (await browser("PRN3A")).get("/messages/mine")).body.items).toEqual([]); expect(await db.notification.count({ where: { dedupeKey: `message:${m.id}` } })).toBe(0);
    await (await browser("PRN1A")).post("/messages", { title: "x", body: "y", studentIds: [w.students["1b"]!.id] }).expect(403);
  });
});

describe("forms", () => {
  let id: string;
  const Q = [{ id: "q1", label: "How was the course?", kind: "SCALE", required: true }, { id: "q2", label: "Which lab did you like?", kind: "CHOICE", options: ["Networks", "Databases"], required: true }, { id: "q3", label: "Anything else?", kind: "LONG" }];
  it("a teacher sends one to her group, and the students are told", async () => {
    await asha.post("/forms", { title: "Bad", questions: [{ id: "a", label: "Pick", kind: "CHOICE", options: ["Only one"] }], targets: [{ type: "GROUP", refId: g }] }).expect(400);
    await asha.post("/forms", { title: "Too wide", questions: Q, targets: [{ type: "COLLEGE" }] }).expect(403);
    const r = (await asha.post("/forms", { title: "Course feedback", description: "Two minutes.", questions: Q, targets: [{ type: "GROUP", refId: g }] }).expect(201)).body; id = r.id; expect(r.people).toBe(3);
    expect(await db.notification.count({ where: { dedupeKey: `form:${id}` } })).toBe(3);
    expect((await (await browser("PRN1A")).get("/forms")).body.toAnswer).toMatchObject([{ title: "Course feedback", open: true, answeredAt: null }]);
    await (await browser("PRN3A")).get(`/forms/${id}`).expect(404);
  });
  it("checks every answer, lets a student change theirs, and counts them for the teacher", async () => {
    const s = await browser("PRN1A");
    expect((await s.post(`/forms/${id}/answer`, { answers: { q2: "Networks" } }).expect(400)).body.error.message).toBe('Answer "How was the course?".');
    await s.post(`/forms/${id}/answer`, { answers: { q1: "5", q2: "Cooking" } }).expect(400);
    await s.post(`/forms/${id}/answer`, { answers: { q1: "4", q2: "Networks", q3: "More labs" } }).expect(200); await s.post(`/forms/${id}/answer`, { answers: { q1: "5", q2: "Databases" } }).expect(200);
    await (await browser("PRN1B")).post(`/forms/${id}/answer`, { answers: { q1: "3", q2: "Databases" } }).expect(200);
    const t = (await asha.get(`/forms/${id}`)).body; expect(t).toMatchObject({ answered: 2, people: 3 });
    expect(t.summary.find((x: { id: string }) => x.id === "q2").counts).toEqual([{ option: "Networks", n: 0 }, { option: "Databases", n: 2 }]); expect(t.responses.map((r: { name: string }) => r.name).sort()).toEqual(["Student 1a", "Student 1b"]);
    expect((await s.get(`/forms/${id}`)).body).not.toHaveProperty("responses");
    const x = await asha.agent.get(`/api/forms/${id}/download`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); }).expect(200); expect(x.headers["content-type"]).toContain("spreadsheetml"); expect((x.body as Buffer).length).toBeGreaterThan(1000);
  });
  it("closes, and can be deleted with its answers", async () => {
    await asha.post(`/forms/${id}/close`).expect(200); expect((await (await browser("PRN2A")).post(`/forms/${id}/answer`, { answers: { q1: "2", q2: "Networks" } }).expect(409)).body.error.code).toBe("CLOSED");
    await (await browser("bala@test.edu")).delete(`/forms/${id}`).expect(404); await asha.delete(`/forms/${id}`).expect(200); expect(await db.formResponse.count()).toBe(0); expect(await db.notification.count({ where: { dedupeKey: `form:${id}` } })).toBe(0);
  });
});
