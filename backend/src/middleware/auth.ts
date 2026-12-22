import type { NextFunction, Request, Response } from "express";
import { env, isProd } from "../config/env.js";
import { DEFAULTS, FORBIDDEN, type Permission } from "../config/permissions.js";
import { db, type Role, type Prisma } from "../database/client.js";
import type { Actor } from "../utils/access.js";
import { sha256 } from "../utils/crypto.js";
import { denied, HttpError } from "../utils/http.js";

declare global {
  namespace Express {
    interface Request { actor: Actor }
  }
}

export const COOKIE = "cc_session";
export const cookieOptions = { httpOnly: true, sameSite: "lax", secure: isProd && env.APP_URL.startsWith("https"), path: "/" } as const;

let permCache: { at: number; map: Map<Role, Permission[]> } | null = null;
export const clearPermissionCache = () => { permCache = null; };
async function rolePermissions(role: Role) {
  if (!permCache || Date.now() - permCache.at > 10_000) {
    const map = new Map<Role, Permission[]>();
    for (const r of await db.rolePermission.findMany()) map.set(r.role, [...(map.get(r.role) ?? []), r.permission as Permission]);
    permCache = { at: Date.now(), map };
  }
  if (role === "ADMIN") return DEFAULTS.ADMIN;
  if (FORBIDDEN[role]) return [];
  return permCache.map.get(role) ?? DEFAULTS[role];
}

const people = { roles: true, student: { select: { id: true, status: true } }, teacher: { select: { id: true, active: true, groups: { where: { endedAt: null }, select: { groupId: true } } } }, coordinator: { select: { id: true, active: true, sections: { select: { sectionId: true } } } } } as const;
export async function loadActor(tokenHash: string): Promise<Actor | null> {
  const s = await db.session.findUnique({ where: { tokenHash }, include: { user: { include: people } } });
  if (!s || s.revokedAt || s.expiresAt < new Date() || s.user.status === "DEACTIVATED") return null;
  if (Date.now() - s.lastSeenAt.getTime() > 60_000) await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } });
  return actorOf(s.user, s.id);
}
/** Someone acting through a sheet they connected earlier. They have exactly the rights they have today. */
export async function actorById(userId: string): Promise<Actor | null> {
  const u = await db.user.findUnique({ where: { id: userId }, include: people });
  return u && u.status !== "DEACTIVATED" ? actorOf(u, "sheet") : null;
}
async function actorOf(u: Prisma.UserGetPayload<{ include: typeof people }>, sessionId: string): Promise<Actor> {
  // Roles and assignments are read on every request, so a permission change takes effect at once.
  const roles = u.roles.map((r) => r.role).filter((r) =>
    r === "ADMIN" || (r === "TEACHER" && u.teacher?.active) || (r === "COORDINATOR" && u.coordinator?.active) || (r === "STUDENT" && u.student));
  const teacher = roles.includes("TEACHER") ? u.teacher : null;
  const coord = roles.includes("COORDINATOR") ? u.coordinator : null;
  return {
    id: u.id, name: u.name, email: u.email, roles, sessionId, mustChangePassword: u.mustChangePassword,
    permissions: new Set((await Promise.all(roles.map(rolePermissions))).flat()),
    isAdmin: roles.includes("ADMIN"),
    studentId: roles.includes("STUDENT") ? u.student!.id : null,
    teacherId: teacher?.id ?? null, groupIds: teacher?.groups.map((g) => g.groupId) ?? [],
    coordinatorId: coord?.id ?? null, sectionIds: coord?.sections.map((x) => x.sectionId) ?? [],
  };
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const raw = req.cookies?.[COOKIE];
  const actor = typeof raw === "string" && raw ? await loadActor(sha256(raw)) : null;
  if (!actor) throw new HttpError(401, "Your session has ended. Please sign in again.", "SIGNED_OUT");
  req.actor = actor;
  if (actor.mustChangePassword && !req.originalUrl.startsWith("/api/auth/")) throw denied("Choose a new password to continue.", "PASSWORD_CHANGE_REQUIRED");
  next();
}

export const allow = (...ps: Permission[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!ps.some((p) => req.actor.permissions.has(p))) throw denied();
  next();
};
export const studentOnly = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.actor.studentId) throw denied("Only a student account can do this.");
  next();
};
