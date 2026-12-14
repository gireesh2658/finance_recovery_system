import { describe, it, expect } from 'vitest';
import { PolicyEvaluator } from './evaluator';
import { PolicyResolver } from './resolver';
import type { DynamicAuthorizationContext } from './types';
import type { Policy } from '@prisma/client';

const mockContext: DynamicAuthorizationContext = {
  proposedAction: 'RETRY_PAYMENT',
  diagnosis: { category: 'TEMPORARY_FAILURE', source: 'AI_INFERENCE' },
  caseState: { status: 'POLICY_CHECK', attemptCount: 1 },
  paymentState: { amount: 5000, method: 'CARD', status: 'FAILED' },
  customerState: { riskTier: 'LOW' }
};

const basePolicy: Policy = {
  id: 'pol_1',
  name: 'test_policy',
  description: 'Test',
  ruleType: 'DYNAMIC_BUSINESS_RULE',
  conditions: '{}',
  isActive: true,
  priority: 1,
  version: '1.0.0',
  effectiveFrom: new Date(Date.now() - 100000),
  expiresAt: new Date(Date.now() + 100000),
  appliesToAction: 'RETRY_PAYMENT',
  effect: 'ALLOW',
  createdAt: new Date()
};

describe('PolicyEvaluator and Resolver', () => {
  it('1. valid ALLOW', () => {
    const policy = { ...basePolicy, conditions: JSON.stringify({ field: 'diagnosis.category', operator: 'equals', value: 'TEMPORARY_FAILURE' }) };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('ALLOW');
  });

  it('2. explicit DENY', () => {
    const policy = { ...basePolicy, effect: 'DENY', conditions: JSON.stringify({ field: 'customer.riskTier', operator: 'equals', value: 'LOW' }) };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('DENY');
  });

  it('3. ALLOW + DENY conflict -> DENY', () => {
    const allowPol = { ...basePolicy, id: 'p1', effect: 'ALLOW', conditions: JSON.stringify({ field: 'payment.amountPaise', operator: 'greaterThan', value: 1000 }) };
    const denyPol = { ...basePolicy, id: 'p2', effect: 'DENY', conditions: JSON.stringify({ field: 'customer.riskTier', operator: 'equals', value: 'LOW' }) };
    const res = PolicyResolver.resolvePolicies([allowPol, denyPol], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('DENY');
    expect(evalRes.conflictsDetected).toBe(true);
  });

  it('4. no dynamic policy -> DENY', () => {
    const res = PolicyResolver.resolvePolicies([], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('DENY');
    expect(evalRes.mismatchCategory).toBe('MISSING_DYNAMIC_POLICY');
  });

  it('5. malformed AST -> FAIL CLOSED', () => {
    const policy = { ...basePolicy, conditions: '{"invalid_ast_shape": true}' };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('DENY');
    expect(evalRes.mismatchCategory).toBe('INVALID_DYNAMIC_POLICY');
  });

  it('6. unknown field', () => {
    const policy = { ...basePolicy, conditions: JSON.stringify({ field: 'hacker.field', operator: 'equals', value: 'x' }) };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('DENY');
  });

  it('7. unknown operator', () => {
    const policy = { ...basePolicy, conditions: JSON.stringify({ field: 'case.status', operator: 'DROP_TABLE', value: 'x' }) };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    expect(res.invalidPolicies.length).toBe(1);
  });

  it('8. wrong value type (no coercion)', () => {
    // Expected number, provided string '5000'
    const policy = { ...basePolicy, conditions: JSON.stringify({ field: 'payment.amountPaise', operator: 'equals', value: '5000' }) };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    expect(res.invalidPolicies.length).toBe(1);
  });

  it('13, 14, 15. Inactive, expired, future effective', () => {
    const now = new Date();
    const inactive = { ...basePolicy, id: 'p1', isActive: false };
    const expired = { ...basePolicy, id: 'p2', expiresAt: new Date(now.getTime() - 1000) };
    const future = { ...basePolicy, id: 'p3', effectiveFrom: new Date(now.getTime() + 1000) };
    
    const res = PolicyResolver.resolvePolicies([inactive, expired, future], mockContext, now);
    expect(res.candidatePolicies.length).toBe(0);
    expect(res.excludedPolicies.length).toBe(3);
  });

  it('16. invalid temporal range (expiresAt < effectiveFrom) -> INVALID (fail closed)', () => {
    const now = new Date();
    const policy = { ...basePolicy, effectiveFrom: new Date(now.getTime() + 1000), expiresAt: new Date(now.getTime() - 1000) };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, now);
    expect(res.invalidPolicies.length).toBe(1);
  });

  it('28. legacy-only policy rows -> ignored', () => {
    const legacy = { ...basePolicy, ruleType: 'ALLOWED_ACTIONS' };
    const res = PolicyResolver.resolvePolicies([legacy], mockContext, new Date());
    expect(res.policiesConsidered).toBe(0);
  });

  it('Deep AST logic (AND/OR)', () => {
    const policy = { 
      ...basePolicy, 
      conditions: JSON.stringify({
        logicalOperator: 'AND',
        conditions: [
          { field: 'payment.amountPaise', operator: 'greaterThan', value: 1000 },
          {
            logicalOperator: 'OR',
            conditions: [
              { field: 'customer.riskTier', operator: 'equals', value: 'LOW' },
              { field: 'customer.riskTier', operator: 'equals', value: 'MEDIUM' }
            ]
          }
        ]
      })
    };
    const res = PolicyResolver.resolvePolicies([policy], mockContext, new Date());
    const evalRes = PolicyEvaluator.evaluate(res, mockContext);
    expect(evalRes.finalEffect).toBe('ALLOW');
  });
});
