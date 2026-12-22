import { Router } from "express";
import { z } from "zod";
import { DEFAULTS, PERMISSIONS, type Permission } from "../../config/permissions.js";
import { clearPolicyCache, policies, POLICIES, type PolicyKey } from "../../config/settings.js";
import { db, type Prisma } from "../../database/client.js";
import { allow, clearPermissionCache } from "../../middleware/auth.js";
import { audit } from "../../utils/audit.js";
import { bad, body, conflict, dateStr, denied, id, missing, paging, param, query, skipTake } from "../../utils/http.js";
import { day, dayStr } from "../../utils/time.js";

export const system = Router();
const manage = allow("settings.manage");
system.get("/policies", manage, async (_req, res) => {
  const [v, rows] = await Promise.all([policies(), db.systemSetting.findMany()]);
  res.json({ items: Object.entries(POLICIES).map(([key, p]) => ({ key, label: p.label, help: p.help, group: p.group, options: "options" in p ? p.options : undefined, value: v[key as PolicyKey], confirmed: rows.find((r) => r.key === key)?.confirmed ?? false })), gradeScaleConfirmed: rows.find((r) => r.key === "marks.gradeScale")?.confirmed ?? false });
});
system.put("/policies", manage, async (req, res) => {
  const b = body(z.object({ values: z.record(z.string(), z.unknown()) }), req), before = await policies();
  for (const [k, v] of Object.entries(b.values)) {
    const p = POLICIES[k as PolicyKey];
    if (!p) throw bad("Unknown setting.");
    const ok = p.schema.safeParse(v);
    if (!ok.success) throw bad(`${p.label}: ${ok.error.issues[0]!.message}`);
  }
  await db.$transaction(async (tx) => {
    for (const [key, v] of Object.entries(b.values)) await tx.systemSetting.upsert({ where: { key }, create: { key, value: v as Prisma.InputJsonValue, confirmed: true, updatedBy: req.actor.name }, update: { value: v as Prisma.InputJsonValue, confirmed: true, updatedBy: req.actor.name } });
    await audit(req, "settings.update", "SystemSetting", null, `Confirmed ${Object.keys(b.values).length} policies`, { before: Object.fromEntries(Object.keys(b.values).map((k) => [k, before[k as PolicyKey]])), after: b.values }, tx);
  });
  clearPolicyCache();
  res.json({ ok: true });
});
// These act across the whole college rather than within one section or group, so they stay with Admin.
const ADMIN_ONLY: Permission[] = ["settings.manage", "integrations.manage", "accounts.manage", "audit.view", "staff.manage", "enrolments.manage", "enrolments.override", "students.manage", "students.import", "sections.manage"];
system.get("/permissions", manage, async (_req, res) => {
  const rows = await db.rolePermission.findMany(), roles = ["COORDINATOR", "TEACHER"] as const;
  res.json({ permissions: PERMISSIONS, adminOnly: ADMIN_ONLY, roles: Object.fromEntries(roles.map((r) => { const own = rows.filter((x) => x.role === r).map((x) => x.permission); return [r, own.length ? own : DEFAULTS[r]]; })) });
});
system.put("/permissions/:role", manage, async (req, res) => {
  const role = z.enum(["COORDINATOR", "TEACHER"]).parse(param(req, "role")), b = body(z.object({ permissions: z.array(z.enum(Object.keys(PERMISSIONS) as [Permission, ...Permission[]])).min(1) }), req);
  const no = b.permissions.filter((p) => ADMIN_ONLY.includes(p));
  if (no.length) throw denied(`Only Admin can hold: ${no.map((p) => PERMISSIONS[p]).join(", ")}.`);
  await db.$transaction([db.rolePermission.deleteMany({ where: { role } }), db.rolePermission.createMany({ data: b.permissions.map((permission) => ({ role, permission })) })]);
  clearPermissionCache();
  await audit(req, "permissions.update", "Role", role, `Changed what ${role.toLowerCase()}s can do`, b);
  res.json({ ok: true, adminOnly: ADMIN_ONLY });
});
system.get("/audit", allow("audit.view"), async (req, res) => {
  const q = query(paging.extend({ action: z.string().max(40).optional() }), req), like = q.q && { contains: q.q, mode: "insensitive" as const };
  const where: Prisma.AuditLogWhereInput = { ...(like ? { OR: [{ summary: like }, { actorName: like }] } : {}), ...(q.action ? { action: { startsWith: q.action } } : {}) };
  const [total, items, actions] = await Promise.all([db.auditLog.count({ where }), db.auditLog.findMany({ where, ...skipTake(q), orderBy: { at: "desc" } }), db.auditLog.findMany({ distinct: ["action"], select: { action: true } })]);
  res.json({ total, page: q.page, size: q.size, items, areas: [...new Set(actions.map((x) => x.action.split(".")[0]!))].sort() });
});
system.get("/terms", async (_req, res) => {
  const t = await db.term.findMany({ include: { academicYear: true, _count: { select: { groups: true } } }, orderBy: [{ academicYear: { label: "desc" } }, { name: "asc" }] });
  res.json({ items: t.map((x) => ({ id: x.id, name: x.name, year: x.academicYear.label, startsOn: x.startsOn && dayStr(x.startsOn), endsOn: x.endsOn && dayStr(x.endsOn), isCurrent: x.isCurrent, groups: x._count.groups })) });
});
const term = z.object({ name: z.string().trim().min(2).max(60), year: z.string().trim().regex(/^\d{4}[-–]\d{2}$/, "Use a year like 2026-27"), startsOn: dateStr.nullish(), endsOn: dateStr.nullish() });
system.post("/terms", manage, async (req, res) => {
  const b = body(term, req);
  const t = await db.term.create({ data: { name: b.name, startsOn: b.startsOn ? day(b.startsOn) : null, endsOn: b.endsOn ? day(b.endsOn) : null, academicYear: { connectOrCreate: { where: { label: b.year }, create: { label: b.year } } } } });
  await audit(req, "term.create", "Term", t.id, `Added term ${b.name}, ${b.year}`);
  res.status(201).json({ id: t.id });
});
system.patch("/terms/:id", manage, async (req, res) => {
  const b = body(term.omit({ year: true }).partial(), req);
  if (b.startsOn && b.endsOn && b.endsOn <= b.startsOn) throw bad("The term must end after it starts.");
  await db.term.update({ where: { id: param(req) }, data: { name: b.name, startsOn: b.startsOn === undefined ? undefined : b.startsOn && day(b.startsOn), endsOn: b.endsOn === undefined ? undefined : b.endsOn && day(b.endsOn) } });
  await audit(req, "term.update", "Term", param(req), "Updated a term", b);
  res.json({ ok: true });
});
/** Moves the college to another term. Enrolments of the old term are completed, never deleted. */
system.post("/terms/:id/current", manage, async (req, res) => {
  const { confirm } = body(z.object({ confirm: z.boolean().default(false) }), req), next = await db.term.findUnique({ where: { id: param(req) } }), old = await db.term.findFirst({ where: { isCurrent: true } });
  if (!next) throw missing("That term");
  if (next.isCurrent) throw conflict("That term is already current.");
  const live = old ? await db.enrolment.count({ where: { termId: old.id, status: "ACTIVE" } }) : 0;
  if (live && !confirm) throw conflict(`This completes ${live} enrolments in ${old!.name}.`, "CONFIRM");
  await db.$transaction(async (tx) => {
    if (old) {
      await tx.enrolment.updateMany({ where: { termId: old.id, status: "ACTIVE" }, data: { status: "COMPLETED", endedAt: new Date() } });
      await tx.subjectGroup.updateMany({ where: { termId: old.id, status: "ACTIVE" }, data: { status: "ARCHIVED" } });
      await tx.term.update({ where: { id: old.id }, data: { isCurrent: false } });
    }
    await tx.term.update({ where: { id: next.id }, data: { isCurrent: true } });
    await audit(req, "term.current", "Term", next.id, `Made ${next.name} the current term`, { completed: live }, tx);
  });
  res.json({ ok: true });
});
void id;
