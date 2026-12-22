import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { storageDir } from "../../config/env.js";
import { db } from "../../database/client.js";

const KINDS = { photo: "Profile photo", document: "Document", assignment: "Assignment", submission: "Student's work", announcement: "Announcement", leave: "Leave request" } as Record<string, string>;
/** What each file belongs to, in words, without a query per file. */
export async function describe(rows: { id: string; ownerType: string; ownerId: string }[]) {
  const ids = (t: string) => rows.filter((r) => r.ownerType === t).map((r) => r.ownerId), out = new Map<string, string>(), put = (t: string, list: { id: string; text: string }[]) => list.forEach((x) => out.set(`${t}:${x.id}`, x.text));
  const [p, d, a, s, n, l] = await Promise.all([
    db.student.findMany({ where: { id: { in: ids("photo") } }, select: { id: true, fullName: true, prn: true } }), db.document.findMany({ where: { id: { in: ids("document") } }, select: { id: true, title: true } }), db.assignment.findMany({ where: { id: { in: ids("assignment") } }, select: { id: true, title: true } }),
    db.submission.findMany({ where: { id: { in: ids("submission") } }, select: { id: true, assignment: { select: { title: true } }, student: { select: { fullName: true, prn: true } } } }), db.announcement.findMany({ where: { id: { in: ids("announcement") } }, select: { id: true, title: true } }), db.leaveRequest.findMany({ where: { id: { in: ids("leave") } }, select: { id: true, student: { select: { fullName: true, prn: true } } } }),
  ]);
  put("photo", p.map((x) => ({ id: x.id, text: `${x.fullName} (${x.prn})` }))); put("document", d.map((x) => ({ id: x.id, text: x.title }))); put("assignment", a.map((x) => ({ id: x.id, text: x.title }))); put("submission", s.map((x) => ({ id: x.id, text: `${x.assignment.title}, ${x.student.fullName} (${x.student.prn})` }))); put("announcement", n.map((x) => ({ id: x.id, text: x.title }))); put("leave", l.map((x) => ({ id: x.id, text: `${x.student.fullName} (${x.student.prn})` })));
  return (r: { ownerType: string; ownerId: string }) => ({ kind: KINDS[r.ownerType] ?? "File", belongsTo: out.get(`${r.ownerType}:${r.ownerId}`) ?? "Something that was removed" });
}
/** Empties what has been in the recycle bin for 30 days. */
export async function emptyBin() {
  for (const f of await db.storedFile.findMany({ where: { deletedAt: { lt: new Date(Date.now() - 30 * 864e5) } }, take: 200 })) { await rm(join(storageDir, basename(f.path)), { force: true }); await db.storedFile.delete({ where: { id: f.id } }); }
}
