import { existsSync } from "node:fs";
import { readFile, rm, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import { backup } from "../../../../database/backup.js";
import { lock, newCode } from "../../../../database/lock.js";
import { backupDir, env, storageDir } from "../../config/env.js";
import { db } from "../../database/client.js";
import { decrypt, encrypt } from "../../utils/crypto.js";
import { accessToken, google, googleCan } from "../integrations/service.js";
import { mailReady, notify, sendMail } from "../notifications/service.js";

/** Made once, kept encrypted, and shown to Admin on request. It opens the copies in Google Drive. */
export async function recoveryCode() {
  const row = await db.systemSetting.findUnique({ where: { key: "backup.code" } });
  if (row) return decrypt(row.value as string);
  const code = newCode(); await db.systemSetting.create({ data: { key: "backup.code", value: encrypt(code) } }); return code;
}
async function folderInDrive(token: string) {
  const row = await db.systemSetting.findUnique({ where: { key: "backup.folder" } }); if (row) return row.value as string;
  const id = await google.createFolder(token, "Campus Connect backups (locked)"); await db.systemSetting.create({ data: { key: "backup.folder", value: id } }); return id;
}
const say = (e: unknown) => String((e as Error).message ?? e).slice(0, 300);

export async function runBackup(automatic = true) {
  const last = await db.backupRun.findFirst({ orderBy: { at: "desc" } });
  let run: { id: string };
  try {
    const r = await backup(env.DATABASE_URL, storageDir, backupDir, true);
    run = await db.backupRun.create({ data: { ok: true, automatic, folder: basename(r.folder), bytes: r.bytes, rows: Object.values(r.rows).reduce((a, b) => a + b, 0) } });
  } catch (e) {
    await db.backupRun.create({ data: { ok: false, automatic, error: say(e) } });
    if (!last || last.ok) await warnAdmins("The backup failed", `Campus Connect couldn't make its backup: ${say(e)} Nothing in the app is lost, but please get this fixed today.`);
    throw e;
  }
  if (await googleCan("copies")) try { await toDrive(run.id); } catch (e) { await db.backupRun.update({ where: { id: run.id }, data: { cloudError: say(e) } }); }
  await tidy();
  return db.backupRun.findUniqueOrThrow({ where: { id: run.id } });
}
async function toDrive(id: string) {
  const r = await db.backupRun.findUniqueOrThrow({ where: { id } }), token = await accessToken("GOOGLE"), code = await recoveryCode(); let parent = await folderInDrive(token);
  const put = async (name: string, data: Buffer) => { try { return await google.uploadFile(token, name, lock(data, code), parent); } catch (e) { if ((e as { problem?: string }).problem !== "NOT_FOUND") throw e; await db.systemSetting.delete({ where: { key: "backup.folder" } }); parent = await folderInDrive(token); return google.uploadFile(token, name, lock(data, code), parent); } }; // someone deleted the folder
  await db.backupRun.update({ where: { id }, data: { cloudId: await put(`${r.folder}.ccbackup`, await readFile(join(backupDir, r.folder!, "database.dump"))) } });
  // Uploaded files follow a few at a time, each one once.
  for (const f of await db.storedFile.findMany({ where: { cloudId: null, deletedAt: null }, take: 60, orderBy: { createdAt: "asc" } })) if (existsSync(join(storageDir, f.path))) await db.storedFile.update({ where: { id: f.id }, data: { cloudId: await put(`file-${f.path}.ccbackup`, await readFile(join(storageDir, f.path))) } });
}
/** Keeps every hour of the last two days, one a day for a month, and one a month for a year. Only its own backups are removed. */
export function keep(list: { id: string; at: Date }[], now = Date.now()) {
  const days = new Set<string>(), months = new Set<string>(), out = new Set<string>();
  for (const b of [...list].sort((x, y) => y.at.getTime() - x.at.getTime())) { const age = now - b.at.getTime(), d = b.at.toISOString().slice(0, 10), m = d.slice(0, 7); if (!out.size || age < 48 * 36e5 || (age < 31 * 864e5 && !days.has(d)) || (age < 366 * 864e5 && !months.has(m))) out.add(b.id); days.add(d); months.add(m); }
  return out;
}
async function tidy() {
  const all = await db.backupRun.findMany({ where: { ok: true, automatic: true, folder: { not: null } } }), stay = keep(all);
  for (const b of all.filter((x) => !stay.has(x.id))) {
    if (/^\d{4}-\d{2}-\d{2}_\d{6}(-\d+)?$/.test(b.folder!)) await rm(join(backupDir, b.folder!), { recursive: true, force: true });
    if (b.cloudId) try { await google.deleteFile(await accessToken("GOOGLE"), b.cloudId); } catch { /* already gone, or tried again next time */ }
    await db.backupRun.delete({ where: { id: b.id } });
  }
  await db.backupRun.deleteMany({ where: { ok: false, at: { lt: new Date(Date.now() - 30 * 864e5) } } });
}
/** In the app, and by mail when that is set up, since a failing server is easy to miss from inside. */
export async function warnAdmins(title: string, body: string) {
  const admins = await db.user.findMany({ where: { roles: { some: { role: "ADMIN" } }, status: { not: "DEACTIVATED" } }, select: { id: true, email: true } });
  await notify(admins.map((a) => a.id), { type: "SYSTEM", title, body, link: "/admin/safety", dedupeKey: `warn:${title}:${new Date().toISOString().slice(0, 10)}` });
  if (await mailReady()) for (const a of admins) if (a.email) await sendMail(a.email, `Campus Connect: ${title}`, body).catch(() => {});
}
export async function safety() {
  const [runs, lastOk, count, jobs, google0, waiting, failed] = await Promise.all([db.backupRun.findMany({ orderBy: { at: "desc" }, take: 30 }), db.backupRun.findFirst({ where: { ok: true }, orderBy: { at: "desc" } }), db.backupRun.count({ where: { ok: true } }), db.jobRun.findMany({ orderBy: { name: "asc" } }), googleCan("copies"), db.storedFile.count({ where: { cloudId: null, deletedAt: null } }), db.notificationDelivery.count({ where: { status: "FAILED" } })]);
  const disk = await statfs(storageDir).then((d) => ({ free: d.bavail * d.bsize, total: d.blocks * d.bsize })).catch(() => null), late = !lastOk || Date.now() - lastOk.at.getTime() > 3 * 36e5;
  return { automatic: env.AUTO_BACKUP === "true" && env.RUN_JOBS === "true", late, lastOk: lastOk?.at ?? null, count, drive: { on: google0, last: runs.find((r) => r.cloudId)?.at ?? null, error: runs[0]?.cloudError ?? null, filesWaiting: waiting }, disk, failedMail: failed, jobs: jobs.map((j) => ({ name: j.name, lastRunAt: j.lastRunAt, lastOkAt: j.lastOkAt, error: j.lastError })), runs: runs.map((r) => ({ id: r.id, at: r.at, ok: r.ok, automatic: r.automatic, bytes: r.bytes === null ? null : Number(r.bytes), rows: r.rows, error: r.error, inDrive: !!r.cloudId, driveError: r.cloudError })) };
}
export const backupFile = async (id: string) => { const r = await db.backupRun.findUnique({ where: { id } }), f = r?.folder && join(backupDir, r.folder, "database.dump"); return r && f && existsSync(f) ? { name: `${r.folder}.ccbackup`, data: lock(await readFile(f), await recoveryCode()) } : null; };
