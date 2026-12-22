import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type World } from "../world.js";
import { deliverQueued } from "../../backend/src/modules/notifications/service.js";
import { tick } from "../../backend/src/jobs.js";

let w: World, group: string;
const prns = async (id: string) => (await db.notification.findMany({ where: { announcementId: id }, include: { user: { include: { student: true } } } })).map((n) => n.user.student?.prn ?? n.user.name).sort();
const post = (b: { post: World["admin"]["post"] }, targets: object[], extra = {}) => b.post("/announcements", { title: "Notice", body: "Please read this.", category: "GENERAL", targets, ...extra });
beforeAll(async () => { w = await world(); group = (await w.group((await w.subject("ANN", "Announce Subject", { isElective: true })).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(group, ["1a", "3b", "7a"]); });

describe("announcements (acceptance tests 36 to 39)", () => {
  it("36. reaches all students", async () => { const r = (await post(w.admin, [{ type: "STUDENTS" }]).expect(201)).body; expect(r.reached).toBe(14); expect((await prns(r.id)).every((p) => p.startsWith("PRN"))).toBe(true); });
  it("37. reaches one home section", async () => { expect(await prns((await post(w.admin, [{ type: "SECTION", refId: w.sections[1]!.id }])).body.id)).toEqual(["PRN2A", "PRN2B"]); });
  it("38 and 39. reaches a selective group across sections, and nobody else can see it", async () => {
    const asha = await browser("asha@test.edu"), id = (await post(asha, [{ type: "GROUP", refId: group }], { title: "Group only" }).expect(201)).body.id; expect(await prns(id)).toEqual(["PRN1A", "PRN3B", "PRN7A"]);
    const titles = async (p: string) => (await (await browser(p)).get("/announcements")).body.items.map((x: { title: string }) => x.title); expect(await titles("PRN3B")).toContain("Group only"); expect(await titles("PRN3A")).not.toContain("Group only");
  });
  it("sends once to someone matched by two audiences", async () => { expect((await post(w.admin, [{ type: "SECTION", refId: w.sections[0]!.id }, { type: "GROUP", refId: group }])).body.reached).toBe(4); });
  it("stops teachers, coordinators and students from sending beyond their reach", async () => {
    const asha = await browser("asha@test.edu"), c = await browser("coord1@test.edu");
    await post(asha, [{ type: "STUDENTS" }]).expect(403); await post(asha, [{ type: "SECTION", refId: w.sections[0]!.id }]).expect(403); await post(c, [{ type: "SECTION", refId: w.sections[1]!.id }]).expect(403); await post(c, [{ type: "SECTION", refId: w.sections[0]!.id }]).expect(201); await post(await browser("PRN1A"), [{ type: "GROUP", refId: group }]).expect(403);
  });
  it("hides a scheduled one until its time and an expired one after it, and tracks acknowledgement", async () => {
    const s = await browser("PRN5A"), list = async () => (await s.get("/announcements")).body.items.map((x: { title: string }) => x.title);
    const id = (await post(w.admin, [{ type: "STUDENTS" }], { title: "Later", publishAt: new Date(Date.now() + 36e5).toISOString(), requiresAck: true })).body.id; expect(await list()).not.toContain("Later");
    await db.announcement.update({ where: { id }, data: { publishAt: new Date(Date.now() - 1000) } }); await db.jobRun.deleteMany(); await tick(); await db.jobRun.deleteMany(); await tick(); expect(await list()).toContain("Later"); expect(await prns(id)).toHaveLength(14);
    await s.post(`/announcements/${id}/acknowledge`).expect(200); expect((await w.admin.get("/announcements/sent")).body.items.find((x: { id: string }) => x.id === id)).toMatchObject({ acknowledged: 1, reached: 14 });
    await db.announcement.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } }); expect(await list()).not.toContain("Later");
  });
  it("keeps an announcement for a student who has never had a login, and for one added afterwards", async () => {
    const add = async (prn: string) => (await w.admin.post("/students", { prn, fullName: `New ${prn}`, collegeEmail: `${prn.toLowerCase()}@test.edu`, homeSectionId: w.sections[3]!.id }).expect(201)).body.id as string, a = await add("NEW1");
    const r = (await w.admin.post("/announcements/preview", { targets: [{ type: "SECTION", refId: w.sections[3]!.id }] }).expect(200)).body; expect(r).toMatchObject({ reaches: 3, waiting: 1 });
    const id = (await post(w.admin, [{ type: "SECTION", refId: w.sections[3]!.id }], { title: "For section 4" })).body.id; expect(await prns(id)).toEqual(["NEW1", "PRN4A", "PRN4B"]);
    const list = (await w.admin.get("/students?login=none")).body.items.map((x: any) => x.prn); expect(list).toEqual(["NEW1"]); // an account without a password isn't a login
    await (await browser()).post("/auth/login", { login: "NEW1", password: "" }).expect(400); await (await browser()).post("/auth/login", { login: "NEW1", password: "anything-at-all-1" }).expect(401);
    const { password } = (await w.admin.post("/accounts/issue", { kind: "student", ids: [a], method: "password" }).expect(200)).body.issued[0]; const s = await browser("NEW1", password);
    await s.post("/auth/password", { current: password, next: "Blue-Kettle-77" }).expect(200); expect((await s.get("/announcements")).body.items.map((x: any) => x.title)).toContain("For section 4");
    await add("NEW2"); await db.jobRun.deleteMany(); await tick(); expect(await prns(id)).toEqual(["NEW1", "NEW2", "PRN4A", "PRN4B"]);
  });
  it("sends urgent mail first and stops at the day's limit", async () => {
    await db.notificationDelivery.deleteMany(); await post(w.admin, [{ type: "SECTION", refId: w.sections[4]!.id }], { title: "Ordinary", sendEmail: true }); await post(w.admin, [{ type: "SECTION", refId: w.sections[5]!.id }], { title: "Water leak", priority: "URGENT", sendEmail: true });
    const n = await db.notificationDelivery.findFirstOrThrow({ select: { notificationId: true } }); await db.notificationDelivery.createMany({ data: Array.from({ length: 427 }, () => ({ notificationId: n.notificationId, channel: "EMAIL", status: "SENT", sentAt: new Date() })) });
    const got: string[] = []; await deliverQueued(async (_to, subject) => void got.push(subject)); expect(got).toEqual(["Water leak", "Water leak", "Ordinary"]); await deliverQueued(async (_to, subject) => void got.push(subject)); expect(got).toHaveLength(3);
    await db.notificationDelivery.updateMany({ where: { status: "SENT" }, data: { sentAt: new Date(Date.now() - 25 * 36e5) } }); await deliverQueued(async (_to, subject) => void got.push(subject)); expect(got).toHaveLength(4); await db.notificationDelivery.deleteMany();
  });
  it("retries failed email with growing gaps, gives up visibly, and respects opt-outs", async () => {
    await (await browser("PRN2B")).post("/auth/preferences", { emailNotifications: false }).expect(200);
    await post(w.admin, [{ type: "SECTION", refId: w.sections[1]!.id }], { sendEmail: true }).expect(201); expect(await db.notificationDelivery.count()).toBe(1);
    for (let i = 0; i < 5; i++) { await db.notificationDelivery.updateMany({ data: { nextAttemptAt: new Date(0) } }); await deliverQueued(async () => { throw new Error("SMTP down"); }); }
    expect(await db.notificationDelivery.findFirstOrThrow()).toMatchObject({ status: "FAILED", attempts: 5, lastError: "SMTP down" });
    await db.notificationDelivery.updateMany({ data: { status: "QUEUED", attempts: 0, nextAttemptAt: new Date(0) } }); const to: string[] = []; await deliverQueued(async (x) => void to.push(x)); await deliverQueued(async (x) => void to.push(x)); expect(to).toEqual(["s2a@test.edu"]);
  });
});
