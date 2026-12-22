import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import pino from "pino";
import { ZodError } from "zod";
import { env } from "../config/env.js";
import { Prisma } from "../database/client.js";
import { denied, HttpError } from "../utils/http.js";

export const log = pino({ level: env.NODE_ENV === "test" ? "silent" : "info", redact: ["*.password", "*.token", "*.tokens"] });

/** The public address, and the server's own screen, where an Admin may open the app directly. */
const HERE = new Set([new URL(env.APP_URL).origin, "http://localhost:3000", "http://127.0.0.1:3000"]);
/**
 * Cross-site request protection. A custom header cannot be sent from another site without a
 * CORS preflight, and this API never answers one. The Origin check is a second lock.
 */
export function csrf(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  if (req.get("x-campus-connect") !== "1") throw denied("This request didn't come from Campus Connect.", "CSRF");
  const origin = req.get("origin");
  if (origin && !HERE.has(origin)) throw denied("This request came from another site.", "CSRF");
  next();
}

const hits = new Map<string, { n: number; reset: number }>();
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60_000).unref();
export function tooMany(key: string, max: number, seconds: number) {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + seconds * 1000 }); return false; }
  return ++h.n > max;
}
/** Looks without counting. */
export const isBlocked = (key: string, max: number) => { const h = hits.get(key); return !!h && h.reset > Date.now() && h.n >= max; };
export const resetLimits = () => hits.clear();
/** Counts per signed-in person, or per whatever `by` names. Never per network address: a whole campus can share one. */
export const limit = (name: string, max: number, seconds: number, by: (r: Request) => string = (r) => r.actor.id) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (tooMany(`${name}:${by(req)}`, max, seconds)) {
      res.set("Retry-After", String(seconds));
      throw new HttpError(429, "Too many attempts. Please wait a little and try again.", "RATE_LIMITED");
    }
    next();
  };

export function onError(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) return res.end();
  const send = (status: number, message: string, code: string, details?: unknown) => res.status(status).json({ error: { message, code, details } });
  if (err instanceof HttpError) return send(err.status, err.message, err.code, err.details);
  if (err instanceof ZodError) {
    const i = err.issues[0]!;
    return send(400, i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message, "INVALID", err.issues.map((x) => ({ field: x.path.join("."), message: x.message })));
  }
  if (err instanceof multer.MulterError) return send(400, err.code === "LIMIT_FILE_SIZE" ? `Files can be up to ${env.MAX_UPLOAD_MB} MB.` : err.message, "UPLOAD");
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") return send(409, "That already exists.", "DUPLICATE", err.meta);
    if (err.code === "P2025") return send(404, "That record was not found.", "NOT_FOUND");
    if (err.code === "P2003") return send(409, "Other records still depend on this one.", "IN_USE");
    if (err.code === "P2034") return send(409, "Someone else changed this at the same moment. Please try again.", "RETRY");
  }
  if ((err as { type?: string }).type === "entity.parse.failed") return send(400, "The request wasn't valid JSON.", "INVALID");
  if (/ECONNREFUSED|Can't reach database|Connection terminated|the database system is/i.test(String((err as Error)?.message))) {
    log.error({ err }, "database unavailable");
    return send(503, "The database isn't reachable right now. Nothing was saved. Please try again shortly.", "DATABASE_DOWN");
  }
  log.error({ err, path: req.path, method: req.method }, "unhandled error");
  send(500, "Something went wrong on our side. Nothing was saved.", "INTERNAL");
}
