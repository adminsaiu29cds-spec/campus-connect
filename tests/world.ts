import { createHash, webcrypto } from "node:crypto";
import request from "supertest";
import { createApp } from "../backend/src/app.js";
import { clearPolicyCache } from "../backend/src/config/settings.js";
import { db } from "../backend/src/database/client.js";
import { resetLimits } from "../backend/src/middleware/security.js";
import { resetPressure } from "../backend/src/modules/authentication/protection.js";
import { hashPassword } from "../backend/src/utils/crypto.js";
import { addDays, day, localDate, weekday } from "../backend/src/utils/time.js";
import { assertDisposable } from "./database.js";
import { seed } from "../database/seed/seed.js";

export { db };
export const app = createApp();
export const PASSWORD = "Correct-Horse-9";
const hash = await hashPassword(PASSWORD);
export const TODAY = localDate();
export const in7 = (n: number) => addDays(TODAY, n);
export { weekday, day };

/** Empties tables between test files, only ever inside the database this run created. */
export async function wipe() {
  assertDisposable(process.env.DATABASE_URL);
  const t = await db.$queryRaw<{ tablename: string }[]>`SELECT tablename::text FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${t.map((x) => `"${x.tablename}"`).join(", ")} CASCADE`);
  clearPolicyCache(); resetLimits(); resetPressure();
}

/** A signed-in browser: keeps cookies and sends the header the web app sends. */
/** Pass a network address to act from another Wi-Fi or mobile connection. `move` switches network mid-session. */
export async function browser(login?: string, password = PASSWORD, network = "10.0.0.1") {
  const agent = request.agent(app), at = { network };
  const call = (m: "get" | "post" | "put" | "patch" | "delete") => (url: string, data?: object) => { const r = agent[m](`/api${url}`).set("x-campus-connect", "1").set("x-forwarded-for", at.network); return data ? r.send(data) : r; };
  const b = { get: call("get"), post: call("post"), put: call("put"), patch: call("patch"), delete: call("delete"), agent, move: (n: string) => { at.network = n; } };
  if (login) { const r = await b.post("/auth/login", { login, password }); if (r.status !== 200) throw new Error(`login ${login}: ${r.status} ${JSON.stringify(r.body)}`); }
  return b;
}
export type Browser = Awaited<ReturnType<typeof browser>>;

const user = (name: string, email: string | null, role: "ADMIN" | "TEACHER" | "COORDINATOR" | "STUDENT") => ({ create: { name, email, passwordHash: hash, status: "ACTIVE" as const, mustChangePassword: false, roles: { create: { role } } } });

export async function world() {
  await wipe();
  await seed(() => {});
  await db.user.create({ data: { ...user("Admin", "admin@test.edu", "ADMIN").create } });
  const sections = await db.homeSection.findMany({ orderBy: { number: "asc" } });
  const teachers = [];
  for (const n of ["Asha", "Bala"]) teachers.push(await db.teacher.create({ data: { name: `Prof. ${n}`, email: `${n.toLowerCase()}@test.edu`, user: user(`Prof. ${n}`, `${n.toLowerCase()}@test.edu`, "TEACHER") } }));
  const coordinator = await db.coordinator.create({ data: { name: "Coord One", email: "coord1@test.edu", user: user("Coord One", "coord1@test.edu", "COORDINATOR"), sections: { create: { sectionId: sections[0]!.id } } } });
  const students: Record<string, { id: string; prn: string }> = {};
  for (const s of sections) for (const k of ["a", "b"]) {
    const prn = `PRN${s.number}${k.toUpperCase()}`;
    students[`${s.number}${k}`] = await db.student.create({ data: { prn, fullName: `Student ${s.number}${k}`, collegeEmail: `s${s.number}${k}@test.edu`, homeSection: { connect: { id: s.id } }, yearOfStudy: 2, memberships: { create: { sectionId: s.id } }, user: user(`Student ${s.number}${k}`, `s${s.number}${k}@test.edu`, "STUDENT") } });
  }
  const admin = await browser("admin@test.edu");
  const subject = async (code: string, name: string, extra = {}) => (await admin.post("/subjects", { code, name, credits: 4, ...extra }).expect(201)).body as { id: string };
  const group = async (subjectId: string, extra = {}) => (await admin.post("/groups", { subjectId, ...extra }).expect(201)).body as { id: string; name: string };
  const slot = (groupId: string, startTime: string, endTime: string, offset = 0, extra = {}) => admin.post(`/groups/${groupId}/slots`, { day: weekday(in7(offset)), startTime, endTime, ...extra });
  const put = (groupId: string, keys: string[], extra = {}) => admin.post("/enrolments", { groupId, studentIds: keys.map((k) => students[k]!.id), ...extra });
  return { sections, teachers, coordinator, students, admin, subject, group, slot, put };
}
export type World = Awaited<ReturnType<typeof world>>;

/** A phone holding its own private key, the way the browser does it. */
export async function phone(b: Browser, label = "Phone") {
  const pair = (await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
  const { kty, crv, x, y } = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
  const publicKey = { kty, crv, x, y }, thumbprint = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("hex");
  const sign = async (m: string) => Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, Buffer.from(m))).toString("base64url");
  const register = async (as = b, password = PASSWORD) => { const { challenge } = (await as.post("/devices/challenge")).body; return as.post("/devices", { label, publicKey, password, challenge, signature: await sign(challenge) }); };
  const scan = (token: string, as = b) => as.post("/attendance/scan", { token, device: thumbprint });
  const checkIn = async (token: string, as = b) => { const s = await scan(token, as); return s.status !== 200 ? s : as.post("/attendance/check-in", { challengeId: s.body.challengeId, signature: await sign(`${s.body.challengeId}.${s.body.nonce}.${s.body.sessionId}`) }); };
  return { register, scan, checkIn, sign, thumbprint };
}
