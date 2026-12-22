/**
 * Testing never touches an existing database. Each run creates a new one with a unique name, works only
 * there, and at the end removes that one and nothing else. TEST_SERVER_URL says which server to use.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { migrate } from "../database/migrate.js";

export const SERVER = process.env.TEST_SERVER_URL ?? "postgresql://campus:campus_local_dev@localhost:5432/postgres";
const NAME = /^campus_run_[a-z]+_[a-f0-9]{12}$/;
export const newName = (kind: string) => `campus_run_${kind}_${randomBytes(6).toString("hex")}`;
export const urlFor = (name: string) => { const u = new URL(SERVER); u.pathname = `/${name}`; return u.toString(); };
export function assertDisposable(url: string | undefined) {
  if (!url || !NAME.test(new URL(url).pathname.slice(1))) throw new Error("Refusing to run: this isn't a database created by a test run.");
}
async function server<T>(fn: (c: pg.Client) => Promise<T>) { const c = new pg.Client({ connectionString: SERVER }); await c.connect(); try { return await fn(c); } finally { await c.end(); } }
/** CREATE DATABASE fails if the name exists, so an existing database can't be picked up by accident. */
export async function create(name: string) {
  if (!NAME.test(name)) throw new Error("Not a test-run name.");
  await server((c) => c.query(`CREATE DATABASE "${name}"`));
  await migrate(urlFor(name), false);
  return urlFor(name);
}
export async function removeOwn(name: string) {
  if (!NAME.test(name)) throw new Error("Not a test-run name.");
  await server((c) => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
}
