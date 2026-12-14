import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { RecoveryRuntime } from './RecoveryRuntime';
import { ReconciliationWorker } from '../agent/evidence/reconciliation.worker';
import { TestProviderAdapter, testProviderMockState } from '../agent/evidence/provider/test-adapter';

const prisma = new PrismaClient();

describe('RecoveryRuntime Scheduler (Step 18)', () => {
  beforeEach(async () => {
    testProviderMockState.clear();
    await prisma.auditEvent.deleteMany({});
    await prisma.evidenceEvent.deleteMany({});
    await prisma.agentDecision.deleteMany({});
    await prisma.recoveryAttempt.deleteMany({});
    await prisma.webhookReconciliationRequest.deleteMany({});
    await prisma.externalEvent.deleteMany({});
    await prisma.recoveryCase.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.customer.deleteMany({});
  });

  afterEach(async () => {
    testProviderMockState.clear();
  });

  async function seedCase(opts: {
    extPayId: string;
    paymentStatus: 'PENDING' | 'FAILED' | 'SUCCESS';
    caseStatus: string;
    nextRetryAfter?: Date | null;
  }) {
    const customer = await prisma.customer.create({
      data: {
        externalId: `cust_${opts.extPayId}`,
        name: 'Runtime Test User',
        email: `${opts.extPayId}@example.com`,
      },
    });
    const payment = await prisma.payment.create({
      data: {
        externalId: opts.extPayId,
        customerId: customer.id,
        amount: 50000,
        status: opts.paymentStatus,
        method: 'CARD',
        attemptedAt: new Date(),
      },
    });
    const recoveryCase = await prisma.recoveryCase.create({
      data: {
        paymentId: payment.id,
        customerId: customer.id,
        status: opts.caseStatus,
        amountAtRisk: 50000,
        nextRetryAfter: opts.nextRetryAfter ?? null,
      },
    });
    return { customer, payment, recoveryCase };
  }

  it('drains pending reconciliation requests and dispatches eligible cases', async () => {
    const { payment, recoveryCase } = await seedCase({
      extPayId: 'pay_rt_1',
      paymentStatus: 'FAILED',
      caseStatus: 'REASSESSMENT_PENDING',
    });

    await prisma.webhookReconciliationRequest.create({
      data: {
        provider: 'test-provider',
        providerEventId: 'evt_rt_1',
        paymentId: payment.id,
        status: 'PENDING',
      },
    });

    testProviderMockState.set('pay_rt_1', {
      status: 'FAILED',
      providerPaymentId: 'pay_rt_1',
      fetchTimestamp: new Date(),
      raw: {},
    });

    const processedCases: string[] = [];
    const fakeOrchestrator = {
      processCase: async (id: string) => {
        processedCases.push(id);
        return {} as any;
      },
    } as any;

    const worker = new ReconciliationWorker(prisma, new TestProviderAdapter());
    const runtime = new RecoveryRuntime({
      prisma,
      worker,
      orchestrator: fakeOrchestrator,
      maxReconciliationsPerTick: 5,
      maxCasesPerTick: 5,
    });

    const summary = await runtime.runTick();

    expect(summary.reconciliationsProcessed).toBe(1);
    expect(summary.casesProcessed).toBe(1);
    expect(summary.errors).toEqual([]);
    expect(processedCases).toEqual([recoveryCase.id]);

    const req = await prisma.webhookReconciliationRequest.findFirst({ where: { paymentId: payment.id } });
    expect(req?.status).toBe('COMPLETED');
  });

  it('respects nextRetryAfter cooldown and ignores future cases', async () => {
    const future = new Date(Date.now() + 60_000);
    const past = new Date(Date.now() - 10_000);

    await seedCase({
      extPayId: 'pay_rt_future',
      paymentStatus: 'FAILED',
      caseStatus: 'RETRY_PENDING',
      nextRetryAfter: future,
    });
    const due = await seedCase({
      extPayId: 'pay_rt_due',
      paymentStatus: 'FAILED',
      caseStatus: 'RETRY_PENDING',
      nextRetryAfter: past,
    });

    const processedCases: string[] = [];
    const fakeOrchestrator = {
      processCase: async (id: string) => {
        processedCases.push(id);
        return {} as any;
      },
    } as any;

    const worker = new ReconciliationWorker(prisma, new TestProviderAdapter());
    const runtime = new RecoveryRuntime({ prisma, worker, orchestrator: fakeOrchestrator });

    const summary = await runtime.runTick();
    expect(summary.casesProcessed).toBe(1);
    expect(processedCases).toEqual([due.recoveryCase.id]);
  });

  it('wakes WAITING_FOR_CUSTOMER cases when payment is already SUCCESS', async () => {
    const waitingSuccess = await seedCase({
      extPayId: 'pay_rt_wait_ok',
      paymentStatus: 'SUCCESS',
      caseStatus: 'WAITING_FOR_CUSTOMER',
    });
    await seedCase({
      extPayId: 'pay_rt_wait_fail',
      paymentStatus: 'FAILED',
      caseStatus: 'WAITING_FOR_CUSTOMER',
    });

    const processedCases: string[] = [];
    const fakeOrchestrator = {
      processCase: async (id: string) => {
        processedCases.push(id);
        return {} as any;
      },
    } as any;

    const worker = new ReconciliationWorker(prisma, new TestProviderAdapter());
    const runtime = new RecoveryRuntime({ prisma, worker, orchestrator: fakeOrchestrator });

    const summary = await runtime.runTick();
    expect(summary.casesProcessed).toBe(1);
    expect(processedCases).toEqual([waitingSuccess.recoveryCase.id]);
  });

  it('prevents overlapping ticks and isolates single-case orchestrator errors', async () => {
    const c1 = await seedCase({ extPayId: 'pay_rt_err1', paymentStatus: 'FAILED', caseStatus: 'DETECTED' });
    const c2 = await seedCase({ extPayId: 'pay_rt_err2', paymentStatus: 'FAILED', caseStatus: 'DETECTED' });

    let activeCount = 0;
    let maxConcurrent = 0;
    const processed: string[] = [];

    const fakeOrchestrator = {
      processCase: async (id: string) => {
        activeCount++;
        maxConcurrent = Math.max(maxConcurrent, activeCount);
        await new Promise((r) => setTimeout(r, 20));
        activeCount--;
        if (id === c1.recoveryCase.id) {
          throw new Error('simulated failure');
        }
        processed.push(id);
        return {} as any;
      },
    } as any;

    const worker = new ReconciliationWorker(prisma, new TestProviderAdapter());
    const runtime = new RecoveryRuntime({ prisma, worker, orchestrator: fakeOrchestrator });

    const [s1, s2] = await Promise.all([runtime.runTick(), runtime.runTick()]);
    expect(maxConcurrent).toBe(1);
    expect(s1).toBe(s2);
    expect(s1.casesProcessed).toBe(1);
    expect(s1.errors.length).toBe(1);
    expect(processed).toEqual([c2.recoveryCase.id]);
  });

  it('waits for in-flight tick during graceful stop()', async () => {
    await seedCase({ extPayId: 'pay_rt_stop', paymentStatus: 'FAILED', caseStatus: 'DETECTED' });

    let finished = false;
    const fakeOrchestrator = {
      processCase: async () => {
        await new Promise((r) => setTimeout(r, 60));
        finished = true;
        return {} as any;
      },
    } as any;

    const worker = new ReconciliationWorker(prisma, new TestProviderAdapter());
    const runtime = new RecoveryRuntime({ prisma, worker, orchestrator: fakeOrchestrator, pollIntervalMs: 1000 });

    runtime.start();
    await new Promise((r) => setTimeout(r, 15));
    await runtime.stop();

    expect(finished).toBe(true);
    expect(runtime.isRunning()).toBe(false);
  });
});
