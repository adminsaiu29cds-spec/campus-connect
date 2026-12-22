import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { backup, counts } from "../../database/backup.js";
import { lock, newCode } from "../../database/lock.js";
import { open, restore } from "../../database/restore.js";
import { newName, removeOwn, urlFor } from "../database.js";
import { db, world } from "../world.js";

const made = [newName("restore"), newName("restore"), newName("restore")], url = process.env.DATABASE_URL!; let b: Awaited<ReturnType<typeof backup>>, before: Record<string, number>;
beforeAll(async () => { const w = await world(), g = await w.group((await w.subject("BAK", "Backup subject")).id); await w.put(g.id, ["1a", "2a"]); const dir = await mkdtemp(join(tmpdir(), "cc-backup-")), files = join(dir, "storage"); await (await import("node:fs/promises")).mkdir(files); await writeFile(join(files, "note.pdf"), "%PDF-1.4 test"); before = await counts(url); b = await backup(url, files, join(dir, "backups")); });
afterAll(async () => { for (const n of made) await removeOwn(n); });

describe("45. backup and recovery", () => {
  it("restores every table and uploaded file, and leaves the live database alone", async () => {
    const r = await restore(b.folder, made[0]!, url); expect(r.wrong).toEqual([]); expect(r.rows).toBe(Object.values(before).reduce((x, y) => x + y, 0)); expect(await counts(url)).toEqual(before); expect(await readFile(join(b.folder, "files/note.pdf"), "utf8")).toBe("%PDF-1.4 test");
    const c = new pg.Client({ connectionString: urlFor(made[0]!) }); await c.connect(); try {
      expect((await c.query(`SELECT count(*)::int AS n FROM "Enrolment" e JOIN "Student" s ON s.id = e."studentId" JOIN "HomeSection" h ON h.id = s."homeSectionId" WHERE h.number IN (1, 2)`)).rows[0].n).toBe(2);
      const s = (await c.query(`SELECT id, "homeSectionId", prn FROM "Student" LIMIT 1`)).rows[0]; await expect(c.query(`INSERT INTO "Student"(id, prn, "fullName", "updatedAt") VALUES ('x', $1, 'Copy', now())`, [s.prn])).rejects.toThrow(/unique/); // the rules came back too, not only the rows
    } finally { await c.end(); }
  });
  it("restores from the locked copy in Google Drive, with its files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cc-locked-")), code = newCode(), sealed = join(dir, "2026-12-21_090000.ccbackup"); await writeFile(sealed, lock(await readFile(join(b.folder, "database.dump")), code)); await writeFile(join(dir, "file-abc.pdf.ccbackup"), lock(Buffer.from("%PDF-1.4"), code));
    await expect(open(sealed, newCode())).rejects.toThrow(/recovery code is wrong/); const o = await open(sealed, code); expect(o.files).toBe(1); expect(await readFile(join(o.folder, "files/abc.pdf"), "utf8")).toBe("%PDF-1.4");
    const r = await restore(o.folder, made[2]!, url); expect(r.rows).toBe(Object.values(before).reduce((x, y) => x + y, 0)); expect(await counts(urlFor(made[2]!))).toEqual(before);
  });
  it("refuses to write over a database that exists, including the live one", async () => { const live = new URL(url).pathname.slice(1); await expect(restore(b.folder, live, url)).rejects.toThrow(/already exists/); await expect(restore(b.folder, made[0]!, url)).rejects.toThrow(/already exists/); expect(await db.student.count()).toBe(before.Student); });
  it("refuses a damaged backup before creating anything", async () => { const dump = join(b.folder, "database.dump"), good = await readFile(dump); await writeFile(dump, Buffer.concat([good.subarray(0, 500), Buffer.from("x"), good.subarray(501)])); await expect(restore(b.folder, made[1]!, url)).rejects.toThrow(/damaged/); await writeFile(dump, good); });
});
