import {
  type PolicyEvaluationContext,
  type PolicyDecision,
  type MaxRetriesCondition,
  type AllowedActionsCondition,
  type CooldownCondition,
  type AmountLimitCondition
} from './types';
import { SafetyGuard } from './safety-guard';

function createDeny(action: string, reason: string, escalation: boolean = false, contextDetails: Partial<PolicyDecision> = {}): PolicyDecision {
  return {
    allowed: false,
    action,
    reason,
    requiredEscalation: escalation,
    evaluatedPolicies: contextDetails.evaluatedPolicies || [],
    passedPolicies: contextDetails.passedPolicies || [],
    failedPolicies: contextDetails.failedPolicies || [],
  };
}

export function evaluateActionPolicy(context: PolicyEvaluationContext): PolicyDecision {
  const { requestedAction, caseState, paymentInfo, policies, currentTimestampMs } = context;
  const evaluatedPolicies: string[] = [];
  const passedPolicies: string[] = [];
  const failedPolicies: string[] = [];

  const updateDecision = (policyName: string, passed: boolean) => {
    evaluatedPolicies.push(policyName);
    if (passed) passedPolicies.push(policyName);
    else failedPolicies.push(policyName);
  };

  // 1. Validate action
  const invalidActionReason = SafetyGuard.checkInvalidAction(requestedAction);
  if (invalidActionReason) {
    return createDeny(requestedAction, invalidActionReason, false);
  }
  const validAction = requestedAction;

  // 2. Validate case state
  const terminalReason = SafetyGuard.checkTerminalState(validAction, caseState.status, caseState.finalOutcome);
  if (terminalReason) {
    return createDeny(validAction, terminalReason, false);
  }

  // Filter and sort policies by priority (descending)
  const activePolicies = policies
    .filter(p => p.isActive)
    .sort((a, b) => b.priority - a.priority);

  try {
    for (const policy of activePolicies) {
      let passed = true;
      let denyReason = '';
      let escalate = false;

      // Safely parse conditions
      let conditions: any;
      try {
        conditions = JSON.parse(policy.conditions);
      } catch (e) {
        // Fail-closed behavior on corrupted policy
        return createDeny(validAction, `Malformed policy configuration in ${policy.name}.`, true, { evaluatedPolicies, passedPolicies, failedPolicies });
      }

      switch (policy.ruleType) {
        case 'AMOUNT_LIMIT': {
          const limitCond = conditions as AmountLimitCondition;
          const reason = SafetyGuard.checkAmountLimit(validAction, paymentInfo.amount, limitCond);
          if (reason) {
            passed = false;
            denyReason = reason;
            if (validAction !== limitCond.exceedAction && limitCond.exceedAction === 'ESCALATE_TO_HUMAN') {
              escalate = true;
            }
          }
          break;
        }

        case 'ALLOWED_ACTIONS': {
          const allowedCond = conditions as AllowedActionsCondition;
          if (paymentInfo.failureCode === allowedCond.failureCode) {
            if (!allowedCond.allowedActions.includes(validAction)) {
              passed = false;
              denyReason = `Action ${validAction} is not permitted for failure code ${allowedCond.failureCode}.`;
            }
          }
          break;
        }

        case 'MAX_RETRIES': {
          const retryCond = conditions as MaxRetriesCondition;
          const reason = SafetyGuard.checkMaxRetries(validAction, caseState.attemptCount, retryCond);
          if (reason) {
            passed = false;
            denyReason = reason;
            if (caseState.attemptCount >= retryCond.maxRetries) {
              escalate = true;
            }
          }
          break;
        }

        case 'COOLDOWN': {
          const cooldownCond = conditions as CooldownCondition;
          const reason = SafetyGuard.checkCooldown(
            validAction, 
            paymentInfo.failureCode || 'UNKNOWN', 
            caseState.nextRetryAfter, 
            currentTimestampMs, 
            cooldownCond
          );
          if (reason) {
            passed = false;
            denyReason = reason;
          }
          break;
        }

        // TIME_WINDOW could be added here later
      }

      updateDecision(policy.name, passed);

      if (!passed) {
        return createDeny(validAction, denyReason, escalate, {
          evaluatedPolicies, passedPolicies, failedPolicies
        });
      }
    }
  } catch (error) {
    // Fail-closed on unforeseen errors
    return createDeny(validAction, `Unexpected error evaluating policies: ${(error as Error).message}`, true, {
      evaluatedPolicies, passedPolicies, failedPolicies
    });
  }

  // 9. Return Final Decision
  // If we reach here, all active policies passed or were non-applicable
  return {
    allowed: true,
    action: validAction,
    reason: 'All applicable policies passed.',
    requiredEscalation: validAction === 'ESCALATE_TO_HUMAN',
    evaluatedPolicies,
    passedPolicies,
    failedPolicies,
  };
}
