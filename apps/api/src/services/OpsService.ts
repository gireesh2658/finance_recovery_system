import type { PrismaClient } from '@prisma/client';
import { RecoveryCaseRepository } from '../repositories/RecoveryCaseRepository';
import { PolicyRepository } from '../repositories/PolicyRepository';
import { StateMachineService } from '../agent/state/service';
import type { RecoveryCaseStatus } from '../agent/state/types';
import type { SafeOperatorDTO } from '../repositories/OperatorRepository';
import { AuthError } from './AuthService';
import { validatePolicyAST } from '../agent/policy/ast';

export class OpsService {
  private readonly caseRepo: RecoveryCaseRepository;
  private readonly policyRepo: PolicyRepository;
  private readonly stateMachine: StateMachineService;

  constructor(private readonly prisma: PrismaClient) {
    this.caseRepo = new RecoveryCaseRepository(prisma);
    this.policyRepo = new PolicyRepository(prisma);
    this.stateMachine = new StateMachineService(prisma);
  }

  public async getOverview() {
    return this.caseRepo.getOverviewStats();
  }

  public async listCases(filters: {
    status?: string;
    priority?: string;
    search?: string;
    page: number;
    limit: number;
  }) {
    return this.caseRepo.listCases(filters);
  }

  public async getCaseDetail(caseId: string) {
    const detail = await this.caseRepo.getCaseDetail(caseId);
    if (!detail) {
      throw new AuthError(`Recovery case ${caseId} not found`, 404);
    }
    return detail;
  }

  public async listReconciliations(limit = 50) {
    return this.caseRepo.listReconciliations(limit);
  }

  public async performHumanAction(
    caseId: string,
    operator: SafeOperatorDTO,
    action: 'ESCALATE' | 'CLOSE' | 'TRIGGER_REASSESSMENT',
    reason: string
  ) {
    if (action === 'TRIGGER_REASSESSMENT' && operator.role !== 'ADMIN') {
      throw new AuthError('Only ADMIN operators may trigger manual reassessment', 403);
    }

    const existing = await this.prisma.recoveryCase.findUnique({ where: { id: caseId } });
    if (!existing) {
      throw new AuthError(`Recovery case ${caseId} not found`, 404);
    }

    const targetStatus: RecoveryCaseStatus =
      action === 'ESCALATE'
        ? 'ESCALATED'
        : action === 'CLOSE'
          ? 'CLOSED'
          : 'REASSESSMENT_PENDING';

    const result = await this.stateMachine.requestTransition(
      caseId,
      existing.status as RecoveryCaseStatus,
      targetStatus,
      `Human ${operator.role} (${operator.email}): ${reason}`
    );

    await this.prisma.auditEvent.create({
      data: {
        caseId,
        eventType: 'HUMAN_CASE_ACTION',
        actor: 'HUMAN',
        details: JSON.stringify({
          operatorId: operator.id,
          operatorEmail: operator.email,
          role: operator.role,
          action,
          reason,
          fromState: existing.status,
          toState: targetStatus,
          success: result.success,
        }),
      },
    });

    if (!result.success) {
      throw new AuthError(result.reason, 409);
    }

    return result;
  }

  public async listPolicies() {
    return this.policyRepo.listAll();
  }

  public async createPolicy(
    operator: SafeOperatorDTO,
    input: {
      name: string;
      description: string;
      ruleType: string;
      conditions: string;
      priority: number;
      isActive: boolean;
      version?: string;
      appliesToAction?: string;
      effect?: 'ALLOW' | 'DENY' | 'REQUIRE_ESCALATION';
    }
  ) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input.conditions);
    } catch {
      throw new AuthError('Policy conditions must be valid JSON', 400);
    }

    if (input.ruleType === 'DYNAMIC_BUSINESS_RULE') {
      const astCheck = validatePolicyAST(parsed);
      if (!astCheck.isValid) {
        throw new AuthError(`Invalid policy AST: ${astCheck.errors[0] ?? 'invalid'}`, 400);
      }
    }

    try {
      const created = await this.policyRepo.createPolicy(input);
      await this.prisma.auditEvent.create({
        data: {
          eventType: 'POLICY_CREATED',
          actor: 'HUMAN',
          details: JSON.stringify({
            operatorId: operator.id,
            policyId: created.id,
            name: created.name,
            ruleType: created.ruleType,
          }),
        },
      });
      return created;
    } catch (err: unknown) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new AuthError(`Policy "${input.name}" already exists`, 409);
      }
      throw err;
    }
  }

  public async updatePolicy(
    operator: SafeOperatorDTO,
    policyId: string,
    input: { isActive?: boolean; priority?: number; description?: string }
  ) {
    const existing = await this.policyRepo.findById(policyId);
    if (!existing) {
      throw new AuthError('Policy not found', 404);
    }

    const updated = await this.policyRepo.updatePolicy(policyId, input);
    await this.prisma.auditEvent.create({
      data: {
        eventType: 'POLICY_UPDATED',
        actor: 'HUMAN',
        details: JSON.stringify({
          operatorId: operator.id,
          policyId: updated.id,
          changes: input,
        }),
      },
    });
    return updated;
  }
}
