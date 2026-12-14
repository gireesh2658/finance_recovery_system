import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AgentOrchestrator } from './index';
import { StateMachineService } from '../state/service';
import { ReasonerService } from '../reasoner/service';
import { RecoveryToolExecutor } from '../tools';
import { OutcomeVerifier } from '../verifier/index';
import { OpenRouterReasonerProvider } from '../reasoner/openrouter-provider';

const prisma = new PrismaClient();

describe('Shadow Mode processCase() Integration', () => {
  let caseId: string;
  let customerId: string;
  let orchestrator: AgentOrchestrator;
  
  const originalEnv = process.env;

  beforeEach(async () => {
    process.env = { ...originalEnv, OPENROUTER_API_KEY: 'mock-key', OPENROUTER_MODEL: 'mock-model' };

    await prisma.agentDecision.deleteMany();
    await prisma.auditEvent.deleteMany();
    await prisma.recoveryAttempt.deleteMany();
    await prisma.evidenceEvent.deleteMany();
    await prisma.recoveryCase.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.customer.deleteMany();
    await prisma.policy.deleteMany();

    const stateService = {
      requestTransition: vi.fn().mockImplementation(async (_cId, _from, to, _r, _payload) => ({
        success: true,
        nextState: to
      }))
    } as unknown as StateMachineService;
    
    // Mock legacy provider to return RETRY_PAYMENT
    const mockLegacyProvider = {
      reason: vi.fn().mockResolvedValue({
        diagnosisCode: 'MOCKED',
        diagnosisSummary: 'Mocked',
        diagnosisConfidence: 1.0,
        recommendedAction: 'RETRY_PAYMENT',
        recommendationConfidence: 1.0,
        recommendationReason: 'mock',
        alternativeActions: [],
        escalationRecommendation: false
      }),
      probe: vi.fn().mockResolvedValue({ status: 'AVAILABLE' })
    };
    const reasonerService = new ReasonerService(prisma, mockLegacyProvider);
    const toolExecutor = new RecoveryToolExecutor(prisma);
    const verifier = new OutcomeVerifier(prisma);
    vi.spyOn(verifier, 'verify').mockResolvedValue({
      outcome: 'RECOVERED',
      verified: true,
      reason: 'mock',
      paymentStatus: 'SUCCESS',
      amountRecovered: 5000,
      metadata: {}
    });

    orchestrator = new AgentOrchestrator(
      prisma,
      stateService,
      reasonerService,
      toolExecutor,
      verifier
    );

    const customer = await prisma.customer.create({
      data: {
        externalId: `shadow_cust_${Date.now()}`,
        name: 'Shadow Customer',
        email: `shadow_${Date.now()}@test.com`
      }
    });
    customerId = customer.id;

    // Legacy SOP
    await prisma.policy.create({
      data: {
        name: 'SOP',
        ruleType: 'STANDARD_OPERATING_PROCEDURE',
        description: 'SOP',
        isActive: true,
        priority: 100,
        conditions: JSON.stringify({
          policyVersion: '1.0',
          rules: [{ failureCategory: 'ANY', appropriateActions: ['RETRY_PAYMENT'] }]
        })
      }
    });

    // Dynamic Policy that explicitly DENIES RETRY_PAYMENT (deliberate mismatch to verify shadow behavior)
    await prisma.policy.create({
      data: {
        name: 'DYN_DENY_RETRY',
        description: 'Dynamic explicit deny to trigger shadow mismatch',
        ruleType: 'DYNAMIC_BUSINESS_RULE',
        isActive: true,
        priority: 50,
        version: '1.0.0',
        effectiveFrom: new Date(),
        appliesToAction: 'RETRY_PAYMENT',
        effect: 'DENY',
        conditions: JSON.stringify({
          field: 'diagnosis.category',
          operator: 'equals',
          value: 'INSUFFICIENT_FUNDS' // Matches mock AI inference
        })
      }
    });

    const payment = await prisma.payment.create({
      data: {
        externalId: `shadow_pay_${Date.now()}`,
        customerId,
        amount: 5000,
        method: 'CARD',
        status: 'FAILED',
        failureCode: 'UNKNOWN',
        failureReason: 'Unknown',
        attemptedAt: new Date(),
        gatewayResponse: JSON.stringify({ error_code: 'card_declined' })
      }
    });

    const recCase = await prisma.recoveryCase.create({
      data: {
        paymentId: payment.id,
        customerId,
        amountAtRisk: 5000,
        status: 'DETECTED',
        attemptCount: 0
      }
    });
    caseId = recCase.id;
  });

  afterAll(async () => {
    process.env = originalEnv;
    await prisma.$disconnect();
  });

  let diagnoseSpy: any;
  let planSpy: any;
  let toolSpy: any;

  beforeAll(() => {
    diagnoseSpy = vi.spyOn(OpenRouterReasonerProvider.prototype, 'diagnose').mockImplementation(async () => {
      return {
        rawJson: { diagnosisCategory: 'INSUFFICIENT_FUNDS', confidence: 0.95, supportingEvidence: [], explanation: 'mock' },
        model: 'mock',
        latencyMs: 10
      };
    });

    planSpy = vi.spyOn(OpenRouterReasonerProvider.prototype, 'plan').mockImplementation(async () => {
      return {
        rawJson: {
          outcome: 'PLAN',
          steps: [{ stepNumber: 1, action: 'RETRY_PAYMENT', rationale: 'mock', supportingEvidence: [], expectedOutcome: 'mock' }],
          fallbackStrategies: [],
          stopConditions: []
        },
        model: 'mock',
        latencyMs: 10
      };
    });
  });

  afterAll(() => {
    diagnoseSpy.mockRestore();
    planSpy.mockRestore();
  });

  it('Evaluates shadow dynamic policy safely without interrupting legacy execution', async () => {
    // We expect the legacy engine to APPROVE RETRY_PAYMENT because no legacy policy DENIES it (fail-open)
    // We expect the dynamic engine to DENY it because of DYN_DENY_RETRY
    // So there should be an EXPECTED_BUSINESS_DIFFERENCE in AuditEvent.
    
    // We mock tool execution to just return success to finish the orchestrator loop cleanly
    toolSpy = vi.spyOn(RecoveryToolExecutor.prototype, 'retryPayment').mockResolvedValue({ success: true, outcome: 'SUCCESS', actionType: 'RETRY_PAYMENT', caseId: 'case', paymentId: 'pay', message: 'mock', executionDurationMs: 10, metadata: {} });
    
    const result = await orchestrator.processCase(caseId);

    // Legacy execution continued! (Proves shadow mode did not block)
    expect(toolSpy).toHaveBeenCalled();
    expect(result.finalState).toBe('RECOVERED'); // Finished successfully via legacy path

    // Now wait for the shadow audit event to verify it didn't crash
    const shadowEvent = await prisma.auditEvent.findFirst({
      where: {
        caseId,
        eventType: 'AUTHORIZATION_SHADOW_COMPARISON'
      }
    });

    expect(shadowEvent).not.toBeNull();
    
    const details = JSON.parse(shadowEvent!.details);
    console.log('AUDIT DETAILS:', details);

    // Verify it audited both the dynamic result and safety result
    expect(details.proposedAction).toBe('RETRY_PAYMENT');
    expect(details.legacyAllowed).toBe(true); // From the fallback ALLOWED_ACTIONS logic
    expect(details.newOutcome).toBe('DENY'); // Because we seeded a FRAUD_RISK DENY rule in the test setup
    expect(details.safetyResult.allowed).toBe(true);
    expect(details.mismatchCategory).toBe('EXPECTED_BUSINESS_DIFFERENCE');
    expect(details.businessResult.policiesConsidered).toBeGreaterThan(0);
    expect(details.businessResult.policiesMatched.length).toBe(1);

    toolSpy.mockRestore();
  });
});
