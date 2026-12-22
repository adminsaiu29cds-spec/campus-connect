import { beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type Browser, type World } from "../world.js";
import { deliverPush, pushKeys } from "../../backend/src/modules/notifications/push.js";
import { deliverQueued } from "../../backend/src/modules/notifications/service.js";

let w: World, s1: Browser, asha: Browser, bala: Browser, coord: Browser, id: string;
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex"), photo = (b: Browser) => b.agent.post("/api/students/me/photo").set("x-campus-connect", "1").attach("file", PNG, "me.png");
beforeAll(async () => { w = await world(); const g = (await w.group((await w.subject("PRO", "Profile Subject")).id, { teacherIds: [w.teachers[0]!.id] })).id; await w.put(g, ["1a"]); [s1, asha, bala, coord] = [await browser("PRN1A"), await browser("asha@test.edu"), await browser("bala@test.edu"), await browser("coord1@test.edu")]; id = w.students["1a"]!.id; });

describe("a student's profile", () => {
  it("stores what they choose to add, and shows family details only to Admin and their coordinator", async () => {
    await s1.patch("/students/me", { about: "I like building things.", hobbies: ["Chess"], languages: ["Telugu", "English"], linkedin: "linkedin.com/in/student", github: "https://github.com/student", phone: "+91 98765 43210", personalEmail: "me@mail.test", parentName: "Parent One", parentPhone: "+91 98765 00000", address: "12 Lake Road", residence: "HOSTEL" }).expect(200);
    const as = async (b: Browser) => (await b.get(`/students/${id}`)).body; const t = await as(asha); expect(t).toMatchObject({ about: "I like building things.", linkedin: "https://linkedin.com/in/student", phone: "+91 98765 43210" }); for (const k of ["parentName", "parentPhone", "address", "dateOfBirth"]) expect(t).not.toHaveProperty(k);
    expect(await as(coord)).toMatchObject({ parentPhone: "+91 98765 00000", residence: "HOSTEL" }); expect(await as(w.admin)).toMatchObject({ address: "12 Lake Road" }); await bala.get(`/students/${id}`).expect(404); await (await browser("PRN1B")).get(`/students/${id}`).expect(404);
  });
  it("lets everything be left out or cleared, and refuses a link that isn't what it says", async () => {
    await s1.patch("/students/me", { linkedin: "https://evil.test/in/me" }).expect(400); await s1.patch("/students/me", { portfolio: "javascript:alert(1)" }).expect(400); await s1.patch("/students/me", { parentPhone: null, address: "", about: null }).expect(200);
    expect((await s1.get("/students/me")).body).toMatchObject({ parentPhone: null, address: null, about: null, parentName: "Parent One" });
  });
  it("shows the photo to the student's own teachers, and keeps a replaced one in the recycle bin", async () => {
    const a = (await photo(s1).expect(200)).body.id, b = (await photo(s1).expect(200)).body.id; await asha.get(`/services/files/${b}?inline=1`).expect(200); await bala.get(`/services/files/${b}`).expect(404); await asha.get(`/services/files/${a}`).expect(404); expect((await db.storedFile.findUniqueOrThrow({ where: { id: a } })).deletedAt).toBeTruthy();
    await w.admin.delete(`/safety/files/${b}`).expect(200); expect((await s1.get("/students/me")).body.photoFileId).toBeNull(); await w.admin.post(`/safety/files/${b}/restore`).expect(200); expect((await s1.get("/students/me")).body.photoFileId).toBe(b);
  });
});

describe("notifications on a phone", () => {
  const sub = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) }, label: "Phone" });
  it("sends each message once to phones that allowed it, and forgets a phone that is gone", async () => {
    expect((await s1.get("/notifications/push").expect(200)).body).toMatchObject({ key: (await pushKeys()).publicKey, on: 0 }); await s1.post("/notifications/push", sub("one")).expect(201); await s1.post("/notifications/push", sub("two")).expect(201); await s1.post("/notifications/push", { ...sub("x"), endpoint: "https://internal.test/hook" }).expect(400);
    await w.admin.post("/announcements", { title: "Holiday tomorrow", body: "The college is closed.", category: "GENERAL", targets: [{ type: "STUDENT", refId: id }] }).expect(201); const got: any[] = []; await deliverPush(async (s, p) => { if (s.endpoint.endsWith("two")) throw Object.assign(new Error("Gone"), { statusCode: 410 }); got.push(JSON.parse(p)); });
    expect(got).toMatchObject([{ title: "Holiday tomorrow", body: "The college is closed.", link: "/announcements" }]); expect(await db.pushSubscription.count()).toBe(1); await deliverPush(async () => { throw new Error("must not send again"); }); expect(await deliverQueued(async () => { throw new Error("not mail"); })).toBe(0);
    expect(await db.notificationDelivery.findFirstOrThrow({ where: { channel: "PUSH" } })).toMatchObject({ status: "SENT", attempts: 1 });
  });
  it("tries again after a failure, and a phone given to someone else changes owner", async () => {
    await w.admin.post("/announcements", { title: "Lab moved", body: "Now in room 203.", category: "GENERAL", targets: [{ type: "STUDENT", refId: id }] }).expect(201); await deliverPush(async () => { throw Object.assign(new Error("Busy"), { statusCode: 503 }); }); const d = await db.notificationDelivery.findFirstOrThrow({ where: { status: "QUEUED", channel: "PUSH" } }); expect(d.attempts).toBe(1); await db.notificationDelivery.update({ where: { id: d.id }, data: { nextAttemptAt: new Date(0) } }); expect(await deliverPush(async () => {})).toBe(1);
    const other = await browser("PRN2A"); await other.post("/notifications/push", sub("one")).expect(201); expect((await s1.get("/notifications/push")).body.on).toBe(0); expect((await other.get("/notifications/push")).body.on).toBe(1); await other.post("/notifications/push/off", { endpoint: sub("one").endpoint }).expect(200); expect(await db.pushSubscription.count()).toBe(0);
  });
});
