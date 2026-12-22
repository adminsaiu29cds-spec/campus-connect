import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { browser, world, type World } from "../world.js";

/** Reads every route straight from the source, so a new one is covered the day it is added. */
const root = join(import.meta.dirname, "../../backend/src"), files = readdirSync(join(root, "modules"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(root, "modules", f), "utf8"));
const names = [...files.join("\n").matchAll(/export const (\w+) = Router\(\)/g)].map((m) => m[1]!);
type Method = "get" | "post" | "put" | "patch" | "delete";
const routes = names.flatMap((n) => [...files.join("\n").matchAll(new RegExp(`^${n}\\.(get|post|put|patch|delete)\\("([^"]+)"`, "gm"))].map((m) => ({ method: m[1] as Method, path: `/${n === "classChanges" ? "class-changes" : n}${m[2] === "/" ? "" : m[2]}`.replace(/:\w+/g, "none") })));
const PUBLIC = ["/auth/login", "/auth/forgot", "/auth/reset"];
/** What a student may call. Everything else has to refuse them. */
const STUDENT = [/^\/auth\//, /^\/notifications/, /^\/dashboard\/student(\/subjects)?$/, /^\/forms/, /^\/feedback\/(mine|rounds\/:id\/answer)$/, /^\/messages\/mine$/, /^\/timetable\/mine$/, /^\/students\/(me|none)/, /^\/devices\/(challenge|mine)|^\/devices$/, /^\/attendance\/(me|scan|confirm|mine|corrections)/, /^\/announcements(\/none\/acknowledge)?$/, /^\/mentorship\/(?!admin)/, /^\/services\/(leave|tickets|documents|files|feedback)/, /^\/chatbot/, /^\/exams$/, /^\/marks\/(me|grade-scale|mine)$/, /^\/assignments/, /^\/enrolments\/(requests|open)/, /^\/subjects$/, /^\/groups/, /^\/system\/terms$/, /^\/sections$/];
let w: World;
beforeAll(async () => { w = await world(); });

describe("every route in the backend", () => {
  it("is found by this test", () => { expect(routes.length).toBeGreaterThan(130); });
  it("refuses anyone who isn't signed in", async () => {
    const b = await browser(), open: string[] = [];
    for (const r of routes) if (!PUBLIC.includes(r.path)) { const s = (await b[r.method](r.path, r.method === "get" ? undefined : {})).status; if (s !== 401) open.push(`${r.method} ${r.path} ${s}`); }
    expect(open).toEqual([]);
  });
  it("refuses a change without the app's own header, which a foreign website can't send", async () => {
    const b = await browser("PRN1A"), open: string[] = [];
    for (const r of routes) if (r.method !== "get") { const s = (await b.agent[r.method as Method](`/api${r.path}`).send({})).status; if (s !== 403) open.push(`${r.method} ${r.path} ${s}`); }
    expect(open).toEqual([]);
  });
  it("refuses students everything meant for staff, and never crashes on empty or odd input", async () => {
    const b = await browser("PRN1A"), open: string[] = [], crashed: string[] = [];
    for (const r of routes) { if (r.path === "/auth/logout" || r.path.startsWith("/auth/sessions/")) continue; const res = await b[r.method](r.path, r.method === "get" ? undefined : { junk: "'; DROP TABLE students; --" }), line = `${r.method} ${r.path} ${res.status}`; if (res.status >= 500) crashed.push(line); if (res.status < 300 && !STUDENT.some((x) => x.test(r.path))) open.push(line); }
    expect(crashed).toEqual([]); expect(open).toEqual([]);
  });
  it("never crashes for Admin on empty or odd input", async () => {
    const crashed: string[] = [];
    for (const r of routes) { if (r.path.startsWith("/auth/") || /sync|integrations|timetable\/(check|source)/.test(r.path)) continue; const res = await w.admin[r.method](r.path, r.method === "get" ? undefined : { junk: "x".repeat(50), id: { $ne: null } }); if (res.status >= 500) crashed.push(`${r.method} ${r.path} ${res.status}`); }
    expect(crashed).toEqual([]);
  });
});
