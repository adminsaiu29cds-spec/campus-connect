import type { Request } from "express";
import { db, Prisma, type Tx } from "../database/client.js";

export async function audit(
  req: Partial<Pick<Request, "ip">> & Pick<Request, "actor"> | null, action: string, entity: string, entityId: string | null, summary: string,
  details?: unknown, tx: Tx | typeof db = db,
) {
  await tx.auditLog.create({
    data: {
      actorId: req?.actor?.id ?? null, actorName: req?.actor?.name ?? "System", action, entity, entityId, summary,
      details: details === undefined ? Prisma.JsonNull : (JSON.parse(JSON.stringify(details)) as Prisma.InputJsonValue), ip: req?.ip ?? null,
    },
  });
}
