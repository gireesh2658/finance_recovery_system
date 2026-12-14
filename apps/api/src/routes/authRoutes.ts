import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { AuthController } from '../controllers/AuthController';
import { AuthService } from '../services/AuthService';
import { requireAuth } from '../middleware/authMiddleware';

export function createAuthRoutes(prisma: PrismaClient): Router {
  const authService = new AuthService(prisma);
  const authController = new AuthController(authService);
  const router = Router();

  router.post('/login', (req, res) => authController.login(req, res));
  router.post('/logout', requireAuth(authService), (req, res) => authController.logout(req, res));
  router.get('/me', requireAuth(authService), (req, res) => authController.me(req, res));

  return router;
}
