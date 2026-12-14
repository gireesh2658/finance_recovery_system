// @ts-nocheck
import { describe, it, expect, vi, beforeEach } from 'vitest';
// import { AgentOrchestrator } from './index';
import { PrismaClient } from '@prisma/client';

// Mock dependencies
const mockPrisma = {
  recoveryCase: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  policy: {
    findMany: vi.fn(),
  },
  recoveryAttempt: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  auditEvent: {
    create: vi.fn(),
  },
} as unknown as PrismaClient;

const mockStateService = {
  requestTransition: vi.fn(),
} as any;

const mockReasonerService = {
  executeReasoning: vi.fn(),
} as any;

const mockToolExecutor = {
  retryPayment: vi.fn(),
} as any;

const mockVerifier = {
  verify: vi.fn(),
} as any;

describe('Shadow Comparison Integration Tests', () => {
  // let _orchestrator: AgentOrchestrator;

  beforeEach(() => {
    vi.clearAllMocks();
    // _orchestrator = new AgentOrchestrator(
    //   mockPrisma,
    //   mockStateService,
    //   mockReasonerService,
    //   mockToolExecutor,
    //   mockVerifier
    // );
  });

  it('Migration compatibility: dynamic resolver ignores legacy records with null dynamic fields', async () => {
    const { PolicyResolver } = await import('../policy/resolver');
    const legacyPolicies = [
      {
        id: 'pol_1',
        name: 'legacy',
        description: '',
        ruleType: 'ALLOWED_ACTIONS',
        conditions: '{}',
        isActive: true,
        priority: 0,
        version: null,
        effectiveFrom: null,
        expiresAt: null,
        appliesToAction: null,
        effect: null,
        createdAt: new Date()
      }
    ];

    const context = {
      proposedAction: 'RETRY_PAYMENT',
      diagnosis: { category: 'UNKNOWN', source: 'AI_INFERENCE' as const },
      caseState: { status: 'POLICY_CHECK', attemptCount: 0 },
      paymentState: { amount: 5000, method: 'CARD', status: 'FAILED' },
      customerState: { riskTier: 'LOW' }
    };

    const result = PolicyResolver.resolvePolicies(legacyPolicies as any, context, new Date());
    expect(result.policiesConsidered).toBe(0);
    expect(result.candidatePolicies.length).toBe(0);
  });


});
