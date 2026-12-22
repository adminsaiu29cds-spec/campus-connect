import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { audit } from "../../utils/audit.js";
import { blank, body, conflict, id, param } from "../../utils/http.js";
import { claimEmail, setLoginActive } from "../accounts/service.js";

export const coordinators = Router();
coordinators.use(allow("staff.manage"));
const fields = z.object({ name: z.string().trim().min(2).max(100), email: blank(z.string().trim().toLowerCase().email()), phone: blank(z.string().trim().max(20)), sectionIds: z.array(id).default([]) });

coordinators.get("/", async (_req, res) => {
  const rows = await db.coordinator.findMany({ orderBy: { name: "asc" }, include: { user: { select: { status: true, lastLoginAt: true, passwordHash: true } }, sections: { include: { section: true } } } });
  res.json({ items: rows.map((c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, active: c.active, login: c.user?.passwordHash ? c.user.status : null, lastLoginAt: c.user?.lastLoginAt ?? null, sections: c.sections.map((s) => ({ id: s.section.id, number: s.section.number, name: s.section.name })).sort((a, b) => a.number - b.number) })) });
});
coordinators.post("/", async (req, res) => {
  const { sectionIds, ...data } = body(fields, req);
  const c = await db.coordinator.create({ data: { ...data, sections: { create: sectionIds.map((sectionId) => ({ sectionId })) } } });
  await audit(req, "coordinator.create", "Coordinator", c.id, `Added coordinator ${c.name}`, { sectionIds });
  res.status(201).json(c);
});
coordinators.patch("/:id", async (req, res) => {
  const { sectionIds, ...data } = body(z.object({ ...fields.partial().shape, sectionIds: z.array(id).optional(), active: z.boolean().optional() }), req);
  const cid = param(req), twin = data.email ? await db.coordinator.findFirst({ where: { email: data.email, id: { not: cid } } }) : null;
  if (twin) throw conflict(`${twin.name} already uses this email. If it's the same person listed twice, deactivate one of them.`, "EMAIL_TAKEN");
  const c = await db.$transaction(async (tx) => {
    if (sectionIds) {
      await tx.coordinatorSection.deleteMany({ where: { coordinatorId: cid } });
      await tx.coordinatorSection.createMany({ data: sectionIds.map((sectionId) => ({ coordinatorId: cid, sectionId })) });
    }
    const c = await tx.coordinator.update({ where: { id: cid }, data });
    if (c.userId && (data.email !== undefined || data.name)) c.userId = await claimEmail(tx, c.userId, c.email, c.name);
    await audit(req, "coordinator.update", "Coordinator", cid, `Updated coordinator ${c.name}`, { ...data, sectionIds }, tx);
    return c;
  });
  if (data.active !== undefined && !(await db.teacher.count({ where: { userId: c.userId ?? "none", active: true } }))) await setLoginActive(req, c.userId, data.active);
  res.json(c);
});
