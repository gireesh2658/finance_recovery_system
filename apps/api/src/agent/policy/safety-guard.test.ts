import { describe, it, expect } from 'vitest';
import { SafetyGuard, type SafetyGuardInput } from './safety-guard';

describe('Deterministic Safety Guard', () => {

  const defaultPolicies = [
    {
      id: 'p1',
      name: 'High Value Escalation',
      ruleType: 'AMOUNT_LIMIT',
      isActive: true,
      priority: 110,
      conditions: JSON.stringify({ maxAmountPaise: 5000000, exceedAction: 'ESCALATE_TO_HUMAN' }),
      version: '1.0.0',
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      id: 'p2',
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
      id: 'p3',
      name: 'Insufficient Funds Cooldown',
      ruleType: 'COOLDOWN',
      isActive: true,
      priority: 80,
      conditions: JSON.stringify({ failureCode: 'INSUFFICIENT_FUNDS', hours: 24 }),
      version: '1.0.0',
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ];

  const buildInput = (overrides: Partial<SafetyGuardInput> = {}): SafetyGuardInput => {
    return {
      proposedAction: 'RETRY_PAYMENT',
      caseState: {
        status: 'STRATEGY_PENDING',
        attemptCount: 1,
        nextRetryAfter: null
      },
      paymentState: {
        amount: 100000, // 1000 INR
        status: 'FAILED',
        failureCode: 'UNKNOWN'
      },
      executionContext: {
        currentTimestampMs: Date.now(),
        safetyPolicies: defaultPolicies as any
      },
      ...overrides
    };
  };

  it('1. normal valid action', () => {
    const input = buildInput();
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('2. terminal case', () => {
    const input = buildInput({
      caseState: { status: 'RECOVERED', attemptCount: 1, nextRetryAfter: null }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Case is already in a terminal state');
  });

  it('4. payment already SUCCESS', () => {
    const input = buildInput({
      paymentState: { amount: 100000, status: 'SUCCESS', failureCode: null }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Payment is already in SUCCESS state');
  });

  it('5. amount exactly at limit', () => {
    const input = buildInput({
      paymentState: { amount: 5000000, status: 'FAILED' }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(true);
  });

  it('6. amount just above limit', () => {
    const input = buildInput({
      paymentState: { amount: 5000001, status: 'FAILED' }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Payment amount exceeds safe automated recovery limit');
  });

  it('7. amount just below limit', () => {
    const input = buildInput({
      paymentState: { amount: 4999999, status: 'FAILED' }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(true);
  });

  it('8. maximum retry boundary', () => {
    const input = buildInput({
      caseState: { status: 'STRATEGY_PENDING', attemptCount: 3, nextRetryAfter: null }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Global maximum retries (3) reached');
  });

  it('9. retry above maximum', () => {
    const input = buildInput({
      caseState: { status: 'STRATEGY_PENDING', attemptCount: 4, nextRetryAfter: null }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Global maximum retries (3) reached');
  });

  it('10. cooldown active', () => {
    const now = Date.now();
    const input = buildInput({
      paymentState: { amount: 1000, status: 'FAILED', failureCode: 'INSUFFICIENT_FUNDS' },
      caseState: { status: 'STRATEGY_PENDING', attemptCount: 1, nextRetryAfter: new Date(now + 10000) },
      executionContext: { currentTimestampMs: now, safetyPolicies: defaultPolicies as any }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Cooldown period has not elapsed');
  });

  it('11. cooldown exactly expired', () => {
    const now = Date.now();
    const input = buildInput({
      paymentState: { amount: 1000, status: 'FAILED', failureCode: 'INSUFFICIENT_FUNDS' },
      caseState: { status: 'STRATEGY_PENDING', attemptCount: 1, nextRetryAfter: new Date(now - 1000) },
      executionContext: { currentTimestampMs: now, safetyPolicies: defaultPolicies as any }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(true);
  });

  it('12. invalid action', () => {
    const input = buildInput({ proposedAction: 'DROP_DATABASE' });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Unknown or unsupported action');
  });

  it('18 & 19. AI Manipulation tests (diagnosis category/confidence ignored)', () => {
    // Malicious planner suggests RETRY for a payment already SUCCESS
    const input = buildInput({
      proposedAction: 'RETRY_PAYMENT',
      paymentState: { amount: 10000, status: 'SUCCESS' }
    });
    
    // There is no place to pass AI diagnosis or confidence into SafetyGuardInput!
    // The type signature itself structurally guarantees AI cannot bypass safety.
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.violations[0]).toContain('Payment is already in SUCCESS state');
  });

  it('21. dynamic business ALLOW + safety DENY', () => {
    // Simulated by having amount above limit (safety DENY) even if business allowed
    const input = buildInput({
      paymentState: { amount: 9999999, status: 'FAILED' }
    });
    const result = SafetyGuard.evaluate(input);
    expect(result.allowed).toBe(false);
    expect(result.checkedInvariants).toContain('AMOUNT_LIMIT');
  });

});
