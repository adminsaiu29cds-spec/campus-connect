import { beforeAll, describe, expect, it } from "vitest";
import { app, browser, db, PASSWORD, world, type World } from "../world.js";
import { resetLimits } from "../../backend/src/middleware/security.js";
import { sha256 } from "../../backend/src/utils/crypto.js";
import request from "supertest";

let w: World;
beforeAll(async () => { w = await world(); });

describe("signing in", () => {
  it("accepts a PRN or an email, and never returns a password hash", async () => {
    const s = await browser("prn1a"), me = await s.get("/auth/me").expect(200);
    expect(me.body.roles).toEqual(["STUDENT"]);
    await browser("S1A@test.edu");
    const all = JSON.stringify([me.body, (await w.admin.get(`/students/${w.students["1a"]!.id}`)).body, (await w.admin.get("/teachers")).body]);
    expect(all).not.toMatch(/passwordHash|\$argon2/);
  });
  it("gives the same answer for a wrong password and an unknown account", async () => {
    const b = await browser(), x = await b.post("/auth/login", { login: "PRN2A", password: "nope" }), y = await b.post("/auth/login", { login: "NOBODY", password: "nope" });
    expect([x.status, x.body.error]).toEqual([y.status, y.body.error]);
    expect(x.status).toBe(401);
  });
  it("locks the account after five wrong passwords, even for the right one", async () => {
    const b = await browser();
    for (let i = 0; i < 5; i++) await b.post("/auth/login", { login: "PRN6A", password: "wrong" }).expect(401);
    resetLimits();
    await b.post("/auth/login", { login: "PRN6A", password: PASSWORD }).expect(423);
  });
  it("never counts successful sign-ins, so a campus behind one address isn't locked out", async () => {
    for (let i = 0; i < 25; i++) await browser("PRN7A");
    resetLimits();
  });
  it("resets a password by link: once only, before it expires, and signs out everywhere", async () => {
    const u = await db.user.findFirstOrThrow({ where: { student: { prn: "PRN7B" } } }), old = await browser("PRN7B"), b = await browser(), make = (raw: string, ms: number) => db.passwordResetRequest.create({ data: { userId: u.id, tokenHash: sha256(raw), expiresAt: new Date(Date.now() + ms) } });
    await make("expired-link-expired-link", -1000); await make("working-link-working-link", 60_000);
    expect((await b.post("/auth/reset", { token: "expired-link-expired-link", password: "Fresh-Start-31" })).body.error.code).toBe("LINK_EXPIRED");
    await b.post("/auth/reset", { token: "working-link-working-link", password: "Fresh-Start-31" }).expect(200);
    expect((await b.post("/auth/reset", { token: "working-link-working-link", password: "Second-Use-31" })).body.error.code).toBe("LINK_EXPIRED");
    await old.get("/auth/me").expect(401); await browser("PRN7B", "Fresh-Start-31");
  });
  it("issues a temporary password once and insists on a new one", async () => {
    const r = await w.admin.post("/accounts/issue", { kind: "student", ids: [w.students["3a"]!.id], method: "password" }).expect(200), temp = r.body.issued[0].password as string;
    const s = await browser("PRN3A", temp);
    expect((await s.get("/dashboard/student")).body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");
    expect((await s.post("/auth/password", { current: temp, next: "short1" })).body.error.code).toBe("WEAK_PASSWORD");
    expect((await s.post("/auth/password", { current: temp, next: "prn3a-hello-1" })).body.error.code).toBe("WEAK_PASSWORD");
    await s.post("/auth/password", { current: temp, next: "Bright-River-42" }).expect(200);
    await s.get("/dashboard/student").expect(200);
    const stored = await db.user.findFirstOrThrow({ where: { student: { prn: "PRN3A" } } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
  });
  it("signs out other devices, and ends sessions when an account is deactivated", async () => {
    const a = await browser("PRN4A"), b = await browser("PRN4A");
    await a.post("/auth/sessions/others/revoke").expect(200);
    await b.get("/auth/me").expect(401); await a.get("/auth/me").expect(200);
    await w.admin.post(`/students/${w.students["4a"]!.id}/status`, { status: "DEACTIVATED", reason: "Left the college" }).expect(200);
    await a.get("/auth/me").expect(401);
  });
  it("ends an expired session", async () => {
    const a = await browser("PRN5A");
    await db.session.updateMany({ where: { user: { student: { prn: "PRN5A" } } }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await a.get("/auth/me").expect(401)).body.error.code).toBe("SIGNED_OUT");
  });
  it("refuses requests forged from another site", async () => {
    await request(app).post("/api/auth/login").send({ login: "a", password: "b" }).expect(403);
    await request(app).post("/api/auth/login").set("x-campus-connect", "1").set("origin", "https://evil.example").send({ login: "a", password: "b" }).expect(403);
  });
  it("needs a sign-in for every data route", async () => {
    for (const p of ["/students", "/sections", "/groups", "/attendance/sessions", "/marks/mine", "/reports", "/system/audit", "/integrations", "/services/tickets", "/timetable/mine", "/dashboard/admin"]) await request(app).get(`/api${p}`).expect(401);
  });
});
