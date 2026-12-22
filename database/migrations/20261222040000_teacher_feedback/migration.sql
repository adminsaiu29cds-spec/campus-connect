-- Teacher feedback from students. Adds only; nothing existing changes.
CREATE TABLE "FeedbackRound" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "questions" JSONB NOT NULL,
    "closesAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "showTeachers" BOOLEAN NOT NULL DEFAULT false,
    "creatorName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FeedbackRound_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "FeedbackRound" ADD CONSTRAINT "FeedbackRound_termId_fkey" FOREIGN KEY ("termId") REFERENCES "Term"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "FeedbackAnswer" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    CONSTRAINT "FeedbackAnswer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FeedbackAnswer_roundId_teacherId_idx" ON "FeedbackAnswer"("roundId", "teacherId");
ALTER TABLE "FeedbackAnswer" ADD CONSTRAINT "FeedbackAnswer_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "FeedbackRound"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FeedbackAnswer" ADD CONSTRAINT "FeedbackAnswer_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "SubjectGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FeedbackAnswer" ADD CONSTRAINT "FeedbackAnswer_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "FeedbackDone" (
    "roundId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    CONSTRAINT "FeedbackDone_pkey" PRIMARY KEY ("roundId", "studentId", "groupId", "teacherId")
);
CREATE INDEX "FeedbackDone_studentId_idx" ON "FeedbackDone"("studentId");
ALTER TABLE "FeedbackDone" ADD CONSTRAINT "FeedbackDone_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "FeedbackRound"("id") ON DELETE CASCADE ON UPDATE CASCADE;
