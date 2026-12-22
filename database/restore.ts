/**
 * npm run restore -- <backup folder> <new database name>
 * npm run restore -- <locked file from Google Drive>.ccbackup <new database name> <recovery code>
 *   Locked uploads (file-….ccbackup) lying beside it are opened too, into a "files" folder.
 * Puts a backup into a NEW database and checks every table against the backup. It never writes to a database that
 * already exists. To switch over, point DATABASE_URL at the new one once you have looked at it.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { counts, run, sha256 } from "./backup.js";
import { unlock } from "./lock.js";

/** Opens a locked copy into a plain backup folder beside it. */
export async function open(sealed: string, code: string) {
  const into = sealed.replace(/\.ccbackup$/, ""), dump = join(into, "database.dump"); await mkdir(into, { recursive: true, mode: 0o700 });
  const data = unlock(await readFile(sealed), code); await writeFile(dump, data, { mode: 0o600 }); let files = 0;
  for (const f of await readdir(dirname(sealed))) if (f.startsWith("file-") && f.endsWith(".ccbackup")) { await mkdir(join(into, "files"), { recursive: true }); await writeFile(join(into, "files", f.slice(5, -9)), unlock(await readFile(join(dirname(sealed), f)), code), { mode: 0o600 }); files++; }
  if (!existsSync(join(into, "contents.json"))) await writeFile(join(into, "contents.json"), JSON.stringify({ sha256: await sha256(dump), rows: {} }));
  return { folder: into, files };
}

export async function restore(folder: string, name: string, url: string) {
  if (!/^[a-z][a-z0-9_]{2,60}$/.test(name)) throw new Error("Use a database name of lower-case letters, numbers and _.");
  const dump = join(folder, "database.dump"), info = join(folder, "contents.json");
  if (!existsSync(dump) || !existsSync(info)) throw new Error(`${folder} isn't a Campus Connect backup.`);
  const made = JSON.parse(readFileSync(info, "utf8")) as { sha256: string; rows: Record<string, number> };
  if ((await sha256(dump)) !== made.sha256) throw new Error("This backup file has changed or is damaged. Use another one.");
  const c = new pg.Client({ connectionString: url }); await c.connect();
  // CREATE DATABASE refuses a name that is in use, so an existing database can't be written over.
  try { await c.query(`CREATE DATABASE "${name}"`); } catch (e) { throw (e as { code?: string }).code === "42P04" ? new Error(`A database called ${name} already exists. Choose a new name.`) : e; } finally { await c.end(); }
  const to = new URL(url); to.pathname = `/${name}`;
  await run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", dump], to.toString());
  const now = await counts(to.toString()), wrong = Object.entries(made.rows).filter(([t, n]) => now[t] !== n).map(([t, n]) => `${t}: ${n} in the backup, ${now[t] ?? 0} restored`);
  return { tables: Object.keys(now).length, rows: Object.values(now).reduce((a, b) => a + b, 0), wrong };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let [folder, name, code] = process.argv.slice(2); const url = process.env.DATABASE_URL;
  if (!folder || !name || !url) { console.error('Usage:  npm run restore -- "backups/2026-12-21_090000" campus_connect_restored'); process.exit(1); }
  try {
    if (folder.endsWith(".ccbackup")) { if (!code) throw new Error("Add the recovery code at the end. Admin finds it on the Backups page."); const o = await open(resolve(folder), code); folder = o.folder; console.log(`Opened the locked backup${o.files ? ` and ${o.files} uploaded files` : ""}.`); }
    const r = await restore(resolve(folder), name, url);
    if (r.wrong.length) { console.error(`\nRestored into ${name}, but these tables don't match:\n  ${r.wrong.join("\n  ")}\n`); process.exit(1); }
    console.log(`\nRestored into ${name}: ${r.rows.toLocaleString("en-IN")} rows in ${r.tables} tables, and every table matches the backup.\nUploaded files are in ${join(resolve(folder), "files")}.\nYour current database was not changed.\n`);
  } catch (e) { console.error(`\nNothing was restored. ${(e as Error).message}\n`); process.exit(1); }
}
