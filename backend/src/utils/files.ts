import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Response } from "express";
import multer from "multer";
import { env, storageDir } from "../config/env.js";
import { db, type Tx } from "../database/client.js";
import { sha256, token } from "./crypto.js";
import { bad } from "./http.js";

export const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 5 } });

const zip = (b: Buffer) => b.subarray(0, 4).toString("hex") === "504b0304";
const ole = (b: Buffer) => b.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1";
const text = (b: Buffer) => !b.subarray(0, 8000).includes(0);
/** Extension, the type it is served as, and a check that the bytes really are that type. */
const TYPES: Record<string, [string, (b: Buffer) => boolean]> = {
  pdf: ["application/pdf", (b) => b.subarray(0, 5).toString() === "%PDF-"],
  png: ["image/png", (b) => b.subarray(0, 4).toString("hex") === "89504e47"],
  jpg: ["image/jpeg", (b) => b.subarray(0, 3).toString("hex") === "ffd8ff"],
  jpeg: ["image/jpeg", (b) => b.subarray(0, 3).toString("hex") === "ffd8ff"],
  webp: ["image/webp", (b) => b.subarray(8, 12).toString() === "WEBP"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", zip],
  pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation", zip],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", zip],
  xls: ["application/vnd.ms-excel", ole],
  zip: ["application/zip", zip],
  csv: ["text/csv", text],
  txt: ["text/plain", text],
};
export const SHEETS = ["xlsx", "xls", "csv"];
export const IMAGES = ["png", "jpg", "jpeg", "webp"];

export function checkFile(f: Express.Multer.File | undefined, allowed = Object.keys(TYPES)) {
  if (!f) throw bad("Choose a file first.", "NO_FILE");
  const name = basename(Buffer.from(f.originalname, "latin1").toString("utf8")).replace(/[\u0000-\u001f"\\/]/g, "_").slice(0, 150);
  const ext = name.split(".").pop()!.toLowerCase();
  const type = TYPES[ext];
  if (!type || !allowed.includes(ext)) throw bad(`${name}: this file type isn't accepted. Use ${allowed.join(", ")}.`, "FILE_TYPE");
  if (!f.size) throw bad(`${name} is empty.`, "FILE_EMPTY");
  if (!type[1](f.buffer)) throw bad(`${name} doesn't look like a real .${ext} file.`, "FILE_CONTENT");
  return { name, ext, mime: type[0] };
}

export async function storeFile(f: Express.Multer.File, ownerType: string, ownerId: string, uploadedBy: string, allowed?: string[], tx: Tx | typeof db = db) {
  const { name, ext, mime } = checkFile(f, allowed);
  const path = `${token(24)}.${ext}`;
  await mkdir(storageDir, { recursive: true });
  await writeFile(join(storageDir, path), f.buffer, { mode: 0o600 });
  try {
    return await tx.storedFile.create({ data: { name, mime, size: f.size, sha256: sha256(f.buffer), path, ownerType, ownerId, uploadedBy } });
  } catch (e) {
    await unlink(join(storageDir, path)).catch(() => {});
    throw e;
  }
}

export async function sendStored(res: Response, file: { path: string; mime: string; name: string }, inline = false) {
  const data = await readFile(join(storageDir, basename(file.path)));
  sendFile(res, data, file.name, file.mime, inline && file.mime.startsWith("image/"));
}
export function sendFile(res: Response, data: Buffer, name: string, mime: string, inline = false) {
  res.set({
    "Content-Type": mime,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  res.send(data);
}
export const filesOf = (ownerType: string, ids: string[]) =>
  db.storedFile.findMany({ where: { ownerType, ownerId: { in: ids }, deletedAt: null }, select: { id: true, name: true, size: true, ownerId: true } });
