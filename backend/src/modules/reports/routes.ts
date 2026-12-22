import { Router } from "express";
import { z } from "zod";
import { db } from "../../database/client.js";
import { allow } from "../../middleware/auth.js";
import { limit } from "../../middleware/security.js";
import { groupScope } from "../../utils/access.js";
import { audit } from "../../utils/audit.js";
import { sendFile } from "../../utils/files.js";
import { dateStr, denied, id, missing, param, query } from "../../utils/http.js";
import { exportTable } from "../../utils/spreadsheet.js";
import { localDate } from "../../utils/time.js";
import { REPORTS } from "./service.js";

export const reports = Router();
reports.use(allow("reports.view"));
const filter = z.object({ from: dateStr.optional(), to: dateStr.optional(), sectionId: id.optional(), subjectId: id.optional(), groupId: id.optional(), format: z.enum(["csv", "xlsx", "pdf"]).optional() });
reports.get("/", async (req, res) => void res.json({ items: Object.entries(REPORTS).filter(([, r]) => req.actor.isAdmin || !r.adminOnly).filter(([k]) => k !== "results" || req.actor.isAdmin || req.actor.sectionIds.length).map(([key, r]) => ({ key, title: r.title, about: r.about })) }));
reports.get("/:key", limit("report", 60, 300), async (req, res) => {
  const r = REPORTS[param(req, "key")], f = query(filter, req), a = req.actor;
  if (!r) throw missing("That report");
  if (r.adminOnly && !a.isAdmin) throw denied();
  if (f.sectionId && !a.isAdmin && !a.sectionIds.includes(f.sectionId)) throw denied("That section isn't yours.");
  if (f.groupId && !(await db.subjectGroup.count({ where: { AND: [{ id: f.groupId }, groupScope(a)] } }))) throw missing("That group");
  const t = await r.run(a, f);
  if (!f.format) return void res.json({ title: r.title, ...t, rows: t.rows.slice(0, 2000), total: t.rows.length });
  const out = await exportTable({ title: `${r.title} ${localDate()}`, subtitle: [`${t.rows.length} rows`, f.from && `from ${f.from}`, f.to && `to ${f.to}`, `prepared by ${a.name}`].filter(Boolean).join(", "), ...t }, f.format);
  await audit(req, "report.export", "Report", param(req, "key"), `Exported "${r.title}" as ${f.format.toUpperCase()}`, { ...f, rows: t.rows.length });
  sendFile(res, out.data, out.name, out.mime);
});
