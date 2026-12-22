/**
 * npm run backup
 * Saves the whole database and every uploaded file into a new folder under backups/. It only reads: nothing in the
 * live database or storage is changed, and older backups are never touched.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { cp, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

export const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
/** PostgreSQL's own tools. Set PG_BIN if they aren't on the PATH, as on Windows: C:\Program Files\PostgreSQL\16\bin */
export const tool = (n: string) => (process.env.PG_BIN ? join(process.env.PG_BIN, n) : n);
export function run(cmd: string, args: string[], url: string) {
  // The password goes through the environment, so it never shows in the list of running programs.
  const u = new URL(url), env = { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }; u.password = "";
  return new Promise<void>((ok, no) => { const p = spawn(tool(cmd), [...args, "--dbname", u.toString()], { env, stdio: ["ignore", "ignore", "pipe"] }); let err = ""; p.stderr.on("data", (d) => (err += d)); p.on("error", () => no(new Error(`${cmd} wasn't found. Install the PostgreSQL client tools, or set PG_BIN to their folder.`))); p.on("close", (c) => (c === 0 ? ok() : no(new Error(err.trim() || `${cmd} failed`)))); });
}
export async function counts(url: string) {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try {
    const out: Record<string, number> = {};
    for (const { t } of (await c.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).rows) out[t] = Number((await c.query(`SELECT count(*) AS n FROM "${t}"`)).rows[0].n);
    return out;
  } finally { await c.end(); }
}
export const sha256 = (file: string) => new Promise<string>((ok, no) => { const h = createHash("sha256"); createReadStream(file).on("data", (d) => h.update(d)).on("error", no).on("end", () => ok(h.digest("hex"))); });
async function files(dir: string): Promise<number> { let n = 0; for (const e of await readdir(dir, { withFileTypes: true })) n += e.isDirectory() ? await files(join(dir, e.name)) : 1; return n; }

/** Uploaded files never change once saved, so the hourly backup adds only the new ones to one shared folder. */
async function mirror(from: string, to: string) { if (!existsSync(from)) return 0; await mkdir(to, { recursive: true, mode: 0o700 }); const have = new Set(await readdir(to)); let n = 0; for (const e of await readdir(from, { withFileTypes: true })) if (e.isFile() && !have.has(e.name)) { await cp(join(from, e.name), join(to, e.name)); n++; } return n; }

export async function backup(url: string, storage: string, into: string, light = false) {
  const t = new Date(), base = join(into, `${t.toLocaleDateString("en-CA")}_${t.toTimeString().slice(0, 8).replace(/:/g, "")}`); let folder = base; for (let i = 2; existsSync(folder); i++) folder = `${base}-${i}`; const dump = join(folder, "database.dump");
  await mkdir(into, { recursive: true }); await mkdir(folder, { mode: 0o700 });
  const rows = await counts(url);
  await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", dump], url);
  if (light) await mirror(storage, join(into, "uploads")); else if (existsSync(storage)) await cp(storage, join(folder, "files"), { recursive: true });
  const made = { createdAt: t.toISOString(), sha256: await sha256(dump), bytes: (await stat(dump)).size, uploadedFiles: existsSync(join(folder, "files")) ? await files(join(folder, "files")) : 0, rows };
  await writeFile(join(folder, "contents.json"), JSON.stringify(made, null, 2), { mode: 0o600 });
  return { folder, ...made };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error("DATABASE_URL is not set. Check your .env file."); process.exit(1); }
  try {
    const r = await backup(url, resolve(ROOT, process.env.STORAGE_DIR ?? "storage"), resolve(ROOT, process.env.BACKUP_DIR ?? "backups"));
    console.log(`\nBackup saved: ${r.folder}\n  ${Object.values(r.rows).reduce((a, b) => a + b, 0).toLocaleString("en-IN")} rows in ${Object.keys(r.rows).length} tables, ${r.uploadedFiles} uploaded files\n\nIt contains student records. Keep a copy somewhere safe, away from this computer.\nCheck it now and then:  npm run restore -- "${r.folder}" campus_connect_check\n`);
  } catch (e) { console.error(`\nThe backup failed. ${(e as Error).message}\n`); process.exit(1); }
}
