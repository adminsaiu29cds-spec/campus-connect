import { beforeAll, describe, expect, it } from "vitest";
import { db } from "../../backend/src/database/client.js";
import { browser, in7, phone, world, type World } from "../world.js";

let w: World;
beforeAll(async () => { w = await world(); });

describe("class change clashes", () => {
  it("warns about students only when the class actually moves", async () => {
    const s1 = await w.subject("AAA", "Subject A"), s2 = await w.subject("BBB", "Subject B"), a = await w.group(s1.id, { teacherIds: [w.teachers[0]!.id] }), b = await w.group(s2.id, { teacherIds: [w.teachers[1]!.id] });
    await w.slot(a.id, "09:00", "09:55", 1).expect(201); await w.slot(b.id, "11:00", "11:55", 1).expect(201); await w.put(a.id, ["1a", "2a"]).expect(201); await w.put(b.id, ["1a"]).expect(201);
    const asha = await browser("asha@test.edu"), ask = { groupId: a.id, date: in7(1), startTime: "09:00" };
    expect((await asha.post("/class-changes/check", { ...ask, type: "SUBSTITUTION", replacementTeacherId: w.teachers[1]!.id }).expect(200)).body.conflicts).toEqual([]);
    const moved = (await asha.post("/class-changes/check", { ...ask, type: "RESCHEDULE", newDate: in7(1), newStart: "11:00", newEnd: "11:55" }).expect(200)).body.conflicts as string[]; expect(moved.join(" ")).toContain("1 student has another class at that time");
    // The same overlap already on the timetable is not news when only the teacher or room changes.
    await w.slot(b.id, "09:30", "10:25", 1).expect((r) => { if (r.status >= 500) throw new Error("crash"); });
    expect((await asha.post("/class-changes/check", { ...ask, type: "ROOM_CHANGE", newRoom: "Z9" }).expect(200)).body.conflicts).toEqual([]);
  });
});
describe("a student's own devices", () => {
  it("can be removed by their owner only, and the next one waits for approval", async () => {
    const a = await browser("PRN3A"), other = await browser("PRN3B"), p = await phone(a, "Old phone"), id = (await p.register()).body.id as string;
    await other.post(`/devices/mine/${id}/remove`).expect(404); await a.post(`/devices/mine/${id}/remove`).expect(200); await a.post(`/devices/mine/${id}/remove`).expect(404);
    expect((await db.device.findUniqueOrThrow({ where: { id } })).status).toBe("REVOKED"); expect((await (await phone(a, "New phone")).register()).body.status).toBe("PENDING");
  });
});
describe("oversight", () => {
  it("keeps reports inside a coordinator's section and off limits to students", async () => {
    const c = await browser("coord1@test.edu"), t = (await c.get("/reports/students").expect(200)).body; expect(t.rows.map((r: string[]) => r[0]).sort()).toEqual(["PRN1A", "PRN1B"]);
    await c.get(`/reports/students?sectionId=${w.sections[1]!.id}`).expect(403); await c.get("/reports/workload").expect(403); await (await browser("PRN1A")).get("/reports/students").expect(403);
  });
  it("lists audit areas and has no way to change or delete an entry", async () => {
    const r = (await w.admin.get("/system/audit?q=Subject A").expect(200)).body; expect(r.total).toBeGreaterThan(0); expect(r.areas).toContain("subject"); const id = r.items[0].id as string;
    for (const m of ["put", "patch", "delete", "post"] as const) await w.admin[m](`/system/audit/${id}`, {}).expect(404); await (await browser("coord1@test.edu")).get("/system/audit").expect(403);
  });
});
