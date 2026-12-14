import { z } from 'zod';

export const TrustLevelEnum = z.enum([
  'AUTHORITATIVE',
  'DETERMINISTIC_DERIVED',
  'AI_INFERENCE'
]);
export type TrustLevel = z.infer<typeof TrustLevelEnum>;

export const OperatorEnum = z.enum([
  'equals',
  'notEquals',
  'in',
  'notIn',
  'greaterThan',
  'lessThan',
  'greaterThanOrEqual',
  'lessThanOrEqual'
]);
export type Operator = z.infer<typeof OperatorEnum>;

export interface FieldDefinition {
  identifier: string;
  type: 'string' | 'number';
  source: string;
  trustLevel: TrustLevel;
  permittedOperators: Operator[];
}

export const FieldRegistry: Record<string, FieldDefinition> = {
  'diagnosis.category': {
    identifier: 'diagnosis.category',
    type: 'string',
    source: 'AI_DIAGNOSIS',
    trustLevel: 'AI_INFERENCE',
    permittedOperators: ['equals', 'notEquals', 'in', 'notIn']
  },
  'case.status': {
    identifier: 'case.status',
    type: 'string',
    source: 'RecoveryCase',
    trustLevel: 'AUTHORITATIVE',
    permittedOperators: ['equals', 'notEquals', 'in', 'notIn']
  },
  'case.attemptCount': {
    identifier: 'case.attemptCount',
    type: 'number',
    source: 'RecoveryCase',
    trustLevel: 'AUTHORITATIVE',
    permittedOperators: ['equals', 'notEquals', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual']
  },
  'payment.amountPaise': {
    identifier: 'payment.amountPaise',
    type: 'number',
    source: 'Payment',
    trustLevel: 'AUTHORITATIVE',
    permittedOperators: ['equals', 'notEquals', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual']
  },
  'payment.method': {
    identifier: 'payment.method',
    type: 'string',
    source: 'Payment',
    trustLevel: 'AUTHORITATIVE',
    permittedOperators: ['equals', 'notEquals', 'in', 'notIn']
  },
  'payment.status': {
    identifier: 'payment.status',
    type: 'string',
    source: 'Payment',
    trustLevel: 'AUTHORITATIVE',
    permittedOperators: ['equals', 'notEquals']
  },
  'customer.riskTier': {
    identifier: 'customer.riskTier',
    type: 'string',
    source: 'Customer',
    trustLevel: 'AUTHORITATIVE',
    permittedOperators: ['equals', 'notEquals', 'in', 'notIn']
  }
};
