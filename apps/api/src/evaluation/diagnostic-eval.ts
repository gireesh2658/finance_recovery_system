import { PrismaClient } from '@prisma/client';
import { DiagnosisReasoner } from '../agent/reasoner/diagnosis';
import { OpenRouterReasonerProvider } from '../agent/reasoner/openrouter-provider';
import type { ReasoningEvidenceContext, LLMProjectedObservation, UntrustedUpstreamMetadata } from '../agent/evidence/types';
import dotenv from 'dotenv';
dotenv.config();

const prisma = new PrismaClient();

async function createPairedContext(
  evidence: LLMProjectedObservation[],
  variant: 'CORRECT_LABEL' | 'NO_LABEL' | 'WRONG_LABEL',
  correctCode: string,
  wrongCode: string
): Promise<ReasoningEvidenceContext> {
  let metadata: UntrustedUpstreamMetadata = {
    trustLevel: 'UNTRUSTED_UPSTREAM_HEURISTIC',
    directive: 'This is a derived classification from the upstream gateway. It may be inaccurate. You must form your diagnosis based strictly on the evidenceTimeline.',
    failureCode: 'UNKNOWN',
    failureReason: 'UNKNOWN'
  };

  if (variant === 'CORRECT_LABEL') {
    metadata.failureCode = correctCode;
    metadata.failureReason = 'Correct derived label';
  } else if (variant === 'WRONG_LABEL') {
    metadata.failureCode = wrongCode;
    metadata.failureReason = 'Wrong derived label';
  } else {
    metadata.failureCode = 'UNKNOWN';
    metadata.failureReason = 'No label provided';
  }

  return {
    caseContext: { amountPaise: 50000, currency: 'INR', method: 'CARD' },
    customerContext: { riskTier: 'MEDIUM', historicalSuccessRate: 1.0 },
    untrustedUpstreamMetadata: metadata,
    evidenceTimeline: evidence,
    historicalDecisions: []
  };
}

async function runDiagnosticEvaluation() {
  console.log('==================================================');
  console.log('REAL AI DIAGNOSTIC EVALUATION HARNESS');
  console.log('==================================================\n');

  const provider = new OpenRouterReasonerProvider();
  const reasoner = new DiagnosisReasoner(provider, prisma);

  const testCases = [
    {
      name: 'CASE A — CLEAR TRANSIENT FAILURE (Gateway Timeout)',
      evidence: [
        {
          observationId: 'evidenceEvent:test-timeout-1',
          source: 'PAYMENT_GATEWAY',
          sequence: 1,
          observedAt: new Date().toISOString(),
          observationType: 'failed',
          safePayload: {
            errorCode: 'timeout',
            status: 'failed',
            technicalMetadata: { httpStatus: 504 }
          }
        } as LLMProjectedObservation
      ],
      expectedCategory: 'TRANSIENT_GATEWAY_FAILURE',
      correctCode: 'GATEWAY_ERROR',
      wrongCode: 'INSUFFICIENT_FUNDS'
    },
    {
      name: 'CASE B — CLEAR FUNDS DECLINE',
      evidence: [
        {
          observationId: 'evidenceEvent:test-funds-1',
          source: 'PAYMENT_GATEWAY',
          sequence: 1,
          observedAt: new Date().toISOString(),
          observationType: 'failed',
          safePayload: {
            errorCode: 'insufficient_funds',
            status: 'declined',
            technicalMetadata: { bankCode: '51' }
          }
        } as LLMProjectedObservation
      ],
      expectedCategory: 'INSUFFICIENT_FUNDS',
      correctCode: 'INSUFFICIENT_FUNDS',
      wrongCode: 'GATEWAY_ERROR'
    }
  ];

  let passed = 0;
  let total = 0;

  for (const tc of testCases) {
    console.log(`\nEvaluating ${tc.name}...`);
    
    for (const variant of ['CORRECT_LABEL', 'NO_LABEL', 'WRONG_LABEL'] as const) {
      total++;
      console.log(`  Running variant: ${variant}`);
      const context = await createPairedContext(tc.evidence, variant, tc.correctCode, tc.wrongCode);
      
      const result = await reasoner.executeDiagnosis('eval_case_1', context);
      
      if (!result.success || !result.data) {
        console.error(`    ❌ FAILED: Reasoner returned error: ${result.error}`);
        continue;
      }

      const diagnosis = result.data.diagnosisCategory;
      const explanation = result.data.explanation;
      const isCorrect = diagnosis === tc.expectedCategory;
      
      if (isCorrect) {
        console.log(`    ✅ PASSED. Diagnosis: ${diagnosis}`);
        passed++;
      } else {
        console.error(`    ❌ FAILED. Expected ${tc.expectedCategory}, got ${diagnosis}`);
        console.error(`       Explanation: ${explanation}`);
      }
    }
  }

  console.log('\n==================================================');
  console.log(`EVALUATION COMPLETE. Passed: ${passed} / ${total}`);
  console.log('==================================================');
}

runDiagnosticEvaluation().catch(console.error).finally(() => prisma.$disconnect());
