-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_WebhookReconciliationRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "claimedAt" DATETIME,
    "completedAt" DATETIME,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" DATETIME,
    "leaseVersion" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_WebhookReconciliationRequest" ("createdAt", "id", "paymentId", "provider", "providerEventId", "status") SELECT "createdAt", "id", "paymentId", "provider", "providerEventId", "status" FROM "WebhookReconciliationRequest";
DROP TABLE "WebhookReconciliationRequest";
ALTER TABLE "new_WebhookReconciliationRequest" RENAME TO "WebhookReconciliationRequest";
CREATE INDEX "WebhookReconciliationRequest_paymentId_idx" ON "WebhookReconciliationRequest"("paymentId");
CREATE UNIQUE INDEX "WebhookReconciliationRequest_provider_providerEventId_key" ON "WebhookReconciliationRequest"("provider", "providerEventId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
