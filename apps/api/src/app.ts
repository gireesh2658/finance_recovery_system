import express from 'express';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import { config } from './config';
import { healthRoutes, createAuthRoutes, createOpsRoutes } from './routes';
import webhookRoutes from './routes/webhooks';
import { errorBoundary } from './middleware';

export function createApp(prismaClient?: PrismaClient) {
  const prisma = prismaClient ?? new PrismaClient();
  const app = express();

  // ── Webhooks (Must bypass global JSON parser for raw signature verification) ──
  app.use(`${config.server.apiPrefix}/webhooks`, webhookRoutes);

  // ── Body Parsing ──
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // ── CORS ──
  const allowedOrigins = config.cors.origin
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowedOrigins.includes('http://localhost:3001')) {
    allowedOrigins.push('http://localhost:3001');
  }

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
    })
  );

  // ── Routes ──
  app.use(config.server.apiPrefix, healthRoutes);
  app.use(`${config.server.apiPrefix}/auth`, createAuthRoutes(prisma));
  app.use(`${config.server.apiPrefix}/ops`, createOpsRoutes(prisma));

  // ── Error Boundary (must be registered AFTER routes) ──
  app.use(errorBoundary);

  return app;
}

const app = createApp();
export { app };
