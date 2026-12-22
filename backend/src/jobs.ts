import { env } from "./config/env.js";
import { db } from "./database/client.js";
import { log } from "./middleware/security.js";
import { closeSession } from "./modules/attendance/service.js";
import { preparePeople } from "./modules/accounts/service.js";
import { catchUp, publish } from "./modules/announcements/routes.js";
import { deliverPush } from "./modules/notifications/push.js";
import { sendReminders } from "./modules/notifications/reminders.js";
import { deliverQueued, mailReady } from "./modules/notifications/service.js";
import { runBackup } from "./modules/safety/backups.js";
import { copyToDrive } from "./modules/safety/copies.js";
import { emptyBin } from "./modules/safety/files.js";
import { checkAllSheets } from "./modules/sheets/service.js";
import { syncTimetable } from "./modules/timetable/sync.js";
import { day, localDate } from "./utils/time.js";

/** `since` is when the job last ran. A long gap means the app itself was off. */
const JOBS: Record<string, { everySeconds: number; run: (since: Date) => Promise<unknown> }> = {
  "close-attendance": { everySeconds: 30, run: async (since) => { for (const s of await db.attendanceSession.findMany({ where: { status: "OPEN", autoCloseAt: { lt: new Date() } }, select: { id: true, autoCloseAt: true } })) await closeSession(s.id, { name: "System" }, true, since.getTime() > 0 && s.autoCloseAt.getTime() - since.getTime() > 90_000); } },
  "prepare-people": { everySeconds: 120, run: async () => catchUp(await preparePeople()) },
  "publish-announcements": { everySeconds: 60, run: async () => { for (const a of await db.announcement.findMany({ where: { publishedAt: null, publishAt: { lte: new Date() } }, select: { id: true } })) await publish(a.id); } },
  "send-email": { everySeconds: 60, run: async () => ((await mailReady()) ? deliverQueued() : undefined) },
  "send-push": { everySeconds: 15, run: () => deliverPush() },
  "reminders": { everySeconds: 900, run: () => sendReminders() },
  // The timetable site itself updates about every 15 minutes, so checking more often gains nothing.
  "check-timetable": { everySeconds: 900, run: async () => ((await db.timetableSource.count({ where: { enabled: true } })) ? syncTimetable(null) : undefined) },
  "drive-copies": { everySeconds: 300, run: () => copyToDrive() },
  "empty-bin": { everySeconds: 86_400, run: () => emptyBin() },
  ...(env.AUTO_BACKUP === "true" && env.NODE_ENV !== "test" ? { "hourly-backup": { everySeconds: 3600, run: () => runBackup() } } : {}),
  "check-sheets": { everySeconds: 900, run: () => checkAllSheets() },
  "expire-requests": { everySeconds: 3600, run: async () => { await db.classChangeRequest.updateMany({ where: { status: "PENDING", date: { lt: day(localDate()) } }, data: { status: "EXPIRED", decisionNote: "The class date passed before a decision." } }); await db.session.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 30 * 864e5) } } }); await db.attendanceQrToken.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 7 * 864e5) } } }); } },
};

/** Runs each job on time, on one server only: the row in JobRun is claimed before the work starts. */
export async function tick() {
  for (const [name, j] of Object.entries(JOBS)) {
    const now = new Date(), due = new Date(now.getTime() - j.everySeconds * 1000 + 500);
    await db.jobRun.createMany({ data: [{ name, lastRunAt: new Date(0) }], skipDuplicates: true });
    const since = (await db.jobRun.findUnique({ where: { name }, select: { lastRunAt: true } }))?.lastRunAt ?? now;
    const claim = await db.jobRun.updateMany({ where: { name, lastRunAt: { lt: due } }, data: { lastRunAt: now } });
    if (!claim.count) continue;
    try { await j.run(since); await db.jobRun.update({ where: { name }, data: { lastOkAt: new Date(), lastError: null } }); } catch (e) {
      log.warn({ job: name, err: e }, "background job failed");
      await db.jobRun.update({ where: { name }, data: { lastError: String((e as Error).message).slice(0, 300) } }).catch(() => {});
    }
  }
}
export function startJobs() {
  let busy = false;
  const t = setInterval(async () => { if (busy) return; busy = true; try { await tick(); } catch (e) { log.error({ err: e }, "jobs"); } finally { busy = false; } }, 15_000);
  return () => clearInterval(t);
}
