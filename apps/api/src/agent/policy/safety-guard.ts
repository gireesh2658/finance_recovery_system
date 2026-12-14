import {
  SupportedActionsEnum,
  type Policy,
  type AmountLimitCondition,
  type MaxRetriesCondition,
  type CooldownCondition
} from './types';

export interface SafetyGuardInput {
  proposedAction: string;
  caseState: {
    status: string;
    finalOutcome?: string | null;
    attemptCount: number;
    nextRetryAfter?: Date | null;
  };
  paymentState: {
    amount: number;
    status: string;
    failureCode?: string | null;
  };
  executionContext: {
    currentTimestampMs: number;
    safetyPolicies: Policy[];
  };
}

export interface SafetyGuardResult {
  allowed: boolean;
  violations: string[];
  checkedInvariants: string[];
  evaluatedAt: string;
}

export class SafetyGuard {
  /**
   * Unified evaluation for future authorization architecture.
   * Evaluates all invariants without short-circuiting to record all violations.
   */
  public static evaluate(input: SafetyGuardInput): SafetyGuardResult {
    const violations: string[] = [];
    const checkedInvariants: string[] = [];
    const evalTime = new Date(input.executionContext.currentTimestampMs).toISOString();

    checkedInvariants.push('INVALID_ACTION');
    const invalidActionReason = this.checkInvalidAction(input.proposedAction);
    if (invalidActionReason) violations.push(invalidActionReason);

    checkedInvariants.push('TERMINAL_CASE');
    const terminalReason = this.checkTerminalState(input.proposedAction, input.caseState.status, input.caseState.finalOutcome);
    if (terminalReason) violations.push(terminalReason);

    checkedInvariants.push('PAYMENT_ALREADY_SUCCESS');
    const paymentSuccessReason = this.checkPaymentAlreadySuccess(input.proposedAction, input.paymentState.status);
    if (paymentSuccessReason) violations.push(paymentSuccessReason);

    // Dynamic checks based on legacy policies
    for (const policy of input.executionContext.safetyPolicies) {
      if (!policy.isActive) continue;

      let conditions: any;
      try {
        conditions = JSON.parse(policy.conditions);
      } catch (e) {
        // Fail-closed on corrupted policy
        violations.push(`MALFORMED_SAFETY_POLICY: ${policy.name}`);
        checkedInvariants.push(`MALFORMED_SAFETY_POLICY_${policy.name}`);
        continue;
      }

      if (policy.ruleType === 'AMOUNT_LIMIT') {
        checkedInvariants.push('AMOUNT_LIMIT');
        const cond = conditions as AmountLimitCondition;
        const reason = this.checkAmountLimit(input.proposedAction, input.paymentState.amount, cond);
        if (reason) violations.push(reason);
      } else if (policy.ruleType === 'MAX_RETRIES') {
        checkedInvariants.push('MAX_RETRIES');
        const cond = conditions as MaxRetriesCondition;
        const reason = this.checkMaxRetries(input.proposedAction, input.caseState.attemptCount, cond);
        if (reason) violations.push(reason);
      } else if (policy.ruleType === 'COOLDOWN') {
        checkedInvariants.push('COOLDOWN');
        const cond = conditions as CooldownCondition;
        const reason = this.checkCooldown(
          input.proposedAction, 
          input.paymentState.failureCode || 'UNKNOWN',
          input.caseState.nextRetryAfter,
          input.executionContext.currentTimestampMs,
          cond
        );
        if (reason) violations.push(reason);
      }
    }

    return {
      allowed: violations.length === 0,
      violations,
      checkedInvariants,
      evaluatedAt: evalTime
    };
  }

  // --- Reusable deterministic safety invariants for legacy engine delegation ---

  public static checkInvalidAction(action: string): string | null {
    const parsedAction = SupportedActionsEnum.safeParse(action);
    if (!parsedAction.success) {
      return 'Unknown or unsupported action requested.';
    }
    return null;
  }

  public static checkTerminalState(_action: string, caseStatus: string, finalOutcome?: string | null): string | null {
    const terminalStates = ['RECOVERED', 'ESCALATED', 'ABANDONED', 'CLOSED'];
    if (terminalStates.includes(caseStatus) || (finalOutcome && terminalStates.includes(finalOutcome))) {
      return `Case is already in a terminal state: ${caseStatus} / ${finalOutcome || 'none'}.`;
    }
    return null;
  }

  public static checkPaymentAlreadySuccess(_action: string, paymentStatus: string): string | null {
    if (paymentStatus === 'SUCCESS') {
      return 'Payment is already in SUCCESS state. Action denied.';
    }
    return null;
  }

  public static checkAmountLimit(action: string, amountPaise: number, cond: AmountLimitCondition): string | null {
    if (amountPaise > cond.maxAmountPaise) {
      // Amount safety ceiling only applies if we aren't explicitly escalating
      if (action !== cond.exceedAction && cond.exceedAction === 'ESCALATE_TO_HUMAN') {
        return `Payment amount exceeds safe automated recovery limit. Escalation required.`;
      }
    }
    return null;
  }

  public static checkMaxRetries(action: string, attemptCount: number, cond: MaxRetriesCondition): string | null {
    if (action === 'RETRY_PAYMENT') {
      if (attemptCount < 0) {
        return `Invalid negative attempt count state.`;
      } else if (attemptCount >= cond.maxRetries) {
        return `Global maximum retries (${cond.maxRetries}) reached.`;
      }
    }
    return null;
  }

  public static checkCooldown(action: string, paymentFailureCode: string, nextRetryAfter: Date | null | undefined, currentTimestampMs: number, cond: CooldownCondition): string | null {
    if (action === 'RETRY_PAYMENT' && paymentFailureCode === cond.failureCode) {
      if (nextRetryAfter && currentTimestampMs < new Date(nextRetryAfter).getTime()) {
        return `Cooldown period has not elapsed. Next retry allowed after ${new Date(nextRetryAfter).toISOString()}.`;
      }
    }
    return null;
  }
}
