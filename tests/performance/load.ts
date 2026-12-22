/**
 * Speed with a full college's worth of invented records, in a new database that is removed at the end.
 * Run: npm run test:load. Options: STUDENTS=3500 SESSIONS=40
 */
import type { AddressInfo } from "node:net";
import pg from "pg";
import { create, newName, removeOwn, urlFor } from "../database.js";

const N = Number(process.env.STUDENTS ?? 3500), SESSIONS = Number(process.env.SESSIONS ?? 40), name = newName("load");
Object.assign(process.env, { DATABASE_URL: urlFor(name), NODE_ENV: "test", APP_SECRET: "test-secret-test-secret-test-secret-0123", APP_URL: "http://localhost:3100", STORAGE_DIR: "storage/test", RUN_JOBS: "false", GOOGLE_EXPECTED_ACCOUNT: "" });
const PW = "Correct-Horse-9";
await create(name);
try {
  const { seed } = await import("../../database/seed/seed.js"), { hashPassword } = await import("../../backend/src/utils/crypto.js"), { createApp } = await import("../../backend/src/app.js"), { db } = await import("../../backend/src/database/client.js");
  await seed(() => {});
  const c = new pg.Client({ connectionString: urlFor(name) }); c.on("error", () => {}); await c.connect(); const hash = await hashPassword(PW), run = (sql: string, v: unknown[] = []) => c.query(sql, v);
  // 12 subjects, 5 groups of 70 for every 350 students, six subjects each, and a coordinator for section 1.
  const groupsPer = Math.ceil((N * 6) / 12 / 70);
  await run(`INSERT INTO "User"(id,name,email,"passwordHash",status,"mustChangePassword","updatedAt") SELECT 'u'||i,'Student '||i,'s'||i||'@load.test',$1,'ACTIVE'::"AccountStatus",false,now() FROM generate_series(1,${N}) i UNION ALL SELECT 'ut'||i,'Teacher '||i,'t'||i||'@load.test',$1,'ACTIVE'::"AccountStatus",false,now() FROM generate_series(1,120) i UNION ALL SELECT 'ua','Admin','admin@load.test',$1,'ACTIVE'::"AccountStatus",false,now() UNION ALL SELECT 'uc','Coordinator','coord@load.test',$1,'ACTIVE'::"AccountStatus",false,now()`, [hash]);
  await run(`INSERT INTO "UserRole"("userId",role) SELECT id,(CASE WHEN id='ua' THEN 'ADMIN' WHEN id='uc' THEN 'COORDINATOR' WHEN id LIKE 'ut%' THEN 'TEACHER' ELSE 'STUDENT' END)::"Role" FROM "User" WHERE email LIKE '%@load.test'`);
  await run(`INSERT INTO "Student"(id,"userId",prn,"fullName","collegeEmail","homeSectionId","yearOfStudy",status,"updatedAt") SELECT 's'||i,'u'||i,'LOAD'||lpad(i::text,5,'0'),'Student '||i,'s'||i||'@load.test',(SELECT id FROM "HomeSection" WHERE number=(i%7)+1),(i%4)+1,'ACTIVE',now() FROM generate_series(1,${N}) i`);
  await run(`INSERT INTO "Teacher"(id,"userId",name,email) SELECT 't'||i,'ut'||i,'Teacher '||i,'t'||i||'@load.test' FROM generate_series(1,120) i`);
  await run(`INSERT INTO "Coordinator"(id,"userId",name,email) VALUES('c1','uc','Coordinator','coord@load.test')`); await run(`INSERT INTO "CoordinatorSection"("coordinatorId","sectionId") SELECT 'c1',id FROM "HomeSection" WHERE number=1`);
  await run(`INSERT INTO "Subject"(id,code,name,credits) SELECT 'l'||i,'LOAD'||i,'Load subject '||i,3 FROM generate_series(0,11) i`);
  await run(`INSERT INTO "SubjectGroup"(id,"subjectId","termId",number) SELECT 'g'||s||'_'||n,'l'||s,(SELECT id FROM "Term" WHERE "isCurrent"),n+1 FROM generate_series(0,11) s, generate_series(0,${groupsPer - 1}) n`);
  await run(`INSERT INTO "GroupTeacher"(id,"groupId","teacherId") SELECT 'gt'||row_number() OVER (),id,'t'||((row_number() OVER ()) % 120 + 1) FROM "SubjectGroup" WHERE id LIKE 'g%\\_%'`);
  await run(`INSERT INTO "Enrolment"(id,"studentId","groupId","subjectId","termId",kind) SELECT 'e'||i||'_'||k,'s'||i,'g'||((i+k*2)%12)||'_'||((i/12+k)%${groupsPer}),'l'||((i+k*2)%12),(SELECT id FROM "Term" WHERE "isCurrent"),'LECTURE' FROM generate_series(1,${N}) i, generate_series(0,5) k`);
  await run(`INSERT INTO "AttendanceSession"(id,"groupId","startedBy",date,"startTime","endTime",status,"autoCloseAt","closedAt",rules) SELECT 'as'||d||g.id,g.id,'load',current_date-d*2,'09:00','09:55','CLOSED',now(),now(),'{}' FROM "SubjectGroup" g, generate_series(1,${SESSIONS}) d WHERE g.id LIKE 'g%\\_%'`);
  await run(`INSERT INTO "AttendanceRecord"(id,"sessionId","studentId",status,method) SELECT 'r'||d||e.id,'as'||d||e."groupId",e."studentId",(CASE WHEN random()<0.82 THEN 'PRESENT' ELSE 'ABSENT' END)::"AttendanceStatus",'QR' FROM "Enrolment" e, generate_series(1,${SESSIONS}) d`);
  await run(`INSERT INTO "Assessment"(id,"subjectId","termId",name,type,"maxMarks",weight) SELECT 'a'||s||'_'||k,'l'||s,(SELECT id FROM "Term" WHERE "isCurrent"),'Test '||k,'QUIZ',50,33 FROM generate_series(0,11) s, generate_series(1,3) k`);
  await run(`INSERT INTO "Mark"(id,"assessmentId","studentId","groupId",score,state,"publishedAt","updatedAt") SELECT 'm'||k||e.id,'a'||substr(e."subjectId",2)||'_'||k,e."studentId",e."groupId",round((15+random()*35)::numeric,1),'PUBLISHED',now(),now() FROM "Enrolment" e, generate_series(1,3) k`);
  await run("ANALYZE"); const count = async (t: string) => Number((await run(`SELECT count(*) FROM "${t}"`)).rows[0].count).toLocaleString("en-IN");
  console.log(`${await count("Student")} students, ${await count("SubjectGroup")} groups, ${await count("Enrolment")} enrolments, ${await count("AttendanceRecord")} attendance records, ${await count("Mark")} marks\n`);
  const server = createApp().listen(0), base = `http://localhost:${(server.address() as AddressInfo).port}/api`, h = { "x-campus-connect": "1", "content-type": "application/json" };
  const signIn = async (login: string) => { const r = await fetch(`${base}/auth/login`, { method: "POST", headers: h, body: JSON.stringify({ login, password: PW }) }); if (!r.ok) throw new Error(`${login}: ${r.status}`); return r.headers.getSetCookie().map((x) => x.split(";")[0]).join("; "); };
  const hit = async (cookie: string, path: string) => { const t = performance.now(), r = await fetch(base + path, { headers: { ...h, cookie } }); await r.arrayBuffer(); if (!r.ok) throw new Error(`${path}: ${r.status}`); return performance.now() - t; };
  const admin = await signIn("admin@load.test"), coord = await signIn("coord@load.test"), teacher = await signIn("t5@load.test"), one = await signIn("LOAD00017"), slow: string[] = [];
  const LIST: [string, string, string][] = [["Admin", admin, "/dashboard/admin"], ["Admin", admin, "/students?q=1234"], ["Admin", admin, "/students?page=50&sort=section"], ["Admin", admin, "/students/s17"], ["Admin", admin, "/groups?status=ACTIVE"], ["Admin", admin, "/subjects"], ["Admin", admin, "/sections"], ["Admin", admin, "/teachers"], ...((await (await fetch(`${base}/reports`, { headers: { ...h, cookie: admin } })).json()) as { items: { key: string }[] }).items.map((r): [string, string, string] => ["Admin", admin, `/reports/${r.key}`]), ["Admin", admin, "/attendance/sessions"], ["Coordinator", coord, "/dashboard/coordinator"], ["Coordinator", coord, "/students"], ["Coordinator", coord, "/reports/attendance-student"], ["Teacher", teacher, "/dashboard/teacher"], ["Teacher", teacher, "/attendance/sessions"], ["Student", one, "/dashboard/student"], ["Student", one, "/students/me"], ["Student", one, "/attendance/mine"], ["Student", one, "/timetable/mine"], ["Student", one, "/auth/me"]];
  for (const [who, cookie, path] of LIST) { let ms: number; try { await hit(cookie, path); ms = [await hit(cookie, path), await hit(cookie, path), await hit(cookie, path)].sort((a, b) => a - b)[1]!; } catch (e) { console.log(`${who.padEnd(12)}${path.padEnd(52)} ${(e as Error).message}`); continue; } console.log(`${who.padEnd(12)}${path.padEnd(52)}${ms.toFixed(0).padStart(6)} ms`); if (ms > (path.startsWith("/reports") ? 4000 : 1000)) slow.push(path); }
  // The start of a class hour: 300 students sign in and open their dashboard at the same moment.
  const t0 = performance.now(), cookies = await Promise.all(Array.from({ length: 300 }, (_, i) => signIn(`LOAD${String(i + 100).padStart(5, "0")}`))), t1 = performance.now(), each = (await Promise.all(cookies.map((k) => hit(k, "/dashboard/student")))).sort((a, b) => a - b);
  console.log(`\n300 students signing in at once: ${((t1 - t0) / 1000).toFixed(1)} s in all\n300 dashboards at once: half within ${(each[150]! / 1000).toFixed(1)} s, all within ${(each.at(-1)! / 1000).toFixed(1)} s`);
  console.log(slow.length ? `\nSlower than allowed (1 s a screen, 4 s a report): ${slow.join(", ")}` : "\nNo screen slower than 1 s, no report slower than 4 s");
  server.close(); await c.end(); await db.$disconnect(); process.exitCode = slow.length ? 1 : 0;
} catch (e) { console.error(e); process.exitCode = 1; } finally { await removeOwn(name); }
process.exit();
