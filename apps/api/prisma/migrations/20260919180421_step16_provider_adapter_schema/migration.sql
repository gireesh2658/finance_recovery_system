-- CreateTable
CREATE TABLE "WebhookReconciliationRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ExternalEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "paymentId" TEXT,
    "eventType" TEXT NOT NULL,
    "authorityClass" TEXT,
    "observedAt" DATETIME NOT NULL,
    "providerSequence" INTEGER,
    "payloadFingerprint" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_ExternalEvent" ("authorityClass", "createdAt", "eventType", "id", "observedAt", "payload", "payloadFingerprint", "paymentId", "provider", "providerEventId", "providerSequence") SELECT "authorityClass", "createdAt", "eventType", "id", "observedAt", "payload", "payloadFingerprint", "paymentId", "provider", "providerEventId", "providerSequence" FROM "ExternalEvent";
DROP TABLE "ExternalEvent";
ALTER TABLE "new_ExternalEvent" RENAME TO "ExternalEvent";
CREATE INDEX "ExternalEvent_paymentId_idx" ON "ExternalEvent"("paymentId");
CREATE UNIQUE INDEX "ExternalEvent_provider_providerEventId_key" ON "ExternalEvent"("provider", "providerEventId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "WebhookReconciliationRequest_paymentId_idx" ON "WebhookReconciliationRequest"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookReconciliationRequest_provider_providerEventId_key" ON "WebhookReconciliationRequest"("provider", "providerEventId");
