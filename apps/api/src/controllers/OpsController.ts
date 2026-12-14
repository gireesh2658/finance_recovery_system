import type { Request, Response } from 'express';
import { BaseController } from './BaseController';
import { AuthError, AuthService } from '../services/AuthService';
import { OpsService } from '../services/OpsService';
import {
  CreateOperatorSchema,
  CreatePolicySchema,
  HumanCaseActionSchema,
  ListCasesQuerySchema,
  UpdateOperatorSchema,
  UpdatePolicySchema,
} from '../validators/opsValidators';

export class OpsController extends BaseController {
  constructor(
    private readonly opsService: OpsService,
    private readonly authService: AuthService
  ) {
    super();
  }

  public async overview(_req: Request, res: Response): Promise<void> {
    try {
      const stats = await this.opsService.getOverview();
      this.handleSuccess(res, stats);
    } catch (error) {
      this.handleError(error, res, 'overview');
    }
  }

  public async listCases(req: Request, res: Response): Promise<void> {
    try {
      const parsed = ListCasesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid query params', 400);
      }
      const data = await this.opsService.listCases(parsed.data);
      this.handleSuccess(res, data);
    } catch (error) {
      this.handleError(error, res, 'listCases');
    }
  }

  public async getCaseDetail(req: Request, res: Response): Promise<void> {
    try {
      const caseId = String(req.params.id || '');
      const data = await this.opsService.getCaseDetail(caseId);
      this.handleSuccess(res, data);
    } catch (error) {
      this.handleError(error, res, 'getCaseDetail');
    }
  }

  public async caseAction(req: Request, res: Response): Promise<void> {
    try {
      const parsed = HumanCaseActionSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid action payload', 400);
      }
      const caseId = String(req.params.id || '');
      const result = await this.opsService.performHumanAction(
        caseId,
        req.operator!,
        parsed.data.action,
        parsed.data.reason
      );
      this.handleSuccess(res, result);
    } catch (error) {
      this.handleError(error, res, 'caseAction');
    }
  }

  public async listReconciliations(_req: Request, res: Response): Promise<void> {
    try {
      const items = await this.opsService.listReconciliations();
      this.handleSuccess(res, { items });
    } catch (error) {
      this.handleError(error, res, 'listReconciliations');
    }
  }

  public async listPolicies(_req: Request, res: Response): Promise<void> {
    try {
      const items = await this.opsService.listPolicies();
      this.handleSuccess(res, { items });
    } catch (error) {
      this.handleError(error, res, 'listPolicies');
    }
  }

  public async createPolicy(req: Request, res: Response): Promise<void> {
    try {
      const parsed = CreatePolicySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid policy payload', 400);
      }
      const created = await this.opsService.createPolicy(req.operator!, parsed.data);
      this.handleSuccess(res, created, 'Policy created', 201);
    } catch (error) {
      this.handleError(error, res, 'createPolicy');
    }
  }

  public async updatePolicy(req: Request, res: Response): Promise<void> {
    try {
      const parsed = UpdatePolicySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid policy update', 400);
      }
      const policyId = String(req.params.id || '');
      const updated = await this.opsService.updatePolicy(req.operator!, policyId, parsed.data);
      this.handleSuccess(res, updated);
    } catch (error) {
      this.handleError(error, res, 'updatePolicy');
    }
  }

  public async listOperators(_req: Request, res: Response): Promise<void> {
    try {
      const items = await this.authService.listOperators();
      this.handleSuccess(res, { items });
    } catch (error) {
      this.handleError(error, res, 'listOperators');
    }
  }

  public async createOperator(req: Request, res: Response): Promise<void> {
    try {
      const parsed = CreateOperatorSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid operator payload', 400);
      }
      const created = await this.authService.createOperator(req.operator!, parsed.data);
      this.handleSuccess(res, created, 'Operator created', 201);
    } catch (error) {
      this.handleError(error, res, 'createOperator');
    }
  }

  public async updateOperator(req: Request, res: Response): Promise<void> {
    try {
      const parsed = UpdateOperatorSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid operator update', 400);
      }
      const targetId = String(req.params.id || '');
      const updated = await this.authService.updateOperator(req.operator!, targetId, parsed.data);
      this.handleSuccess(res, updated);
    } catch (error) {
      this.handleError(error, res, 'updateOperator');
    }
  }
}
