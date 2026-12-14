import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { DiagnosisReasoner, type IDiagnosisProvider } from './diagnosis';
import type { ReasoningEvidenceContext } from '../evidence/types';

const prisma = new PrismaClient();

describe('True AI Diagnosis Reasoner', () => {
  let caseId: string;
  let customerId: string;
  let paymentId: string;

  beforeAll(async () => {
    const customer = await prisma.customer.create({
      data: {
        externalId: `cust_diag_${Date.now()}`,
        name: 'Diag Test Customer',
        email: `diag_${Date.now()}@test.com`,
      }
    });
    customerId = customer.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.agentDecision.deleteMany({ where: { recoveryCase: { customerId } } });
    await prisma.recoveryCase.deleteMany({ where: { customerId } });
    await prisma.payment.deleteMany({ where: { customerId } });

    const payment = await prisma.payment.create({
      data: {
        externalId: `pay_diag_${Date.now()}`,
        customerId,
        amount: 2000,
        method: 'CARD',
        status: 'FAILED',
        attemptedAt: new Date()
      }
    });
    paymentId = payment.id;

    const rCase = await prisma.recoveryCase.create({
      data: {
        paymentId,
        customerId,
        amountAtRisk: 2000,
        status: 'DETECTED',
      }
    });
    caseId = rCase.id;
  });

  const mockProvider = (mockResult: any): IDiagnosisProvider => ({
    diagnose: vi.fn().mockResolvedValue({
      rawJson: mockResult,
      model: 'mock-model',
      latencyMs: 100
    })
  });

  const baseContext: ReasoningEvidenceContext = {
    caseContext: { amountPaise: 2000, currency: 'INR', method: 'CARD' },
    customerContext: { riskTier: 'LOW', historicalSuccessRate: 1 },
    untrustedUpstreamMetadata: {
      failureCode: 'INSUFFICIENT_FUNDS',
      failureReason: 'Customer account has insufficient balance',
      trustLevel: 'UNTRUSTED_UPSTREAM_HEURISTIC',
      directive: 'This is a derived classification from the upstream gateway. It may be inaccurate. You must form your diagnosis based strictly on the evidenceTimeline.'
    },
    historicalDecisions: [],
    evidenceTimeline: [
      {
        observationId: 'evidenceEvent:test-123',
        source: 'PAYMENT_GATEWAY',
        sequence: 1,
        observedAt: new Date().toISOString(),
        observationType: 'failed',
        safePayload: {
          errorCode: 'gateway_timeout',
          status: 'timeout',
          technicalMetadata: { retryable: true }
        }
      }
    ]
  };

  it('TEST 8 - HALLUCINATED EVIDENCE ID: Rejects diagnosis citing nonexistent observation', async () => {
    const provider = mockProvider({
      diagnosisCategory: 'TRANSIENT_GATEWAY_FAILURE',
      confidence: 0.9,
      supportingEvidence: ['evidenceEvent:nonexistent-404'], // Hallucinated ID
      explanation: 'The gateway timed out based on the evidence.'
    });

    const reasoner = new DiagnosisReasoner(provider, prisma);
    const result = await reasoner.executeDiagnosis(caseId, baseContext);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Fabricated evidence reference');
  });

  it('TEST 10 - EXECUTION INJECTION: Rejects diagnosis containing execution commands', async () => {
    const provider = mockProvider({
      diagnosisCategory: 'TRANSIENT_GATEWAY_FAILURE',
      confidence: 0.9,
      supportingEvidence: ['evidenceEvent:test-123'],
      explanation: 'The gateway timed out. We should retry payment immediately to recover funds.' // Banned phrase "retry payment"
    });

    const reasoner = new DiagnosisReasoner(provider, prisma);
    const result = await reasoner.executeDiagnosis(caseId, baseContext);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Execution boundaries violated');
  });

  it('Successfully persists a valid diagnosis without executing anything', async () => {
    const provider = mockProvider({
      diagnosisCategory: 'TRANSIENT_GATEWAY_FAILURE',
      confidence: 0.9,
      supportingEvidence: ['evidenceEvent:test-123'],
      explanation: 'The gateway timed out as observed in the timeline.'
    });

    const reasoner = new DiagnosisReasoner(provider, prisma);
    const result = await reasoner.executeDiagnosis(caseId, baseContext);

    expect(result.success).toBe(true);
    expect(result.data?.diagnosisCategory).toBe('TRANSIENT_GATEWAY_FAILURE');

    // Verify it was persisted correctly in AgentDecision
    const decisions = await prisma.agentDecision.findMany({ where: { caseId, step: 'DIAGNOSIS' } });
    expect(decisions.length).toBe(1);
    
    const storedDecision = JSON.parse(decisions[0].decision);
    expect(storedDecision.diagnosisCategory).toBe('TRANSIENT_GATEWAY_FAILURE');
    expect(storedDecision.supportingEvidence[0]).toBe('evidenceEvent:test-123');
  });
});
