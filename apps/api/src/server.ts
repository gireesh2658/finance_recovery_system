import { PrismaClient } from '@prisma/client';
import { app } from './app';
import { config } from './config';
import { ReconciliationWorker } from './agent/evidence/reconciliation.worker';
import { RazorpayProviderAdapter } from './agent/evidence/provider/razorpay-adapter';
import { TestProviderAdapter } from './agent/evidence/provider/test-adapter';
import { StateMachineService } from './agent/state/service';
import { ReasonerService } from './agent/reasoner/service';
import { getReasonerProvider } from './agent/reasoner/factory';
import { RecoveryToolExecutor } from './agent/tools';
import { RazorpayExecutionGateway, SimulatedGatewayAdapter } from './agent/tools/gateway-adapter';
import { OutcomeVerifier } from './agent/verifier';
import { AgentOrchestrator } from './agent/orchestrator';
import { RecoveryRuntime } from './services/RecoveryRuntime';

const PORT = config.server.port;
const prisma = new PrismaClient();

const isLiveRazorpay = config.razorpay.mode === 'LIVE';
const reconciliationProvider = isLiveRazorpay
  ? new RazorpayProviderAdapter({
      keyId: config.razorpay.keyId,
      keySecret: config.razorpay.keySecret,
      webhookSecret: config.razorpay.webhookSecret,
      apiBaseUrl: config.razorpay.apiBaseUrl,
      timeoutMs: config.razorpay.timeoutMs,
    })
  : new TestProviderAdapter();

const gatewayAdapter = isLiveRazorpay
  ? new RazorpayExecutionGateway({
      keyId: config.razorpay.keyId,
      keySecret: config.razorpay.keySecret,
      apiBaseUrl: config.razorpay.apiBaseUrl,
      timeoutMs: config.razorpay.timeoutMs,
    })
  : new SimulatedGatewayAdapter();

const reasonerProvider = getReasonerProvider(config.ai.provider);
const reasonerService = new ReasonerService(prisma, reasonerProvider, config.ai.model);
const stateService = new StateMachineService(prisma);
const toolExecutor = new RecoveryToolExecutor(prisma, gatewayAdapter);
const verifier = new OutcomeVerifier(prisma);
const orchestrator = new AgentOrchestrator(prisma, stateService, reasonerService, toolExecutor, verifier);
const worker = new ReconciliationWorker(prisma, reconciliationProvider);

const runtime = new RecoveryRuntime({
  prisma,
  worker,
  orchestrator,
  pollIntervalMs: config.runtime.pollIntervalMs,
  maxReconciliationsPerTick: config.runtime.maxReconciliationsPerTick,
  maxCasesPerTick: config.runtime.maxCasesPerTick,
});

const server = app.listen(PORT, () => {
  if (config.runtime.enabled) {
    runtime.start();
  }
  console.log(`
  ┌────────────────────────────────────────────┐
  │  AI Revenue Recovery Agent — API Server    │
  ├────────────────────────────────────────────┤
  │  Status:      Running                      │
  │  Port:        ${String(PORT).padEnd(29)}│
  │  Environment: ${config.env.padEnd(29)}│
  │  API Prefix:  ${config.server.apiPrefix.padEnd(29)}│
  │  Worker Loop: ${String(config.runtime.enabled).padEnd(29)}│
  │  Razorpay:    ${String(config.razorpay.mode).padEnd(29)}│
  │  AI Provider: ${String(config.ai.provider).padEnd(29)}│
  └────────────────────────────────────────────┘
  `);
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[Server] Received ${signal}. Draining runtime and closing connections...`);
  await runtime.stop();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
