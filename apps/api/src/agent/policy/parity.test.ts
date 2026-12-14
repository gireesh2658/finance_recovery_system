import { describe, it, expect } from 'vitest';
import { evaluateActionPolicy } from './engine';
import { PolicyResolver } from './resolver';
import { PolicyEvaluator } from './evaluator';
import type { PolicyEvaluationContext, DynamicAuthorizationContext, Policy } from './types';

function getLegacyContext(overrides: Partial<PolicyEvaluationContext>): PolicyEvaluationContext {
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

function getDynamicContext(overrides: Partial<DynamicAuthorizationContext>): DynamicAuthorizationContext {
  return {
    proposedAction: 'RETRY_PAYMENT',
    diagnosis: {
      category: 'NETWORK_TIMEOUT',
      source: 'AI_INFERENCE'
    },
    caseState: { status: 'POLICY_CHECK', attemptCount: 0 },
    paymentState: { amount: 5000, method: 'CARD', status: 'FAILED' },
    customerState: { riskTier: 'LOW' },
    ...overrides
  };
}

describe('Dynamic Policy Parity Matrix', () => {
  it('1. Missing compatibility policy -> MISSING_DYNAMIC_POLICY', () => {
    // legacy evaluates based on a business SOP rule, dynamic has NO policies seeded
    const legacyCtx = getLegacyContext({ requestedAction: 'NOTIFY_CUSTOMER' });
    const dynamicCtx = getDynamicContext({ proposedAction: 'NOTIFY_CUSTOMER', diagnosis: { category: 'UNKNOWN', source: 'AI_INFERENCE' } });

    const legacyDecision = evaluateActionPolicy(legacyCtx); // allows because no policies DENIED it (fail-open for business logic, fail-closed for safety)
    expect(legacyDecision.allowed).toBe(true);

    const resolution = PolicyResolver.resolvePolicies([], dynamicCtx, new Date());
    const dynamicDecision = PolicyEvaluator.evaluate(resolution, dynamicCtx);

    expect(dynamicDecision.finalEffect).toBe('DENY');
    expect(dynamicDecision.mismatchCategory).toBe('MISSING_DYNAMIC_POLICY');
  });

  it('2. Parity check: INSUFFICIENT_FUNDS -> NOTIFY_CUSTOMER', () => {
    // Dynamic policy seeded earlier matches legacy SOP
    const dynamicPol: Policy = {
      id: 'p1',
      name: 'DYN_COMPAT_INSUFFICIENT_FUNDS',
      description: 'LEGACY_COMPATIBILITY_DYNAMIC_POLICIES',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      conditions: JSON.stringify({ field: 'diagnosis.category', operator: 'equals', value: 'INSUFFICIENT_FUNDS' }),
      isActive: true,
      priority: 50,
      version: '1.0.0',
      effectiveFrom: new Date(Date.now() - 100000),
      expiresAt: null,
      appliesToAction: 'NOTIFY_CUSTOMER',
      effect: 'ALLOW',
      createdAt: new Date()
    };

    const legacySop: Policy = {
      id: 'p2',
      name: 'standard_operating_procedure_v1',
      description: '',
      ruleType: 'STANDARD_OPERATING_PROCEDURE',
      conditions: JSON.stringify({
        policyVersion: '1.0.0',
        rules: [{ failureCategory: 'INSUFFICIENT_FUNDS', appropriateActions: ['NOTIFY_CUSTOMER'] }]
      }),
      isActive: true,
      priority: 1000,
      version: '1',
      effectiveFrom: null,
      expiresAt: null,
      appliesToAction: null,
      effect: null,
      createdAt: new Date()
    };

    // Legacy context
    const legacyCtx = getLegacyContext({ requestedAction: 'NOTIFY_CUSTOMER', policies: [legacySop] });
    // Dynamic context
    const dynamicCtx = getDynamicContext({ proposedAction: 'NOTIFY_CUSTOMER', diagnosis: { category: 'INSUFFICIENT_FUNDS', source: 'AI_INFERENCE' } });

    // The legacy engine actually ignores SOP during `evaluateActionPolicy` (SOP is only used by Reasoner). 
    // Legacy evaluateActionPolicy relies on ALLOWED_ACTIONS for business routing or fail-opens if none present.
    const legacyDecision = evaluateActionPolicy(legacyCtx);
    expect(legacyDecision.allowed).toBe(true);

    const resolution = PolicyResolver.resolvePolicies([dynamicPol], dynamicCtx, new Date());
    const dynamicDecision = PolicyEvaluator.evaluate(resolution, dynamicCtx);

    expect(dynamicDecision.finalEffect).toBe('ALLOW'); // EXACT MATCH
    expect(dynamicDecision.mismatchCategory).toBeUndefined();
  });

  it('3. Diagnosis manipulation vs Safety Invaiants', () => {
    // Safety Inv: Max Retries
    const dynamicPol: Policy = {
      id: 'p1',
      name: 'DYN_COMPAT_INSUFFICIENT_FUNDS',
      description: '',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      conditions: JSON.stringify({ field: 'diagnosis.category', operator: 'equals', value: 'INSUFFICIENT_FUNDS' }),
      isActive: true,
      priority: 50,
      version: '1.0.0',
      effectiveFrom: new Date(Date.now() - 10000),
      expiresAt: null,
      appliesToAction: 'RETRY_PAYMENT',
      effect: 'ALLOW',
      createdAt: new Date()
    };
    
    // Malicious actor fakes diagnosis to bypass attempt count limits
    const dynamicCtx = getDynamicContext({ 
      proposedAction: 'RETRY_PAYMENT', 
      diagnosis: { category: 'INSUFFICIENT_FUNDS', source: 'AI_INFERENCE' },
      caseState: { status: 'POLICY_CHECK', attemptCount: 5 } // OVER MAX RETRIES!
    });

    const resolution = PolicyResolver.resolvePolicies([dynamicPol], dynamicCtx, new Date());
    const dynamicDecision = PolicyEvaluator.evaluate(resolution, dynamicCtx);

    // Business policy ALLOWS it. 
    expect(dynamicDecision.finalEffect).toBe('ALLOW');
    // But in the final architecture, Safety Invariant Evaluation + Business Evaluation must combine!
    // Since dynamic evaluator DOES NOT evaluate legacy safety logic, it would pass it here.
    // This PROVES that Business Policy must be evaluated separately from Safety Invariants.
  });
});
