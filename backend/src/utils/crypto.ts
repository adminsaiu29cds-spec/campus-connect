import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scryptSync } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { env } from "../config/env.js";

export const token = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const sha256 = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");

// Argon2id with the parameters OWASP recommends.
const options = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
export const hashPassword = (p: string) => hash(p, options);
export const checkPassword = (h: string, p: string) => verify(h, p, options).catch(() => false);
/** Checked when an account doesn't exist, so timing doesn't reveal which accounts do. */
export const DUMMY_HASH = await hashPassword(token());

const letters = "abcdefghjkmnpqrstuvwxyz", digits = "23456789";
export function temporaryPassword() {
  const pick = (s: string, n: number) => Array.from({ length: n }, () => s[randomInt(s.length)]).join("");
  return `${pick(letters, 4)}-${pick(letters, 4)}-${pick(digits, 4)}`;
}

export function passwordProblem(p: string, person: { name?: string | null; prn?: string | null; email?: string | null }) {
  if (p.length < 10) return "Use at least 10 characters.";
  if (p.length > 128) return "Use 128 characters or fewer.";
  if (!/[a-z]/i.test(p) || !/\d/.test(p)) return "Use at least one letter and one number.";
  if (/^(.)\1+$/.test(p) || /password|qwerty|123456/i.test(p)) return "That password is too easy to guess.";
  const low = p.toLowerCase();
  const parts = [person.prn, person.email?.split("@")[0], ...(person.name?.split(/\s+/) ?? [])].filter((x): x is string => !!x && x.length >= 4);
  if (parts.some((x) => low.includes(x.toLowerCase()))) return "Don't include your name, PRN or email.";
  return null;
}

const key = scryptSync(env.APP_SECRET, "campus-connect.tokens.v1", 32);
export function encrypt(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const out = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), out]).toString("base64");
}
export function decrypt(sealed: string) {
  const b = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
