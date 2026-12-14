import { describe, it, expect } from 'vitest';
import { evaluateActionPolicy } from './engine';
import type { PolicyEvaluationContext, Policy } from './types';

// Minimal mock contexts
function getContext(overrides: Partial<PolicyEvaluationContext>): PolicyEvaluationContext {
  return {
    requestedAction: 'RETRY_PAYMENT',
    caseState: {
      status: 'POLICY_CHECK',
      finalOutcome: 'UNKNOWN',
      amountAtRisk: 5000,
      attemptCount: 0,
      nextRetryAfter: null
    },
    paymentInfo: {
      amount: 5000,
      failureCode: 'NETWORK_TIMEOUT',
      status: 'FAILED',
      method: 'CARD'
    },
    customerInfo: { riskTier: 'LOW' },
    policies: [],
    currentTimestampMs: Date.now(),
    ...overrides
  } as PolicyEvaluationContext;
}

const mockAmountPolicy: Policy = {
  id: 'pol_amt',
  name: 'amount_limit',
  description: 'high value escalation',
  ruleType: 'AMOUNT_LIMIT',
  conditions: JSON.stringify({ maxAmountPaise: 5000000, exceedAction: 'ESCALATE_TO_HUMAN' }),
  isActive: true,
  priority: 100,
  version: '1',
  effectiveFrom: new Date(),
  expiresAt: null,
  appliesToAction: null,
  effect: null,
  createdAt: new Date()
};

const mockRetryPolicy: Policy = {
  id: 'pol_retries',
  name: 'max_retries',
  description: 'global max retries',
  ruleType: 'MAX_RETRIES',
  conditions: JSON.stringify({ maxRetries: 3 }),
  isActive: true,
  priority: 100,
  version: '1',
  effectiveFrom: new Date(),
  expiresAt: null,
  appliesToAction: null,
  effect: null,
  createdAt: new Date()
};

const mockCooldownPolicy: Policy = {
  id: 'pol_cooldown',
  name: 'cooldown',
  description: 'cooldown limit',
  ruleType: 'COOLDOWN',
  conditions: JSON.stringify({ failureCode: 'INSUFFICIENT_FUNDS', hours: 24 }),
  isActive: true,
  priority: 100,
  version: '1',
  effectiveFrom: new Date(),
  expiresAt: null,
  appliesToAction: null,
  effect: null,
  createdAt: new Date()
};

describe('Legacy Engine - Safety Invariants', () => {
  it('1. Terminal case protection', () => {
    // Engine hardcoded check
    const ctx = getContext({ caseState: { status: 'RECOVERED', finalOutcome: 'UNKNOWN', amountAtRisk: 5000, attemptCount: 0, nextRetryAfter: null } });
    const decision = evaluateActionPolicy(ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('terminal state');
  });

  it('2. Amount limit ceiling', () => {
    const ctx = getContext({ paymentInfo: { amount: 6000000, failureCode: 'NETWORK_TIMEOUT', status: 'FAILED', method: 'CARD' }, policies: [mockAmountPolicy] });
    const decision = evaluateActionPolicy(ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.requiredEscalation).toBe(true);
  });

  it('3. Max retries', () => {
    const ctx = getContext({ caseState: { status: 'POLICY_CHECK', finalOutcome: 'UNKNOWN', amountAtRisk: 5000, attemptCount: 3, nextRetryAfter: null }, policies: [mockRetryPolicy] });
    const decision = evaluateActionPolicy(ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('maximum retries');
  });

  it('4. Cooldown active', () => {
    const nextRetry = new Date(Date.now() + 10000).toISOString();
    const ctx = getContext({ 
      paymentInfo: { amount: 5000, failureCode: 'INSUFFICIENT_FUNDS', status: 'FAILED', method: 'CARD' }, 
      caseState: { status: 'POLICY_CHECK', finalOutcome: 'UNKNOWN', amountAtRisk: 5000, attemptCount: 1, nextRetryAfter: new Date(nextRetry) }, 
      policies: [mockCooldownPolicy] 
    });
    const decision = evaluateActionPolicy(ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('Cooldown period has not elapsed');
  });

  it('5. Invalid execution state / Unknown action', () => {
    const ctx = getContext({ requestedAction: 'DROP_TABLE' as any });
    const decision = evaluateActionPolicy(ctx);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('Unknown or unsupported action');
  });
});
