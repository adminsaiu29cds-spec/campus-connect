import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/** Backups that leave this computer are locked with the college's recovery code. Without it nobody can read them. */
const MARK = Buffer.from("CCB1");
const clean = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const newCode = () => Array.from(randomBytes(24), (b) => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[b % 31]).join("").replace(/(.{4})(?=.)/g, "$1-");
export function lock(data: Buffer, code: string) {
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", scryptSync(clean(code), salt, 32), iv), out = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([MARK, salt, iv, c.getAuthTag(), out]);
}
export function unlock(sealed: Buffer, code: string) {
  if (!sealed.subarray(0, 4).equals(MARK)) throw new Error("This isn't a Campus Connect backup.");
  const d = createDecipheriv("aes-256-gcm", scryptSync(clean(code), sealed.subarray(4, 20), 32), sealed.subarray(20, 32));
  d.setAuthTag(sealed.subarray(32, 48));
  try { return Buffer.concat([d.update(sealed.subarray(48)), d.final()]); } catch { throw new Error("The recovery code is wrong, or the file is damaged."); }
}
