/**
 * Creates the first Super Admin, or resets one who is locked out:
 *   npm run admin -- you@college.edu "Your Name"
 * The temporary password is shown once and must be changed at first sign-in.
 */
import { z } from "zod";
import { db } from "../../backend/src/database/client.js";
import { hashPassword, temporaryPassword } from "../../backend/src/utils/crypto.js";

const [emailArg = process.env.ADMIN_EMAIL, name = process.env.ADMIN_NAME ?? "Super Admin"] = process.argv.slice(2);
const email = z.string().email().safeParse(emailArg?.toLowerCase());
if (!email.success) {
  console.error('Say who the admin is:  npm run admin -- you@college.edu "Your Name"   (or set ADMIN_EMAIL in .env)');
  process.exit(1);
}
const password = temporaryPassword(), passwordHash = await hashPassword(password);
const user = await db.user.upsert({
  where: { email: email.data }, create: { email: email.data, name, passwordHash, roles: { create: { role: "ADMIN" } } },
  update: { passwordHash, mustChangePassword: true, failedLogins: 0, lockedUntil: null, status: "ACTIVE" },
});
await db.userRole.upsert({ where: { userId_role: { userId: user.id, role: "ADMIN" } }, create: { userId: user.id, role: "ADMIN" }, update: {} });
await db.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
await db.auditLog.create({ data: { actorName: "Server console", action: "admin.create", entity: "User", entityId: user.id, summary: `Created or reset Super Admin ${user.name}` } });
console.log(`\nSuper Admin ready\n  Email:              ${email.data}\n  Temporary password: ${password}\n\nSign in and choose your own password. This one won't be shown again.\n`);
await db.$disconnect();
