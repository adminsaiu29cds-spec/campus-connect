-- Adds two tables. Nothing existing changes.
CREATE TABLE "SheetLink" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "groupId" TEXT,
    "url" TEXT NOT NULL,
    "tab" TEXT,
    "title" TEXT,
    "mapping" JSONB NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'OK',
    "message" TEXT,
    "signature" TEXT,
    "snapshot" JSONB,
    "pendingJobId" TEXT,
    "pending" JSONB,
    "lastCheckedAt" TIMESTAMP(3),
    "lastChangedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SheetLink_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SheetLink_kind_groupId_idx" ON "SheetLink"("kind", "groupId");
CREATE UNIQUE INDEX "SheetLink_one_per_group" ON "SheetLink"("kind", COALESCE("groupId", ''));

CREATE TABLE "CloudCopy" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "spreadsheetId" TEXT NOT NULL,
    "lastCopiedAt" TIMESTAMP(3),
    "lastError" TEXT,
    CONSTRAINT "CloudCopy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CloudCopy_kind_termId_key" ON "CloudCopy"("kind", "termId");

-- Where locked copies are kept in Google Drive.
ALTER TABLE "StoredFile" ADD COLUMN "cloudId" TEXT;
ALTER TABLE "BackupRun" ADD COLUMN "cloudId" TEXT, ADD COLUMN "cloudError" TEXT;

CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "keys" JSONB NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
