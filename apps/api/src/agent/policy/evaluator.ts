import type {
  DynamicAuthorizationContext,
  PolicyResolutionResult,
  ResolvedPolicy,
  PolicyEvaluationResult
} from './types';
import type { PolicyLogicalNode, PolicyCondition, PolicyAST } from './ast';

export class PolicyEvaluator {
  public static evaluate(
    resolution: PolicyResolutionResult,
    context: DynamicAuthorizationContext
  ): PolicyEvaluationResult {
    // 1. Fail closed on malformed policies in the resolution scope
    if (resolution.invalidPolicies.length > 0) {
      return {
        evaluationTime: resolution.evaluationTime,
        proposedAction: context.proposedAction,
        finalEffect: 'DENY',
        policiesMatched: [],
        conflictsDetected: false,
        mismatchCategory: 'INVALID_DYNAMIC_POLICY'
      };
    }

    // 2. Evaluate AST for each candidate policy
    const matchedPolicies: ResolvedPolicy[] = [];
    
    for (const policy of resolution.candidatePolicies) {
      const isMatch = this.evaluateAST(policy.conditions, context);
      if (isMatch) {
        matchedPolicies.push(policy);
      }
    }

    // 3. Apply Conflict Resolution (DENY OVERRIDES ALL)
    let hasAllow = false;
    let hasDeny = false;
    let hasEscalate = false;

    for (const policy of matchedPolicies) {
      if (policy.effect === 'ALLOW') hasAllow = true;
      if (policy.effect === 'DENY') hasDeny = true;
      if (policy.effect === 'REQUIRE_ESCALATION') hasEscalate = true; 
    }

    let finalEffect: 'ALLOW' | 'DENY' | 'REQUIRE_ESCALATION' = 'DENY';
    let conflictsDetected = false;

    if (hasAllow && (hasDeny || hasEscalate)) {
      conflictsDetected = true;
    }

    if (hasDeny) {
      finalEffect = 'DENY';
    } else if (hasEscalate) {
      finalEffect = 'REQUIRE_ESCALATION';
    } else if (hasAllow) {
      finalEffect = 'ALLOW';
    } else {
      // 4. No-policy fallback
      finalEffect = 'DENY'; // NO APPLICABLE POLICY -> DENY
    }

    return {
      evaluationTime: resolution.evaluationTime,
      proposedAction: context.proposedAction,
      finalEffect,
      policiesMatched: matchedPolicies,
      conflictsDetected,
      mismatchCategory: matchedPolicies.length === 0 ? 'MISSING_DYNAMIC_POLICY' : undefined
    };
  }

  private static evaluateAST(ast: PolicyAST, context: DynamicAuthorizationContext): boolean {
    if ('logicalOperator' in ast) {
      return this.evaluateLogicalNode(ast, context);
    } else {
      return this.evaluateConditionNode(ast, context);
    }
  }

  private static evaluateLogicalNode(node: PolicyLogicalNode, context: DynamicAuthorizationContext): boolean {
    if (node.logicalOperator === 'AND') {
      return node.conditions.every(child => this.evaluateAST(child as PolicyAST, context));
    } else if (node.logicalOperator === 'OR') {
      return node.conditions.some(child => this.evaluateAST(child as PolicyAST, context));
    }
    return false;
  }

  private static evaluateConditionNode(node: PolicyCondition, context: DynamicAuthorizationContext): boolean {
    const contextValue = this.getFieldValue(node.field, context);
    
    // Type check before comparison. No coercion.
    if (node.operator === 'in' || node.operator === 'notIn') {
      if (!Array.isArray(node.value)) return false;
      if (typeof contextValue !== typeof node.value[0]) return false;
    } else {
      if (typeof contextValue !== typeof node.value) return false;
    }

    switch (node.operator) {
      case 'equals':
        return contextValue === node.value;
      case 'notEquals':
        return contextValue !== node.value;
      case 'greaterThan':
        return typeof contextValue === 'number' && typeof node.value === 'number' && contextValue > node.value;
      case 'lessThan':
        return typeof contextValue === 'number' && typeof node.value === 'number' && contextValue < node.value;
      case 'greaterThanOrEqual':
        return typeof contextValue === 'number' && typeof node.value === 'number' && contextValue >= node.value;
      case 'lessThanOrEqual':
        return typeof contextValue === 'number' && typeof node.value === 'number' && contextValue <= node.value;
      case 'in':
        return Array.isArray(node.value) && node.value.includes(contextValue as any);
      case 'notIn':
        return Array.isArray(node.value) && !node.value.includes(contextValue as any);
      default:
        return false;
    }
  }

  private static getFieldValue(field: string, context: DynamicAuthorizationContext): string | number | undefined {
    // Hardcoded field extraction to prevent arbitrary path evaluation
    switch (field) {
      case 'diagnosis.category':
        return context.diagnosis.category;
      case 'case.status':
        return context.caseState.status;
      case 'case.attemptCount':
        return context.caseState.attemptCount;
      case 'payment.amountPaise':
        return context.paymentState.amount;
      case 'payment.method':
        return context.paymentState.method;
      case 'payment.status':
        return context.paymentState.status;
      case 'customer.riskTier':
        return context.customerState.riskTier;
      default:
        return undefined; // Will cause type-mismatch in evaluator, leading to false
    }
  }
}
