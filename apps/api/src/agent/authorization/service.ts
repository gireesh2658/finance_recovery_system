import { PolicyResolver } from '../policy/resolver';
import { PolicyEvaluator } from '../policy/evaluator';
import { SafetyGuard, type SafetyGuardResult } from '../policy/safety-guard';
import type { Policy, DynamicAuthorizationContext } from '../policy/types';

export interface AuthorizationRequest {
  caseId: string;
  proposedAction: string;
  diagnosis: {
    category: string;
    source: 'AI_INFERENCE';
  };
  caseState: {
    status: string;
    attemptCount: number;
    nextRetryAfter: Date | null;
  };
  paymentState: {
    amount: number;
    method: string;
    status: string;
  };
  customerState: {
    riskTier: string;
  };
  evaluationTimeMs: number;
}

export interface AuthorizationResult {
  authorized: boolean;
  outcome: 'ALLOW' | 'DENY' | 'ESCALATE';
  proposedAction: string;
  businessPolicyResult: {
    effect: 'ALLOW' | 'DENY' | 'REQUIRE_ESCALATION';
    conflictsDetected: boolean;
    policiesMatched: { id: string; version: string | null }[];
    policiesConsidered: number;
    invalidPolicies: string[];
  };
  safetyResult: SafetyGuardResult;
  evaluatedAt: string;
}

export class AuthorizationService {
  /**
   * Evaluates BOTH dynamic business policy and SafetyGuard independently,
   * then deterministically combines them. Safety always wins.
   */
  public static authorize(request: AuthorizationRequest, availablePolicies: Policy[]): AuthorizationResult {
    const evaluationDate = new Date(request.evaluationTimeMs);
    
    // 1. Evaluate Dynamic Business Policy
    // (Notice we DO NOT pass failureCode. Upstream legacy classification is ignored)
    const dynamicContext: DynamicAuthorizationContext = {
      proposedAction: request.proposedAction,
      diagnosis: {
        category: request.diagnosis.category,
        source: 'AI_INFERENCE'
      },
      caseState: {
        status: request.caseState.status,
        attemptCount: request.caseState.attemptCount
      },
      paymentState: {
        amount: request.paymentState.amount,
        method: request.paymentState.method,
        status: request.paymentState.status
      },
      customerState: {
        riskTier: request.customerState.riskTier
      }
    };

    let businessEffect: 'ALLOW' | 'DENY' | 'REQUIRE_ESCALATION' = 'DENY';
    let businessResultDetails = {
      conflictsDetected: false,
      policiesMatched: [] as { id: string; version: string | null }[],
      policiesConsidered: 0,
      invalidPolicies: [] as string[]
    };

    try {
      const resolution = PolicyResolver.resolvePolicies(availablePolicies, dynamicContext, evaluationDate);
      const evalResult = PolicyEvaluator.evaluate(resolution, dynamicContext);
      
      businessEffect = evalResult.finalEffect;
      businessResultDetails = {
        conflictsDetected: evalResult.conflictsDetected,
        policiesMatched: evalResult.policiesMatched.map(p => ({ id: p.policyId, version: p.version })),
        policiesConsidered: resolution.policiesConsidered,
        invalidPolicies: resolution.invalidPolicies.map(p => p.policyId)
      };
    } catch (e: any) {
      console.error('Business Policy Evaluator Error:', e);
      // Fail closed on business evaluator error
      businessEffect = 'DENY';
    }

    // 2. Evaluate SafetyGuard
    // (SafetyGuard requires failureCode for cooldown checking. In the future architecture,
    // we may need to separate Cooldown into a pure time-based invariant, but for now we
    // must pass it as null or UNKNOWN since we removed it from AuthorizationRequest.
    // Wait, the prompt says "DO NOT include failureCode as an input to the NEW authorization logic.
    // Use diagnosis.category only... Authoritative state must come from current RecoveryCase/Payment...
    // The legacy engine may continue to receive its legacy context for comparison, but the NEW
    // AuthorizationService must not depend on the upstream failure classification."
    // 
    // This implies we must pass null or UNKNOWN to SafetyGuard for the failure code, 
    // effectively disabling failureCode-specific cooldowns in the new path, or we map
    // diagnosis to it. Let's pass UNKNOWN for failureCode to SafetyGuard since we can't use it.
    let safetyResult: SafetyGuardResult = {
      allowed: false,
      violations: ['SAFETY_EVALUATION_FAILED'],
      checkedInvariants: [],
      evaluatedAt: evaluationDate.toISOString()
    };

    try {
      safetyResult = SafetyGuard.evaluate({
        proposedAction: request.proposedAction,
        caseState: {
          status: request.caseState.status,
          finalOutcome: null,
          attemptCount: request.caseState.attemptCount,
          nextRetryAfter: request.caseState.nextRetryAfter
        },
        paymentState: {
          amount: request.paymentState.amount,
          status: request.paymentState.status,
          failureCode: null // EXPLICITLY NULL: New auth path does not depend on legacy upstream classification
        },
        executionContext: {
          currentTimestampMs: request.evaluationTimeMs,
          safetyPolicies: availablePolicies.filter(p => ['AMOUNT_LIMIT', 'MAX_RETRIES', 'COOLDOWN'].includes(p.ruleType))
        }
      });
    } catch (e: any) {
      console.error('SafetyGuard Evaluator Error:', e);
      // Fail closed on safety error
    }

    // 3. Final Deterministic Combination
    let finalAuthorized = false;
    let finalOutcome: 'ALLOW' | 'DENY' | 'ESCALATE' = 'DENY';

    if (!safetyResult.allowed) {
      // Safety always wins.
      finalAuthorized = false;
      // If the business policy also said ESCALATE, or if Safety inherently implies it, 
      // we might want ESCALATE. For simplicity, DENY unless safety explicitly says ESCALATE.
      // (Safety violations like MaxRetries actually need to ESCALATE in a real state machine,
      // but the return type here is just a boolean. Let's default to DENY for safety failure).
      finalOutcome = 'DENY'; 
    } else {
      // Safety passed, defer to business policy
      if (businessEffect === 'ALLOW') {
        finalAuthorized = true;
        finalOutcome = 'ALLOW';
      } else if (businessEffect === 'REQUIRE_ESCALATION') {
        finalAuthorized = false;
        finalOutcome = 'ESCALATE';
      } else {
        finalAuthorized = false;
        finalOutcome = 'DENY';
      }
    }

    return {
      authorized: finalAuthorized,
      outcome: finalOutcome,
      proposedAction: request.proposedAction,
      businessPolicyResult: {
        effect: businessEffect,
        ...businessResultDetails
      },
      safetyResult,
      evaluatedAt: evaluationDate.toISOString()
    };
  }
}
