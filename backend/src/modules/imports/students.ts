import type { Request } from "express";
import { z } from "zod";
import { db, type Prisma } from "../../database/client.js";
import { audit } from "../../utils/audit.js";
import { preparePeople } from "../accounts/service.js";
import { fillGroups } from "../enrolments/fill.js";
import { bad, conflict, missing } from "../../utils/http.js";
import { guess, parseDate, sectionNumber, smallNumber, STUDENT_FIELDS, type StudentField } from "./mapping.js";

export type Mapping = Partial<Record<StudentField, string | null>>;
export interface Context { sectionMap?: Record<string, string>; defaultSectionId?: string | null; firstRow?: number; sourceTitle?: string; tab?: string; noSection?: boolean; fillGroups?: boolean; leftOut?: { tab: string; prns: string[] } }
type RowStatus = "NEW" | "UPDATE" | "UNCHANGED" | "ERROR";
interface Checked { row: number; prn: string; name: string; section: string; status: RowStatus; errors: string[]; warnings: string[]; changes: string[]; data?: Prisma.StudentUncheckedCreateInput; sectionId?: string; lab?: number | null; sectionNo?: number | null; department?: string; programme?: string }

const email = z.string().email();
const phoneOk = (p: string) => /^\+?\d{10,14}$/.test(p.replace(/[\s()-]/g, ""));

/** Checks every row against the database. Nothing is saved, and every problem is named. */
export async function checkStudents(columns: string[], rows: string[][], mapping: Mapping, ctx: Context) {
  for (const [f, d] of Object.entries(STUDENT_FIELDS)) if (d.required && !mapping[f as StudentField] && !(f === "section" && (ctx.defaultSectionId || ctx.noSection))) throw bad(`Choose the column for "${d.label}".`, "MAPPING_INCOMPLETE");
  const at = Object.fromEntries(Object.entries(mapping).filter(([, c]) => c).map(([f, c]) => [f, columns.indexOf(c!)])) as Partial<Record<StudentField, number>>;
  if (Object.values(at).some((i) => i === -1)) throw bad("One of the chosen columns isn't in the file any more.", "MAPPING_INCOMPLETE");
  const get = (r: string[], f: StudentField) => (at[f] === undefined ? "" : (r[at[f]!] ?? "").trim());
  const [existing, sections] = await Promise.all([db.student.findMany({ include: { department: true, programme: true } }), db.homeSection.findMany()]);
  const byPrn = new Map(existing.map((s) => [s.prn.toUpperCase(), s])), byEmail = new Map(existing.filter((s) => s.collegeEmail).map((s) => [s.collegeEmail!, s]));
  const seenPrn = new Map<string, number>(), seenEmail = new Map<string, number>(), unknownSections = new Map<string, number>();
  const first = ctx.firstRow ?? 2, gone = new Set(ctx.leftOut?.prns ?? []);
  const out: Checked[] = rows.map((r, i) => {
    const row = first + i, errors: string[] = [], warnings: string[] = [], changes: string[] = [];
    const prn = get(r, "prn").replace(/\s+/g, "").toUpperCase(), name = get(r, "fullName").replace(/\s+/g, " "), rawSection = get(r, "section");
    if (!prn) errors.push("PRN is missing.");
    else if (!/^[A-Z0-9/_-]{3,30}$/.test(prn)) errors.push(`"${prn}" isn't a valid PRN.`);
    else if (seenPrn.has(prn)) errors.push(`The same PRN is also on row ${seenPrn.get(prn)}.`);
    else seenPrn.set(prn, row);
    if (prn && gone.has(prn)) errors.push(`Listed in the "${ctx.leftOut!.tab}" tab, so left out.`);
    if (!name) errors.push("Name is missing.");
    let section = undefined as (typeof sections)[number] | undefined;
    if (rawSection) {
      const chosen = ctx.sectionMap?.[rawSection], n = sectionNumber(rawSection);
      section = chosen ? sections.find((s) => s.id === chosen) : sections.find((s) => (n !== null ? s.number === n : s.name.toLowerCase() === rawSection.toLowerCase()));
      if (!section) { unknownSections.set(rawSection, (unknownSections.get(rawSection) ?? 0) + 1); errors.push(`"${rawSection}" isn't one of your sections. Match it below.`); }
      else if (!section.active) errors.push(`Section ${section.number} is inactive.`);
    } else if (ctx.defaultSectionId) section = sections.find((s) => s.id === ctx.defaultSectionId);
    if (!section && !rawSection && !ctx.noSection) errors.push("Home section is missing.");
    const rawLab = get(r, "labSection"), lab = !rawLab || /^same/i.test(rawLab) ? null : sectionNumber(rawLab);
    if (rawLab && lab === null && !/^same/i.test(rawLab)) warnings.push(`"${rawLab}" isn't a lab section number, so the lab groups follow the home section.`);
    const mail = get(r, "collegeEmail").replace(/\s+/g, "").toLowerCase(), before = byPrn.get(prn);
    if (mail) {
      if (!email.safeParse(mail).success) errors.push(`"${mail}" isn't a valid email address.`);
      else if (seenEmail.has(mail)) errors.push(`The same email is also on row ${seenEmail.get(mail)}.`);
      else if (byEmail.has(mail) && byEmail.get(mail)!.prn.toUpperCase() !== prn) errors.push(`This email already belongs to PRN ${byEmail.get(mail)!.prn}.`);
      else seenEmail.set(mail, row);
    } else if (!before?.collegeEmail) warnings.push("No college email, so this student can't get emails or reset their own password.");
    const personal = get(r, "personalEmail").toLowerCase();
    if (personal && !email.safeParse(personal).success) warnings.push("The personal email isn't valid and will be left out.");
    const phone = get(r, "phone");
    if (phone && !phoneOk(phone)) warnings.push("The phone number isn't valid and will be left out.");
    const dob = get(r, "dateOfBirth"), birth = dob ? parseDate(dob) : null;
    if (dob && !birth) warnings.push("The date of birth isn't clear and will be left out.");
    const year = (f: StudentField, max: number) => (get(r, f) ? smallNumber(get(r, f), max) : null);
    const joined = /\b(20\d{2})\b/.exec(get(r, "admissionYear"))?.[1];
    const values = {
      fullName: name, collegeEmail: mail || undefined, personalEmail: personal && email.safeParse(personal).success ? personal : undefined, phone: phone && phoneOk(phone) ? phone.replace(/[\s()-]/g, "") : undefined,
      dateOfBirth: birth ?? undefined, gender: get(r, "gender") || undefined, admissionYear: joined ? Number(joined) : undefined, yearOfStudy: year("yearOfStudy", 6) ?? undefined, semester: year("semester", 12) ?? undefined,
    };
    const department = get(r, "department") || undefined, programme = get(r, "programme") || undefined;
    if (before) {
      for (const [k, v] of Object.entries(values)) { const old = before[k as keyof typeof before]; if (v !== undefined && String(old instanceof Date ? old.getTime() : old ?? "") !== String(v instanceof Date ? v.getTime() : v)) changes.push(k); }
      if (section && before.homeSectionId !== section.id) changes.push("section");
      if (department && before.department?.name !== department) changes.push("department");
      if (programme && before.programme?.name !== programme) changes.push("programme");
    }
    const status: RowStatus = errors.length ? "ERROR" : !before ? "NEW" : changes.length ? "UPDATE" : "UNCHANGED";
    return { row, prn, name, section: section ? String(section.number) : rawSection, status, errors, warnings, changes, lab, sectionNo: section?.number ?? null, sectionId: section?.id, department, programme, data: { prn, ...values } };
  });
  const count = (s: RowStatus) => out.filter((r) => r.status === s).length;
  return { rows: out, unknownSections: [...unknownSections].map(([value, n]) => ({ value, rows: n })), summary: { total: out.length, new: count("NEW"), update: count("UPDATE"), unchanged: count("UNCHANGED"), errors: count("ERROR"), warnings: out.filter((r) => r.warnings.length).length } };
}
export const visible = (r: Awaited<ReturnType<typeof checkStudents>>) => ({ ...r, rows: r.rows.map(({ data, sectionId, sectionNo, lab, department, programme, ...x }) => ({ ...x, lab: lab ?? null })) });

export function suggestions(columns: string[]) { return guess(columns); }

/** Saves the valid rows. Matching is by PRN, so running the same file again never makes a second copy of anyone. */
export async function commitStudents(req: Pick<Request, "actor" | "ip">, jobId: string) {
  const job = await db.importJob.findUnique({ where: { id: jobId } });
  if (!job || job.kind !== "STUDENTS") throw missing("That import");
  if (job.status !== "PREVIEWED") throw conflict(job.status === "COMMITTED" ? "This import was already saved." : "Preview the import first.");
  const checked = await checkStudents(job.columns as string[], job.rows as string[][], job.mapping as Mapping, (job.context ?? {}) as Context);
  const good = checked.rows.filter((r) => r.status === "NEW" || r.status === "UPDATE");
  if (!good.length && checked.summary.errors) throw conflict("No row can be imported yet. Fix the errors first.", "NOTHING_VALID");
  const undo = { created: [] as string[], changed: [] as { id: string; before: Record<string, unknown> }[] };
  const result = await db.$transaction(async (tx) => {
    // Claiming the job first means two people pressing Import can't both run it.
    const claim = await tx.importJob.updateMany({ where: { id: jobId, status: "PREVIEWED" }, data: { status: "COMMITTED", approvedBy: req.actor.name, finishedAt: new Date() } });
    if (!claim.count) throw conflict("This import was already saved.");
    const named = async (kind: "department" | "programme", name?: string) => {
      if (!name) return undefined;
      const code = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").slice(0, 40);
      const model = kind === "department" ? tx.department : tx.programme;
      return (await (model as typeof tx.department).upsert({ where: { code }, create: { code, name }, update: {} })).id;
    };
    const cache = new Map<string, string | undefined>();
    const once = async (k: "department" | "programme", n?: string) => { const key = `${k}:${n}`; if (!cache.has(key)) cache.set(key, await named(k, n)); return cache.get(key); };
    for (const r of good) {
      const data = { ...r.data!, homeSectionId: r.sectionId ?? null, departmentId: await once("department", r.department), programmeId: await once("programme", r.programme) };
      if (r.status === "NEW") undo.created.push((await tx.student.create({ data: { ...data, ...(r.sectionId ? { memberships: { create: { sectionId: r.sectionId, reason: "Student import", changedBy: req.actor.name } } } : {}) }, select: { id: true } })).id);
      else {
        const old = await tx.student.findFirstOrThrow({ where: { prn: { equals: r.prn, mode: "insensitive" } } });
        const { prn, ...changes } = data; if (!r.sectionId) delete (changes as { homeSectionId?: unknown }).homeSectionId; // a blank never clears what is there
        undo.changed.push({ id: old.id, before: Object.fromEntries(Object.keys(changes).filter((k) => (changes as Record<string, unknown>)[k] !== undefined).map((k) => [k, (old as Record<string, unknown>)[k] ?? null])) });
        await tx.student.update({ where: { id: old.id }, data: changes });
        if (old.userId && (changes.fullName !== old.fullName || (changes.collegeEmail && changes.collegeEmail !== old.collegeEmail))) await tx.user.update({ where: { id: old.userId }, data: { name: changes.fullName, ...(changes.collegeEmail && !(await tx.user.count({ where: { email: changes.collegeEmail, id: { not: old.userId } } })) ? { email: changes.collegeEmail } : {}) } });
        if (r.sectionId && old.homeSectionId !== r.sectionId) {
          await tx.sectionMembership.updateMany({ where: { studentId: old.id, endedAt: null }, data: { endedAt: new Date() } });
          await tx.sectionMembership.create({ data: { studentId: old.id, sectionId: r.sectionId!, reason: "Student import", changedBy: req.actor.name } });
        }
      }
    }
    const report = { ...checked.summary, errorRows: checked.rows.filter((r) => r.status === "ERROR").map((r) => ({ row: r.row, prn: r.prn, name: r.name, errors: r.errors })) };
    // The full rows aren't needed any more, so personal data isn't kept twice.
    await tx.importJob.update({ where: { id: jobId }, data: { report: report as unknown as Prisma.InputJsonValue, rows: [] } });
    await audit(req, "import.students", "ImportJob", jobId, `Imported students from ${job.fileName}: ${checked.summary.new} new, ${checked.summary.update} updated, ${checked.summary.errors} left out`, checked.summary, tx);
    return report;
  });
  await preparePeople();
  const ctx = (job.context ?? {}) as Context; let groups: Awaited<ReturnType<typeof fillGroups>> | null = null;
  if (ctx.fillGroups) {
    const valid = checked.rows.filter((r) => r.status !== "ERROR"), ids = new Map((await db.student.findMany({ where: { prn: { in: valid.map((r) => r.prn) }, status: "ACTIVE" }, select: { id: true, prn: true } })).map((s) => [s.prn.toUpperCase(), s.id]));
    groups = await fillGroups(req, valid.flatMap((r) => (ids.has(r.prn) ? [{ studentId: ids.get(r.prn)!, section: r.sectionNo ?? null, lab: r.lab ?? null }] : [])));
  }
  await db.importJob.update({ where: { id: jobId }, data: { undo: undo as unknown as Prisma.InputJsonValue, report: { ...result, groups } as unknown as Prisma.InputJsonValue } });
  return { ...result, groups };
}
