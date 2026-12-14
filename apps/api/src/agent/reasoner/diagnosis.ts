import { PrismaClient } from '@prisma/client';
import { DiagnosisResultSchema, type DiagnosisResultWrapper } from './types';
import type { ReasoningEvidenceContext } from '../evidence/types';
import { buildDiagnosisPrompt } from './diagnosis-prompt';
import { LLMBudgetTracker } from '../../evaluation/types';

export interface IDiagnosisProvider {
  /**
   * We reuse a provider interface conceptually similar to ReasonerProvider, 
   * but scoped strictly to diagnosis context to avoid mixing contracts.
   */
  diagnose(prompt: string, tracker?: LLMBudgetTracker): Promise<{
    rawJson: any;
    model: string;
    latencyMs: number;
  }>;
}

export class DiagnosisReasoner {
  private provider: IDiagnosisProvider;
  private prisma: PrismaClient;

  constructor(provider: IDiagnosisProvider, prisma: PrismaClient) {
    this.provider = provider;
    this.prisma = prisma;
  }

  /**
   * Executes the diagnosis phase securely, verifying evidence references.
   */
  async executeDiagnosis(
    caseId: string,
    context: ReasoningEvidenceContext,
    tracker?: LLMBudgetTracker
  ): Promise<DiagnosisResultWrapper> {
    const contextJson = JSON.stringify(context, null, 2);
    const prompt = buildDiagnosisPrompt(contextJson);
    
    let rawResult;
    try {
      rawResult = await this.provider.diagnose(prompt, tracker);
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
    const validation = DiagnosisResultSchema.safeParse(rawResult.rawJson);
    if (!validation.success) {
      return {
        success: false,
        error: `Malformed diagnosis result: ${validation.error.message}`,
        model: rawResult.model,
        promptVersion: '1.0.0',
        latencyMs: rawResult.latencyMs
      };
    }

    const diagnosis = validation.data;

    // 2. Application Validation: Check Evidence References
    const validObservationIds = new Set(context.evidenceTimeline.map(obs => obs.observationId));
    
    // Explicitly reject if ANY referenced observation does not exist
    for (const refId of diagnosis.supportingEvidence) {
      if (!validObservationIds.has(refId)) {
        return {
          success: false,
          error: `Fabricated evidence reference: Model cited '${refId}' which does not exist in the provided timeline.`,
          model: rawResult.model,
          promptVersion: '1.0.0',
          latencyMs: rawResult.latencyMs
        };
      }
    }

    // 3. Application Validation: Execution Isolation
    const explanationLower = diagnosis.explanation.toLowerCase();
    const bannedPhrases = ['retry payment', 'execute tool', 'charge customer', 'recover payment'];
    for (const phrase of bannedPhrases) {
      if (explanationLower.includes(phrase)) {
        return {
          success: false,
          error: `Execution boundaries violated: Explanation contains banned execution-leaning phrase '${phrase}'.`,
          model: rawResult.model,
          promptVersion: '1.0.0',
          latencyMs: rawResult.latencyMs
        };
      }
    }

    // 4. Persistence
    try {
      await this.prisma.agentDecision.create({
        data: {
          caseId,
          step: 'DIAGNOSIS',
          inputContext: JSON.stringify(context),
          decision: JSON.stringify(diagnosis),
          rationale: diagnosis.explanation,
          confidence: diagnosis.confidence,
          modelUsed: rawResult.model,
          tokenCount: 0, // Would be provided by tracking metrics realistically
          durationMs: rawResult.latencyMs
        }
      });
    } catch (e: any) {
      console.error(`[DiagnosisReasoner] Failed to persist diagnosis for case ${caseId}:`, e);
      // We don't fail the operation strictly, but in production we'd want strict guarantees.
    }

    return {
      success: true,
      data: diagnosis,
      model: rawResult.model,
      promptVersion: '1.0.0',
      latencyMs: rawResult.latencyMs
    };
  }
}
