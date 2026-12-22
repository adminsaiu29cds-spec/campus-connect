/** Rebuilds docs/api-documentation.md from the source: npx tsx docs/generate-api.ts */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PERMISSIONS } from "../backend/src/config/permissions.js";

const root = join(import.meta.dirname, "../backend/src/modules"), out: string[] = [], ABOUT: Record<string, string> = {
  auth: "Sign-in, passwords and sessions", accounts: "Logins for students and staff", students: "Student records and profiles", sections: "Home Sections 1 to 7", teachers: "Teachers", coordinators: "Coordinators and their sections", subjects: "Subjects", groups: "Subject groups, their teachers, rosters and class times", enrolments: "Who is in which group, moves and requests", timetable: "Timetable site sync, links and personal timetables", classChanges: "Substitutions, room changes, moves and swaps", attendance: "Sessions, QR codes, check-in and corrections", devices: "Phones registered for attendance", flags: "Suspicious activity for review", marks: "Assessments, mark entry, approval, publishing and the grade scale", imports: "Student and marks files: upload, map, preview, save", exams: "Exam schedule", assignments: "Assignments, submissions and reviews", announcements: "Targeted announcements", notifications: "In-app notifications", services: "Leave, support tickets, documents, files and feedback", mentorship: "Senior and junior mentorship", chatbot: "The rule-based college assistant", reports: "Reports, with ?format=csv, xlsx or pdf", dashboard: "One call for each role's dashboard", integrations: "Google, Microsoft and the timetable source", system: "Policies, permissions, terms and the audit log", safety: "Backups, Drive copies, the recovery code, uploaded files and the recycle bin", sheets: "Google Sheets kept connected: checked every 15 minutes, changes reviewed and sent",
};
// Read file by file: names such as "manage" mean something different in each module.
const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(root, f), "utf8"));
type Row = { method: string; path: string; args: string; consts: Record<string, string>; whole?: string };
const all = new Map<string, Row[]>();
for (const src of files) {
  const consts = Object.fromEntries([...src.matchAll(/(?:const|,) (\w+) = allow\("([^"]+)"/g)].map((m) => [m[1]!, m[2]!]));
  for (const [, n] of src.matchAll(/^export const (\w+) = Router\(\)/gm)) all.set(n!, [...src.matchAll(new RegExp(`^${n}\\.(get|post|put|patch|delete)\\("([^"]+)"([^\\n]*)`, "gm"))].map((m) => ({ method: m[1]!, path: m[2]!, args: m[3]!, consts, whole: new RegExp(`^${n}\\.use\\((?:allow\\("([^"]+)"|(\\w+))`, "m").exec(src)?.slice(1).map((x) => (x && consts[x]) || x).find((x) => x && x in PERMISSIONS) })));
}
let total = 0;
for (const n of Object.keys(ABOUT)) {
  const rows = all.get(n) ?? []; if (!rows.length) continue;
  out.push(`\n## ${ABOUT[n]}\n\n| Call | Who may use it |\n|---|---|`);
  for (const r of rows) {
    total++;
    const direct = [.../allow\(([^)]*)\)/.exec(r.args)?.[1]?.matchAll(/"([^"]+)"/g) ?? []].map((m) => PERMISSIONS[m[1] as keyof typeof PERMISSIONS]).join(", or "), p = r.consts[/^,\s*(\w+)\b/.exec(r.args)?.[1] ?? ""] ?? r.whole, open = n === "auth" && ["/login", "/forgot", "/reset"].includes(r.path);
    out.push(`| \`${r.method.toUpperCase()} /api/${n === "classChanges" ? "class-changes" : n}${r.path === "/" ? "" : r.path}\` | ${open ? "Anyone" : direct ? direct : p ? PERMISSIONS[p as keyof typeof PERMISSIONS] : /studentOnly/.test(r.args) ? "Students, for themselves" : "Signed in, limited to their own scope"} |`);
  }
}
const missed = [...all].filter(([n, r]) => r.length && !(n in ABOUT)).map(([n]) => n); if (missed.length) throw new Error(`Describe these in docs/generate-api.ts: ${missed}`);
writeFileSync(join(import.meta.dirname, "api-documentation.md"), `# API reference

${total} calls, all under \`/api\`, all JSON unless a file is sent or downloaded. This page is generated from the source: \`npx tsx docs/generate-api.ts\`.

## Rules for every call

- **Sign in first.** \`POST /api/auth/login\` with \`{ "login": "PRN or email", "password": "…" }\` sets an HTTP-only cookie. Everything else needs it, or answers 401.
- **Changes need a header.** Every POST, PUT, PATCH and DELETE must send \`x-campus-connect: 1\` and come from the app's own address. This stops other websites from acting as a signed-in person.
- **Scope is checked on the server.** A permission says what kind of thing a role may do. On top of that, a coordinator reaches only their sections, a teacher only their groups, and a student only themselves. A record outside someone's scope answers 404, so its existence isn't given away.
- **Errors look the same everywhere:** \`{ "error": { "message": "A sentence for people", "code": "A_CODE", "details": … } }\`. 400 means something in the request is wrong, 403 not allowed, 404 not found or out of scope, 409 a clash that may need a decision, 428 a new device must solve a puzzle first, 429 slow down.
- **Limits are per account,** never per network address: 600 calls a minute for each person, and less for exports, sign-ins and device changes.
- **Lists** take \`q\`, \`page\`, \`size\`, \`sort\` and \`dir\` where they are long, and answer \`{ items, total, page, size }\`.
${out.join("\n")}
`);
console.log(`${total} calls written`);
