import cookieParser from "cookie-parser";
import express, { Router } from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { db } from "./database/client.js";
import { authenticate } from "./middleware/auth.js";
import { csrf, limit, onError } from "./middleware/security.js";
import { accounts } from "./modules/accounts/routes.js";
import { announcements } from "./modules/announcements/routes.js";
import { assignments } from "./modules/assignments/routes.js";
import { devices } from "./modules/attendance/devices.js";
import { flags } from "./modules/attendance/flags.js";
import { attendance } from "./modules/attendance/routes.js";
import { auth } from "./modules/authentication/routes.js";
import { chatbot } from "./modules/chatbot/routes.js";
import { classChanges } from "./modules/class-changes/routes.js";
import { coordinators } from "./modules/coordinators/routes.js";
import { dashboard } from "./modules/dashboard/routes.js";
import { enrolments } from "./modules/enrolments/routes.js";
import { exams } from "./modules/exams/routes.js";
import { imports } from "./modules/imports/routes.js";
import { integrations } from "./modules/integrations/routes.js";
import { marks } from "./modules/marks/routes.js";
import { mentorship } from "./modules/mentorship/routes.js";
import { messages } from "./modules/messages/routes.js";
import { forms } from "./modules/forms/routes.js";
import { feedback } from "./modules/feedback/routes.js";
import { notifications } from "./modules/notifications/routes.js";
import { reports } from "./modules/reports/routes.js";
import { sections } from "./modules/sections/routes.js";
import { services } from "./modules/services/routes.js";
import { students } from "./modules/students/routes.js";
import { groups } from "./modules/subject-groups/routes.js";
import { subjects } from "./modules/subjects/routes.js";
import { safety } from "./modules/safety/routes.js";
import { sheets } from "./modules/sheets/routes.js";
import { system } from "./modules/system/routes.js";
import { teachers } from "./modules/teachers/routes.js";
import { timetable } from "./modules/timetable/routes.js";
import { missing } from "./utils/http.js";

export function createApp() {
  const app = express(), api = Router();
  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } }), express.json({ limit: "2mb" }), cookieParser());

  api.get("/health", async (_req, res) => {
    try { await db.$queryRaw`SELECT 1`; res.json({ ok: true }); } catch { res.status(503).json({ ok: false, database: "unreachable" }); }
  });
  api.use(csrf);
  api.use("/auth", auth);
  // Everything below needs a signed-in person.
  api.use(authenticate, limit("api", 600, 60));
  const routes = { accounts, announcements, messages, forms, feedback, assignments, attendance, chatbot, "class-changes": classChanges, coordinators, dashboard, devices, enrolments, exams, flags, groups, imports, integrations, marks, mentorship, notifications, reports, sections, services, students, subjects, system, teachers, timetable, sheets, safety };
  for (const [path, router] of Object.entries(routes)) api.use(`/${path}`, router);
  api.use(() => { throw missing("That page"); });
  app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, api);
  app.use(onError);
  return app;
}
