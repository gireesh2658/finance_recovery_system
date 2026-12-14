-- AlterTable
ALTER TABLE "Policy" ADD COLUMN "appliesToAction" TEXT;
ALTER TABLE "Policy" ADD COLUMN "effect" TEXT;
ALTER TABLE "Policy" ADD COLUMN "effectiveFrom" DATETIME;
ALTER TABLE "Policy" ADD COLUMN "expiresAt" DATETIME;
ALTER TABLE "Policy" ADD COLUMN "version" TEXT;
