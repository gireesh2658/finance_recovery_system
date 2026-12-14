import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AgentOrchestrator } from './index';
import { StateMachineService } from '../state/service';
import { ReasonerService } from '../reasoner/service';
import { RecoveryToolExecutor } from '../tools';
import { OutcomeVerifier } from '../verifier/index';
import { OpenRouterReasonerProvider } from '../reasoner/openrouter-provider';

const prisma = new PrismaClient();

describe('Planner Runtime Integration', () => {
  let caseId: string;
  let customerId: string;
  let orchestrator: AgentOrchestrator;
  let toolExecutor: RecoveryToolExecutor;
  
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
    
    toolExecutor = new RecoveryToolExecutor(prisma);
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
        externalId: `plan_int_cust_${Date.now()}`,
        name: 'Plan Int Customer',
        email: `plan_int_${Date.now()}@test.com`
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

    const payment = await prisma.payment.create({
      data: {
        externalId: `pay_plan_test_${Date.now()}`,
        customerId,
        amount: 5000,
        method: 'CARD',
        status: 'FAILED',
        failureCode: 'UNKNOWN',
        failureReason: 'Derived as unknown',
        attemptedAt: new Date(),
        gatewayResponse: JSON.stringify({
          error_code: 'gateway_timeout',
          status: 'timeout',
          retryable: true
        })
      }
    });

    const recCase = await prisma.recoveryCase.create({
      data: {
        paymentId: payment.id,
        customerId,
        amountAtRisk: 5000,
        status: 'DETECTED',
        attemptCount: 1 // Simulate that an attempt already happened
      }
    });
    caseId = recCase.id;

    // Seed previous failed attempt
    await prisma.recoveryAttempt.create({
      data: {
        caseId,
        attemptNumber: 1,
        actionType: 'RETRY_PAYMENT',
        actionInput: '{}',
        actionOutput: JSON.stringify({ success: false, reason: 'Failed again' }),
        status: 'FAILED',
        policyCheckPassed: true,
        executionDurationMs: 100
      }
    });
  });

  afterAll(async () => {
    process.env = originalEnv;
    await prisma.$disconnect();
  });

  let diagnoseSpy: any;
  let planSpy: any;
  let toolSpy: any;

  beforeAll(() => {
    // Mock diagnosis to return TRANSIENT_GATEWAY_FAILURE
    diagnoseSpy = vi.spyOn(OpenRouterReasonerProvider.prototype, 'diagnose').mockImplementation(async (prompt: string) => {
      const match = prompt.match(/observationId":\s*"([^"]+)"/);
      const obsId = match ? match[1] : 'unknown';
      return {
        rawJson: {
          diagnosisCategory: 'TRANSIENT_GATEWAY_FAILURE',
          confidence: 0.95,
          supportingEvidence: [obsId],
          explanation: 'Inferred from mock model'
        },
        model: 'mock-integration-model',
        latencyMs: 10
      };
    });

    // Mock planner to return a SEND_PAYMENT_LINK plan
    planSpy = vi.spyOn(OpenRouterReasonerProvider.prototype, 'plan').mockImplementation(async (prompt: string) => {
      const match = prompt.match(/observationId":\s*"([^"]+)"/);
      const obsId = match ? match[1] : 'unknown';
      return {
        rawJson: {
          outcome: 'PLAN',
          steps: [
            {
              stepNumber: 1,
              action: 'SEND_PAYMENT_LINK',
              rationale: 'RETRY_PAYMENT already failed. Better send a link.',
              supportingEvidence: [obsId],
              expectedOutcome: 'Customer pays via link'
            }
          ],
          fallbackStrategies: [],
          stopConditions: ['Customer explicitly refuses']
        },
        model: 'mock-planner-model',
        latencyMs: 20
      };
    });

  });

  afterAll(() => {
    diagnoseSpy.mockRestore();
    planSpy.mockRestore();
  });

  it('proposes SEND_PAYMENT_LINK but DOES NOT execute it', async () => {
    // Spy on the tool executor to ensure SEND_PAYMENT_LINK is NOT called by the planner
    toolSpy = vi.spyOn(toolExecutor, 'generatePaymentLink');

    // Run orchestrator
    await orchestrator.processCase(caseId);

    // 1. Verify Diagnosis was persisted
    const diagDecision = await prisma.agentDecision.findFirst({
      where: { caseId, step: 'DIAGNOSIS' }
    });
    expect(diagDecision).toBeDefined();

    // 2. Verify Recovery Plan was persisted
    const planDecision = await prisma.agentDecision.findFirst({
      where: { caseId, step: 'RECOVERY_PLAN' }
    });
    expect(planDecision).toBeDefined();
    const parsedPlan = JSON.parse(planDecision!.decision);
    expect(parsedPlan.outcome).toBe('PLAN');
    expect(parsedPlan.steps[0].action).toBe('SEND_PAYMENT_LINK');

    // 3. Verify SEND_PAYMENT_LINK was NOT executed (legacy reasoner still proposes RETRY_PAYMENT)
    expect(toolSpy).not.toHaveBeenCalled();

    // 4. Verify Payment state remains unchanged
    const p = await prisma.payment.findFirst({ where: { customerId } });
    expect(p?.status).toBe('FAILED');
    
    // Check that we didn't add a new SEND_PAYMENT_LINK attempt
    const attempts = await prisma.recoveryAttempt.findMany({ where: { caseId } });
    const sendLinkAttempt = attempts.find(a => a.actionType === 'SEND_PAYMENT_LINK');
    expect(sendLinkAttempt).toBeUndefined(); // Because legacy fallback executed RETRY_PAYMENT

    toolSpy.mockRestore();
  });
});
