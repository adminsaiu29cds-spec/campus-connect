import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { db } from "./database/client.js";
import { startJobs } from "./jobs.js";
import { log } from "./middleware/security.js";

const server = createApp().listen(env.PORT, () => log.info(`Campus Connect API on port ${env.PORT}`));
const stopJobs = env.RUN_JOBS === "true" ? startJobs() : () => {};
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => {
  stopJobs();
  server.close(async () => { await db.$disconnect(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
});
process.on("unhandledRejection", (e) => log.error({ err: e }, "unhandled rejection"));
