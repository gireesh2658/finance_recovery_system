-- CreateTable
CREATE TABLE "EvidenceEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "caseId" TEXT NOT NULL,
    "sourceEventId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "observedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EvidenceEvent_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "RecoveryCase" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "EvidenceEvent_caseId_observedAt_idx" ON "EvidenceEvent"("caseId", "observedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EvidenceEvent_caseId_sourceEventId_key" ON "EvidenceEvent"("caseId", "sourceEventId");
