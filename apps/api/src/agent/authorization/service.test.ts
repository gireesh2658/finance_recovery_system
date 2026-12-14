import { describe, it, expect } from 'vitest';
import { AuthorizationService, type AuthorizationRequest } from './service';

describe('AuthorizationService', () => {

  const defaultPolicies = [
    {
      id: 'p1',
      name: 'Dynamic Business ALLOW',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      isActive: true,
      priority: 10,
      conditions: JSON.stringify({
        logicalOperator: 'AND',
        conditions: [
          { field: 'diagnosis.category', operator: 'equals', value: 'INSUFFICIENT_FUNDS' }
        ]
      }),
      effect: 'ALLOW',
      appliesToAction: 'RETRY_PAYMENT',
      version: '1.0.0',
      effectiveFrom: new Date('2020-01-01'),
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      id: 'p2',
      name: 'Dynamic Business DENY',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      isActive: true,
      priority: 10,
      conditions: JSON.stringify({
        logicalOperator: 'AND',
        conditions: [
          { field: 'diagnosis.category', operator: 'equals', value: 'FRAUD_RISK' }
        ]
      }),
      effect: 'DENY',
      appliesToAction: 'RETRY_PAYMENT',
      version: '1.0.0',
      effectiveFrom: new Date('2020-01-01'),
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      id: 's1',
      name: 'Global Max Retries',
      ruleType: 'MAX_RETRIES',
      isActive: true,
      priority: 100,
      conditions: JSON.stringify({ maxRetries: 3 }),
      version: '1.0.0',
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      id: 's2',
      name: 'Amount Limit',
      ruleType: 'AMOUNT_LIMIT',
      isActive: true,
      priority: 110,
      conditions: JSON.stringify({ maxAmountPaise: 5000000, exceedAction: 'ESCALATE_TO_HUMAN' }),
      version: '1.0.0',
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ];

  const buildRequest = (overrides: Partial<AuthorizationRequest> = {}): AuthorizationRequest => {
    return {
      caseId: 'case_1',
      proposedAction: 'RETRY_PAYMENT',
      diagnosis: {
        category: 'INSUFFICIENT_FUNDS',
        source: 'AI_INFERENCE'
      },
      caseState: {
        status: 'STRATEGY_PENDING',
        attemptCount: 1,
        nextRetryAfter: null
      },
      paymentState: {
        amount: 100000,
        method: 'UPI',
        status: 'FAILED'
      },
      customerState: {
        riskTier: 'LOW'
      },
      evaluationTimeMs: Date.now(),
      ...overrides
    };
  };

  it('1. Business ALLOW + Safety ALLOW -> ALLOW', () => {
    const req = buildRequest();
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(true);
    expect(result.outcome).toBe('ALLOW');
    expect(result.businessPolicyResult.effect).toBe('ALLOW');
    expect(result.safetyResult.allowed).toBe(true);
  });

  it('2. Business ALLOW + Safety DENY -> DENY', () => {
    const req = buildRequest({
      caseState: { status: 'STRATEGY_PENDING', attemptCount: 5, nextRetryAfter: null } // Exceeds Max Retries
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY'); // Safety wins
    expect(result.businessPolicyResult.effect).toBe('ALLOW'); // Business wanted to allow
    expect(result.safetyResult.allowed).toBe(false); // But Safety denied
  });

  it('3. Business DENY + Safety ALLOW -> DENY', () => {
    const req = buildRequest({
      diagnosis: { category: 'FRAUD_RISK', source: 'AI_INFERENCE' } // Business policy will DENY
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY');
    expect(result.businessPolicyResult.effect).toBe('DENY');
    expect(result.safetyResult.allowed).toBe(true);
  });

  it('4. Business DENY + Safety DENY -> DENY', () => {
    const req = buildRequest({
      diagnosis: { category: 'FRAUD_RISK', source: 'AI_INFERENCE' }, // Business DENY
      caseState: { status: 'RECOVERED', attemptCount: 1, nextRetryAfter: null } // Terminal state (Safety DENY)
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY');
    expect(result.businessPolicyResult.effect).toBe('DENY');
    expect(result.safetyResult.allowed).toBe(false);
  });

  it('5. No business policy -> DENY (Fail Closed)', () => {
    const req = buildRequest({
      diagnosis: { category: 'SOME_UNKNOWN_ERROR', source: 'AI_INFERENCE' }
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY');
    expect(result.businessPolicyResult.effect).toBe('DENY'); // Default fail-closed
    expect(result.safetyResult.allowed).toBe(true);
  });

  it('9. Unsupported action -> DENY via SafetyGuard', () => {
    const req = buildRequest({
      proposedAction: 'DELETE_DATABASE'
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.safetyResult.allowed).toBe(false);
    expect(result.safetyResult.violations[0]).toContain('Unknown or unsupported action');
  });

  it('11. Payment already SUCCESS (Stale Plan test) -> DENY via SafetyGuard', () => {
    const req = buildRequest({
      paymentState: { amount: 100000, method: 'UPI', status: 'SUCCESS' }
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.safetyResult.allowed).toBe(false);
    expect(result.safetyResult.violations[0]).toContain('Payment is already in SUCCESS state');
  });

  it('14. Manipulated diagnosis.category to bypass Business DENY (Still blocked by Safety if unsafe)', () => {
    // Malicious planner tries to force an ALLOW by faking INSUFFICIENT_FUNDS
    // But the amount exceeds the limit.
    const req = buildRequest({
      diagnosis: { category: 'INSUFFICIENT_FUNDS', source: 'AI_INFERENCE' },
      paymentState: { amount: 99999999, method: 'UPI', status: 'FAILED' } // Huge amount
    });
    const result = AuthorizationService.authorize(req, defaultPolicies as any);
    expect(result.authorized).toBe(false); // Safety must block it
    expect(result.businessPolicyResult.effect).toBe('ALLOW'); // AI "tricked" the business policy
    expect(result.safetyResult.allowed).toBe(false); // But couldn't trick deterministic safety
  });
});
