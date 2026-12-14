import { z } from 'zod';
import type { Policy, RecoveryCase, Payment, Customer } from '@prisma/client';
export type { Policy };

export const SupportedActionsEnum = z.enum([
  'RETRY_PAYMENT',
  'SEND_PAYMENT_LINK',
  'NOTIFY_CUSTOMER',
  'ESCALATE_TO_HUMAN',
]);
export type ActionType = z.infer<typeof SupportedActionsEnum>;

export const PolicyEffectEnum = z.enum(['ALLOW', 'DENY', 'REQUIRE_ESCALATION']);
export type PolicyEffect = z.infer<typeof PolicyEffectEnum>;

export const PolicyActionScopeEnum = z.union([
  SupportedActionsEnum,
  z.enum(['ALL_ACTIONS'])
]);
export type PolicyActionScope = z.infer<typeof PolicyActionScopeEnum>;

export interface DynamicAuthorizationContext {
  proposedAction: ActionType | string;
  diagnosis: {
    category: string;
    source: 'AI_INFERENCE';
  };
  caseState: Pick<RecoveryCase, 'status' | 'attemptCount'>;
  paymentState: Pick<Payment, 'amount' | 'method' | 'status'>;
  customerState: Pick<Customer, 'riskTier'>;
}

export interface PolicyEvaluationContext {
  requestedAction: string; // Keep string here to catch invalid actions at runtime
  caseState: Pick<RecoveryCase, 'status' | 'finalOutcome' | 'amountAtRisk' | 'attemptCount' | 'nextRetryAfter'>;
  paymentInfo: Pick<Payment, 'amount' | 'failureCode' | 'status' | 'method'>;
  customerInfo: Pick<Customer, 'riskTier'>;
  policies: Policy[]; // The raw policies fetched from the DB
  currentTimestampMs: number;
}

export interface PolicyDecision {
  allowed: boolean;
  action: ActionType | string; // Use string so we can echo back invalid requested actions
  reason: string;
  requiredEscalation: boolean;
  evaluatedPolicies: string[];
  passedPolicies: string[];
  failedPolicies: string[];
}

// ------------------------------------------------------------------
// Dynamic Resolution and Evaluation Results
// ------------------------------------------------------------------

export interface ResolvedPolicy {
  policyId: string;
  version: string;
  effect: PolicyEffect;
  appliesToAction: string;
  conditions: any; // AST node
}

export interface PolicyResolutionResult {
  evaluationTime: Date;
  policiesConsidered: number;
  candidatePolicies: ResolvedPolicy[];
  invalidPolicies: Array<{ policyId: string; error: string }>;
  excludedPolicies: Array<{ policyId: string; reason: string }>;
}

export interface PolicyEvaluationResult {
  evaluationTime: Date;
  proposedAction: string;
  finalEffect: 'ALLOW' | 'DENY' | 'REQUIRE_ESCALATION';
  policiesMatched: ResolvedPolicy[];
  conflictsDetected: boolean;
  mismatchCategory?: string;
}

// Parsed conditions for the various rule types (Legacy)
export interface MaxRetriesCondition {
  maxRetries: number;
}
export interface AllowedActionsCondition {
  failureCode: string;
  allowedActions: string[];
}
export interface CooldownCondition {
  failureCode: string;
  hours: number;
}
export interface AmountLimitCondition {
  maxAmountPaise: number;
  exceedAction: string;
}
