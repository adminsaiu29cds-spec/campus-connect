import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { audit } from "../../utils/audit.js";
import { checkPassword } from "../../utils/crypto.js";
import { sendFile } from "../../utils/files.js";
import { bad, body, conflict, denied, id, missing, param, query } from "../../utils/http.js";
import { backupFile, recoveryCode, runBackup, safety as status } from "./backups.js";
import { copyToDrive, driveCopies } from "./copies.js";
import { describe } from "./files.js";

/** Everything an Admin needs to be sure nothing gets lost. */
export const safety = Router();
const admin = allow("settings.manage");
safety.get("/", admin, async (_req, res) => void res.json({ ...(await status()), copies: await driveCopies() }));
safety.post("/backup", admin, limit("backup", 6, 3600), async (req, res) => { const r = await runBackup(false); await audit(req, "backup.run", "BackupRun", r.id, "Made a backup"); res.status(201).json({ id: r.id, ok: r.ok, driveError: r.cloudError }); });
safety.post("/copies", admin, limit("copies", 6, 600), async (req, res) => { await copyToDrive(); await audit(req, "copies.run", "CloudCopy", null, "Updated the Google Drive copies"); res.json({ copies: await driveCopies() }); });
safety.get("/backups/:id/file", admin, async (req, res) => { const f = await backupFile(param(req)); if (!f) throw missing("That backup"); await audit(req, "backup.download", "BackupRun", param(req), "Downloaded a locked backup"); sendFile(res, f.data, f.name, "application/octet-stream"); });
/** The code that opens the locked copies. Asks for the password again, because it unlocks everything. */
safety.post("/code", admin, limit("code", 5, 900), async (req, res) => {
  const b = body(z.object({ password: z.string().min(1).max(200) }), req), u = await db.user.findUniqueOrThrow({ where: { id: req.actor.id } });
  if (!u.passwordHash || !(await checkPassword(u.passwordHash, b.password))) throw bad("That password isn't right.", "WRONG_PASSWORD");
  await audit(req, "backup.code", "SystemSetting", null, "Looked at the backup recovery code"); res.json({ code: await recoveryCode() });
});

// ───────────── Uploaded files ─────────────
/** Admin sees every upload; others see their own. */
safety.get("/files", async (req, res) => {
  const q = query(z.object({ bin: z.enum(["0", "1"]).default("0"), kind: z.enum(["photo", "document", "assignment", "submission", "announcement", "leave"]).optional(), q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1) }), req), a = req.actor; if (a.studentId && !a.isAdmin && !a.teacherId) throw denied();
  const where = { deletedAt: q.bin === "1" ? { not: null } : null, ownerType: q.kind, ...(a.isAdmin ? {} : { uploadedBy: a.id }), ...(q.q ? { name: { contains: q.q, mode: "insensitive" as const } } : {}) }, size = 50;
  const [total, bytes, rows] = await Promise.all([db.storedFile.count({ where }), db.storedFile.aggregate({ where, _sum: { size: true } }), db.storedFile.findMany({ where, include: { uploader: { select: { name: true } } }, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * size, take: size })]), of = await describe(rows);
  res.json({ total, bytes: bytes._sum.size ?? 0, page: q.page, size, items: rows.map((r) => ({ id: r.id, name: r.name, size: r.size, uploader: r.uploader?.name ?? null, createdAt: r.createdAt, deletedAt: r.deletedAt, deletedBy: r.deletedBy, ...of(r) })) });
});
const own = async (req: import("express").Request) => { const f = await db.storedFile.findUnique({ where: { id: param(req) } }), a = req.actor; if (!f || (!a.isAdmin && f.uploadedBy !== a.id)) throw missing("That file"); if (!a.isAdmin && f.ownerType === "submission") throw conflict("Hand in the assignment again to replace this file."); return f; };
safety.delete("/files/:id", async (req, res) => {
  const f = await own(req); if (f.deletedAt) throw conflict("This file is already in the recycle bin.");
  await db.$transaction(async (tx) => { await tx.storedFile.update({ where: { id: f.id }, data: { deletedAt: new Date(), deletedBy: req.actor.name } }); if (f.ownerType === "photo") await tx.student.updateMany({ where: { id: f.ownerId, photoFileId: f.id }, data: { photoFileId: null } }); await audit(req, "file.delete", "StoredFile", f.id, `Moved ${f.name} to the recycle bin`, undefined, tx); });
  res.json({ ok: true });
});
safety.post("/files/:id/restore", async (req, res) => {
  const f = await own(req); if (!f.deletedAt) throw conflict("This file isn't in the recycle bin.");
  await db.$transaction(async (tx) => { await tx.storedFile.update({ where: { id: f.id }, data: { deletedAt: null, deletedBy: null } }); if (f.ownerType === "photo") await tx.student.updateMany({ where: { id: f.ownerId, photoFileId: null }, data: { photoFileId: f.id } }); await audit(req, "file.restore", "StoredFile", f.id, `Restored ${f.name}`, undefined, tx); });
  res.json({ ok: true });
});
void id;
