/**
 * First-time structure: seven numbered sections, the five starting subjects and the timetable source.
 * Safe to run again. It adds what is missing and never overwrites what Admin has changed.
 * No people are created here: students come from the Google Sheet, teachers from the timetable.
 */
import { POLICIES } from "../../backend/src/config/settings.js";
import { db, type Prisma } from "../../backend/src/database/client.js";
import { DEFAULT_BASE } from "../../integrations/github-timetable/client.js";

const SUBJECTS = [
  { code: "FDE", name: "Foundations of Data Engineering", sourceCourseIds: ["foundation-of-data-engineering", "foundations-of-data-engineering-lab"] },
  { code: "WT", name: "Web Technology", sourceCourseIds: ["web-technology"] },
  { code: "LA", name: "Linear Algebra", sourceCourseIds: ["linear-algebra"] },
  { code: "ETA", name: "Emerging Tools and Applications", sourceCourseIds: ["emerging-tools-and-applications", "emerging-tools-lab"], isElective: true },
  { code: "DAA", name: "Design and Analysis of Algorithms", sourceCourseIds: ["design-and-analysis-of-algorithms", "design-and-analysis-of-algorithms-lab"] },
];
/** A common 10-point scale to start from. It stays "not confirmed" until Admin saves the college's own. */
const BANDS = [[90, "O", 10], [80, "A+", 9], [70, "A", 8], [60, "B+", 7], [50, "B", 6], [40, "C", 5], [0, "F", 0]].map(([min, grade, points]) => ({ min, grade, points, pass: points !== 0 }));

export async function seed(log: (s: string) => void = console.log) {
  if (!(await db.institution.count())) await db.institution.create({ data: { name: "Sai University", shortName: "SaiU" } });
  if (!(await db.homeSection.count())) await db.homeSection.createMany({ data: [1, 2, 3, 4, 5, 6, 7].map((number) => ({ number, name: `Section ${number}` })) });
  if (!(await db.term.count())) await db.term.create({ data: { name: "Current term", isCurrent: true, academicYear: { connectOrCreate: { where: { label: "2026-27" }, create: { label: "2026-27" } } } } });
  if (!(await db.subject.count())) await db.subject.createMany({ data: SUBJECTS });
  if (!(await db.gradeScale.count())) await db.gradeScale.create({ data: { name: "Default", isDefault: true, bands: BANDS as Prisma.InputJsonValue } });
  if (!(await db.timetableSource.count())) await db.timetableSource.create({ data: { name: "SaiU Timetable", baseUrl: DEFAULT_BASE, yearFilter: ["scds-2"] } });
  await db.systemSetting.createMany({ data: [...Object.entries(POLICIES).map(([key, p]) => ({ key, value: p.value as Prisma.InputJsonValue })), { key: "marks.gradeScale", value: true }], skipDuplicates: true });
  log(`Ready: ${await db.homeSection.count()} sections, ${await db.subject.count()} subjects.`);
}
if (process.argv[1]?.endsWith("seed.ts")) {
  await seed();
  await db.$disconnect();
}
