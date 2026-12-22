-- Leave types (Medical, On duty), and leave requests from teachers. Adds only; nothing existing changes.
CREATE TYPE "LeaveType" AS ENUM ('PERSONAL', 'MEDICAL', 'ON_DUTY');
ALTER TABLE "LeaveRequest" ADD COLUMN "type" "LeaveType" NOT NULL DEFAULT 'PERSONAL';

CREATE TABLE "StaffLeave" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "LeaveType" NOT NULL DEFAULT 'PERSONAL',
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StaffLeave_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StaffLeave_userId_idx" ON "StaffLeave"("userId");
CREATE INDEX "StaffLeave_status_idx" ON "StaffLeave"("status");
ALTER TABLE "StaffLeave" ADD CONSTRAINT "StaffLeave_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
