import { PrismaClient } from '@prisma/client';
import { RecoveryPlanSchema, type IPlannerProvider, type RecoveryPlanResultWrapper } from './types';
import { buildPlannerPrompt } from './prompt';
import type { DiagnosisResult } from '../types';
import type { ReasoningEvidenceContext } from '../../evidence/types';
import type { LLMBudgetTracker } from '../../../evaluation/types';
import type { RecoveryAttempt } from '@prisma/client';

export class RecoveryPlanningReasoner {
  constructor(private provider: IPlannerProvider, private prisma: PrismaClient) {}

  /**
   * Generates a recovery plan based on the diagnosis, evidence timeline, and previous history.
   */
  async executePlanning(
    caseId: string,
    context: ReasoningEvidenceContext,
    diagnosis: DiagnosisResult,
    history: RecoveryAttempt[],
    capabilities: string[],
    _tracker?: LLMBudgetTracker
  ): Promise<RecoveryPlanResultWrapper> {
    const prompt = buildPlannerPrompt(context as any, diagnosis, history, capabilities);

    let response;
    try {
      response = await this.provider.plan(prompt);
    } catch (error: any) {
      return {
        success: false,
        error: `Provider failed: ${error.message}`,
        model: 'UNKNOWN',
        promptVersion: '1.0.0',
        latencyMs: 0
      };
    }

    // 1. Zod Validation
    const parsed = RecoveryPlanSchema.safeParse(response.rawJson);
    
    if (!parsed.success) {
      return {
        success: false,
        error: `PROVIDER_MALFORMED_OUTPUT: ${parsed.error.message}`,
        model: response.model,
        promptVersion: '1.0.0',
        latencyMs: response.latencyMs
      };
    }

    const plan = parsed.data;

    // 2. Application Validation: Check Evidence References
    const validObservationIds = new Set(context.evidenceTimeline.map(obs => obs.observationId));
    
    // Explicitly reject if ANY referenced observation does not exist
    if (plan.outcome === 'PLAN') {
      for (const step of plan.steps) {
        for (const refId of step.supportingEvidence) {
          if (!validObservationIds.has(refId)) {
            return {
              success: false,
              error: `Fabricated evidence reference: Model cited '${refId}' which does not exist in the provided timeline.`,
              model: response.model,
              promptVersion: '1.0.0',
              latencyMs: response.latencyMs
            };
          }
        }
      }
    }

    // 3. Application Validation: Execution Isolation
    const planString = JSON.stringify(plan).toLowerCase();
    const bannedPhrases = ['execute tool', 'charge customer', 'recover payment', 'execute retry_payment immediately'];
    for (const phrase of bannedPhrases) {
      if (planString.includes(phrase)) {
        return {
          success: false,
          error: `Execution boundaries violated: Plan contains banned execution-leaning phrase '${phrase}'.`,
          model: response.model,
          promptVersion: '1.0.0',
          latencyMs: response.latencyMs
        };
      }
    }

    // 4. Persistence
    try {
      await this.prisma.agentDecision.create({
        data: {
          caseId,
          step: 'RECOVERY_PLAN',
          inputContext: JSON.stringify({ context, diagnosis, history, capabilities }),
          decision: JSON.stringify(plan),
          rationale: plan.outcome === 'PLAN' ? 'PLAN PRODUCED' : 'NO SAFE PLAN',
          confidence: 1.0, 
          modelUsed: response.model,
          tokenCount: 0,
          durationMs: response.latencyMs
        }
      });
    } catch (e: any) {
      console.error(`[RecoveryPlanningReasoner] Failed to persist plan for case ${caseId}:`, e);
    }

    return {
      success: true,
      data: plan,
      model: response.model,
      promptVersion: '1.0.0',
      latencyMs: response.latencyMs
    };
  }
}
