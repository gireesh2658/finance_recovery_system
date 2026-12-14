import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { OpsController } from '../controllers/OpsController';
import { AuthService } from '../services/AuthService';
import { OpsService } from '../services/OpsService';
import { requireAuth, requireRole } from '../middleware/authMiddleware';

export function createOpsRoutes(prisma: PrismaClient): Router {
  const authService = new AuthService(prisma);
  const opsService = new OpsService(prisma);
  const opsController = new OpsController(opsService, authService);

  const router = Router();
  const auth = requireAuth(authService);

  router.use(auth);

  // Shared Ops Routes (ADMIN + REVIEWER)
  router.get('/overview', requireRole('ADMIN', 'REVIEWER'), (req, res) => opsController.overview(req, res));
  router.get('/cases', requireRole('ADMIN', 'REVIEWER'), (req, res) => opsController.listCases(req, res));
  router.get('/cases/:id', requireRole('ADMIN', 'REVIEWER'), (req, res) => opsController.getCaseDetail(req, res));
  router.post('/cases/:id/action', requireRole('ADMIN', 'REVIEWER'), (req, res) => opsController.caseAction(req, res));
  router.get('/reconciliations', requireRole('ADMIN', 'REVIEWER'), (req, res) => opsController.listReconciliations(req, res));
  router.get('/policies', requireRole('ADMIN', 'REVIEWER'), (req, res) => opsController.listPolicies(req, res));

  // Admin-Only Routes
  router.post('/policies', requireRole('ADMIN'), (req, res) => opsController.createPolicy(req, res));
  router.patch('/policies/:id', requireRole('ADMIN'), (req, res) => opsController.updatePolicy(req, res));
  router.get('/operators', requireRole('ADMIN'), (req, res) => opsController.listOperators(req, res));
  router.post('/operators', requireRole('ADMIN'), (req, res) => opsController.createOperator(req, res));
  router.patch('/operators/:id', requireRole('ADMIN'), (req, res) => opsController.updateOperator(req, res));

  return router;
}
