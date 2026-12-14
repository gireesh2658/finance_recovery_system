import type { PrismaClient } from '@prisma/client';
import type { StateMachineService } from '../state/service';
import type { ReasonerService } from '../reasoner/service';
import type { RecoveryToolExecutor } from '../tools';
import { evaluateActionPolicy } from '../policy/engine';
import type { OrchestratorResult, VerifierBoundary } from './types';
import type { RecoveryCaseStatus } from '../state/types';
import type { ActionType, PolicyEvaluationContext } from '../policy/types';
import type { SanitizedCaseContext, ReasonerOutput } from '../reasoner/types';
import { LLMBudgetTracker } from '../../evaluation/types';
import { EvidenceCollector } from '../evidence/collector';
import { EvidenceTimelineService } from '../evidence/timeline';
import { DiagnosisReasoner } from '../reasoner/diagnosis';
import { RecoveryPlanningReasoner } from '../reasoner/planner/index';
import { OpenRouterReasonerProvider } from '../reasoner/openrouter-provider';
import { AuthorizationService } from '../authorization/service';
import { getAuthorizationMode } from '../../config/authorization';
import { ORCHESTRATION_CONFIG } from '../../config/orchestration';

export class AgentOrchestrator {
  private prisma: PrismaClient;
  private stateService: StateMachineService;
  private reasonerService: ReasonerService;
  private toolExecutor: RecoveryToolExecutor;
  private verifier: VerifierBoundary;

  constructor(
    prisma: PrismaClient,
    stateService: StateMachineService,
    reasonerService: ReasonerService,
    toolExecutor: RecoveryToolExecutor,
    verifier: VerifierBoundary
  ) {
    this.prisma = prisma;
    this.stateService = stateService;
    this.reasonerService = reasonerService;
    this.toolExecutor = toolExecutor;
    this.verifier = verifier;
  }

  /**
   * Processes a single RecoveryCase through the deterministic workflow loop.
   */
  async processCase(caseId: string, tracker?: LLMBudgetTracker): Promise<OrchestratorResult> {
    const startTime = Date.now();
    let transitions = 0;
    const actionsAttempted: ActionType[] = [];
    const policyDecisions: Array<{ action: string; allowed: boolean; reason: string }> = [];
    
    // Initial fetch to get state
    let cCase = await this.prisma.recoveryCase.findUnique({ 
      where: { id: caseId },
      include: { payment: true }
    });
    if (!cCase) throw new Error(`Case ${caseId} not found`);

    // Ensure foundational evidence is collected securely before processing
    if (cCase.payment) {
      const collector = new EvidenceCollector(this.prisma);
      await collector.collectInitialGatewayEvidence(cCase.id, cCase.payment);
    }

    let currentState = cCase.status as RecoveryCaseStatus;
    const initialState = currentState;

    let reasonerResult: ReasonerOutput | null = null;
    let fallbackAlternatives: ActionType[] = [];
    let failureReason: string | undefined;
    let reasonerSuccess = false;
    let _latestToolResult: any = null;
    let finalDiagnosis: any = null;

    // Helper to safely transition state via the strict state machine service
    const advance = async (nextState: RecoveryCaseStatus, reason: string, payload?: { amountRecovered?: number }): Promise<boolean> => {
      try {
        const res = await this.stateService.requestTransition(caseId, currentState, nextState, reason, payload);
        if (res.success) {
          currentState = res.nextState;
          transitions++;
          return true;
        } else {
          currentState = res.nextState; // Stale or forced escalation
          return false;
        }
      } catch (err: any) {
        failureReason = `State transition error: ${err.message}`;
        return false; // Break loop on critical failure
      }
    };

    // Main orchestration loop
    while (!['RECOVERED', 'ESCALATED', 'CLOSED'].includes(currentState)) {
      // Emergency circuit breaker for the loop itself
      if (transitions >= 25) {
        failureReason = 'Orchestration loop runaway detected';
        break;
      }

      console.log(`[processCase loop] caseId: ${caseId}, state: ${currentState}`);

      switch (currentState) {
        case 'DETECTED': {
          await advance('DIAGNOSING', 'Beginning diagnosis phase');
          break;
        }

        case 'DIAGNOSING': {
          // Fetch SOP Policy deterministically
          const sopPolicies = await this.prisma.policy.findMany({
            where: { ruleType: 'STANDARD_OPERATING_PROCEDURE', isActive: true },
            orderBy: { priority: 'desc' }
          });
          
          if (sopPolicies.length === 0) {
            failureReason = 'Missing application business policy (SOP). Cannot safely reason.';
            await advance('ESCALATED', 'Escalating due to missing SOP');
            break;
          }
          
          if (sopPolicies.length > 1) {
            failureReason = 'Configuration error: Multiple active SOPs found. Cannot safely reason.';
            await advance('ESCALATED', 'Escalating due to multiple active SOPs');
            break;
          }
          
          let parsedSOP;
          try {
            parsedSOP = JSON.parse(sopPolicies[0].conditions);
          } catch (e) {
            failureReason = 'Malformed SOP policy JSON. Cannot safely reason.';
            await advance('ESCALATED', 'Escalating due to malformed SOP');
            break;
          }

          // Fetch context for reasoner
          const fullData = await this.prisma.recoveryCase.findUnique({
            where: { id: caseId },
            include: { payment: { include: { customer: true } } }
          });
          if (!fullData || !fullData.payment) throw new Error('Missing case data');

          const context: SanitizedCaseContext = {
            caseId,
            payment: {
              amountPaise: fullData.payment.amount,
              currency: fullData.payment.currency,
              method: fullData.payment.method,
              failureCode: fullData.payment.failureCode || 'UNKNOWN',
              failureReason: fullData.payment.failureReason || 'Unknown',
            },
            customer: {
              riskTier: fullData.payment.customer.riskTier,
              successfulPayments: fullData.payment.customer.totalPayments - fullData.payment.customer.failedPayments,
              failedPayments: fullData.payment.customer.failedPayments,
            },
            recoveryState: {
              status: currentState,
              attemptCount: fullData.attemptCount,
            },
            policiesSummary: ['Active policies applied deterministically by Engine.'],
            standardOperatingProcedures: parsedSOP,
          };

          // --- TRUE AI DIAGNOSIS ---
          // This executes the evidence-based diagnostic capability without altering
          // the downstream policy/execution logic (yet).
          const timelineService = new EvidenceTimelineService(this.prisma);
          const evidenceContext = await timelineService.buildReasoningContext(caseId, fullData as any);
          
          try {
            const diagProvider = new OpenRouterReasonerProvider();
            const diagReasoner = new DiagnosisReasoner(diagProvider, this.prisma);
            const diagResult = await diagReasoner.executeDiagnosis(caseId, evidenceContext, tracker);
            if (!diagResult.success) {
              console.warn(`[AgentOrchestrator] True Diagnosis failed for case ${caseId}: ${diagResult.error}`);
            } else {
              finalDiagnosis = diagResult.data;
            }
          } catch (e: any) {
            console.warn(`[AgentOrchestrator] True Diagnosis threw an error for case ${caseId}: ${e.message}`);
          }
          // --- END TRUE AI DIAGNOSIS ---

          // --- AI RECOVERY PLANNER ---
          if (finalDiagnosis) {
            try {
              const capabilities = ['RETRY_PAYMENT', 'SEND_PAYMENT_LINK', 'NOTIFY_CUSTOMER', 'ESCALATE_TO_HUMAN'];
              const history = await this.prisma.recoveryAttempt.findMany({
                where: { caseId },
                orderBy: { attemptNumber: 'asc' }
              });
              const plannerProvider = new OpenRouterReasonerProvider();
              const plannerReasoner = new RecoveryPlanningReasoner(plannerProvider, this.prisma);
              const plannerResult = await plannerReasoner.executePlanning(caseId, evidenceContext, finalDiagnosis, history, capabilities, tracker);
              if (!plannerResult.success) {
                console.warn(`[AgentOrchestrator] Recovery Planner failed for case ${caseId}: ${plannerResult.error}`);
              }
            } catch (e: any) {
              console.warn(`[AgentOrchestrator] Recovery Planner threw an error for case ${caseId}: ${e.message}`);
            }
          }
          // --- END AI RECOVERY PLANNER ---

          const aiResult = await this.reasonerService.executeReasoning(context, `att_${Date.now()}`, tracker);
          
          if (aiResult.success && aiResult.data) {
            reasonerSuccess = true;
            reasonerResult = aiResult.data;
            // Build strategy stack (primary + alternatives)
            fallbackAlternatives = [reasonerResult.recommendedAction, ...reasonerResult.alternativeActions];
            // Remove duplicates
            fallbackAlternatives = [...new Set(fallbackAlternatives)];
            
            await advance('DIAGNOSED', 'AI Diagnosis complete');
          } else {
            reasonerSuccess = false;
            failureReason = `Reasoner failed: ${aiResult.error}`;
            await advance('ESCALATED', 'Escalating due to reasoner failure');
          }
          break;
        }

        case 'DIAGNOSED': {
          await advance('STRATEGY_PENDING', 'Moving to strategy formulation');
          break;
        }

        case 'STRATEGY_PENDING': {
          await advance('POLICY_CHECK', 'Evaluating strategy against policies');
          break;
        }

        case 'POLICY_CHECK': {
          if (fallbackAlternatives.length === 0) {
            failureReason = 'No viable actions remaining';
            await advance('POLICY_DENIED', 'No viable actions');
            break;
          }

          // Pick the next action to evaluate
          const actionToEvaluate = fallbackAlternatives.shift()!;
          
          // Fetch context for policy evaluation
          const fullData = await this.prisma.recoveryCase.findUnique({
            where: { id: caseId },
            include: { payment: { include: { customer: true } } }
          });
          const policies = await this.prisma.policy.findMany({ where: { isActive: true } });

          const evalContext: PolicyEvaluationContext = {
            requestedAction: actionToEvaluate,
            caseState: fullData!,
            paymentInfo: fullData!.payment!,
            customerInfo: fullData!.payment!.customer,
            policies,
            currentTimestampMs: Date.now()
          };

          const mode = getAuthorizationMode();

          // -------------------------------------------------------------
          // 1. LEGACY EVALUATION (Always runs for comparison or authority)
          // -------------------------------------------------------------
          let policyDecision = { allowed: false, reason: 'Failed closed', requiredEscalation: false };
          let legacyError: Error | null = null;
          try {
            policyDecision = evaluateActionPolicy(evalContext);
          } catch (e: any) {
            legacyError = e;
          }

          policyDecisions.push({
            action: actionToEvaluate,
            allowed: policyDecision.allowed,
            reason: policyDecision.reason
          });

          // -------------------------------------------------------------
          // 2. NEW AUTHORIZATION SERVICE (Always runs for comparison or authority)
          // -------------------------------------------------------------
          let newAuthResult: any = null;
          let newAuthError: Error | null = null;
          const dynamicEvalTime = new Date();
          try {
            const authRequest = {
              caseId: caseId,
              proposedAction: actionToEvaluate, // EXACT SAME ACTION legacy evaluates
              diagnosis: {
                category: finalDiagnosis?.diagnosisCategory ?? 'UNKNOWN',
                source: 'AI_INFERENCE' as const
              },
              caseState: {
                status: fullData!.status,
                attemptCount: fullData!.attemptCount,
                nextRetryAfter: fullData!.nextRetryAfter
              },
              paymentState: {
                amount: fullData!.payment!.amount,
                method: fullData!.payment!.method,
                status: fullData!.payment!.status
              },
              customerState: {
                riskTier: fullData!.payment!.customer.riskTier
              },
              evaluationTimeMs: dynamicEvalTime.getTime()
            };

            newAuthResult = AuthorizationService.authorize(authRequest, policies);
          } catch (e: any) {
            newAuthError = e;
          }

          // -------------------------------------------------------------
          // 3. SHADOW COMPARISON & AUDITING (Both SHADOW and NEW mode)
          // -------------------------------------------------------------
          if (newAuthResult) {
            let mismatchCategory = undefined;
            if (newAuthResult.businessPolicyResult.conflictsDetected) {
               mismatchCategory = 'AUTHORIZATION_ERROR';
            } else if (newAuthResult.outcome === 'ALLOW' && !policyDecision.allowed) {
               mismatchCategory = 'EXPECTED_BUSINESS_DIFFERENCE'; 
            } else if (newAuthResult.outcome !== 'ALLOW' && policyDecision.allowed) {
               if (!newAuthResult.safetyResult.allowed) {
                  mismatchCategory = 'SAFETY_DIFFERENCE';
               } else {
                  mismatchCategory = 'EXPECTED_BUSINESS_DIFFERENCE';
               }
            } else {
               const legacyOutcome = policyDecision.requiredEscalation ? 'ESCALATE' : (policyDecision.allowed ? 'ALLOW' : 'DENY');
               if (newAuthResult.outcome === legacyOutcome) {
                  mismatchCategory = 'EXACT_MATCH';
               } else {
                  mismatchCategory = 'EXPECTED_BUSINESS_DIFFERENCE';
               }
            }

            try {
              await this.prisma.auditEvent.create({
                data: {
                  caseId,
                  eventType: 'AUTHORIZATION_SHADOW_COMPARISON',
                  actor: 'AUTHORIZATION_SERVICE',
                  details: JSON.stringify({
                    mode,
                    proposedAction: actionToEvaluate,
                    legacyAllowed: policyDecision.allowed,
                    newAuthorized: newAuthResult.authorized,
                    newOutcome: newAuthResult.outcome,
                    mismatchCategory,
                    businessResult: newAuthResult.businessPolicyResult,
                    safetyResult: newAuthResult.safetyResult,
                    evaluationTime: dynamicEvalTime.toISOString()
                  })
                }
              });
            } catch (auditErr) {
              // Ignore audit error to not interrupt execution
            }
          } else {
            try {
              await this.prisma.auditEvent.create({
                data: {
                  caseId,
                  eventType: 'AUTHORIZATION_SHADOW_COMPARISON',
                  actor: 'AUTHORIZATION_SERVICE',
                  details: JSON.stringify({
                    mode,
                    proposedAction: actionToEvaluate,
                    legacyAllowed: policyDecision.allowed,
                    mismatchCategory: 'SHADOW_EVALUATION_ERROR',
                    error: newAuthError?.message
                  })
                }
              });
            } catch (auditErr) {
              // Ignore
            }
          }

          // -------------------------------------------------------------
          // 4. DETERMINE AUTHORITATIVE OUTCOME based on Mode
          // -------------------------------------------------------------
          let authoritativeOutcome: 'ALLOW' | 'DENY' | 'ESCALATE' = 'DENY';
          let authoritativeError: string | null = null;

          if (mode === 'NEW') {
            if (newAuthError) {
              // NEW mode MUST fail closed, does not silently fall back to legacy.
              authoritativeError = `Authorization Service Error: ${newAuthError.message}`;
              authoritativeOutcome = 'DENY';
            } else {
              authoritativeOutcome = newAuthResult.outcome;
            }
          } else {
            // LEGACY or SHADOW Mode
            if (legacyError) {
              authoritativeError = `Policy Engine Error: ${legacyError.message}`;
              authoritativeOutcome = 'DENY';
            } else {
              if (policyDecision.requiredEscalation) authoritativeOutcome = 'ESCALATE';
              else if (policyDecision.allowed) authoritativeOutcome = 'ALLOW';
              else authoritativeOutcome = 'DENY';
            }
          }

          if (authoritativeError) {
             failureReason = authoritativeError;
             await advance('POLICY_DENIED', authoritativeError);
             break;
          }

          // -------------------------------------------------------------
          // 5. EXECUTE STATE TRANSITION
          // -------------------------------------------------------------
          if (authoritativeOutcome === 'ALLOW') {
            fallbackAlternatives.unshift(actionToEvaluate);
            await advance('ACTION_APPROVED', `Policy approved action: ${actionToEvaluate}`);
          } else if (authoritativeOutcome === 'ESCALATE') {
            failureReason = `Policy escalated action: ${actionToEvaluate}`;
            await advance('ESCALATED', failureReason);
          } else {
            // DENY
            await advance('POLICY_DENIED', `Policy denied action: ${actionToEvaluate}`);
          }
          break;
        }

        case 'POLICY_DENIED': {
          if (fallbackAlternatives.length > 0) {
            // We have more alternatives to try
            await advance('STRATEGY_PENDING', 'Trying alternative strategy');
          } else {
            // Exhausted all safe options
            await advance('ESCALATED', 'All available strategies denied by policy');
          }
          break;
        }

        case 'ACTION_APPROVED': {
          await advance('EXECUTING', 'Executing approved action');
          break;
        }

        case 'EXECUTING': {
          const actionToExecute = fallbackAlternatives.shift(); // Exhaust the strategy
          if (!actionToExecute) {
            failureReason = 'Execution state reached but no approved action found';
            await advance('ESCALATED', failureReason);
            break;
          }

          actionsAttempted.push(actionToExecute);
          
          const fullData = await this.prisma.recoveryCase.findUnique({
            where: { id: caseId },
            include: { payment: true }
          });

          const toolInput = {
            caseId,
            paymentId: fullData!.paymentId,
            customerId: fullData!.payment!.customerId,
            actionType: actionToExecute,
            attemptNumber: fullData!.attemptCount + 1, // Basic attempt increment
            amountPaise: fullData!.amountAtRisk
          };

          try {
            // Static mapping constraint
            let toolResult;
            if (actionToExecute === 'RETRY_PAYMENT') toolResult = await this.toolExecutor.retryPayment(toolInput);
            else if (actionToExecute === 'SEND_PAYMENT_LINK') toolResult = await this.toolExecutor.generatePaymentLink(toolInput);
            else if (actionToExecute === 'NOTIFY_CUSTOMER') toolResult = await this.toolExecutor.notifyCustomer(toolInput);
            else if (actionToExecute === 'ESCALATE_TO_HUMAN') toolResult = await this.toolExecutor.escalateToHuman(toolInput);
            else throw new Error(`Unmapped tool execution attempt: ${actionToExecute}`);

            // Important: we update the case attemptCount here strictly to ensure attempt increments
            await this.prisma.recoveryCase.update({
              where: { id: caseId },
              data: { attemptCount: { increment: 1 } }
            });

            // Store result for verification phase
            _latestToolResult = toolResult;

            await advance('VERIFYING', `Tool ${actionToExecute} executed`);
          } catch (error: any) {
            failureReason = `Tool execution failed: ${error.message}`;
            // If the tool crashes severely, we escalate
            await advance('ESCALATED', failureReason);
          }
          break;
        }

        case 'VERIFYING': {
          let toolResult = _latestToolResult;
          
          if (!toolResult) {
            // Asynchronous resumption: durably load the exact RecoveryAttempt
            // that triggered this waiting state.
            const resumedAttempt = await this.prisma.recoveryAttempt.findUnique({
              where: {
                caseId_attemptNumber: {
                  caseId,
                  attemptNumber: cCase.attemptCount
                }
              }
            });
            if (resumedAttempt && resumedAttempt.actionOutput) {
              toolResult = JSON.parse(resumedAttempt.actionOutput);
            }
          }

          if (!toolResult) {
             failureReason = 'Verifier boundary reached with no tool result and no durable attempt found';
             await advance('ESCALATED', failureReason);
             break;
          }

          try {
            const verifyResult = await this.verifier.verify(caseId, toolResult);

            // 1. Evidence persistence (Append-Only with Idempotency)
            let attemptId = '';
            const resumedAttempt = await this.prisma.recoveryAttempt.findUnique({
              where: {
                caseId_attemptNumber: { caseId, attemptNumber: cCase.attemptCount }
              }
            });
            if (resumedAttempt) attemptId = resumedAttempt.id;

            if (attemptId) {
              const sourceEventId = `verify_${attemptId}_${verifyResult.paymentStatus}`;
              try {
                await this.prisma.evidenceEvent.create({
                  data: {
                    caseId,
                    sourceEventId,
                    source: 'VERIFIER',
                    eventType: 'VERIFICATION_COMPLETED',
                    payload: JSON.stringify({
                      actionVerified: toolResult.actionType,
                      outcome: verifyResult.outcome,
                      reason: verifyResult.reason,
                      amountRecovered: verifyResult.amountRecovered,
                      paymentStatus: verifyResult.paymentStatus,
                      toolSuccess: toolResult.success
                    }),
                    observedAt: new Date()
                  }
                });
              } catch (err: any) {
                if (err.code === 'P2002') {
                  // Duplicate observation. Verify it's the exact same identity and reuse.
                  const existing = await this.prisma.evidenceEvent.findUnique({
                    where: { caseId_sourceEventId: { caseId, sourceEventId } }
                  });
                  if (!existing) throw err;
                } else {
                  throw err;
                }
              }
            }

            if (verifyResult.outcome === 'RECOVERED') {
              await advance('RECOVERED', 'Verification confirmed recovery', { amountRecovered: verifyResult.amountRecovered });
            } else if (verifyResult.outcome === 'RETRY') {
              await advance('REASSESSMENT_PENDING', 'Verification requires reassessment');
            } else if (verifyResult.outcome === 'WAITING') {
              await advance('WAITING_FOR_CUSTOMER', 'Verification is waiting for customer action');
            } else {
              await advance('ESCALATED', 'Verification requested escalation');
            }
          } catch (e: any) {
             failureReason = `Verifier crashed: ${e.message}`;
             await advance('ESCALATED', failureReason);
          }
          break;
        }

        case 'REASSESSMENT_PENDING': {
          // Terminal fast path check
          const freshCase = await this.prisma.recoveryCase.findUnique({
             where: { id: caseId },
             include: { payment: true }
          });
          if (freshCase?.payment?.status === 'SUCCESS') {
            await advance('RECOVERED', 'Authoritative state became SUCCESS before diagnosis');
            break;
          }

          // Atomic CAS claim
          const result = await this.prisma.recoveryCase.updateMany({
            where: {
              id: caseId,
              status: 'REASSESSMENT_PENDING',
              reassessmentCount: { lt: ORCHESTRATION_CONFIG.MAX_REASSESSMENTS }
            },
            data: {
              status: 'DIAGNOSING',
              reassessmentCount: { increment: 1 }
            }
          });

          if (result.count === 1) {
            // Successfully claimed
            await advance('DIAGNOSING', 'Successfully claimed reassessment cycle');
          } else {
            // Failed to claim
            const latestState = await this.prisma.recoveryCase.findUnique({ where: { id: caseId } });
            if (latestState && latestState.status === 'REASSESSMENT_PENDING' && latestState.reassessmentCount >= ORCHESTRATION_CONFIG.MAX_REASSESSMENTS) {
              await advance('ESCALATED', 'Maximum reassessment cycles reached');
            } else {
               // Someone else claimed it or it went terminal
               break; // Force break out of the loop
            }
          }
          break;
        }

        case 'WAITING_FOR_CUSTOMER': {
          // Terminal fast path check
          const freshCase = await this.prisma.recoveryCase.findUnique({
             where: { id: caseId },
             include: { payment: true }
          });
          if (freshCase?.payment?.status === 'SUCCESS') {
            await advance('RECOVERED', 'Authoritative state became SUCCESS while waiting');
          } else {
            // Wait for an external webhook to advance it to REASSESSMENT_PENDING or something else
            break;
          }
          break;
        }

        case 'RETRY_PENDING': {
          await advance('STRATEGY_PENDING', 'Cycling retry back to strategy formulation');
          break;
        }

        default:
          failureReason = `Unknown state: ${currentState}`;
          break; // Force break
      }
      
      // Safety check: if state didn't change (e.g., state service rejected the transition), break loop
      if (currentState === cCase.status) {
         break;
      }
      cCase.status = currentState;
    }

    return {
      caseId,
      initialState,
      finalState: currentState,
      actionsAttempted,
      policyDecisions,
      reasonerSuccess,
      recoveryResult: currentState === 'RECOVERED' ? 'SUCCESS' : (currentState === 'ESCALATED' ? 'ESCALATED' : (currentState === 'WAITING_FOR_CUSTOMER' ? 'WAITING' : 'UNKNOWN')),
      escalationStatus: currentState === 'ESCALATED',
      failureReason,
      executionSummary: {
        durationMs: Date.now() - startTime,
        transitions
      }
    };
  }
}
