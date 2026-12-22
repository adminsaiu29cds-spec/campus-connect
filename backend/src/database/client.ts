import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "../config/env.js";
import { PrismaClient, Prisma } from "./generated/client.js";

export const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: 15 }),
  transactionOptions: { timeout: 60_000, maxWait: 10_000 },
});
export { Prisma };
export type Tx = Prisma.TransactionClient;
export * from "./generated/enums.js";
