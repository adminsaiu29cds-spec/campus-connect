import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, db, world, type World } from "../world.js";
import { deliverQueued, useMailer } from "../../backend/src/modules/notifications/service.js";

let w: World;
const sent: { from: string; to: string; subject: string; text: string }[] = [];
const RIGHT = "abcdefghijklmnop";
beforeAll(async () => {
  w = await world();
  // A stand-in for Gmail: it accepts one app password and keeps what it is asked to send.
  useMailer((_user, pass) => ({ verify: async () => { if (pass !== RIGHT) throw Object.assign(new Error("Invalid login"), { code: "EAUTH", responseCode: 535 }); }, sendMail: async (m) => { sent.push(m); }, close: () => {} }));
});
afterAll(() => useMailer(() => ({ verify: async () => { throw new Error("no mail in tests"); }, sendMail: async () => { throw new Error("no mail in tests"); } })));

describe("mail from the college Gmail with an app password", () => {
  it("checks the app password with Gmail before saving it, and never shows it again", async () => {
    expect((await w.admin.put("/integrations/gmail", { email: "college@gmail.test", password: "abcd efgh ijkl mnoq" }).expect(400)).body.error.message).toContain("didn't accept");
    expect((await w.admin.put("/integrations/gmail", { email: "college@gmail.test", password: "too short" }).expect(400)).body.error.message).toContain("16 letters");
    await (await browser("asha@test.edu")).put("/integrations/gmail", { email: "x@gmail.test", password: RIGHT }).expect(403);
    await w.admin.put("/integrations/gmail", { email: "College@gmail.test", password: "abcd efgh ijkl mnop" }).expect(200);
    const page = (await w.admin.get("/integrations").expect(200)).body; expect(page.email).toMatchObject({ configured: true, via: "GMAIL", gmail: "college@gmail.test" }); expect(JSON.stringify(page)).not.toContain(RIGHT);
    expect((await db.integration.findUniqueOrThrow({ where: { kind: "GMAIL" } })).tokens).not.toContain(RIGHT);
  });
  it("sends a test, password links and queued notices from that address", async () => {
    await w.admin.post("/integrations/email/test").expect(200); expect(sent.at(-1)).toMatchObject({ from: "Campus Connect <college@gmail.test>", to: "admin@test.edu" });
    await (await browser()).post("/auth/forgot", { login: "PRN1A" }).expect(200); await new Promise((r) => setTimeout(r, 300)); expect(sent.at(-1)).toMatchObject({ to: "s1a@test.edu" }); expect(sent.at(-1)!.text).toContain("/login/reset#");
    await w.admin.post("/announcements", { title: "Holiday on Friday", body: "The college is closed.", category: "GENERAL", sendEmail: true, targets: [{ type: "STUDENT", refId: w.students["2a"]!.id }] }).expect(201);
    const n = sent.length; await deliverQueued(); expect(sent.slice(n).map((m) => m.to)).toContain("s2a@test.edu");
  });
  it("leaves mail that waited more than 3 days in the app instead of sending stale news", async () => {
    await w.admin.post("/announcements", { title: "Old notice", body: "From last week.", category: "GENERAL", sendEmail: true, targets: [{ type: "STUDENT", refId: w.students["3a"]!.id }] }).expect(201);
    const note = await db.notification.findFirstOrThrow({ where: { title: "Old notice" } }); await db.notification.update({ where: { id: note.id }, data: { createdAt: new Date(Date.now() - 4 * 864e5) } });
    const n = sent.length; await deliverQueued(); expect(sent.slice(n).map((m) => m.subject).join()).not.toContain("Old notice"); expect(await db.notificationDelivery.findFirstOrThrow({ where: { notificationId: note.id, channel: "EMAIL" } })).toMatchObject({ status: "SKIPPED" });
  });
  it("can be switched off", async () => {
    await w.admin.delete("/integrations/gmail").expect(200); expect((await w.admin.get("/integrations")).body.email).toMatchObject({ configured: false, via: null }); await w.admin.post("/integrations/email/test").expect(400);
  });
});
