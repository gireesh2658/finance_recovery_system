import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { AgentOrchestrator } from './index';
import { StateMachineService } from '../state/service';
import { ReasonerService } from '../reasoner/service';
import { RecoveryToolExecutor } from '../tools';
import { OutcomeVerifier } from '../verifier';
import { ORCHESTRATION_CONFIG } from '../../config/orchestration';
import * as diag from '../reasoner/diagnosis';

const prisma = new PrismaClient();

function generateMockPayment(customerId: string, status: string) {
  return {
    externalId: `ext_${Date.now()}_${Math.random()}`,
    customerId,
    amount: 1000,
    status,
    method: 'CARD',
    attemptedAt: new Date()
  };
}

function generateMockCase(paymentId: string, customerId: string) {
  return {
    paymentId,
    customerId,
    amountAtRisk: 1000,
    priority: 'HIGH'
  };
}

describe('Step 13 - Reassessment Architecture Tests', () => {
  let stateService: StateMachineService;
  let reasonerService: ReasonerService;
  let toolExecutor: RecoveryToolExecutor;
  let verifier: OutcomeVerifier;
  let orchestrator: AgentOrchestrator;
  let testPaymentId: string;
  let testCaseId: string;
  let testCustomerId: string;
  
  beforeEach(async () => {
    stateService = new StateMachineService(prisma);
    reasonerService = new ReasonerService(prisma, {} as any); // mocked provider
    toolExecutor = new RecoveryToolExecutor(prisma);
    verifier = new OutcomeVerifier(prisma);
    orchestrator = new AgentOrchestrator(prisma, stateService, reasonerService, toolExecutor, verifier);

    vi.spyOn(diag.DiagnosisReasoner.prototype, 'executeDiagnosis').mockImplementation(async () => {
      return { success: true, data: { diagnosisCategory: 'TEST', confidence: 1, explanation: 'Test', supportingEvidence: [] }, model: 'test', promptVersion: '1', latencyMs: 1 };
    });

    const plannerModule = await import('../reasoner/planner/index');
    vi.spyOn(plannerModule.RecoveryPlanningReasoner.prototype, 'executePlanning').mockImplementation(async () => {
      return { success: true, data: { primaryAction: 'TEST', fallbackActions: [] }, model: 'test', promptVersion: '1', latencyMs: 1 } as any;
    });

    // Setup basic records
    const cust = await prisma.customer.create({
      data: { id: `cust_${Date.now()}_${Math.random()}`, externalId: `ext_cust_${Date.now()}`, name: 'Test User', email: 'test@example.com' }
    });
    testCustomerId = cust.id;

    const p = await prisma.payment.create({
      data: generateMockPayment(cust.id, 'FAILED')
    });
    testPaymentId = p.id;

    const c = await prisma.recoveryCase.create({
      data: {
        ...generateMockCase(p.id, cust.id),
        status: 'VERIFYING',
        reassessmentCount: 0,
        attemptCount: 1
      }
    });
    testCaseId = c.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // Teardown
    await prisma.agentDecision.deleteMany({ where: { caseId: testCaseId } });
    await prisma.auditEvent.deleteMany({ where: { caseId: testCaseId } });
    await prisma.evidenceEvent.deleteMany({ where: { caseId: testCaseId } });
    await prisma.recoveryAttempt.deleteMany({ where: { caseId: testCaseId } });
    await prisma.recoveryCase.deleteMany({ where: { id: testCaseId } });
    await prisma.payment.deleteMany({ where: { id: testPaymentId } });
    await prisma.customer.deleteMany({ where: { id: testCustomerId } });
  });

  async function mockAttempt(status: 'SUCCESS' | 'FAILED' = 'FAILED', actionType: any = 'RETRY_PAYMENT') {
    return prisma.recoveryAttempt.create({
      data: {
        caseId: testCaseId,
        attemptNumber: 1,
        actionType,
        actionInput: JSON.stringify({}),
        status: 'COMPLETED',
        actionOutput: JSON.stringify({
          success: status === 'SUCCESS',
          paymentId: testPaymentId,
          actionType,
          executedAt: new Date().toISOString()
        })
      }
    });
  }

  it('L. Crash after EvidenceEvent persistence -> external state changes -> append new observation without overwriting', async () => {
    const attempt = await mockAttempt('FAILED', 'RETRY_PAYMENT');
    
    await prisma.evidenceEvent.create({
      data: {
        caseId: testCaseId,
        sourceEventId: `verify_${attempt.id}_FAILED`,
        source: 'VERIFIER',
        eventType: 'VERIFICATION_COMPLETED',
        payload: JSON.stringify({ outcome: 'RETRY', paymentStatus: 'FAILED', toolSuccess: false }),
        observedAt: new Date(Date.now() - 1000)
      }
    });

    await prisma.payment.update({
      where: { id: testPaymentId },
      data: { status: 'SUCCESS' }
    });

    console.log('[Test L] Pre-process case status:', (await prisma.recoveryCase.findUnique({ where: { id: testCaseId } }))?.status);
    console.log('[Test L] Pre-process payment status:', (await prisma.payment.findUnique({ where: { id: testPaymentId } }))?.status);
    
    await orchestrator.processCase(testCaseId);

    const events = await prisma.evidenceEvent.findMany({ where: { caseId: testCaseId }, orderBy: { observedAt: 'asc' } });
    console.log('[Test L] Evidence Events:', events.map(e => e.sourceEventId));
    expect(events.length).toBe(2);
    expect(events[0].sourceEventId).toBe(`verify_${attempt.id}_FAILED`);
    expect(events[1].sourceEventId).toBe(`verify_${attempt.id}_SUCCESS`);

    const updatedCase = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    console.log('[Test L] Post-process case status:', updatedCase?.status);
    expect(updatedCase?.status).toBe('RECOVERED');
  });

  it('K. Duplicate verifier execution (identical state) -> original payload unchanged (P2002)', async () => {
    const attempt = await mockAttempt('FAILED', 'RETRY_PAYMENT');
    
    // Simulate verifier hitting P2002 by mocking the reasonerService to halt the loop early
    reasonerService.executeReasoning = async () => { return { success: false, error: 'halt' } as any; };
    await orchestrator.processCase(testCaseId);
    
    const eventsBefore = await prisma.evidenceEvent.findMany({ where: { caseId: testCaseId } });
    expect(eventsBefore.length).toBe(1);
    expect(eventsBefore[0].sourceEventId).toBe(`verify_${attempt.id}_FAILED`);

    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'VERIFYING' }
    });

    await orchestrator.processCase(testCaseId);

    const eventsAfter = await prisma.evidenceEvent.findMany({ where: { caseId: testCaseId } });
    expect(eventsAfter.length).toBe(1);
    expect(eventsAfter[0].id).toBe(eventsBefore[0].id); 
  });

  it('A. Normal atomic claim: PENDING/N -> DIAGNOSING/N+1', async () => {
    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'REASSESSMENT_PENDING', reassessmentCount: 0 }
    });

    reasonerService.executeReasoning = async () => { return { success: false, error: 'halt' } as any; };
    
    await orchestrator.processCase(testCaseId);

    const updated = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    expect(updated?.status).toBe('ESCALATED'); // because reasoner failed, it escalates
    expect(updated?.reassessmentCount).toBe(1); // but it did claim!
  });

  it('B. Crash after atomic claim: resume does not increment again', async () => {
    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'DIAGNOSING', reassessmentCount: 1 } 
    });

    reasonerService.executeReasoning = async () => { return { success: false, error: 'halt' } as any; };
    
    await orchestrator.processCase(testCaseId);

    const updated = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    expect(updated?.status).toBe('ESCALATED');
    expect(updated?.reassessmentCount).toBe(1); 
  });

  it('C. Two workers race: exactly one successful claim, exactly one increment', async () => {
    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'REASSESSMENT_PENDING', reassessmentCount: 0 }
    });

    reasonerService.executeReasoning = async () => { 
        await new Promise(r => setTimeout(r, 100));
        return { success: false, error: 'halt' } as any; 
    };

    await Promise.all([
      orchestrator.processCase(testCaseId),
      orchestrator.processCase(testCaseId)
    ]);

    const updated = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    expect(updated?.status).toBe('ESCALATED'); 
    expect(updated?.reassessmentCount).toBe(1); 
  });

  it('D. count == MAX -> no increment, no diagnosis, ESCALATED', async () => {
    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'REASSESSMENT_PENDING', reassessmentCount: ORCHESTRATION_CONFIG.MAX_REASSESSMENTS }
    });

    await orchestrator.processCase(testCaseId);

    const updated = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    expect(updated?.status).toBe('ESCALATED');
    expect(updated?.reassessmentCount).toBe(ORCHESTRATION_CONFIG.MAX_REASSESSMENTS);
  });

  it('E. count == MAX-1 -> exactly one final reassessment allowed', async () => {
    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'REASSESSMENT_PENDING', reassessmentCount: ORCHESTRATION_CONFIG.MAX_REASSESSMENTS - 1 }
    });
    
    reasonerService.executeReasoning = async () => { return { success: false, error: 'halt' } as any; };
    await orchestrator.processCase(testCaseId);

    const updated = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    expect(updated?.status).toBe('ESCALATED');
    expect(updated?.reassessmentCount).toBe(ORCHESTRATION_CONFIG.MAX_REASSESSMENTS);
  });

  it('N. Authoritative SUCCESS -> RECOVERED -> no unnecessary LLM call', async () => {
    await prisma.recoveryCase.update({
      where: { id: testCaseId },
      data: { status: 'REASSESSMENT_PENDING', reassessmentCount: 0 }
    });

    await prisma.payment.update({
      where: { id: testPaymentId },
      data: { status: 'SUCCESS' }
    });

    let llmCalled = false;
    reasonerService.executeReasoning = async () => { 
        llmCalled = true; 
        return { success: true, data: {} as any } as any; 
    };

    await orchestrator.processCase(testCaseId);

    const updated = await prisma.recoveryCase.findUnique({ where: { id: testCaseId } });
    expect(updated?.status).toBe('RECOVERED');
    expect(updated?.reassessmentCount).toBe(0); 
    expect(llmCalled).toBe(false); 
  });
});
