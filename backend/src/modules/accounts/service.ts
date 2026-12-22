import type { Request } from "express";
import { db, type Prisma, type Role } from "../../database/client.js";
import { audit } from "../../utils/audit.js";
import { hashPassword, temporaryPassword } from "../../utils/crypto.js";
import { bad, conflict, missing } from "../../utils/http.js";
import { sendResetLink } from "../authentication/routes.js";
import { mailReady } from "../notifications/service.js";

export type Person = "student" | "teacher" | "coordinator";
type Tx = Prisma.TransactionClient;
/** Never signed in and has no password: an account made in advance, which can be joined to another. */
const unused = (u: { passwordHash: string | null; lastLoginAt: Date | null }) => !u.passwordHash && !u.lastLoginAt;

/** Moves everything of one account into another, then removes the empty one. Only for an account nobody has used. */
async function join(tx: Tx, from: string, into: string) {
  const [a, b] = await Promise.all([from, into].map((id) => tx.user.findUniqueOrThrow({ where: { id }, include: { teacher: { select: { name: true } }, coordinator: { select: { name: true } }, student: { select: { id: true } }, roles: true } })));
  const twice = (a!.teacher && b!.teacher) || (a!.coordinator && b!.coordinator);
  if (twice) throw conflict(`${(b!.teacher ?? b!.coordinator)!.name} already uses this email. If it's the same person listed twice, deactivate one of them.`, "EMAIL_TAKEN");
  for (const r of a!.roles) await tx.userRole.upsert({ where: { userId_role: { userId: into, role: r.role } }, create: { userId: into, role: r.role }, update: {} });
  // A message both accounts received is kept once.
  const has = await tx.notification.findMany({ where: { userId: into }, select: { announcementId: true, dedupeKey: true } });
  const ann = has.map((n) => n.announcementId).filter((x): x is string => !!x), keys = has.map((n) => n.dedupeKey).filter((x): x is string => !!x);
  await tx.notification.deleteMany({ where: { userId: from, OR: [{ announcementId: { in: ann } }, { dedupeKey: { in: keys } }] } });
  await tx.notification.updateMany({ where: { userId: from }, data: { userId: into } });
  await tx.teacher.updateMany({ where: { userId: from }, data: { userId: into } });
  await tx.coordinator.updateMany({ where: { userId: from }, data: { userId: into } });
  await tx.user.delete({ where: { id: from } });
}

/**
 * Gives a teacher's or coordinator's login this email. If another login already has it, it is one person who teaches
 * and coordinates, so the two become one login with both roles. A student's email is never shared. Returns the login.
 */
export async function claimEmail(tx: Tx, userId: string | null, email: string | null | undefined, name?: string) {
  if (!userId) return null;
  const e = email?.trim().toLowerCase() || null, owner = e ? await tx.user.findUnique({ where: { email: e }, include: { student: { select: { id: true } } } }) : null;
  if (owner && owner.id !== userId) {
    if (owner.student) throw conflict(`${e} is a student's email. Use the teacher's own college email.`, "EMAIL_TAKEN");
    const mine = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (unused(mine)) { await join(tx, userId, owner.id); return owner.id; }
    if (unused(owner)) { await join(tx, owner.id, userId); } else throw conflict(`${owner.name} already signs in with ${e}. If it's the same person, remove the email from one of them first.`, "EMAIL_TAKEN");
  }
  await tx.user.update({ where: { id: userId }, data: { ...(e ? { email: e } : {}), ...(name ? { name } : {}) } });
  return userId;
}
const ROLE: Record<Person, Role> = { student: "STUDENT", teacher: "TEACHER", coordinator: "COORDINATOR" };

/**
 * Creates or resets a login. A temporary password is returned once, to the person who asked,
 * and only its hash is stored. Existing passwords can never be read back.
 */
export async function issueLogins(req: Request, kind: Person, ids: string[], method: "password" | "email") {
  if (method === "email" && !(await mailReady())) throw bad("Email isn't set up yet, so invitations can't be sent. Use temporary passwords instead.", "NO_EMAIL");
  const rows = kind === "student"
    ? (await db.student.findMany({ where: { id: { in: ids } }, include: { user: true } })).map((s) => ({ id: s.id, name: s.fullName, email: s.collegeEmail, login: s.prn, user: s.user, active: s.status === "ACTIVE" }))
    : (await (kind === "teacher" ? db.teacher.findMany({ where: { id: { in: ids } }, include: { user: true } }) : db.coordinator.findMany({ where: { id: { in: ids } }, include: { user: true } }))).map((t) => ({ id: t.id, name: t.name, email: t.email, login: t.email, user: t.user, active: t.active }));
  if (rows.length !== new Set(ids).size) throw missing("One of those people");
  const issued: { name: string; login: string; password?: string }[] = [], failed: { name: string; why: string }[] = [];
  for (const r of rows) {
    if (!r.active) { failed.push({ name: r.name, why: "Not active" }); continue; }
    if (!r.login) { failed.push({ name: r.name, why: "Add an email address first" }); continue; }
    if (method === "email" && !r.email) { failed.push({ name: r.name, why: "No college email on record" }); continue; }
    const password = temporaryPassword(), passwordHash = await hashPassword(password), email = r.email?.toLowerCase() ?? null;
    try {
      const user = await db.$transaction(async (tx) => {
        // One person can be both a teacher and a coordinator: the same email shares one login.
        const own = r.user && kind !== "student" ? await claimEmail(tx, r.user.id, email) : r.user?.id ?? null;
        const existing = own ? await tx.user.findUniqueOrThrow({ where: { id: own } }) : email && kind !== "student" ? await tx.user.findUnique({ where: { email }, include: { student: true } }) : null;
        if (existing && "student" in existing && existing.student) throw Object.assign(new Error("student"), { code: "STUDENT_EMAIL" });
        // Their other role already has a working password: they keep it. An account made in advance gets one now.
        const shared = !!existing && existing.id !== r.user?.id && !!existing.passwordHash;
        const u = existing
          ? await tx.user.update({ where: { id: existing.id }, data: shared ? {} : { passwordHash, mustChangePassword: true, failedLogins: 0, lockedUntil: null, email, name: r.name } })
          : await tx.user.create({ data: { name: r.name, email, passwordHash } });
        await tx.userRole.upsert({ where: { userId_role: { userId: u.id, role: ROLE[kind] } }, create: { userId: u.id, role: ROLE[kind] }, update: {} });
        if (kind === "student") await tx.student.update({ where: { id: r.id }, data: { userId: u.id } });
        else if (kind === "teacher") await tx.teacher.update({ where: { id: r.id }, data: { userId: u.id } });
        else await tx.coordinator.update({ where: { id: r.id }, data: { userId: u.id } });
        if (!shared) await tx.session.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } });
        return { ...u, shared };
      });
      if (user.shared) { issued.push({ name: r.name, login: `${r.login} (existing login, password unchanged)` }); continue; }
      if (method === "email") await sendResetLink(user.id, r.email!, 72, true);
      issued.push({ name: r.name, login: r.login, ...(method === "password" ? { password } : {}) });
    } catch (e) {
      const code = (e as { code?: string }).code;
      failed.push({ name: r.name, why: code === "EMAIL_TAKEN" ? (e as Error).message : code === "STUDENT_EMAIL" ? "That email belongs to a student" : code === "P2002" ? "That email already belongs to another account" : method === "email" ? "The email couldn't be sent" : "Couldn't create the login" });
    }
  }
  await audit(req, "account.issue", "User", null, `Issued ${issued.length} ${kind} logins by ${method === "email" ? "email" : "temporary password"}`, { ids, failed });
  return { issued, failed };
}

/**
 * Gives every active person an account from the start, with no password, so announcements, marks and mail are kept for
 * them before their first sign-in. Nobody can sign in to it until a password is issued, or set through their own email.
 */
export async function preparePeople() {
  const [students, teachers, coordinators] = await Promise.all([
    db.student.findMany({ where: { userId: null, status: "ACTIVE" }, select: { id: true, fullName: true, collegeEmail: true } }),
    db.teacher.findMany({ where: { userId: null, active: true }, select: { id: true, name: true, email: true } }),
    db.coordinator.findMany({ where: { userId: null, active: true }, select: { id: true, name: true, email: true } }),
  ]);
  const all = [...students.map((s) => ({ kind: "student" as const, id: s.id, name: s.fullName, email: s.collegeEmail })), ...teachers.map((t) => ({ kind: "teacher" as const, ...t })), ...coordinators.map((c) => ({ kind: "coordinator" as const, ...c }))].map((p) => ({ ...p, email: p.email?.toLowerCase() ?? null }));
  if (!all.length) return [];
  type Owner = { id: string; email: string; student: { id: string } | null; teacher: { id: string } | null; coordinator: { id: string } | null };
  const taken = new Map<string, Owner>((await db.user.findMany({ where: { email: { in: all.map((p) => p.email).filter((e): e is string => !!e) } }, select: { id: true, email: true, student: { select: { id: true } }, teacher: { select: { id: true } }, coordinator: { select: { id: true } } } })).map((u) => [u.email!, u as Owner]));
  const made: string[] = [];
  for (let i = 0; i < all.length; i += 200) await db.$transaction(async (tx) => {
    for (const p of all.slice(i, i + 200)) {
      // Someone who teaches and coordinates has one account. A student never shares anyone's.
      // The same person listed twice as a teacher (or as a coordinator) can't share: the second gets an account without email.
      const same = p.email ? taken.get(p.email) : undefined, share = same && p.kind !== "student" && !same.student && !same[p.kind as "teacher" | "coordinator"] ? same : undefined;
      const u = share ?? (await tx.user.create({ data: { name: p.name, email: same ? null : p.email } }));
      const mark = { id: p.id };
      if (p.email && !same) taken.set(p.email, { id: u.id, email: p.email, student: p.kind === "student" ? mark : null, teacher: p.kind === "teacher" ? mark : null, coordinator: p.kind === "coordinator" ? mark : null });
      else if (share) share[p.kind as "teacher" | "coordinator"] = mark;
      await tx.userRole.upsert({ where: { userId_role: { userId: u.id, role: ROLE[p.kind] } }, create: { userId: u.id, role: ROLE[p.kind] }, update: {} });
      const where = { id: p.id }, data = { userId: u.id };
      if (p.kind === "student") await tx.student.update({ where, data }); else if (p.kind === "teacher") await tx.teacher.update({ where, data }); else await tx.coordinator.update({ where, data });
      made.push(u.id);
    }
  }, { timeout: 60_000 });
  return made;
}

export async function setLoginActive(req: Request, userId: string | null, active: boolean) {
  if (!userId) return;
  await db.user.update({ where: { id: userId }, data: { status: active ? "ACTIVE" : "DEACTIVATED" } });
  if (!active) await db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}
