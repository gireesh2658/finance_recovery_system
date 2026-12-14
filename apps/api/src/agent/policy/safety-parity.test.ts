import { describe, it, expect } from 'vitest';
import { SafetyGuard, type SafetyGuardInput } from './safety-guard';
import { evaluateActionPolicy } from './engine';
import type { PolicyEvaluationContext } from './types';
describe('Legacy Engine vs Safety Guard Parity', () => {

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
    }
  ];

  const buildContext = (overrides: any = {}): { guardInput: SafetyGuardInput, engineContext: PolicyEvaluationContext } => {
    const now = Date.now();
    const guardInput: SafetyGuardInput = {
      proposedAction: overrides.action || 'RETRY_PAYMENT',
      caseState: {
        status: overrides.caseStatus || 'STRATEGY_PENDING',
        attemptCount: overrides.attemptCount ?? 1,
        nextRetryAfter: overrides.nextRetryAfter || null,
        finalOutcome: null
      },
      paymentState: {
        amount: overrides.amount ?? 100000,
        status: overrides.paymentStatus || 'FAILED',
        failureCode: overrides.failureCode || 'UNKNOWN'
      },
      executionContext: {
        currentTimestampMs: now,
        safetyPolicies: defaultPolicies as any
      }
    };

    const engineContext: any = {
      requestedAction: overrides.action || 'RETRY_PAYMENT',
      caseState: {
        id: 'case_1',
        paymentId: 'pay_1',
        status: overrides.caseStatus || 'STRATEGY_PENDING',
        attemptCount: overrides.attemptCount ?? 1,
        amountAtRisk: overrides.amount ?? 100000,
        currency: 'INR',
        nextRetryAfter: overrides.nextRetryAfter || null,
        finalOutcome: null,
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
        method: 'UPI',
        failureCode: overrides.failureCode || 'UNKNOWN',
        failureReason: null,
        gatewayTransactionId: null,
        createdAt: new Date(),
        updatedAt: new Date()
      },
      customerInfo: {
        id: 'cust_1',
        riskTier: 'LOW',
        totalPayments: 10,
        failedPayments: 1,
        createdAt: new Date(),
        updatedAt: new Date()
      },
      policies: defaultPolicies as any,
      currentTimestampMs: now
    };

    return { guardInput, engineContext };
  };

  const testMatrix = [
    { name: 'Normal execution', overrides: {} },
    { name: 'Terminal case state', overrides: { caseStatus: 'RECOVERED' } },
    { name: 'Amount limit exceeded', overrides: { amount: 5000001 } },
    { name: 'Max retries exceeded', overrides: { attemptCount: 3 } },
    { name: 'Invalid Action', overrides: { action: 'DO_SOMETHING_BAD' } }
  ];

  for (const tc of testMatrix) {
    it(`Parity for: ${tc.name}`, () => {
      const { guardInput, engineContext } = buildContext(tc.overrides);
      
      const guardResult = SafetyGuard.evaluate(guardInput);
      const engineResult = evaluateActionPolicy(engineContext);

      // They must both agree on the allowed flag
      expect(guardResult.allowed).toBe(engineResult.allowed);
    });
  }
});
