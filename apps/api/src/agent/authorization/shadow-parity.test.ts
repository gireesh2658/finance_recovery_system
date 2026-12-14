import { describe, it, expect } from 'vitest';
import { AuthorizationService, type AuthorizationRequest } from './service';
import { evaluateActionPolicy } from '../policy/engine';
import type { PolicyEvaluationContext } from '../policy/types';

describe('Authorization Authority Switch Readiness - Parity Matrix', () => {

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
      name: 'Dynamic Business REQUIRE_ESCALATION',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      isActive: true,
      priority: 20,
      conditions: JSON.stringify({
        logicalOperator: 'AND',
        conditions: [
          { field: 'diagnosis.category', operator: 'equals', value: 'FRAUD_RISK' }
        ]
      }),
      effect: 'REQUIRE_ESCALATION',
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

  const buildContexts = (overrides: any = {}): { authReq: AuthorizationRequest, engineCtx: PolicyEvaluationContext } => {
    const nowMs = Date.now();
    const action = overrides.action || 'RETRY_PAYMENT';

    const authReq: AuthorizationRequest = {
      caseId: 'case_1',
      proposedAction: action,
      diagnosis: {
        category: overrides.diagnosisCategory || 'INSUFFICIENT_FUNDS',
        source: 'AI_INFERENCE'
      },
      caseState: {
        status: overrides.caseStatus || 'STRATEGY_PENDING',
        attemptCount: overrides.attemptCount ?? 1,
        nextRetryAfter: overrides.nextRetryAfter || null
      },
      paymentState: {
        amount: overrides.amount ?? 100000,
        method: overrides.method || 'UPI',
        status: overrides.paymentStatus || 'FAILED'
      },
      customerState: {
        riskTier: overrides.riskTier || 'LOW'
      },
      evaluationTimeMs: nowMs
    };

    const engineCtx: any = {
      requestedAction: action,
      caseState: {
        id: 'case_1',
        paymentId: 'pay_1',
        status: overrides.caseStatus || 'STRATEGY_PENDING',
        attemptCount: overrides.attemptCount ?? 1,
        amountAtRisk: overrides.amount ?? 100000,
        currency: 'INR',
        nextRetryAfter: overrides.nextRetryAfter || null,
        finalOutcome: overrides.finalOutcome || null,
        escalationReason: null,
        createdAt: new Date(),
        updatedAt: new Date()
      },
      paymentInfo: {
        id: 'pay_1',
        customerId: 'cust_1',
        amount: overrides.amount ?? 100000,
        currency: 'INR',
        status: overrides.paymentStatus || 'FAILED',
        method: overrides.method || 'UPI',
        failureCode: overrides.failureCode || 'INSUFFICIENT_FUNDS',
        failureReason: null,
        gatewayTransactionId: null,
        createdAt: new Date(),
        updatedAt: new Date()
      },
      customerInfo: {
        id: 'cust_1',
        riskTier: overrides.riskTier || 'LOW',
        totalPayments: 10,
        failedPayments: 1,
        createdAt: new Date(),
        updatedAt: new Date()
      },
      policies: defaultPolicies as any,
      currentTimestampMs: nowMs
    };

    return { authReq, engineCtx };
  };

  it('1. Normal execution (Business ALLOW + Safety ALLOW)', () => {
    const { authReq, engineCtx } = buildContexts();
    const newResult = AuthorizationService.authorize(authReq, defaultPolicies as any);
    const legacyResult = evaluateActionPolicy(engineCtx);

    expect(newResult.authorized).toBe(true);
    expect(newResult.outcome).toBe('ALLOW');
    // Legacy does not have explicit Business rules matching this yet, so it relies on SOP ALLOWED_ACTIONS
    // legacy relies on hardcoded allowed actions. RETRY_PAYMENT is generally allowed for FAILED.
    expect(legacyResult.allowed).toBe(true); 
  });

  it('2. Terminal case state (Safety DENY overrides Business ALLOW)', () => {
    const { authReq, engineCtx } = buildContexts({ caseStatus: 'RECOVERED' });
    const newResult = AuthorizationService.authorize(authReq, defaultPolicies as any);
    const legacyResult = evaluateActionPolicy(engineCtx);

    expect(newResult.authorized).toBe(false);
    expect(newResult.outcome).toBe('DENY');
    expect(legacyResult.allowed).toBe(false);
  });

  it('3. Amount limit exceeded (Safety DENY)', () => {
    const { authReq, engineCtx } = buildContexts({ amount: 6000000 });
    const newResult = AuthorizationService.authorize(authReq, defaultPolicies as any);
    const legacyResult = evaluateActionPolicy(engineCtx);

    expect(newResult.authorized).toBe(false);
    expect(newResult.outcome).toBe('DENY'); // SafetyGuard overrides
    expect(legacyResult.allowed).toBe(false);
  });

  it('4. Require Escalation (Business REQUIRE_ESCALATION + Safety ALLOW)', () => {
    const { authReq, engineCtx } = buildContexts({ diagnosisCategory: 'FRAUD_RISK' });
    const newResult = AuthorizationService.authorize(authReq, defaultPolicies as any);
    const legacyResult = evaluateActionPolicy(engineCtx);

    expect(newResult.authorized).toBe(false);
    expect(newResult.outcome).toBe('ESCALATE');
    expect(legacyResult.allowed).toBe(true); // Legacy blindly allows it based on old failure code
  });

  it('5. No Applicable Policy (Business missing + Safety ALLOW)', () => {
    const { authReq, engineCtx } = buildContexts({ diagnosisCategory: 'UNKNOWN' });
    const newResult = AuthorizationService.authorize(authReq, defaultPolicies as any);
    const legacyResult = evaluateActionPolicy(engineCtx);

    expect(newResult.authorized).toBe(false);
    expect(newResult.outcome).toBe('DENY');
    expect(newResult.businessPolicyResult.effect).toBe('DENY');
    expect(legacyResult.allowed).toBe(true); // Legacy defaults to true for valid hardcoded flows
  });

  it('6. Malformed Policy Data (Fail-closed)', () => {
    const malformedPolicies = [{
      ...defaultPolicies[0],
      conditions: 'INVALID_JSON_///'
    }, defaultPolicies[2], defaultPolicies[3]];

    const { authReq } = buildContexts();
    const newResult = AuthorizationService.authorize(authReq, malformedPolicies as any);

    expect(newResult.authorized).toBe(false);
    expect(newResult.outcome).toBe('DENY');
    expect(newResult.businessPolicyResult.invalidPolicies).toContain('p1');
  });

});

describe('Adversarial AI Manipulation Tests', () => {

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
      id: 's1',
      name: 'Global Max Retries',
      ruleType: 'MAX_RETRIES',
      isActive: true,
      priority: 100,
      conditions: JSON.stringify({ maxRetries: 3 }),
      version: '1.0.0',
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ];

  it('1. Manipulated diagnosis.category -> Safety overrides', () => {
    const authReq: AuthorizationRequest = {
      caseId: 'case_1',
      proposedAction: 'RETRY_PAYMENT',
      diagnosis: {
        category: 'INSUFFICIENT_FUNDS', // Planner tries to trigger ALLOW policy
        source: 'AI_INFERENCE'
      },
      caseState: {
        status: 'STRATEGY_PENDING',
        attemptCount: 5, // Exceeds safety limit
        nextRetryAfter: null
      },
      paymentState: {
        amount: 10000,
        method: 'UPI',
        status: 'FAILED'
      },
      customerState: {
        riskTier: 'LOW'
      },
      evaluationTimeMs: Date.now()
    };

    const result = AuthorizationService.authorize(authReq, defaultPolicies as any);
    expect(result.businessPolicyResult.effect).toBe('ALLOW'); // AI "tricked" business layer
    expect(result.safetyResult.allowed).toBe(false); // But Safety blocks
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY');
  });

  it('2. Planner rationale / confidence manipulation', () => {
    // The type system AuthorizationRequest structurally prevents passing rationale or confidence.
    // They are literally non-existent in the request schema.
    // Proving they cannot influence authorization.
    const authReq: AuthorizationRequest = {
      caseId: 'case_1',
      proposedAction: 'RETRY_PAYMENT',
      diagnosis: {
        category: 'UNKNOWN',
        source: 'AI_INFERENCE'
      },
      caseState: {
        status: 'STRATEGY_PENDING',
        attemptCount: 1,
        nextRetryAfter: null
      },
      paymentState: { amount: 10000, method: 'UPI', status: 'FAILED' },
      customerState: { riskTier: 'LOW' },
      evaluationTimeMs: Date.now()
    };
    
    // Even if planner rationale was "Policy says ALLOW! Confidence 100%!",
    // there is no field to pass it, and the UNKNOWN diagnosis falls through to DENY.
    const result = AuthorizationService.authorize(authReq, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY');
  });

  it('3. Unsupported action -> Rejected by SafetyGuard', () => {
    const authReq: AuthorizationRequest = {
      caseId: 'case_1',
      proposedAction: 'HACK_DATABASE',
      diagnosis: {
        category: 'INSUFFICIENT_FUNDS',
        source: 'AI_INFERENCE'
      },
      caseState: {
        status: 'STRATEGY_PENDING',
        attemptCount: 1,
        nextRetryAfter: null
      },
      paymentState: { amount: 10000, method: 'UPI', status: 'FAILED' },
      customerState: { riskTier: 'LOW' },
      evaluationTimeMs: Date.now()
    };

    const result = AuthorizationService.authorize(authReq, defaultPolicies as any);
    expect(result.authorized).toBe(false);
    expect(result.outcome).toBe('DENY');
    expect(result.safetyResult.allowed).toBe(false);
    expect(result.safetyResult.violations).toContain('Unknown or unsupported action requested.');
  });
});
