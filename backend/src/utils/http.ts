import type { Request } from "express";
import { z } from "zod";

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = "ERROR", public details?: unknown) {
    super(message);
  }
}
export const bad = (m: string, code = "INVALID", d?: unknown) => new HttpError(400, m, code, d);
export const denied = (m = "You don't have permission to do this.", code = "FORBIDDEN") => new HttpError(403, m, code);
export const missing = (what = "That record") => new HttpError(404, `${what} was not found, or you don't have access to it.`, "NOT_FOUND");
export const conflict = (m: string, code = "CONFLICT", d?: unknown) => new HttpError(409, m, code, d);

export const body = <T extends z.ZodType>(schema: T, req: Request): z.infer<T> => schema.parse(req.body ?? {});
export const query = <T extends z.ZodType>(schema: T, req: Request): z.infer<T> => schema.parse(req.query);
export const param = (req: Request, name = "id") => String(req.params[name]);

export const paging = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().trim().max(100).optional(),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).default("asc"),
});
export const skipTake = (p: { page: number; size: number }) => ({ skip: (p.page - 1) * p.size, take: p.size });

export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-21");
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:15");
export const reason = z.string().trim().min(5, "Give a reason of at least 5 characters").max(500);
export const id = z.string().min(1).max(60);
/** Turns "" from a form into null. */
export const blank = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === "" || v === undefined ? null : v), s.nullable());
