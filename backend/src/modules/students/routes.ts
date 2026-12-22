import { Router } from "express";
import { z } from "zod";
import { notify } from "../notifications/service.js";
import { db, type Prisma } from "../../database/client.js";
import { allow, studentOnly } from "../../middleware/auth.js";
import { groupName, openStudent, recordScope, studentScope, type Actor } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { filesOf, IMAGES, storeFile, upload } from "../../utils/files.js";
import { blank, body, conflict, dateStr, id, paging, param, query, reason, skipTake } from "../../utils/http.js";
import { day } from "../../utils/time.js";
import { setLoginActive } from "../accounts/service.js";
import { studentSubjects } from "../attendance/service.js";
import { studentResults } from "../marks/service.js";

export const students = Router();
const filters = paging.extend({ sectionId: id.optional(), subjectId: id.optional(), groupId: id.optional(), status: z.enum(["ACTIVE", "TRANSFERRED", "GRADUATED", "WITHDRAWN", "DEACTIVATED"]).optional(), year: z.coerce.number().int().optional(), login: z.enum(["none", "invited", "active"]).optional(), notInGroup: id.optional() });
export function studentFilter(a: Actor, q: z.infer<typeof filters>): Prisma.StudentWhereInput {
  const like = q.q ? { contains: q.q, mode: "insensitive" as const } : null;
  const full = a.isAdmin || a.sectionIds.length > 0; // phone search is for staff responsible for the student
  return { AND: [studentScope(a), {
    homeSectionId: q.sectionId, status: q.status, yearOfStudy: q.year,
    ...(like ? { OR: [{ prn: like }, { fullName: like }, { collegeEmail: like }, ...(full ? [{ phone: like }] : [])] } : {}),
  }, q.login === "none" ? { OR: [{ userId: null }, { user: { passwordHash: null } }] } : q.login ? { user: { status: q.login === "invited" ? "INVITED" : "ACTIVE", passwordHash: { not: null } } } : {}, q.subjectId ? { enrolments: { some: { subjectId: q.subjectId, status: "ACTIVE" } } } : {}, q.groupId ? { enrolments: { some: { groupId: q.groupId, status: "ACTIVE" } } } : {}, q.notInGroup ? { enrolments: { none: { groupId: q.notInGroup, status: { in: ["ACTIVE", "WAITLISTED"] } } } } : {}] };
}
const ORDER: Record<string, (d: "asc" | "desc") => Prisma.StudentOrderByWithRelationInput> = { name: (d) => ({ fullName: d }), prn: (d) => ({ prn: d }), section: (d) => ({ homeSection: { number: d } }), year: (d) => ({ yearOfStudy: d }) };

students.get("/", allow("students.view"), async (req, res) => {
  const q = query(filters, req), where = studentFilter(req.actor, q);
  const [total, rows] = await Promise.all([db.student.count({ where }), db.student.findMany({ where, ...skipTake(q), orderBy: [(ORDER[q.sort ?? "name"] ?? ORDER.name!)(q.dir), { id: "asc" }], select: { id: true, prn: true, fullName: true, collegeEmail: true, photoFileId: true, yearOfStudy: true, semester: true, status: true, homeSection: { select: { id: true, number: true, name: true } }, user: { select: { status: true, passwordHash: true } }, _count: { select: { enrolments: { where: { status: "ACTIVE" } } } } } })]);
  res.json({ total, page: q.page, size: q.size, items: rows.map(({ user, _count, ...s }) => ({ ...s, login: user?.passwordHash ? user.status : null, groups: _count.enrolments })) });
});

/** Turns a pasted list of PRNs, one per line or separated by commas, into students. Anything unknown is named. */
/** A pasted column of PRNs. Staff only find their own students; anyone else reads as not found. */
students.post("/lookup", allow("students.view"), async (req, res) => {
  const b = body(z.object({ text: z.string().max(60_000) }), req), asked = [...new Set(b.text.toUpperCase().split(/[\s,;]+/).filter(Boolean))].slice(0, 3000);
  const rows = await db.student.findMany({ where: { AND: [{ prn: { in: asked, mode: "insensitive" } }, studentScope(req.actor)] }, select: { id: true, prn: true, fullName: true, status: true } }), by = new Map(rows.map((r) => [r.prn.toUpperCase(), r]));
  res.json({ items: asked.flatMap((p) => (by.get(p)?.status === "ACTIVE" ? [by.get(p)!] : [])), unknown: asked.filter((p) => !by.has(p)), inactive: rows.filter((r) => r.status !== "ACTIVE").map((r) => r.prn) });
});

const lines = z.array(z.string().trim().min(1).max(200)).max(30);
const extras = z.object({ skills: lines, certifications: lines, projects: lines, achievements: lines, clubs: lines, internships: lines, careerInterests: lines, mentorshipInterests: lines }).partial();
const optEmail = blank(z.string().trim().toLowerCase().email()), phone = blank(z.string().trim().regex(/^\+?[\d\s()-]{10,18}$/, "Use a valid phone number"));
const official = z.object({ prn: z.string().trim().toUpperCase().regex(/^[A-Z0-9/_-]{3,30}$/, "Use letters, numbers, / _ or -"), fullName: z.string().trim().min(2).max(120), collegeEmail: optEmail, personalEmail: optEmail, phone, dateOfBirth: blank(dateStr), gender: blank(z.string().trim().max(30)), homeSectionId: blank(id), department: blank(z.string().trim().max(100)), programme: blank(z.string().trim().max(100)), admissionYear: z.number().int().min(2000).max(2100).nullish(), yearOfStudy: z.number().int().min(1).max(6).nullish(), semester: z.number().int().min(1).max(12).nullish() });
const code = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "-").slice(0, 40);
const link = (name: string | null | undefined) => (name === undefined ? undefined : name ? { connectOrCreate: { where: { code: code(name) }, create: { code: code(name), name } } } : undefined);

students.post("/", allow("students.manage"), async (req, res) => {
  const { homeSectionId, department, programme, dateOfBirth, ...b } = body(official, req);
  // A student of another school who takes one elective here has no home section.
  if (homeSectionId && !(await db.homeSection.findUniqueOrThrow({ where: { id: homeSectionId } })).active) throw conflict("That section is inactive.");
  const s = await db.student.create({ data: { ...b, dateOfBirth: dateOfBirth ? day(dateOfBirth) : null, ...(homeSectionId ? { homeSection: { connect: { id: homeSectionId } }, memberships: { create: { sectionId: homeSectionId, reason: "Registered", changedBy: req.actor.name } } } : {}), department: link(department), programme: link(programme) } });
  await audit(req, "student.create", "Student", s.id, `Registered ${s.fullName} (${s.prn})`);
  res.status(201).json({ id: s.id });
});

const words = (max: number) => blank(z.string().trim().max(max)).optional(), site = (host: RegExp, name: string) => blank(z.string().trim().transform((v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`)).pipe(z.string().max(300).refine((v) => URL.canParse(v) && /^https?:$/.test(new URL(v).protocol) && host.test(new URL(v).hostname), `Paste your ${name} link`))).optional();
/** All optional. Family details are seen only by Admin and the section's coordinator. */
const personal = { about: words(600), hobbies: lines.optional(), languages: lines.optional(), linkedin: site(/(^|\.)linkedin\.com$/, "LinkedIn"), github: site(/(^|\.)github\.com$/, "GitHub"), portfolio: site(/\./, "website"), parentName: words(120), parentPhone: phone.optional(), address: words(400), residence: blank(z.enum(["HOSTEL", "DAY"])).optional() };
/** What a student may change about themselves. PRN, name, section and results are the college's. */
students.patch("/me", studentOnly, async (req, res) => {
  const b = body(extras.extend({ personalEmail: optEmail.optional(), phone: phone.optional(), ...personal }), req);
  await db.student.update({ where: { id: req.actor.studentId! }, data: b });
  await audit(req, "student.self", "Student", req.actor.studentId, "Updated their own profile", { fields: Object.keys(b) });
  res.json({ ok: true });
});
/** A new photo replaces the old one, which goes to the recycle bin for 30 days. */
async function setPhoto(studentId: string, file: Express.Multer.File | undefined, by: { id: string; name: string }) {
  const f = await storeFile(file!, "photo", studentId, by.id, IMAGES);
  const old = await db.student.findUniqueOrThrow({ where: { id: studentId }, select: { photoFileId: true } });
  await db.student.update({ where: { id: studentId }, data: { photoFileId: f.id } });
  if (old.photoFileId) await db.storedFile.updateMany({ where: { id: old.photoFileId }, data: { deletedAt: new Date(), deletedBy: by.name } });
  return f.id;
}
async function dropPhoto(studentId: string, by: { name: string }) {
  const { photoFileId } = await db.student.findUniqueOrThrow({ where: { id: studentId }, select: { photoFileId: true } });
  if (photoFileId) await db.$transaction([db.student.update({ where: { id: studentId }, data: { photoFileId: null } }), db.storedFile.updateMany({ where: { id: photoFileId }, data: { deletedAt: new Date(), deletedBy: by.name } })]);
}
students.post("/me/photo", studentOnly, upload.single("file"), async (req, res) => void res.json({ id: await setPhoto(req.actor.studentId!, req.file, req.actor) }));
students.delete("/me/photo", studentOnly, async (req, res) => { await dropPhoto(req.actor.studentId!, req.actor); res.json({ ok: true }); });

// ── The same profile, edited by Admin (or whoever manages students) for a student who can't or hasn't ──
const profileFields = extras.extend({ personalEmail: optEmail.optional(), phone: phone.optional(), ...personal });
students.patch("/:id/profile", allow("students.manage"), async (req, res) => {
  const s = await openStudent(req.actor, param(req)), b = body(profileFields, req);
  await db.student.update({ where: { id: s.id }, data: b });
  await audit(req, "student.profile", "Student", s.id, `Updated the profile of ${s.fullName} (${s.prn})`, { fields: Object.keys(b) });
  await notify([s.userId], { type: "ACCOUNT", title: `${req.actor.name} updated your profile`, body: "Open My profile to see the changes.", link: "/student/profile" });
  res.json({ ok: true });
});
students.post("/:id/photo", allow("students.manage"), upload.single("file"), async (req, res) => {
  const s = await openStudent(req.actor, param(req)), id = await setPhoto(s.id, req.file, req.actor);
  await audit(req, "student.photo", "Student", s.id, `Changed the photo of ${s.fullName} (${s.prn})`); res.json({ id });
});
students.delete("/:id/photo", allow("students.manage"), async (req, res) => {
  const s = await openStudent(req.actor, param(req)); await dropPhoto(s.id, req.actor);
  await audit(req, "student.photo", "Student", s.id, `Removed the photo of ${s.fullName} (${s.prn})`); res.json({ ok: true });
});

students.get("/:id", async (req, res) => {
  const a = req.actor, s0 = await openStudent(a, param(req) === "me" ? a.studentId ?? "none" : param(req));
  const own = a.studentId === s0.id, responsible = a.isAdmin || own || a.sectionIds.includes(s0.homeSectionId ?? "");
  // A teacher sees the student as a member of their class: name, section and that class's records.
  const groupIds = responsible ? undefined : a.groupIds;
  const s = await db.student.findUniqueOrThrow({
    where: { id: s0.id },
    include: {
      homeSection: true, department: true, programme: true, memberships: { include: { section: true }, orderBy: { startedAt: "desc" } }, user: { select: { status: true, lastLoginAt: true, passwordHash: true } },
      enrolments: { where: groupIds ? { groupId: { in: groupIds } } : {}, include: { group: { include: { subject: true, teachers: { where: { endedAt: null }, include: { teacher: { select: { name: true } } } } } }, history: { orderBy: { at: "asc" } } }, orderBy: [{ status: "asc" }, { startedAt: "desc" }] },
    },
  });
  const [attendance, results, submissions] = await Promise.all([
    studentSubjects(s.id, a), studentResults(s.id, { publishedOnly: own && !a.isAdmin, groupIds }),
    db.submission.findMany({ where: { studentId: s.id, assignment: groupIds ? { groupId: { in: groupIds } } : {} }, include: { assignment: { select: { title: true, maxMarks: true, dueAt: true } } }, orderBy: { submittedAt: "desc" }, take: 50 }),
  ]);
  // Staff with section scope see approved and published marks only, never a teacher's unfinished entry.
  if (!a.isAdmin && !own && responsible) for (const x of results.subjects) x.assessments = x.assessments.filter((m) => m.state !== "SUBMITTED");
  const docs = responsible ? await db.document.findMany({ where: { audience: "STUDENT", refId: s.id }, orderBy: { createdAt: "desc" } }) : [], files = await filesOf("document", docs.map((d) => d.id));
  const activity = a.isAdmin ? await db.auditLog.findMany({ where: { OR: [{ entity: "Student", entityId: s.id }, ...(s.userId ? [{ entity: "User", entityId: s.userId }] : [])] }, orderBy: { at: "desc" }, take: 30, select: { id: true, at: true, actorName: true, summary: true } }) : [];
  res.json({
    id: s.id, prn: s.prn, fullName: s.fullName, collegeEmail: s.collegeEmail, status: s.status, homeSection: s.homeSection && { id: s.homeSection.id, number: s.homeSection.number, name: s.homeSection.name }, yearOfStudy: s.yearOfStudy, semester: s.semester, photoFileId: s.photoFileId,
    department: s.department?.name ?? null, programme: s.programme?.name ?? null, full: responsible, own,
    skills: s.skills, certifications: s.certifications, projects: s.projects, achievements: s.achievements, clubs: s.clubs, internships: s.internships, careerInterests: s.careerInterests, mentorshipInterests: s.mentorshipInterests, about: s.about, hobbies: s.hobbies, languages: s.languages, linkedin: s.linkedin, github: s.github, portfolio: s.portfolio, personalEmail: s.personalEmail, phone: s.phone,
    ...(responsible ? { parentName: s.parentName, parentPhone: s.parentPhone, address: s.address, residence: s.residence, dateOfBirth: s.dateOfBirth?.toISOString().slice(0, 10) ?? null, gender: s.gender, admissionYear: s.admissionYear, login: s.user?.passwordHash ? s.user.status : null, lastLoginAt: s.user?.lastLoginAt ?? null, sectionHistory: s.memberships.map((m) => ({ number: m.section.number, startedAt: m.startedAt, endedAt: m.endedAt, reason: m.reason })) } : {}),
    enrolments: s.enrolments.map((e) => ({ id: e.id, groupId: e.groupId, group: groupName(e.group), subjectId: e.subjectId, subject: e.group.subject.name, code: e.group.subject.code, credits: e.group.subject.credits, isElective: e.group.subject.isElective, groupNumber: e.group.number, kind: e.kind, status: e.status, startedAt: e.startedAt, endedAt: e.endedAt, teachers: e.group.teachers.map((t) => t.teacher.name), history: a.isAdmin ? e.history : undefined })),
    attendance, results, submissions: submissions.map((x) => ({ id: x.id, title: x.assignment.title, dueAt: x.assignment.dueAt, submittedAt: x.submittedAt, late: x.late, marks: x.marks, maxMarks: x.assignment.maxMarks })), documents: docs.map((d) => ({ ...d, files: files.filter((f) => f.ownerId === d.id) })), activity,
  });
});

students.patch("/:id", allow("students.manage"), async (req, res) => {
  const { department, programme, dateOfBirth, ...b } = body(official.omit({ homeSectionId: true }).partial().extend(extras.shape), req);
  const s = await openStudent(req.actor, param(req));
  // A changed email says plainly whose it already is, and nothing is half-saved.
  if (b.collegeEmail) {
    const e = b.collegeEmail.toLowerCase(), other = await db.student.findFirst({ where: { collegeEmail: { equals: e, mode: "insensitive" }, id: { not: s.id } }, select: { fullName: true, prn: true } });
    if (other) throw conflict(`${other.fullName} (${other.prn}) already has this email.`, "EMAIL_TAKEN");
    const login = await db.user.findFirst({ where: { email: e, ...(s.userId ? { id: { not: s.userId } } : {}) }, select: { name: true } });
    if (login) throw conflict(`This email is already used by ${login.name}'s login.`, "EMAIL_TAKEN");
    b.collegeEmail = e;
  }
  const n = await db.$transaction(async (tx) => {
    const n = await tx.student.update({ where: { id: s.id }, data: { ...b, ...(dateOfBirth !== undefined ? { dateOfBirth: dateOfBirth ? day(dateOfBirth) : null } : {}), department: link(department), programme: link(programme) } });
    if (n.userId && (b.fullName || b.collegeEmail !== undefined)) await tx.user.update({ where: { id: n.userId }, data: { name: n.fullName, email: n.collegeEmail } });
    return n;
  });
  await audit(req, "student.update", "Student", s.id, `Updated ${n.fullName} (${n.prn})`, { fields: Object.keys(req.body ?? {}) });
  res.json({ ok: true });
});
/** Graduation, withdrawal, transfer out and deactivation. Classes end; attendance and marks stay. */
students.post("/:id/status", allow("students.manage"), async (req, res) => {
  const b = body(z.object({ status: z.enum(["ACTIVE", "TRANSFERRED", "GRADUATED", "WITHDRAWN", "DEACTIVATED"]), reason }), req);
  const s = await openStudent(req.actor, param(req));
  if (s.status === b.status) throw conflict("The student already has that status.");
  await db.$transaction(async (tx) => {
    await tx.student.update({ where: { id: s.id }, data: { status: b.status } });
    if (b.status !== "ACTIVE") {
      const to = b.status === "GRADUATED" ? "COMPLETED" : "WITHDRAWN";
      for (const e of await tx.enrolment.findMany({ where: { studentId: s.id, status: { in: ["ACTIVE", "WAITLISTED"] } } }))
        await tx.enrolment.update({ where: { id: e.id }, data: { status: to, endedAt: new Date(), history: { create: { fromStatus: e.status, toStatus: to, actorName: req.actor.name, reason: b.reason } } } });
    }
    await audit(req, "student.status", "Student", s.id, `${s.fullName} (${s.prn}) is now ${b.status.toLowerCase()}`, b, tx);
  });
  await setLoginActive(req, s.userId, b.status === "ACTIVE");
  res.json({ ok: true });
});
/** Results from earlier semesters, which CGPA is worked out from. */
students.put("/:id/results", allow("marks.approve"), async (req, res) => {
  const b = body(z.object({ label: z.string().trim().min(2).max(60), sgpa: z.number().min(0).max(10), credits: z.number().positive().max(60), backlogs: z.number().int().min(0).max(30).default(0) }), req);
  const s = await openStudent(req.actor, param(req));
  await db.termResult.upsert({ where: { studentId_label: { studentId: s.id, label: b.label } }, create: { ...b, studentId: s.id }, update: b });
  await audit(req, "student.result", "Student", s.id, `Saved ${s.fullName}'s ${b.label} result`, b);
  res.json({ ok: true });
});
void recordScope;
