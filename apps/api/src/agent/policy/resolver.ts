import type { Policy } from '@prisma/client';
import type {
  DynamicAuthorizationContext,
  PolicyResolutionResult,
  ResolvedPolicy,
  PolicyEffect
} from './types';
import { validatePolicyAST } from './ast';

export class PolicyResolver {
  public static resolvePolicies(
    policies: Policy[],
    context: DynamicAuthorizationContext,
    evaluationTime: Date
  ): PolicyResolutionResult {
    const candidatePolicies: ResolvedPolicy[] = [];
    const invalidPolicies: Array<{ policyId: string; error: string }> = [];
    const excludedPolicies: Array<{ policyId: string; reason: string }> = [];

    let considered = 0;

    for (const policy of policies) {
      // 1. Must be a dynamic business rule
      if (policy.ruleType !== 'DYNAMIC_BUSINESS_RULE') {
        continue;
      }
      
      considered++;

      // 2. Validate metadata
      if (!policy.appliesToAction || !policy.effect) {
        invalidPolicies.push({ policyId: policy.id, error: 'Missing appliesToAction or effect on DYNAMIC_BUSINESS_RULE' });
        continue;
      }

      // 3. Active status
      if (!policy.isActive) {
        excludedPolicies.push({ policyId: policy.id, reason: 'Policy is not active' });
        continue;
      }

      // 4. Temporal Model
      if (!policy.effectiveFrom) {
        invalidPolicies.push({ policyId: policy.id, error: 'Missing effectiveFrom date' });
        continue;
      }

      const effectiveFromTime = policy.effectiveFrom.getTime();
      const expiresAtTime = policy.expiresAt?.getTime() ?? Infinity;

      // Fail-closed for misconfigured dates
      if (expiresAtTime < effectiveFromTime) {
        invalidPolicies.push({ policyId: policy.id, error: 'Misconfigured dates: expiresAt < effectiveFrom' });
        continue;
      }

      const evalTimeMs = evaluationTime.getTime();

      // effectiveFrom <= evaluationTime AND (expiresAt is null OR evaluationTime < expiresAt)
      if (evalTimeMs < effectiveFromTime) {
        excludedPolicies.push({ policyId: policy.id, reason: 'Policy is not yet effective' });
        continue;
      }
      if (evalTimeMs >= expiresAtTime) {
        excludedPolicies.push({ policyId: policy.id, reason: 'Policy has expired' });
        continue;
      }

      // 5. Action Scope
      if (
        policy.appliesToAction !== 'ALL_ACTIONS' &&
        policy.appliesToAction !== context.proposedAction
      ) {
        excludedPolicies.push({ policyId: policy.id, reason: `Action scope mismatch: applies to ${policy.appliesToAction}, requested ${context.proposedAction}` });
        continue;
      }

      // 6. AST Validation
      let conditionsAst;
      try {
        conditionsAst = JSON.parse(policy.conditions);
      } catch (e) {
        invalidPolicies.push({ policyId: policy.id, error: 'Invalid JSON in conditions' });
        continue;
      }

      const astValidation = validatePolicyAST(conditionsAst);
      if (!astValidation.isValid) {
        invalidPolicies.push({ policyId: policy.id, error: `AST Validation Failed: ${astValidation.errors.join(', ')}` });
        continue;
      }

      candidatePolicies.push({
        policyId: policy.id,
        version: policy.version ?? '1.0.0',
        effect: policy.effect as PolicyEffect,
        appliesToAction: policy.appliesToAction,
        conditions: conditionsAst
      });
    }

    return {
      evaluationTime,
      policiesConsidered: considered,
      candidatePolicies,
      invalidPolicies,
      excludedPolicies
    };
  }
}
