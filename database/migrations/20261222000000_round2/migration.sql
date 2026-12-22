-- Adds only. Nothing existing is changed or removed, apart from one rule about assessment names being widened.
ALTER TYPE "SessionStatus" ADD VALUE IF NOT EXISTS 'REVIEW' AFTER 'OPEN';
ALTER TABLE "AttendanceSession" ADD COLUMN "jointId" TEXT;
ALTER TABLE "AttendanceChallenge" ADD COLUMN "sessionId" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "place" TEXT, ADD COLUMN "distance" INTEGER, ADD COLUMN "classDistance" INTEGER;
ALTER TABLE "SubjectGroup" ADD COLUMN "attendanceMin" INTEGER;
ALTER TABLE "SubjectGroup" ADD CONSTRAINT "SubjectGroup_attendanceMin_range" CHECK ("attendanceMin" BETWEEN 0 AND 100);
ALTER TABLE "Assessment" ADD COLUMN "groupId" TEXT;
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "SubjectGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
DROP INDEX "Assessment_subjectId_termId_name_key";
CREATE UNIQUE INDEX "Assessment_name_per_group" ON "Assessment" ("subjectId", "termId", COALESCE("groupId", ''), "name");
CREATE INDEX "Assessment_subjectId_termId_idx" ON "Assessment"("subjectId", "termId");
ALTER TABLE "StoredFile" ADD COLUMN "deletedAt" TIMESTAMP(3), ADD COLUMN "deletedBy" TEXT;
ALTER TABLE "Student" ADD COLUMN "about" TEXT, ADD COLUMN "hobbies" TEXT[], ADD COLUMN "languages" TEXT[], ADD COLUMN "linkedin" TEXT, ADD COLUMN "github" TEXT, ADD COLUMN "portfolio" TEXT, ADD COLUMN "parentName" TEXT, ADD COLUMN "parentPhone" TEXT, ADD COLUMN "address" TEXT, ADD COLUMN "residence" TEXT;
ALTER TABLE "ImportJob" ADD COLUMN "undo" JSONB, ADD COLUMN "undoneAt" TIMESTAMP(3), ADD COLUMN "undoneBy" TEXT;

CREATE TABLE "CheckInPosition" (
    "recordId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "CheckInPosition_pkey" PRIMARY KEY ("recordId")
);
CREATE INDEX "CheckInPosition_sessionId_idx" ON "CheckInPosition"("sessionId");
ALTER TABLE "CheckInPosition" ADD CONSTRAINT "CheckInPosition_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "AttendanceRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ColumnMemory" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ColumnMemory_pkey" PRIMARY KEY ("userId", "kind")
);

CREATE TABLE "BackupRun" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ok" BOOLEAN NOT NULL,
    "automatic" BOOLEAN NOT NULL DEFAULT true,
    "folder" TEXT,
    "bytes" BIGINT,
    "rows" INTEGER,
    "error" TEXT,
    CONSTRAINT "BackupRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BackupRun_at_idx" ON "BackupRun"("at");
