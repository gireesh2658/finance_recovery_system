import type { PrismaClient, Payment } from '@prisma/client';
import { EvidenceSanitizer } from './sanitizer';

export class EvidenceCollector {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  /**
   * Safely collects the initial gateway observation into the Evidence table.
   * This ensures the AI timeline begins with the raw payment failure.
   * Idempotent: Can be called repeatedly; will only insert once based on sourceEventId.
   */
  async collectInitialGatewayEvidence(caseId: string, payment: Payment): Promise<void> {
    if (!payment.gatewayResponse) return; // No raw evidence to collect

    const sourceEventId = `${payment.externalId}_initial_failure`;
    const sanitizedPayload = EvidenceSanitizer.sanitizeForPersistence(payment.gatewayResponse);

    try {
      await this.prisma.evidenceEvent.upsert({
        where: {
          caseId_sourceEventId: {
            caseId,
            sourceEventId
          }
        },
        update: {}, // Do nothing if it already exists (Immutable observation)
        create: {
          caseId,
          sourceEventId,
          source: 'PAYMENT_GATEWAY',
          eventType: 'payment.failed',
          payload: JSON.stringify(sanitizedPayload),
          observedAt: payment.attemptedAt, // The actual time the gateway failed
          // createdAt is auto-set by DB
        }
      });
    } catch (error) {
      // In a production system, we'd log this. We do not throw to prevent crashing the orchestrator loop.
      console.warn(`[EvidenceCollector] Failed to collect initial gateway evidence for ${caseId}:`, error);
    }
  }

  // NOTE: Tool execution evidence is currently collected via runtime projection in the Timeline Service.
  // The operational RecoveryAttempt is the source of truth for execution. We do NOT duplicate it here.
}
