import dotenv from 'dotenv';

dotenv.config();

/**
 * Centralized, type-safe configuration.
 *
 * All environment variables are accessed exclusively through this module.
 * Direct `process.env` usage anywhere else is prohibited per backend-dev-guidelines.
 */
export const config = {
  env: process.env.NODE_ENV || 'development',
  isDev: process.env.NODE_ENV !== 'production',

  server: {
    port: parseInt(process.env.PORT || '4000', 10),
    apiPrefix: process.env.API_PREFIX || '/api',
  },

  database: {
    url: process.env.DATABASE_URL || 'file:./dev.db',
  },

  cors: {
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  },

  llm: {
    provider: process.env.LLM_PROVIDER || '',
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || '',
  },

  ai: {
    provider: process.env.AI_PROVIDER || (process.env.OPENROUTER_API_KEY ? 'OPENROUTER' : 'BASELINE'),
    apiKey: process.env.OPENROUTER_API_KEY || '',
    model: process.env.OPENROUTER_MODEL || 'qwen2.5:7b',
    baseUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',
    timeoutMs: parseInt(process.env.AI_TIMEOUT_MS || '30000', 10),
  },

  runtime: {
    enabled: process.env.WORKER_ENABLED !== 'false' && process.env.NODE_ENV !== 'test',
    pollIntervalMs: parseInt(process.env.WORKER_POLL_INTERVAL_MS || '5000', 10),
    maxReconciliationsPerTick: parseInt(process.env.WORKER_MAX_RECONCILIATIONS_PER_TICK || '10', 10),
    maxCasesPerTick: parseInt(process.env.WORKER_MAX_CASES_PER_TICK || '5', 10),
  },

  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    apiBaseUrl: process.env.RAZORPAY_API_BASE_URL || 'https://api.razorpay.com/v1',
    timeoutMs: parseInt(process.env.RAZORPAY_TIMEOUT_MS || '10000', 10),
    mode: process.env.RAZORPAY_MODE || (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET ? 'LIVE' : 'SIMULATED'),
  },

  auth: {
    sessionCookieName: process.env.SESSION_COOKIE_NAME || 'recovery_session',
    sessionTtlHours: parseInt(process.env.SESSION_TTL_HOURS || '24', 10),
    cookieSecure: process.env.NODE_ENV === 'production',
  },
} as const;
