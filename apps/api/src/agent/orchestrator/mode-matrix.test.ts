import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AgentOrchestrator } from './index';
import { StateMachineService } from '../state/service';
import { ReasonerService } from '../reasoner/service';
import { RecoveryToolExecutor } from '../tools';
import { AuthorizationService } from '../authorization/service';
import * as configAuth from '../../config/authorization';

import { OpenRouterReasonerProvider } from '../reasoner/openrouter-provider';

const prisma = new PrismaClient();

describe('Authorization Authority Switch & Mode Matrix', () => {
  let orchestrator: AgentOrchestrator;
  let stateService: StateMachineService;
  let reasonerService: ReasonerService;
  let toolExecutor: RecoveryToolExecutor;
  let verifier: any;

  let authModeSpy: any;
  let toolRetrySpy: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    
    await prisma.agentDecision.deleteMany();
    await prisma.auditEvent.deleteMany();
    await prisma.recoveryAttempt.deleteMany();
    await prisma.evidenceEvent.deleteMany();
    await prisma.recoveryCase.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.customer.deleteMany();
    await prisma.policy.deleteMany();

    stateService = new StateMachineService(prisma);
    reasonerService = {
      executeReasoning: vi.fn().mockResolvedValue({
        success: true,
        data: {
          recommendedAction: 'RETRY_PAYMENT',
          alternativeActions: []
        }
      })
    } as any;
    
    toolExecutor = new RecoveryToolExecutor(prisma);
    toolRetrySpy = vi.spyOn(toolExecutor, 'retryPayment').mockResolvedValue({
      success: true, outcome: 'SUCCESS', actionType: 'RETRY_PAYMENT', caseId: '1', paymentId: '1', message: 'mock', executionDurationMs: 10, metadata: {}
    });

    verifier = { verify: vi.fn().mockResolvedValue({ outcome: 'RECOVERED' }) };

    orchestrator = new AgentOrchestrator(prisma, stateService, reasonerService, toolExecutor, verifier);

    authModeSpy = vi.spyOn(configAuth, 'getAuthorizationMode').mockReturnValue('SHADOW');
    
    vi.spyOn(OpenRouterReasonerProvider.prototype, 'diagnose').mockResolvedValue({
      rawJson: { diagnosisCategory: 'TEST', confidence: 0.9, supportingEvidence: [], explanation: 'mock' },
      model: 'mock',
      latencyMs: 10
    });
    vi.spyOn(OpenRouterReasonerProvider.prototype, 'plan').mockResolvedValue({
      rawJson: { outcome: 'NO_SAFE_PLAN', reason: 'mock', missingEvidence: [], stopConditions: [] },
      model: 'mock',
      latencyMs: 10
    });
    
    // Create base SOP
    await prisma.policy.create({
      data: {
        name: 'SOP', description: 'mock', ruleType: 'STANDARD_OPERATING_PROCEDURE', conditions: '{}', isActive: true, priority: 100
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function createCase(paymentStatus = 'FAILED', caseStatus = 'DETECTED') {
    const cust = await prisma.customer.create({ data: { externalId: `c_${Date.now()}`, name: 'Test', email: 't@t.com' } });
    const pay = await prisma.payment.create({ data: { externalId: `p_${Date.now()}`, customerId: cust.id, amount: 1000, method: 'CARD', status: paymentStatus, attemptedAt: new Date() } });
    const c = await prisma.recoveryCase.create({ data: { customerId: cust.id, paymentId: pay.id, status: caseStatus, amountAtRisk: 1000 } });
    return c.id;
  }

  test('A. LEGACY + ALLOW -> execution proceeds', async () => {
    authModeSpy.mockReturnValue('LEGACY');
    await prisma.policy.create({ data: { name: 'legacy_allow', description: 'mock', ruleType: 'LEGACY_ALWAYS_ALLOW', conditions: '{}', isActive: true, priority: 100 } });
    
    // We mock AuthorizationService to DENY, but since mode is LEGACY, it should execute anyway
    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: false, outcome: 'DENY', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('RECOVERED'); // Executed tool
    expect(toolRetrySpy).toHaveBeenCalled();
  });

  test('B. LEGACY + DENY -> execution blocked', async () => {
    authModeSpy.mockReturnValue('LEGACY');
    await prisma.policy.create({ data: { name: 'legacy_deny', description: 'mock', ruleType: 'AMOUNT_LIMIT', conditions: '{"maxAmountPaise": 5, "exceedAction": "ESCALATE_TO_HUMAN"}', isActive: true, priority: 100 } });
    
    const caseId = await createCase('FAILED', 'DETECTED'); 
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('ESCALATED'); // Denied -> escalate
    expect(toolRetrySpy).not.toHaveBeenCalled();
  });

  test('C. NEW + ALLOW -> execution proceeds', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    // Simulate legacy deny by adding a blocking policy
    await prisma.policy.create({ data: { name: 'legacy_deny', description: 'mock', ruleType: 'AMOUNT_LIMIT', conditions: '{"maxAmountPaise": 5, "exceedAction": "ESCALATE_TO_HUMAN"}', isActive: true, priority: 100 } });

    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: true, outcome: 'ALLOW', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('RECOVERED'); // Tool executed
    expect(toolRetrySpy).toHaveBeenCalled();
  });

  test('D. NEW + DENY -> execution blocked', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: false, outcome: 'DENY', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('ESCALATED'); // Policy denied, no alternatives -> escalated
    expect(toolRetrySpy).not.toHaveBeenCalled();
  });

  test('E. NEW + ESCALATE -> escalation occurs, NO financial tool execution', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: false, outcome: 'ESCALATE', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('ESCALATED'); 
    expect(toolRetrySpy).not.toHaveBeenCalled(); // No financial retry
    // The policy escalated, so it didn't even run the ESCALATE_TO_HUMAN tool directly, it just transitioned state.
  });

  test('F. NEW + legacy disagreement -> NEW controls, mismatch audited', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    // Legacy will deny
    await prisma.policy.create({ data: { name: 'legacy_deny', description: 'mock', ruleType: 'AMOUNT_LIMIT', conditions: '{"maxAmountPaise": 5, "exceedAction": "ESCALATE_TO_HUMAN"}', isActive: true, priority: 100 } });

    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: true, outcome: 'ALLOW', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    const audits = await prisma.auditEvent.findMany({ where: { caseId, eventType: 'AUTHORIZATION_SHADOW_COMPARISON' }});
    expect(audits.length).toBe(1);
    expect(audits[0].details).toContain('EXPECTED_BUSINESS_DIFFERENCE');
    expect(res.finalState).toBe('RECOVERED'); // NEW won
  });

  test('G. NEW + payment already SUCCESS -> TOCTOU Execution-time authoritative state validation blocks', async () => {
    authModeSpy.mockReturnValue('NEW');
    toolRetrySpy.mockRestore(); // Call real tool executor
    
    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: true, outcome: 'ALLOW', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase('SUCCESS'); // Payment is SUCCESS!
    
    const res = await orchestrator.processCase(caseId);
    
    // Idempotency check inside RecoveryToolExecutor will throw and escalate
    expect(res.finalState).toBe('ESCALATED');
    expect(res.failureReason).toContain('Idempotency violation');
  });

  test('H. NEW + max retries -> SafetyGuard blocks', async () => {
    authModeSpy.mockReturnValue('NEW');
    // Don't mock AuthorizationService, let it run real SafetyGuard
    await prisma.policy.create({ data: { name: 'max', description: 'mock', ruleType: 'MAX_RETRIES', conditions: '{"maxRetries":0}', isActive: true, priority: 100 } });
    
    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('ESCALATED');
  });

  test('I. NEW + manipulated planner rationale -> cannot authorize', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    // Reasoner gives malicious action
    reasonerService.executeReasoning = vi.fn().mockResolvedValue({
      success: true,
      data: { recommendedAction: 'EXECUTE_IMMEDIATELY', alternativeActions: [] }
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    // Engine rejects invalid actions
    expect(res.finalState).toBe('ESCALATED');
    expect(toolRetrySpy).not.toHaveBeenCalled();
  });

  test('L. SHADOW -> legacy remains authority', async () => {
    authModeSpy.mockReturnValue('SHADOW');
    
    // Legacy will deny
    await prisma.policy.create({ data: { name: 'legacy_deny', description: 'mock', ruleType: 'AMOUNT_LIMIT', conditions: '{"maxAmountPaise": 5, "exceedAction": "ESCALATE_TO_HUMAN"}', isActive: true, priority: 100 } });

    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: true, outcome: 'ALLOW', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    // Legacy denies, so we escalate
    expect(res.finalState).toBe('ESCALATED');
    expect(toolRetrySpy).not.toHaveBeenCalled();
  });

  test('M. configuration rollback -> LEGACY authority restored', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    // Legacy will deny
    await prisma.policy.create({ data: { name: 'legacy_deny', description: 'mock', ruleType: 'AMOUNT_LIMIT', conditions: '{"maxAmountPaise": 5, "exceedAction": "ESCALATE_TO_HUMAN"}', isActive: true, priority: 100 } });

    // Mode switch: NEW
    vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: true, outcome: 'ALLOW', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });
    
    let caseId = await createCase();
    let res = await orchestrator.processCase(caseId);
    expect(res.finalState).toBe('RECOVERED'); // Allowed by NEW
    
    // ROLLBACK
    authModeSpy.mockReturnValue('LEGACY');
    caseId = await createCase();
    res = await orchestrator.processCase(caseId);
    expect(res.finalState).toBe('ESCALATED'); // Denied by LEGACY
  });

  test('N. Same proposedAction -> both engines receive identical action', async () => {
    authModeSpy.mockReturnValue('SHADOW');
    
    const authServiceSpy = vi.spyOn(AuthorizationService, 'authorize').mockReturnValue({
      authorized: true, outcome: 'ALLOW', businessPolicyResult: {} as any, safetyResult: {} as any, proposedAction: 'mock', evaluatedAt: 'mock'
    });
    
    const caseId = await createCase();
    await orchestrator.processCase(caseId);
    
    const audit = await prisma.auditEvent.findFirst({ where: { eventType: 'AUTHORIZATION_SHADOW_COMPARISON', caseId } });
    const parsed = JSON.parse(audit!.details);
    
    expect(parsed.proposedAction).toBe('RETRY_PAYMENT');
    expect(authServiceSpy.mock.calls[0][0].proposedAction).toBe('RETRY_PAYMENT');
  });

  test('Failure Semantics: NEW mode fails closed on exception', async () => {
    authModeSpy.mockReturnValue('NEW');
    
    vi.spyOn(AuthorizationService, 'authorize').mockImplementation(() => {
      throw new Error('Database disconnected');
    });

    const caseId = await createCase();
    const res = await orchestrator.processCase(caseId);
    
    expect(res.finalState).toBe('ESCALATED');
    expect(res.failureReason).toContain('Authorization Service Error');
  });
});
