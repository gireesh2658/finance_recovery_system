-- AlterTable
ALTER TABLE "Payment" ADD COLUMN "latestObservationAt" DATETIME;
ALTER TABLE "Payment" ADD COLUMN "latestObservationKey" TEXT;

-- CreateTable
CREATE TABLE "ExternalEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "paymentId" TEXT,
    "eventType" TEXT NOT NULL,
    "authorityClass" TEXT NOT NULL,
    "observedAt" DATETIME NOT NULL,
    "providerSequence" INTEGER,
    "payloadFingerprint" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_RecoveryCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "paymentId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DETECTED',
    "amountAtRisk" INTEGER NOT NULL,
    "amountRecovered" INTEGER NOT NULL DEFAULT 0,
    "diagnosisCode" TEXT,
    "diagnosisSummary" TEXT,
    "diagnosisConfidence" REAL,
    "recommendedAction" TEXT,
    "finalOutcome" TEXT NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "reassessmentCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "nextRetryAfter" DATETIME,
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "resolvedAt" DATETIME,
    CONSTRAINT "RecoveryCase_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "RecoveryCase_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_RecoveryCase" ("amountAtRisk", "amountRecovered", "attemptCount", "createdAt", "customerId", "diagnosisCode", "diagnosisConfidence", "diagnosisSummary", "finalOutcome", "id", "maxAttempts", "nextRetryAfter", "paymentId", "priority", "recommendedAction", "resolvedAt", "status", "updatedAt") SELECT "amountAtRisk", "amountRecovered", "attemptCount", "createdAt", "customerId", "diagnosisCode", "diagnosisConfidence", "diagnosisSummary", "finalOutcome", "id", "maxAttempts", "nextRetryAfter", "paymentId", "priority", "recommendedAction", "resolvedAt", "status", "updatedAt" FROM "RecoveryCase";
DROP TABLE "RecoveryCase";
ALTER TABLE "new_RecoveryCase" RENAME TO "RecoveryCase";
CREATE UNIQUE INDEX "RecoveryCase_paymentId_key" ON "RecoveryCase"("paymentId");
CREATE INDEX "RecoveryCase_customerId_idx" ON "RecoveryCase"("customerId");
CREATE INDEX "RecoveryCase_status_idx" ON "RecoveryCase"("status");
CREATE INDEX "RecoveryCase_priority_idx" ON "RecoveryCase"("priority");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "ExternalEvent_paymentId_idx" ON "ExternalEvent"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalEvent_provider_providerEventId_key" ON "ExternalEvent"("provider", "providerEventId");
