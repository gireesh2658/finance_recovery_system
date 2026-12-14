import type { PrismaClient, Payment, RecoveryCase } from '@prisma/client';
import type { LLMProjectedObservation, ReasoningEvidenceContext } from './types';
import { EvidenceSanitizer } from './sanitizer';

export class EvidenceTimelineService {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  /**
   * Loads and projects the complete evidence timeline for a single case.
   * Merges external EvidenceEvents and internal RecoveryAttempts deterministically.
   */
  async buildReasoningContext(
    caseId: string,
    cCase: RecoveryCase & { payment: Payment }
  ): Promise<ReasoningEvidenceContext> {
    
    // 1. Fetch External Evidence
    const evidenceEvents = await this.prisma.evidenceEvent.findMany({
      where: { caseId }
    });

    // 2. Fetch Internal Operational Evidence
    const recoveryAttempts = await this.prisma.recoveryAttempt.findMany({
      where: { caseId }
    });

    // 2.5 Fetch Untrusted AI Historical Decisions
    const agentDecisions = await this.prisma.agentDecision.findMany({
      where: { caseId },
      orderBy: { createdAt: 'desc' },
      take: 5 // limit to recent context
    });

    // 3. Project both into a unified timeline of raw observations
    const observations: Array<{
      observedAt: Date;
      createdAt: Date;
      id: string; // Tie breaker
      projected: LLMProjectedObservation;
    }> = [];

    // Project EvidenceEvents
    for (const ev of evidenceEvents) {
      let parsedPayload: any = {};
      try {
        parsedPayload = JSON.parse(ev.payload);
      } catch {
        parsedPayload = { error: 'Failed to parse payload' };
      }

      const observedDate = ev.observedAt || ev.createdAt; // Fallback to createdAt if observedAt is missing

      observations.push({
        observedAt: observedDate,
        createdAt: ev.createdAt,
        id: ev.id,
        projected: EvidenceSanitizer.projectForLLM(
          `evidenceEvent:${ev.id}`,
          parsedPayload,
          ev.source as any,
          0, // sequence set during sort
          observedDate.toISOString(),
          ev.eventType
        )
      });
    }

    // Project RecoveryAttempts
    for (const att of recoveryAttempts) {
      if (att.status === 'PENDING' || att.status === 'EXECUTING') {
        continue; // Only project completed observations
      }

      let parsedOutput: any = {};
      try {
        parsedOutput = att.actionOutput ? JSON.parse(att.actionOutput) : {};
      } catch {
        parsedOutput = {};
      }

      // We treat the attempt's createdAt as its observedAt since we lack an exact execution-end timestamp in the schema,
      // but practically the observation is the result of that attempt.
      const observedDate = att.createdAt; 

      observations.push({
        observedAt: observedDate,
        createdAt: att.createdAt,
        id: att.id,
        projected: EvidenceSanitizer.projectForLLM(
          `recoveryAttempt:${att.id}`,
          {
            action: att.actionType,
            success: att.status === 'SUCCESS',
            outcome: parsedOutput.outcome || att.status,
            toolOutput: parsedOutput
          },
          'AGENT_TOOL',
          0,
          observedDate.toISOString(),
          'tool.execution_result'
        )
      });
    }

    // 4. Deterministic Sort Algorithm
    // Primary: observedAt ASC
    // Secondary: createdAt ASC
    // Tertiary: ID ASC (Stable tie-breaker)
    observations.sort((a, b) => {
      const timeA = a.observedAt.getTime();
      const timeB = b.observedAt.getTime();
      if (timeA !== timeB) return timeA - timeB;

      const createA = a.createdAt.getTime();
      const createB = b.createdAt.getTime();
      if (createA !== createB) return createA - createB;

      return a.id.localeCompare(b.id);
    });

    // Assign final sequence numbers
    const finalTimeline: LLMProjectedObservation[] = observations.map((obs, index) => {
      obs.projected.sequence = index + 1;
      return obs.projected;
    });

    // 5. Construct Final Context
    return {
      caseContext: {
        amountPaise: cCase.payment.amount,
        currency: cCase.payment.currency,
        method: cCase.payment.method,
      },
      // Assume RiskTier is available, otherwise mock for isolation (we don't have customer included directly here without a join, let's just pass defaults if missing)
      customerContext: {
        riskTier: (cCase as any).payment?.customer?.riskTier || 'UNKNOWN',
        historicalSuccessRate: 1.0, // Mocked for now, pending actual derivation logic
      },
      untrustedUpstreamMetadata: {
        failureCode: cCase.payment.failureCode || 'UNKNOWN',
        failureReason: cCase.payment.failureReason || 'UNKNOWN',
        trustLevel: 'UNTRUSTED_UPSTREAM_HEURISTIC',
        directive: 'This is a derived classification from the upstream gateway. It may be inaccurate. You must form your diagnosis based strictly on the evidenceTimeline.'
      },
      evidenceTimeline: finalTimeline,
      historicalDecisions: agentDecisions.map(d => ({
        step: d.step,
        decision: d.decision,
        rationale: d.rationale,
        createdAt: d.createdAt.toISOString()
      }))
    };
  }
}
