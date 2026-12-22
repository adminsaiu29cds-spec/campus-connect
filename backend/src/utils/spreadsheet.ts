import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { env, ROOT } from "../config/env.js";
import { bad, HttpError } from "./http.js";

export interface Sheet { name: string; columns: string[]; rows: string[][]; firstRow: number; truncated: boolean }

function python(script: string, args: string[], input?: string): Promise<{ code: number | null; out: Buffer; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(env.PYTHON_BIN, ["-I", join(ROOT, "integrations/spreadsheets", script), ...args], { timeout: 60_000 });
    const out: Buffer[] = [], err: Buffer[] = [];
    p.stdout.on("data", (d) => out.push(d)); p.stderr.on("data", (d) => err.push(d));
    p.on("error", () => reject(new HttpError(500, "Python isn't available, so spreadsheets can't be read. Check PYTHON_BIN.", "NO_PYTHON")));
    p.on("close", (code) => resolve({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString() }));
    p.stdin.on("error", () => {}); p.stdin.end(input);
  });
}
export async function readSpreadsheet(data: Buffer, ext: string): Promise<Sheet[]> {
  const dir = await mkdtemp(join(tmpdir(), "cc-"));
  try {
    const file = join(dir, `file.${ext}`);
    await writeFile(file, data, { mode: 0o600 });
    const r = await python("read.py", [file, ext]);
    const j = JSON.parse(r.out.toString() || "{}") as { sheets?: Sheet[]; error?: string };
    if (r.code !== 0 || !j.sheets) throw bad("This spreadsheet couldn't be read. It may be damaged or password-protected.", "SHEET_UNREADABLE", j.error);
    if (!j.sheets.length) throw bad("This spreadsheet is empty.", "SHEET_EMPTY");
    return j.sheets;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export type Cell = string | number | null | undefined;
export interface Table { title: string; subtitle?: string; columns: string[]; rows: Cell[][] }

export async function toXlsx(t: Table) {
  const r = await python("write.py", [], JSON.stringify({ title: t.title, columns: t.columns, rows: t.rows.map((x) => x.map((c) => c ?? null)) }));
  if (r.code !== 0) throw new HttpError(500, "The Excel file couldn't be created.", "EXPORT_FAILED", r.err.slice(-300));
  return r.out;
}
/** A leading =, +, - or @ is defused so a name can't run as a formula when the file is opened. */
export function toCsv(t: Table) {
  const cell = (c: Cell) => {
    let s = c === null || c === undefined ? "" : String(c);
    if (typeof c === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return Buffer.from("\ufeff" + [t.columns, ...t.rows].map((r) => r.map(cell).join(",")).join("\r\n"));
}
export function toPdf(t: Table): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: t.columns.length > 6 ? "landscape" : "portrait", margin: 36, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
    const left = 36, width = doc.page.width - 72;
    const weight = t.columns.map((c, i) => Math.min(30, Math.max(c.length, ...t.rows.slice(0, 200).map((r) => String(r[i] ?? "").length), 4)));
    const total = weight.reduce((a, b) => a + b, 0), w = weight.map((x) => (x / total) * width);
    // The built-in PDF fonts cover Latin text only; other scripts are replaced rather than printed wrongly.
    const safe = (c: Cell) => String(c ?? "").replace(/[–—]/g, "-").replace(/[^\x20-\xff]/g, "?");
    const row = (cells: Cell[], head: boolean) => {
      doc.font(head ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
      const h = Math.max(...cells.map((c, i) => doc.heightOfString(safe(c), { width: w[i]! - 8 }))) + 8;
      if (doc.y + h > doc.page.height - 48) { doc.addPage(); if (!head) row(t.columns, true); }
      const y = doc.y; let x = left;
      if (head) doc.rect(left, y, width, h).fill("#ede9fe");
      cells.forEach((c, i) => { doc.fillColor(head ? "#4c1d95" : "#1f2937").font(head ? "Helvetica-Bold" : "Helvetica").text(safe(c), x + 4, y + 4, { width: w[i]! - 8 }); x += w[i]!; });
      doc.moveTo(left, y + h).lineTo(left + width, y + h).strokeColor("#e5e7eb").lineWidth(0.5).stroke();
      doc.y = y + h; doc.x = left;
    };
    doc.font("Helvetica-Bold").fontSize(16).fillColor("#1e1b4b").text(safe(t.title), left, 36);
    if (t.subtitle) doc.font("Helvetica").fontSize(9).fillColor("#6b7280").text(safe(t.subtitle));
    doc.moveDown(0.8); row(t.columns, true); t.rows.forEach((r) => row(r, false));
    const pages = doc.bufferedPageRange().count;
    for (let i = 0; i < pages; i++) { doc.switchToPage(i); doc.page.margins.bottom = 0; doc.font("Helvetica").fontSize(8).fillColor("#9ca3af").text(`Campus Connect    Page ${i + 1} of ${pages}`, left, doc.page.height - 28, { width, align: "right", lineBreak: false }); }
    doc.end();
  });
}
export async function exportTable(t: Table, format: "csv" | "xlsx" | "pdf") {
  const file = t.title.replace(/[^\w -]/g, "").replace(/\s+/g, "-").toLowerCase();
  if (format === "csv") return { data: toCsv(t), name: `${file}.csv`, mime: "text/csv; charset=utf-8" };
  if (format === "xlsx") return { data: await toXlsx(t), name: `${file}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
  return { data: await toPdf(t), name: `${file}.pdf`, mime: "application/pdf" };
}
