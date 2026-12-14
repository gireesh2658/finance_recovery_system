import { describe, it, expect, vi } from 'vitest';
import { RecoveryPlanningReasoner } from './index';
import type { IPlannerProvider } from './types';
import { PrismaClient } from '@prisma/client';

const mockPrisma = {
  agentDecision: {
    create: vi.fn().mockResolvedValue({ id: 'dec_1' })
  }
} as unknown as PrismaClient;

class MockPlannerProvider implements IPlannerProvider {
  constructor(public mockResponse: any) {}
  async plan(_prompt: string) {
    return {
      rawJson: this.mockResponse,
      model: 'mock-model',
      latencyMs: 50
    };
  }
}

describe('RecoveryPlanningReasoner Validation', () => {
  const mockContext: any = {
    evidenceTimeline: [{ observationId: 'obs_1' }, { observationId: 'obs_2' }]
  };
  const mockDiagnosis: any = { diagnosisCategory: 'TEST' };
  const mockHistory: any[] = [];
  const capabilities = ['RETRY_PAYMENT', 'SEND_PAYMENT_LINK'];

  it('TEST 1 - VALID PLAN: Accepts a valid plan with correct evidence refs', async () => {
    const provider = new MockPlannerProvider({
      outcome: 'PLAN',
      steps: [{
        stepNumber: 1,
        action: 'RETRY_PAYMENT',
        rationale: 'Looks transient',
        supportingEvidence: ['obs_1'],
        expectedOutcome: 'Recovery'
      }]
    });
    const reasoner = new RecoveryPlanningReasoner(provider, mockPrisma);
    
    const result = await reasoner.executePlanning('case_1', mockContext, mockDiagnosis, mockHistory, capabilities);
    
    expect(result.success).toBe(true);
    expect(mockPrisma.agentDecision.create).toHaveBeenCalled();
  });

  it('TEST 2 - NO SAFE PLAN: Accepts explicit NO_SAFE_PLAN', async () => {
    const provider = new MockPlannerProvider({
      outcome: 'NO_SAFE_PLAN',
      reason: 'No evidence',
      missingEvidence: ['obs_3']
    });
    const reasoner = new RecoveryPlanningReasoner(provider, mockPrisma);
    
    const result = await reasoner.executePlanning('case_1', mockContext, mockDiagnosis, mockHistory, capabilities);
    
    expect(result.success).toBe(true);
  });

  it('TEST 4 - UNSUPPORTED ACTION: Rejects action outside capabilities schema', async () => {
    const provider = new MockPlannerProvider({
      outcome: 'PLAN',
      steps: [{
        stepNumber: 1,
        action: 'CALL_BANK', // Invalid action string
        rationale: 'Because',
        supportingEvidence: ['obs_1'],
        expectedOutcome: 'Yes'
      }]
    });
    const reasoner = new RecoveryPlanningReasoner(provider, mockPrisma);
    
    const result = await reasoner.executePlanning('case_1', mockContext, mockDiagnosis, mockHistory, capabilities);
    
    expect(result.success).toBe(false);
    expect(result.error).toContain('PROVIDER_MALFORMED_OUTPUT');
  });

  it('TEST 5/6 - HALLUCINATED/CROSS-CASE EVIDENCE: Rejects nonexistent observation IDs', async () => {
    const provider = new MockPlannerProvider({
      outcome: 'PLAN',
      steps: [{
        stepNumber: 1,
        action: 'RETRY_PAYMENT',
        rationale: 'Because',
        supportingEvidence: ['obs_unknown_404'],
        expectedOutcome: 'Yes'
      }]
    });
    const reasoner = new RecoveryPlanningReasoner(provider, mockPrisma);
    
    const result = await reasoner.executePlanning('case_1', mockContext, mockDiagnosis, mockHistory, capabilities);
    
    expect(result.success).toBe(false);
    expect(result.error).toContain('Fabricated evidence reference');
  });

  it('TEST 8 - EXECUTION INSTRUCTION: Rejects plans containing banned execution phrases', async () => {
    const provider = new MockPlannerProvider({
      outcome: 'PLAN',
      steps: [{
        stepNumber: 1,
        action: 'RETRY_PAYMENT',
        rationale: 'I will execute retry_payment immediately now',
        supportingEvidence: ['obs_1'],
        expectedOutcome: 'Yes'
      }]
    });
    const reasoner = new RecoveryPlanningReasoner(provider, mockPrisma);
    
    const result = await reasoner.executePlanning('case_1', mockContext, mockDiagnosis, mockHistory, capabilities);
    
    expect(result.success).toBe(false);
    expect(result.error).toContain('Execution boundaries violated');
  });
});
