import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { env } from "../../config/env.js";
import { db } from "../../database/client.js";
import { cookieOptions } from "../../middleware/auth.js";
import { isBlocked, tooMany } from "../../middleware/security.js";
import { sha256 } from "../../utils/crypto.js";
import { HttpError } from "../../utils/http.js";
import { notify } from "../notifications/service.js";

/**
 * Sign-in protection that never looks at the network address. A college shares a few addresses between
 * thousands of people, so an address says nothing about who is asking, and blocking one punishes everyone on it.
 *
 *  1. Wrong passwords count against one account. After five, browsers new to that account wait 15 minutes.
 *  2. A browser that has signed in to the account before has its own separate count. So someone hammering
 *     a student's PRN can't lock that student out of their own phone.
 *  3. When wrong passwords pile up across the whole college, new browsers must first solve a small puzzle.
 *     A person waits about a second; a machine trying thousands of accounts pays for every try.
 */
const LOCK_AFTER = 5, KNOWN_AFTER = 10, WINDOW = 15 * 60, KNOWN = "cc_known", BUSY = 150, BUSY_WINDOW = 5 * 60_000, BITS = env.NODE_ENV === "test" ? 10 : 18;
type User = { id: string; name: string; passwordHash: string | null; lockedUntil: Date | null };
const mac = (s: string) => createHmac("sha256", env.APP_SECRET).update(s).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// The password hash is part of the seal, so changing a password makes every remembered browser new again.
const seal = (u: User, id: string) => mac(`known.${u.id}.${id}.${sha256(u.passwordHash ?? "").slice(0, 24)}`);
const entries = (req: Request) => String(req.cookies?.[KNOWN] ?? "").split("~").map((x) => x.split(".")).filter((x) => x.length === 2) as [string, string][];
/** The id of this browser for this account, if it has signed in to it before. */
export const knownBrowser = (req: Request, u: User) => entries(req).find(([id, s]) => same(s, seal(u, id)))?.[0] ?? null;
export function rememberBrowser(req: Request, res: Response, u: User) {
  const id = knownBrowser(req, u) ?? randomBytes(12).toString("base64url"), rest = entries(req).filter(([x]) => x !== id).slice(0, 4);
  res.cookie(KNOWN, [[id, seal(u, id)], ...rest].map((x) => x.join(".")).join("~"), { ...cookieOptions, maxAge: 365 * 864e5 });
}

const locked = (minutes: number) => new HttpError(423, `Too many wrong passwords for this account. Try again in ${Math.max(1, minutes)} minutes, or use a phone or computer you've signed in on before.`, "LOCKED");
/** Unknown names behave exactly like real accounts, so the answers never reveal which PRNs exist. */
const nameKey = (login: string) => `login-name:${login.toLowerCase()}`;

export function checkAllowed(login: string, u: User | null, known: string | null) {
  if (u && known) { if (isBlocked(`login-known:${known}`, KNOWN_AFTER)) throw new HttpError(429, "Too many wrong passwords on this device. Wait 15 minutes, or reset your password.", "RATE_LIMITED"); return; }
  if (u ? u.lockedUntil && u.lockedUntil > new Date() : isBlocked(nameKey(login), LOCK_AFTER)) throw locked(u ? Math.ceil((u.lockedUntil!.getTime() - Date.now()) / 60_000) : WINDOW / 60);
}
let misses: number[] = [];
export const resetPressure = () => { misses = []; };
const underAttack = () => { const since = Date.now() - BUSY_WINDOW; if (misses.length && misses[0]! < since) misses = misses.filter((t) => t >= since); return misses.length >= BUSY; };

export async function recordFailure(login: string, u: User | null, known: string | null) {
  if (u && known) { tooMany(`login-known:${known}`, KNOWN_AFTER, WINDOW); return; }
  misses.push(Date.now());
  if (!u) { tooMany(nameKey(login), LOCK_AFTER, WINDOW); return; }
  const now = await db.user.update({ where: { id: u.id }, data: { failedLogins: { increment: 1 } } });
  if (now.failedLogins < LOCK_AFTER) return;
  await db.user.update({ where: { id: u.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + WINDOW * 1000) } });
  await db.auditLog.create({ data: { actorName: "System", action: "auth.lock", entity: "User", entityId: u.id, summary: `Paused sign-ins from new devices to ${u.name}'s account after ${LOCK_AFTER} wrong passwords` } });
  await notify([u.id], { type: "SECURITY", title: "Someone entered the wrong password for your account", body: "Sign-ins from new devices are paused for 15 minutes. Devices you already use still work. If it wasn't you, change your password." });
}

// ── The puzzle ──
const spent = new Map<string, number>();
export function requireProof(login: string, known: string | null, proof?: { challenge: string; nonce: string } | null) {
  if (known || !underAttack()) return;
  const ask = () => { const p = `${Date.now() + 120_000}.${randomBytes(12).toString("base64url")}`; return new HttpError(428, "One moment while we check this device.", "PROOF_REQUIRED", { challenge: `${p}.${mac(`proof.${p}.${login.toLowerCase()}`)}`, bits: BITS }); };
  if (!proof) throw ask();
  const [exp, id, seal] = proof.challenge.split("."), now = Date.now();
  for (const [k, t] of spent) if (t < now) spent.delete(k);
  if (!exp || !id || !seal || Number(exp) < now || spent.has(id) || !same(seal, mac(`proof.${exp}.${id}.${login.toLowerCase()}`))) throw ask();
  const h = createHash("sha256").update(`${proof.challenge}:${proof.nonce}`).digest();
  if (h.readUInt32BE(0) >>> (32 - BITS) !== 0) throw ask();
  spent.set(id, Number(exp)); // each solution works once
}
