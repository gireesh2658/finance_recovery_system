import { z } from 'zod';
import { OperatorEnum, FieldRegistry } from './registry';

// ------------------------------------------------------------------
// AST Types
// ------------------------------------------------------------------
export const PolicyConditionBaseSchema = z.object({
  field: z.string(),
  operator: OperatorEnum,
  value: z.union([z.string(), z.number(), z.array(z.string())])
});

export type PolicyCondition = z.infer<typeof PolicyConditionBaseSchema>;

export type PolicyLogicalNode = {
  logicalOperator: 'AND' | 'OR';
  conditions: Array<PolicyLogicalNode | PolicyCondition>;
};

// Use lazy evaluation to define recursive schema
export const PolicyLogicalNodeSchema: z.ZodType<PolicyLogicalNode> = z.lazy(() =>
  z.object({
    logicalOperator: z.enum(['AND', 'OR']),
    conditions: z.array(z.union([PolicyLogicalNodeSchema, PolicyConditionBaseSchema])).min(1)
  })
);

export const PolicyASTSchema = z.union([PolicyLogicalNodeSchema, PolicyConditionBaseSchema]);
export type PolicyAST = z.infer<typeof PolicyASTSchema>;

// ------------------------------------------------------------------
// Validation Functions
// ------------------------------------------------------------------

export interface PolicyValidationResult {
  isValid: boolean;
  errors: string[];
}

const MAX_AST_DEPTH = 5;
const MAX_CONDITIONS_COUNT = 20;

export function validatePolicyAST(ast: unknown): PolicyValidationResult {
  const result = PolicyASTSchema.safeParse(ast);
  if (!result.success) {
    return {
      isValid: false,
      errors: result.error.errors.map(e => `${e.path.join('.')}: ${e.message}`)
    };
  }

  const errors: string[] = [];
  let conditionCount = 0;

  function traverse(node: PolicyAST, depth: number) {
    if (depth > MAX_AST_DEPTH) {
      errors.push(`AST exceeds maximum depth of ${MAX_AST_DEPTH}`);
      return;
    }

    if ('logicalOperator' in node) {
      for (const child of node.conditions) {
        traverse(child, depth + 1);
      }
    } else {
      conditionCount++;
      if (conditionCount > MAX_CONDITIONS_COUNT) {
        errors.push(`AST exceeds maximum condition count of ${MAX_CONDITIONS_COUNT}`);
        return;
      }

      const fieldDef = FieldRegistry[node.field];
      if (!fieldDef) {
        errors.push(`Unknown field: ${node.field}`);
        return;
      }

      if (!fieldDef.permittedOperators.includes(node.operator)) {
        errors.push(`Operator ${node.operator} not permitted for field ${node.field}`);
      }

      // Type checking
      if (node.operator === 'in' || node.operator === 'notIn') {
        if (!Array.isArray(node.value)) {
          errors.push(`Value for operator ${node.operator} on field ${node.field} must be an array`);
        } else if (node.value.some(v => typeof v !== fieldDef.type)) {
          errors.push(`Array values for field ${node.field} must all be of type ${fieldDef.type}`);
        }
      } else {
        if (typeof node.value !== fieldDef.type) {
          errors.push(`Value type mismatch for field ${node.field}. Expected ${fieldDef.type}, got ${typeof node.value}`);
        }
      }
    }
  }

  traverse(result.data, 1);

  return {
    isValid: errors.length === 0,
    errors
  };
}
