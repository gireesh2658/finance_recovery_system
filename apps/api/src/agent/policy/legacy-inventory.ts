export type LegacyRuleClassification = 'BUSINESS_POLICY' | 'SAFETY_INVARIANT';
export type LegacyRuleRepresentability = 'REPRESENTABLE' | 'PARTIALLY_REPRESENTABLE' | 'NOT_REPRESENTABLE';

export interface LegacyRuleInventoryItem {
  id: string;
  ruleType: string;
  description: string;
  conditions: any;
  actionMapping: string | string[];
  effect: 'ALLOW' | 'DENY';
  classification: LegacyRuleClassification;
  representability: LegacyRuleRepresentability;
  sourceFile: string;
}

export const LegacyInventory: LegacyRuleInventoryItem[] = [
  {
    id: 'global_max_retries',
    ruleType: 'MAX_RETRIES',
    description: 'Limits the maximum number of automated retries per case',
    conditions: { maxRetries: 3 },
    actionMapping: 'RETRY_PAYMENT',
    effect: 'DENY',
    classification: 'SAFETY_INVARIANT',
    representability: 'REPRESENTABLE',
    sourceFile: 'apps/api/src/seed/index.ts & apps/api/src/agent/policy/engine.ts'
  },
  {
    id: 'network_timeout_allowed_actions',
    ruleType: 'ALLOWED_ACTIONS',
    description: 'Allowed actions for network timeout failures',
    conditions: { failureCode: 'NETWORK_TIMEOUT', allowedActions: ['RETRY_PAYMENT', 'ESCALATE_TO_HUMAN'] },
    actionMapping: ['RETRY_PAYMENT', 'ESCALATE_TO_HUMAN'],
    effect: 'ALLOW',
    classification: 'BUSINESS_POLICY',
    representability: 'PARTIALLY_REPRESENTABLE', // Partially representable because dynamic uses diagnosis category, not raw failureCode
    sourceFile: 'apps/api/src/seed/index.ts'
  },
  {
    id: 'insufficient_funds_cooldown',
    ruleType: 'COOLDOWN',
    description: 'Mandatory cooldown before retrying insufficient funds',
    conditions: { failureCode: 'INSUFFICIENT_FUNDS', hours: 24 },
    actionMapping: 'RETRY_PAYMENT',
    effect: 'DENY',
    classification: 'SAFETY_INVARIANT',
    representability: 'NOT_REPRESENTABLE', // No time/clock-based operators in current AST
    sourceFile: 'apps/api/src/seed/index.ts'
  },
  {
    id: 'high_value_escalation',
    ruleType: 'AMOUNT_LIMIT',
    description: 'Automatically escalate failures over 50,000 INR',
    conditions: { maxAmountPaise: 5000000, exceedAction: 'ESCALATE_TO_HUMAN' },
    actionMapping: 'ALL_ACTIONS_EXCEPT_ESCALATE',
    effect: 'DENY',
    classification: 'SAFETY_INVARIANT',
    representability: 'REPRESENTABLE',
    sourceFile: 'apps/api/src/seed/index.ts'
  },
  {
    id: 'standard_operating_procedure_v1',
    ruleType: 'STANDARD_OPERATING_PROCEDURE',
    description: 'Primary Recovery Policy SOP for Reasoner Mappings',
    conditions: { /* complex json rules */ },
    actionMapping: 'ALL',
    effect: 'ALLOW',
    classification: 'BUSINESS_POLICY',
    representability: 'PARTIALLY_REPRESENTABLE',
    sourceFile: 'apps/api/src/seed/index.ts'
  },
  {
    id: 'terminal_state_protection',
    ruleType: 'HARDCODED_ENGINE_CHECK',
    description: 'Case is already in a terminal state: RECOVERED, ESCALATED, ABANDONED, CLOSED',
    conditions: {},
    actionMapping: 'ALL_ACTIONS',
    effect: 'DENY',
    classification: 'SAFETY_INVARIANT',
    representability: 'REPRESENTABLE',
    sourceFile: 'apps/api/src/agent/policy/engine.ts'
  },
  {
    id: 'invalid_action_protection',
    ruleType: 'HARDCODED_ENGINE_CHECK',
    description: 'Unknown or unsupported action requested.',
    conditions: {},
    actionMapping: 'UNKNOWN_ACTIONS',
    effect: 'DENY',
    classification: 'SAFETY_INVARIANT',
    representability: 'NOT_REPRESENTABLE',
    sourceFile: 'apps/api/src/agent/policy/engine.ts'
  }
];
