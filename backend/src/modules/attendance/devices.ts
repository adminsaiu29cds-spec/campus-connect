import { createHmac, createPublicKey, timingSafeEqual, verify as verifySig } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { allow, cookieOptions, studentOnly } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { studentScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { checkPassword, sha256, token } from "../../utils/crypto.js";
import { bad, body, conflict, denied, missing, param, reason } from "../../utils/http.js";
import { notify } from "../notifications/service.js";
import { flag } from "./flags.js";

export const devices = Router();

/** The teachers of the student's groups and their section's coordinator are told a phone is waiting for them. */
async function tellApprovers(studentId: string, deviceId: string, label: string) {
  const s = await db.student.findUniqueOrThrow({ where: { id: studentId }, select: { fullName: true, prn: true, homeSectionId: true, enrolments: { where: { status: "ACTIVE", group: { status: "ACTIVE", term: { isCurrent: true } } }, select: { group: { select: { teachers: { where: { endedAt: null }, select: { teacher: { select: { userId: true } } } } } } } } } });
  const teachers = s.enrolments.flatMap((e) => e.group.teachers.map((t) => t.teacher.userId)), coordinators = s.homeSectionId ? (await db.coordinatorSection.findMany({ where: { sectionId: s.homeSectionId, coordinator: { active: true } }, select: { coordinator: { select: { userId: true } } } })).map((c) => c.coordinator.userId) : [];
  const note = { type: "DEVICE", title: `${s.fullName} (${s.prn}) is waiting for phone approval`, body: `"${label}". Approve it only when the student is in front of you with this phone.`, dedupeKey: `device:${deviceId}` };
  await notify(teachers, { ...note, link: "/teacher/requests?tab=devices" });
  await notify(coordinators.filter((c) => !teachers.includes(c)), { ...note, link: "/coordinator/requests?tab=devices" });
}
const BROWSER = "cc_browser";

/** A long-lived random id per browser. A weak signal: it can raise a flag, never prove identity. */
export function browserId(req: Request, res?: Response) {
  let v = req.cookies?.[BROWSER] as string | undefined;
  if ((!v || !/^[\w-]{20,60}$/.test(v)) && res) { v = token(24); res.cookie(BROWSER, v, { ...cookieOptions, maxAge: 400 * 864e5 }); }
  return v ? sha256(v) : null;
}

const jwk = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: z.string().regex(/^[\w-]{43}$/), y: z.string().regex(/^[\w-]{43}$/) });
export const thumbprint = (k: z.infer<typeof jwk>) => sha256(JSON.stringify({ crv: k.crv, kty: k.kty, x: k.x, y: k.y }));
/** Browser WebCrypto signs ECDSA P-256 in raw r||s form. */
export function signatureOk(key: unknown, message: string, signature: string) {
  try {
    return verifySig("sha256", Buffer.from(message), { key: createPublicKey({ key: jwk.parse(key) as never, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  } catch { return false; }
}

const seal = (payload: string) => createHmac("sha256", env.APP_SECRET).update(`device.${payload}`).digest("base64url");
devices.post("/challenge", studentOnly, (req, res) => {
  const p = `${req.actor.id}.${Date.now() + 120_000}.${token(16)}`;
  res.json({ challenge: `${p}.${seal(p)}` });
});
function challengeOk(c: string, userId: string) {
  const i = c.lastIndexOf(".");
  const [p, mac] = [c.slice(0, i), Buffer.from(c.slice(i + 1))];
  const want = Buffer.from(seal(p));
  const [uid, exp] = p.split(".");
  return mac.length === want.length && timingSafeEqual(mac, want) && uid === userId && Number(exp) > Date.now();
}

/** Registering a device proves two things: the person knows the password, and the browser holds the private key. */
devices.post("/", studentOnly, limit("device", 6, 900), async (req, res) => {
  const b = body(z.object({ label: z.string().trim().min(1).max(60), publicKey: jwk, password: z.string().max(200), challenge: z.string().max(300), signature: z.string().max(200) }), req);
  const user = await db.user.findUniqueOrThrow({ where: { id: req.actor.id } });
  if (!user.passwordHash || !(await checkPassword(user.passwordHash, b.password))) throw bad("That password isn't right.", "WRONG_PASSWORD");
  if (!challengeOk(b.challenge, user.id) || !signatureOk(b.publicKey, b.challenge, b.signature)) throw bad("This device couldn't be verified. Please try again.", "BAD_SIGNATURE");
  const tp = thumbprint(b.publicKey), browser = browserId(req, res);
  const known = await db.device.findUnique({ where: { thumbprint: tp } });
  if (known) {
    if (known.userId !== user.id) {
      await flag("SHARED_DEVICE", { studentId: req.actor.studentId, deviceId: known.id, details: { note: "Tried to register a device that already belongs to another account" } });
      throw denied("This device is registered to another student.", "DEVICE_TAKEN");
    }
    return void res.json({ id: known.id, status: known.status });
  }
  const p = await policies();
  const had = await db.device.count({ where: { userId: user.id } });
  const shared = browser ? await db.device.findFirst({ where: { browserId: browser, userId: { not: user.id } } }) : null;
  const status = (had && p["attendance.newDeviceNeedsApproval"]) || shared ? "PENDING" : "APPROVED";
  const d = await db.$transaction(async (tx) => {
    if (status === "APPROVED") await tx.device.updateMany({ where: { userId: user.id, status: "APPROVED" }, data: { status: "REVOKED", revokedAt: new Date() } });
    return tx.device.create({ data: { userId: user.id, label: b.label, publicKey: b.publicKey, thumbprint: tp, browserId: browser, status, approvedAt: status === "APPROVED" ? new Date() : null, approvedBy: status === "APPROVED" ? "First device, verified with password" : null } });
  });
  if (shared) await flag("SHARED_BROWSER", { studentId: req.actor.studentId, deviceId: d.id, details: { note: "Another student's device was registered in this browser" } });
  else if (had) await flag("DEVICE_CHANGE", { studentId: req.actor.studentId, deviceId: d.id, details: { label: b.label } });
  await audit(req, "device.register", "Device", d.id, `Registered "${b.label}" (${status.toLowerCase()})`);
  if (status === "PENDING" && req.actor.studentId) await tellApprovers(req.actor.studentId, d.id, b.label);
  res.status(201).json({ id: d.id, status });
});

const safe = { id: true, label: true, status: true, thumbprint: true, createdAt: true, approvedAt: true, revokedAt: true, lastUsedAt: true } as const;
devices.get("/mine", async (req, res) => void res.json({ items: await db.device.findMany({ where: { userId: req.actor.id }, select: safe, orderBy: { createdAt: "desc" } }) }));
/** For a lost or sold phone. The replacement still goes through the usual approval. */
devices.post("/mine/:id/remove", studentOnly, async (req, res) => {
  const d = await db.device.findFirst({ where: { id: param(req), userId: req.actor.id, status: { not: "REVOKED" } } });
  if (!d) throw missing("That device");
  await db.device.update({ where: { id: d.id }, data: { status: "REVOKED", revokedAt: new Date() } });
  await audit(req, "device.remove", "Device", d.id, `Removed their own device "${d.label}"`);
  res.json({ ok: true });
});

devices.get("/", allow("devices.manage"), async (req, res) => {
  const items = await db.device.findMany({ where: { user: { student: { is: studentScope(req.actor) } } }, select: { ...safe, user: { select: { name: true, student: { select: { id: true, prn: true, homeSection: { select: { number: true } } } } } } }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 300 });
  res.json({ items });
});
devices.post("/:id/decide", allow("devices.manage"), async (req, res) => {
  const b = body(z.object({ approve: z.boolean(), reason: reason }), req);
  const d = await db.device.findFirst({ where: { id: param(req), user: { student: { is: studentScope(req.actor) } } }, include: { user: true } });
  if (!d) throw missing("That device");
  if (b.approve && d.status !== "PENDING") throw conflict("Only a waiting device can be approved.");
  await db.$transaction(async (tx) => {
    if (b.approve) await tx.device.updateMany({ where: { userId: d.userId, status: "APPROVED" }, data: { status: "REVOKED", revokedAt: new Date() } });
    await tx.device.update({ where: { id: d.id }, data: b.approve ? { status: "APPROVED", approvedAt: new Date(), approvedBy: req.actor.name } : { status: "REVOKED", revokedAt: new Date() } });
    await notify([d.userId], { type: "SECURITY", title: b.approve ? `"${d.label}" can now be used for attendance` : `"${d.label}" can no longer be used for attendance`, body: b.reason, link: "/student/account" }, tx);
    await audit(req, b.approve ? "device.approve" : "device.revoke", "Device", d.id, `${b.approve ? "Approved" : "Revoked"} "${d.label}" for ${d.user.name}`, { reason: b.reason }, tx);
  });
  res.json({ ok: true });
});
