import { policies } from "../../config/settings.js";
import { db } from "../../database/client.js";
import { dayStr } from "../../utils/time.js";
import { percentage, noCounts } from "../attendance/service.js";
import { accessToken, google, googleCan } from "../integrations/service.js";
import { groupTests } from "../marks/tests.js";

type Tab = { name: string; rows: (string | number | null)[][] };
const LETTER = { PRESENT: "P", LATE: "L", ABSENT: "A", EXCUSED: "E", NOT_MARKED: "" } as const;
const who = { select: { id: true, prn: true, fullName: true } } as const;
/** Google allows 100 characters and refuses a few of them in a tab's name. */
const tabName = (g: { number: number; kind: string; subject: { code: string } }) => `${g.subject.code} ${g.kind === "LAB" ? "Lab " : g.kind === "TUTORIAL" ? "Tutorial " : ""}Group ${g.number}`.replace(/[[\]*?:/\\]/g, " ").slice(0, 95);

/** Students down the side, class dates across the top, the percentage at the end. */
export async function attendanceTab(groupId: string): Promise<Tab> {
  const g = await db.subjectGroup.findUniqueOrThrow({ where: { id: groupId }, include: { subject: true } }), pct = await percentage();
  const sessions = await db.attendanceSession.findMany({ where: { groupId, status: "CLOSED" }, include: { records: { include: { student: who } } }, orderBy: [{ date: "asc" }, { startTime: "asc" }] }), people = new Map(sessions.flatMap((s) => s.records.map((r) => [r.student.id, r.student])));
  const rows = [...people.values()].sort((a, b) => a.prn.localeCompare(b.prn)).map((p) => { const c = noCounts(), marks = sessions.map((s) => { const r = s.records.find((x) => x.studentId === p.id); if (r) c[r.status]++; return r ? LETTER[r.status] : ""; }), x = pct(c); return [p.prn, p.fullName, ...marks, x.attended, x.eligible, x.percent]; });
  return { name: tabName(g), rows: [["PRN", "Name", ...sessions.map((s) => `${dayStr(s.date)} ${s.startTime}`), "Attended", "Classes", "Percentage"], ...rows] };
}
/** Only what students can already see. */
export async function marksTab(groupId: string): Promise<Tab> {
  const g = await db.subjectGroup.findUniqueOrThrow({ where: { id: groupId }, include: { subject: true } }), marks = await db.mark.findMany({ where: { groupId, state: "PUBLISHED" }, include: { student: who } }), tests = (await groupTests(g)).filter((t) => marks.some((m) => m.assessmentId === t.id)), people = new Map(marks.map((m) => [m.studentId, m.student]));
  const rows = [...people.values()].sort((a, b) => a.prn.localeCompare(b.prn)).map((p) => [p.prn, p.fullName, ...tests.map((t) => { const m = marks.find((x) => x.studentId === p.id && x.assessmentId === t.id); return !m ? "" : m.score ?? (m.status === "ABSENT" ? "AB" : "WH"); })]);
  return { name: tabName(g), rows: [["PRN", "Name", ...tests.map((t) => `${t.name} (${t.maxMarks})`)], ...rows] };
}

/** Groups with something new since the last copy. A correction counts, since it leaves a trace of its own. */
async function changed(kind: "ATTENDANCE" | "MARKS", termId: string, since: Date | null) {
  const at = { gte: since ?? new Date(0) };
  if (kind === "MARKS") return (await db.mark.groupBy({ by: ["groupId"], where: { state: "PUBLISHED", updatedAt: at, group: { termId } } })).map((r) => r.groupId);
  return [...new Set((await db.attendanceSession.findMany({ where: { group: { termId }, status: "CLOSED", OR: [{ closedAt: at }, { records: { some: { audits: { some: { at } } } } }] }, select: { groupId: true } })).map((r) => r.groupId))];
}
export async function copyToDrive() {
  void policies; if (!(await googleCan("copies"))) return;
  const term = await db.term.findFirst({ where: { isCurrent: true }, include: { academicYear: true } }); if (!term) return;
  for (const kind of ["ATTENDANCE", "MARKS"] as const) {
    const where = { kind_termId: { kind, termId: term.id } }, began = new Date(); let copy = await db.cloudCopy.findUnique({ where });
    try {
      let groups = await changed(kind, term.id, copy?.lastCopiedAt ?? null); if (!groups.length) continue;
      const token = await accessToken("GOOGLE"), make = async () => google.createSheet(token, `Campus Connect ${kind === "MARKS" ? "marks" : "attendance"}, ${term.name} ${term.academicYear.label}`);
      copy ??= await db.cloudCopy.create({ data: { kind, termId: term.id, spreadsheetId: await make() } });
      const write = async () => { for (let i = 0; i < groups.length; i += 8) await google.writeTabs(token, copy!.spreadsheetId, await Promise.all(groups.slice(i, i + 8).map(kind === "MARKS" ? marksTab : attendanceTab))); };
      try { await write(); } catch (e) {
        if ((e as { problem?: string }).problem !== "NOT_FOUND") throw e; // deleted in Drive: start a new one with everything in it
        copy = await db.cloudCopy.update({ where, data: { spreadsheetId: await make() } }); groups = await changed(kind, term.id, null); await write();
      }
      await db.cloudCopy.update({ where, data: { lastCopiedAt: began, lastError: null } });
    } catch (e) { if (copy) await db.cloudCopy.update({ where, data: { lastError: String((e as Error).message).slice(0, 300) } }); else throw e; }
  }
}
export const driveCopies = async () => (await db.cloudCopy.findMany({ orderBy: { kind: "asc" } })).map((c) => ({ kind: c.kind, termId: c.termId, link: `https://docs.google.com/spreadsheets/d/${c.spreadsheetId}/edit`, lastCopiedAt: c.lastCopiedAt, error: c.lastError }));
