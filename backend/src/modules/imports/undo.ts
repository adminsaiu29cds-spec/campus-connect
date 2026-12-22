import type { Request } from "express";
import { db, type MarkState, type MarkStatus } from "../../database/client.js";
import { audit } from "../../utils/audit.js";
import { conflict } from "../../utils/http.js";

type ImportJob = NonNullable<Awaited<ReturnType<typeof db.importJob.findUnique>>>;
type Students = { created: string[]; changed: { id: string; before: Record<string, unknown> }[] };
type Marks = { marks: { id: string; before: { score: number | null; status: MarkStatus; state: MarkState } | null }[] };

export async function undoImport(req: Request, j: ImportJob) {
  return db.$transaction(async (tx) => {
    const claim = await tx.importJob.updateMany({ where: { id: j.id, undoneAt: null }, data: { undoneAt: new Date(), undoneBy: req.actor.name } });
    if (!claim.count) throw conflict("This upload was already undone.");
    let removed = 0, restored = 0; const kept: { name: string; why: string }[] = [];
    if (j.kind === "MARKS") {
      for (const u of (j.undo as unknown as Marks).marks) {
        const m = await tx.mark.findUnique({ where: { id: u.id }, include: { student: { select: { fullName: true, prn: true } }, _count: { select: { history: true } } } });
        if (!m || m.importJobId !== j.id) continue; // changed again since, by someone else or another upload
        if (!u.before && m.state === "PUBLISHED") { kept.push({ name: `${m.student.fullName} (${m.student.prn})`, why: "Students can already see this mark. Correct it instead." }); continue; }
        if (!u.before) { await tx.mark.delete({ where: { id: m.id } }); removed++; continue; }
        if (m.state === "PUBLISHED") await tx.markHistory.create({ data: { markId: m.id, fromScore: m.score, toScore: u.before.score, fromStatus: m.status, toStatus: u.before.status, actorName: req.actor.name, reason: `Upload undone: ${j.fileName}` } });
        await tx.mark.update({ where: { id: m.id }, data: { score: u.before.score, status: u.before.status, ...(m.state === "PUBLISHED" ? {} : { state: u.before.state }), importJobId: null } }); restored++;
      }
    } else {
      const u = j.undo as unknown as Students;
      for (const id of u.created) {
        const s = await tx.student.findUnique({ where: { id }, include: { user: { select: { id: true, lastLoginAt: true } }, _count: { select: { marks: true, submissions: true, leaves: true, corrections: true, attendance: { where: { status: { not: "NOT_MARKED" } } } } } } });
        if (!s) continue;
        const c = s._count, why = s.user?.lastLoginAt ? "Has already signed in" : c.attendance ? "Has attendance" : c.marks ? "Has marks" : c.submissions || c.leaves || c.corrections ? "Has submitted work or requests" : null;
        if (why) { kept.push({ name: `${s.fullName} (${s.prn})`, why }); continue; }
        await tx.attendanceRecord.deleteMany({ where: { studentId: id } }); await tx.enrolmentHistory.deleteMany({ where: { enrolment: { studentId: id } } }); await tx.enrolment.deleteMany({ where: { studentId: id } }); await tx.enrolmentRequest.deleteMany({ where: { studentId: id } }); await tx.sectionMembership.deleteMany({ where: { studentId: id } });
        await tx.student.delete({ where: { id } }); if (s.user) await tx.user.delete({ where: { id: s.user.id } }); removed++;
      }
      for (const { id, before } of u.changed) {
        const s = await tx.student.findUnique({ where: { id }, select: { homeSectionId: true, userId: true } }); if (!s) continue;
        const { homeSectionId, dateOfBirth, ...rest } = before as { homeSectionId?: string | null; dateOfBirth?: string | null };
        await tx.student.update({ where: { id }, data: { ...rest, ...(dateOfBirth !== undefined ? { dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null } : {}), ...(homeSectionId !== undefined ? { homeSectionId } : {}) } });
        const name = (rest as { fullName?: string }).fullName; if (s.userId && name) await tx.user.update({ where: { id: s.userId }, data: { name } });
        if (homeSectionId && homeSectionId !== s.homeSectionId) { await tx.sectionMembership.updateMany({ where: { studentId: id, endedAt: null }, data: { endedAt: new Date() } }); await tx.sectionMembership.create({ data: { studentId: id, sectionId: homeSectionId, reason: "Upload undone", changedBy: req.actor.name } }); }
        restored++;
      }
    }
    await audit(req, "import.undo", "ImportJob", j.id, `Undid ${j.fileName}: ${removed} removed, ${restored} put back, ${kept.length} kept`, { kept }, tx);
    return { removed, restored, kept };
  }, { timeout: 120_000 });
}
