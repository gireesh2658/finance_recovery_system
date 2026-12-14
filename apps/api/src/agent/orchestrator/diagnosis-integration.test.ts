import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AgentOrchestrator } from './index';
import { StateMachineService } from '../state/service';
import { ReasonerService } from '../reasoner/service';
import { RecoveryToolExecutor } from '../tools';
import { OutcomeVerifier } from '../verifier/index';
import { OpenRouterReasonerProvider } from '../reasoner/openrouter-provider';

// We want the real orchestrator, but we mock the legacy ReasonerService 
// so we don't spend unnecessary LLM budget on the old lookup logic 
// when we are just testing the new DiagnosisReasoner integration.
// Wait, the test needs to use the real OpenRouterReasonerProvider for the new True Diagnosis.
// We'll let the new DiagnosisReasoner hit the LLM (or mock it if we want it isolated, but 
// the prompt asks for a "real processCase() test", which implies a true integration test).
// To keep things deterministic and not exhaust API budgets in CI, we'll mock the provider 
// inside the test but ensure it's hit via processCase.
// Actually, OpenRouterReasonerProvider relies on env vars. Let's provide a mock implementation
// just for this suite to assert it gets called with the right evidence context.

const prisma = new PrismaClient();

describe('Diagnosis Runtime Integration', () => {
  let caseIdWithWrongLabel: string;
  let caseIdWithNoLabel: string;
  let customerId: string;
  let orchestrator: AgentOrchestrator;
  
  const originalEnv = process.env;

  beforeEach(async () => {
    // Provide mock env vars to pass the provider constructor checks
    process.env = { ...originalEnv, OPENROUTER_API_KEY: 'mock-key', OPENROUTER_MODEL: 'mock-model' };

    await prisma.agentDecision.deleteMany();
    await prisma.auditEvent.deleteMany();
    await prisma.recoveryAttempt.deleteMany();
    await prisma.evidenceEvent.deleteMany();
    await prisma.recoveryCase.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.customer.deleteMany();
    await prisma.policy.deleteMany();

    // Setup core services
    const stateService = new StateMachineService(prisma);
    
    // Mock the legacy reasoner so it doesn't do real LLM calls for the old action logic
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

    orchestrator = new AgentOrchestrator(
      prisma,
      stateService,
      reasonerService,
      toolExecutor,
      verifier
    );

    // Seed Data
    const customer = await prisma.customer.create({
      data: {
        externalId: `diag_int_cust_${Date.now()}`,
        name: 'Diag Int Customer',
        email: `diag_int_${Date.now()}@test.com`
      }
    });
    customerId = customer.id;

    // Seed SOP so processCase doesn't abort
    await prisma.policy.create({
      data: {
        name: 'SOP',
        ruleType: 'STANDARD_OPERATING_PROCEDURE',
        description: 'SOP',
        isActive: true,
        priority: 100,
        conditions: JSON.stringify({
          policyVersion: '1.0',
          rules: [
            {
              failureCategory: 'ANY',
              guidance: 'mock',
              appropriateActions: ['RETRY_PAYMENT']
            }
          ]
        })
      }
    });

    // 1. Wrong Label Case
    const wrongLabelPayment = await prisma.payment.create({
      data: {
        externalId: `pay_wrong_label_${Date.now()}`,
        customerId,
        amount: 5000,
        method: 'CARD',
        status: 'FAILED',
        failureCode: 'INSUFFICIENT_FUNDS', // The WRONG label
        failureReason: 'Derived as insufficient funds',
        attemptedAt: new Date(),
        gatewayResponse: JSON.stringify({
          error_code: 'gateway_timeout', // The REAL evidence
          status: 'timeout',
          retryable: true
        })
      }
    });

    const wrongLabelCase = await prisma.recoveryCase.create({
      data: {
        paymentId: wrongLabelPayment.id,
        customerId,
        amountAtRisk: 5000,
        status: 'DETECTED'
      }
    });
    caseIdWithWrongLabel = wrongLabelCase.id;

    // 2. No Label Case
    const noLabelPayment = await prisma.payment.create({
      data: {
        externalId: `pay_no_label_${Date.now()}`,
        customerId,
        amount: 5000,
        method: 'CARD',
        status: 'FAILED',
        failureCode: null, // No label at all
        failureReason: null,
        attemptedAt: new Date(),
        gatewayResponse: JSON.stringify({
          error_code: 'card_declined',
          status: 'declined',
          bankCode: '51' // Typical for insufficient funds
        })
      }
    });

    const noLabelCase = await prisma.recoveryCase.create({
      data: {
        paymentId: noLabelPayment.id,
        customerId,
        amountAtRisk: 5000,
        status: 'DETECTED'
      }
    });
    caseIdWithNoLabel = noLabelCase.id;
  });

  afterAll(async () => {
    process.env = originalEnv;

    // Teardown
    await prisma.auditEvent.deleteMany({});
    await prisma.agentDecision.deleteMany({});
    await prisma.recoveryAttempt.deleteMany({});
    await prisma.evidenceEvent.deleteMany({});
    await prisma.recoveryCase.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.policy.deleteMany({});
    await prisma.customer.deleteMany({});
    await prisma.$disconnect();
  });

  // Since we don't want to make actual API calls to OpenRouter in CI without a key,
  // we will mock the OpenRouterReasonerProvider prototype for this test suite
  // to return a deterministically verifiable output based on the prompt it receives.
  let diagnoseSpy: any;

  beforeAll(() => {
    diagnoseSpy = vi.spyOn(OpenRouterReasonerProvider.prototype, 'diagnose').mockImplementation(async (prompt: string) => {
      // Very basic mock heuristic to simulate model inference
      let cat = 'UNKNOWN';
      if (prompt.includes('gateway_timeout')) {
        cat = 'TRANSIENT_GATEWAY_FAILURE';
      } else if (prompt.includes('card_declined')) {
        cat = 'INSUFFICIENT_FUNDS'; // We infer from bankCode 51 implicitly in the prompt
      }

      // We extract the exact evidence ID passed to the prompt to prove provenance
      const match = prompt.match(/observationId":\s*"([^"]+)"/);
      const obsId = match ? match[1] : 'unknown';

      return {
        rawJson: {
          diagnosisCategory: cat,
          confidence: 0.95,
          supportingEvidence: [obsId],
          explanation: 'Inferred from mock model'
        },
        model: 'mock-integration-model',
        latencyMs: 10
      };
    });

    vi.spyOn(OpenRouterReasonerProvider.prototype, 'plan').mockResolvedValue({
      rawJson: { outcome: 'NO_SAFE_PLAN', reason: 'mock', missingEvidence: [], stopConditions: [] },
      model: 'mock',
      latencyMs: 10
    });
  });

  afterAll(() => {
    diagnoseSpy.mockRestore();
  });

  it('MOST IMPORTANT NEGATIVE RUNTIME TEST: Diagnosis disagrees with wrong failureCode', async () => {
    // Process the case via the orchestrator
    await orchestrator.processCase(caseIdWithWrongLabel);

    // Assert that a Diagnosis decision was persisted
    const decisions = await prisma.agentDecision.findMany({
      where: { caseId: caseIdWithWrongLabel, step: 'DIAGNOSIS' },
      orderBy: { createdAt: 'desc' }
    });

    expect(decisions.length).toBeGreaterThan(0);
    // Find the true diagnosis record (not the legacy one)
    const trueDiag = decisions.find(d => {
      try {
        const parsed = JSON.parse(d.decision);
        return parsed.diagnosisCategory !== undefined;
      } catch (e) {
        return false;
      }
    });

    expect(trueDiag).toBeDefined();
    const latestDiag = trueDiag!;

    const diagParsed = JSON.parse(latestDiag.decision);
    
    // The payment explicitly had failureCode = INSUFFICIENT_FUNDS
    // The prompt contained the evidence of gateway_timeout
    // The persisted diagnosis should be TRANSIENT_GATEWAY_FAILURE
    expect(diagParsed.diagnosisCategory).toBe('TRANSIENT_GATEWAY_FAILURE');
    
    // Verify context captures the conflicting reality
    const contextParsed = JSON.parse(latestDiag.inputContext);
    expect(contextParsed.untrustedUpstreamMetadata.failureCode).toBe('INSUFFICIENT_FUNDS');
    
    // Verify we didn't break the existing orchestrator flow. The legacy ReasonerService
    // also persists its result as step: 'DIAGNOSIS'. Due to reassessment loops, there will be multiple pairs.
    expect(decisions.length).toBeGreaterThanOrEqual(2);

    // Also verify the case advanced through the orchestrator
    const updatedCase = await prisma.recoveryCase.findUnique({ where: { id: caseIdWithWrongLabel } });
    expect(updatedCase?.status).not.toBe('DETECTED');
    expect(updatedCase?.status).not.toBe('DIAGNOSING');
  });

  it('NO-LABEL RUNTIME TEST: Diagnoses correctly when schema permits null failureCode', async () => {
    await orchestrator.processCase(caseIdWithNoLabel);

    const decisions = await prisma.agentDecision.findMany({
      where: { caseId: caseIdWithNoLabel, step: 'DIAGNOSIS' },
      orderBy: { createdAt: 'desc' }
    });

    expect(decisions.length).toBeGreaterThan(0);
    // Find the true diagnosis record (not the legacy one)
    const trueDiag = decisions.find(d => {
      try {
        const parsed = JSON.parse(d.decision);
        return parsed.diagnosisCategory !== undefined;
      } catch (e) {
        return false;
      }
    });

    expect(trueDiag).toBeDefined();
    const latestDiag = trueDiag!;

    const diagParsed = JSON.parse(latestDiag.decision);
    
    // The mock LLM inferred INSUFFICIENT_FUNDS from card_declined despite null failureCode
    expect(diagParsed.diagnosisCategory).toBe('INSUFFICIENT_FUNDS');

    const contextParsed = JSON.parse(latestDiag.inputContext);
    expect(contextParsed.untrustedUpstreamMetadata.failureCode).toBe('UNKNOWN'); // The timeline builder maps null to UNKNOWN safely
  });
});
