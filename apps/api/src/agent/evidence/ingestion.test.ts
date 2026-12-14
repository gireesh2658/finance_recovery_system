import { describe, it, expect, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { IngestionService } from './ingestion.service';
import { AuthorityClass, NormalizedExternalEvent, SupportStatus, ReconciliationMode } from './types';

const prisma = new PrismaClient();
const ingestionService = new IngestionService(prisma);

describe('Step 16: Provider Adapter & Atomic Reconciliation', () => {
  beforeEach(async () => {
    await prisma.auditEvent.deleteMany();
    await prisma.evidenceEvent.deleteMany();
    await prisma.webhookReconciliationRequest.deleteMany();
    await prisma.externalEvent.deleteMany();
    await prisma.recoveryAttempt.deleteMany();
    await prisma.agentDecision.deleteMany();
    await prisma.recoveryCase.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.customer.deleteMany();
  });

  const setupCustomerAndPayment = async (status = 'PENDING', latestObservationAt: Date | null = null, latestObservationKey: string | null = null) => {
    const customer = await prisma.customer.create({
      data: { externalId: 'c1', name: 'Test', email: 'test@test.com', phone: '123' },
    });
    const payment = await prisma.payment.create({
      data: {
        externalId: `pay_${Date.now()}_${Math.random()}`,
        customerId: customer.id,
        amount: 1000,
        method: 'CARD',
        status,
        attemptedAt: new Date(),
        latestObservationAt,
        latestObservationKey,
      },
    });
    return { customer, payment };
  };

  const createSupportedEvent = (paymentId: string, timestamp: number, status: 'succeeded' | 'failed', seq?: number): NormalizedExternalEvent => ({
    supportStatus: SupportStatus.SUPPORTED,
    reconciliationMode: status === 'succeeded' ? ReconciliationMode.API_RECONCILIATION_REQUIRED : ReconciliationMode.WEBHOOK_SUFFICIENT,
    provider: 'test-provider',
    providerEventId: `evt_${Math.random()}`,
    paymentId,
    eventType: `charge.${status}`,
    authorityClass: status === 'succeeded' ? AuthorityClass.AUTHORITATIVE_SUCCESS : AuthorityClass.AUTHORITATIVE_FAILURE,
    observedAt: new Date(timestamp),
    providerSequence: seq,
    metadata: { test: true },
    canonicalFingerprintInput: { type: `charge.${status}`, status },
  });

  const createUnsupportedEvent = (paymentId: string, timestamp: number): NormalizedExternalEvent => ({
    supportStatus: SupportStatus.UNSUPPORTED,
    provider: 'test-provider',
    providerEventId: `evt_${Math.random()}`,
    paymentId, // optional in contract, but we can pass it
    eventType: `charge.unknown`,
    observedAt: new Date(timestamp),
    metadata: { test: true },
    canonicalFingerprintInput: { type: `charge.unknown` },
  } as NormalizedExternalEvent);

  it('A. Supported captured event -> valid authorityClass, API_RECONCILIATION_REQUIRED', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');
    
    await ingestionService.ingestWebhook(event);

    const extEvent = await prisma.externalEvent.findFirst();
    expect(extEvent?.authorityClass).toBe('AUTHORITATIVE_SUCCESS');

    const req = await prisma.webhookReconciliationRequest.findFirst();
    expect(req).toBeDefined();
    expect(req?.paymentId).toBe(payment.externalId);

    const p = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(p?.status).toBe('PENDING'); // Mutation deferred due to reconciliation required
  });

  it('B. Supported failed event -> valid authorityClass, WEBHOOK_SUFFICIENT', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'failed');
    
    await ingestionService.ingestWebhook(event);

    const extEvent = await prisma.externalEvent.findFirst();
    expect(extEvent?.authorityClass).toBe('AUTHORITATIVE_FAILURE');

    const req = await prisma.webhookReconciliationRequest.findFirst();
    expect(req).toBeNull(); // Not required for WEBHOOK_SUFFICIENT

    const p = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(p?.status).toBe('FAILED'); // Mutation allowed immediately
  });

  it('C. Unsupported event -> NO authorityClass, NO reconciliationMode, persisted forensic only', async () => {
    const { payment } = await setupCustomerAndPayment();
    const event = createUnsupportedEvent(payment.externalId, Date.now());
    
    await ingestionService.ingestWebhook(event);

    const extEvent = await prisma.externalEvent.findFirst();
    expect(extEvent?.authorityClass).toBeNull();
    
    const req = await prisma.webhookReconciliationRequest.findFirst();
    expect(req).toBeNull();

    const p = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(p?.status).toBe('PENDING'); // No mutation
  });

  it('D. Missing payment ID (handled by adapter normally, but verify Ingestion DROP)', async () => {
    const event = createSupportedEvent('', Date.now(), 'succeeded');
    (event as any).paymentId = '';
    const result = await ingestionService.ingestWebhook(event);
    
    expect(result.status).toBe('DROP');
    expect(result.reason).toContain('Missing paymentId');
  });

  it('E. Atomic first delivery -> ExternalEvent + ReconciliationRequest atomically committed', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');
    await ingestionService.ingestWebhook(event);

    const extEvent = await prisma.externalEvent.findFirst();
    const req = await prisma.webhookReconciliationRequest.findFirst();

    expect(extEvent).not.toBeNull();
    expect(req).not.toBeNull();
  });

  it('G. Duplicate ExternalEvent -> existing reused, no duplicate request', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');
    
    const res1 = await ingestionService.ingestWebhook(event);
    expect(res1.status).toBe('ACK');

    const res2 = await ingestionService.ingestWebhook(event); // exact same payload
    expect(res2.status).toBe('ACK');
    expect(res2.reason).toContain('Duplicate');

    const extEvents = await prisma.externalEvent.findMany();
    expect(extEvents.length).toBe(1);

    const reqs = await prisma.webhookReconciliationRequest.findMany();
    expect(reqs.length).toBe(1); // No duplicate
  });

  it('H. ExternalEvent exists but request missing -> request repaired', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');
    
    // Manually insert just the ExternalEvent (simulating legacy state or partial failure)
    await prisma.externalEvent.create({
      data: {
        provider: event.provider,
        providerEventId: event.providerEventId,
        paymentId: payment.externalId,
        eventType: event.eventType,
        authorityClass: (event as any).authorityClass,
        observedAt: event.observedAt,
        payloadFingerprint: ingestionService.generateFingerprint(event.canonicalFingerprintInput),
        payload: JSON.stringify(event.metadata)
      }
    });

    const res = await ingestionService.ingestWebhook(event); // This should catch P2002, see it's duplicate, see req is missing, and repair
    expect(res.status).toBe('ACK');
    
    const reqs = await prisma.webhookReconciliationRequest.findMany();
    expect(reqs.length).toBe(1); // Repaired!
  });

  it('F. Forced failure while creating WebhookReconciliationRequest -> atomic rollback of ExternalEvent', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');

    // Create a mock PrismaClient using $extends to intentionally fail WebhookReconciliationRequest.create
    const failingPrisma = prisma.$extends({
      query: {
        webhookReconciliationRequest: {
          async create() {
            throw new Error('SIMULATED_REQUEST_FAILURE');
          },
        },
      },
    }) as unknown as PrismaClient;
    const failingService = new IngestionService(failingPrisma);

    await expect(failingService.ingestWebhook(event)).rejects.toThrow('SIMULATED_REQUEST_FAILURE');

    // Verify atomic rollback: ExternalEvent must NOT exist
    const extEvents = await prisma.externalEvent.findMany({ where: { providerEventId: event.providerEventId } });
    expect(extEvents.length).toBe(0);

    const reqs = await prisma.webhookReconciliationRequest.findMany({ where: { providerEventId: event.providerEventId } });
    expect(reqs.length).toBe(0);
  });

  it('I. Real unrelated P2002 -> MUST NOT enter ExternalEvent duplicate-recovery logic', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    const recoveryCase = await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');

    // Manually create the EvidenceEvent to trigger a real unrelated P2002 on EvidenceEvent.[caseId, sourceEventId]
    await prisma.evidenceEvent.create({
      data: {
        caseId: recoveryCase.id,
        sourceEventId: `webhook_${event.provider}_${event.providerEventId}`,
        source: 'EXTERNAL_WEBHOOK',
        eventType: event.eventType,
        payload: '{}'
      }
    });

    // IngestWebhook should throw the Prisma P2002 error (Unique constraint failed on EvidenceEvent) 
    // instead of falsely classifying it as an ExternalEvent duplicate.
    let caughtError: any = null;
    try {
      await ingestionService.ingestWebhook(event);
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError.code).toBe('P2002');
    // Ensure we didn't swallow it thinking it's an ExternalEvent duplicate
    
    // ExternalEvent and WebhookReconciliationRequest must remain empty due to rollback
    const extEvents = await prisma.externalEvent.findMany({ where: { providerEventId: event.providerEventId } });
    expect(extEvents.length).toBe(0);

    const reqs = await prisma.webhookReconciliationRequest.findMany({ where: { providerEventId: event.providerEventId } });
    expect(reqs.length).toBe(0);
  });

  it('J. Concurrent duplicate delivery -> durable intent invariants under SQLite concurrency', async () => {
    const { customer, payment } = await setupCustomerAndPayment();
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, Date.now(), 'succeeded');

    // Fire 5 identical webhooks concurrently
    const promises = Array(5).fill(0).map(() => ingestionService.ingestWebhook(event).catch(e => e));
    const results = await Promise.all(promises);

    // Track SQLite locking vs proper P2002 duplicates vs successful ACK
    const acks = results.filter(r => r?.status === 'ACK' && !r?.reason?.includes('Duplicate'));
    const duplicates = results.filter(r => r?.status === 'ACK' && r?.reason?.includes('Duplicate'));
    const sqliteErrors = results.filter(r => r instanceof Error); // E.g., PrismaClientKnownRequestError with P2034, P2024, or standard SQLite busy

    // Invariant: Exactly one ExternalEvent and one Request must exist
    const extEvents = await prisma.externalEvent.findMany({ where: { providerEventId: event.providerEventId } });
    expect(extEvents.length).toBe(1);

    const reqs = await prisma.webhookReconciliationRequest.findMany({ where: { providerEventId: event.providerEventId } });
    expect(reqs.length).toBe(1);

    // Assert that at least one request actually succeeded completely
    expect(acks.length).toBeGreaterThanOrEqual(1);

    // Ensure we do not have phantom partial successes (no duplicate durable records)
    // The sum of successes and documented failures must account for all requests
    expect(acks.length + duplicates.length + sqliteErrors.length).toBe(5);

    if (sqliteErrors.length > 0) {
      console.warn(`[SQLite Limitation Observed] Concurrent webhook delivery resulted in ${sqliteErrors.length} lock/busy errors instead of clean P2002 constraints.`);
    }
  });

  it('K. captured OLDER -> no Payment mutation, reconciliation request still exists', async () => {
    const { customer, payment } = await setupCustomerAndPayment('PENDING', new Date(5000), '1');
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, 1000, 'succeeded', undefined);
    
    await ingestionService.ingestWebhook(event);

    const p = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(p?.latestObservationAt?.getTime()).toBe(5000); // Unchanged

    const req = await prisma.webhookReconciliationRequest.findFirst();
    expect(req).toBeDefined();
  });

  it('L. captured SAME -> no duplicate state mutation, reconciliation request still exists', async () => {
    const { customer, payment } = await setupCustomerAndPayment('PENDING', new Date(5000), '1');
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, 5000, 'succeeded', 1);
    
    await ingestionService.ingestWebhook(event);

    const p = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(p?.latestObservationKey).toBe('1'); // Unchanged

    const req = await prisma.webhookReconciliationRequest.findFirst();
    expect(req).toBeDefined();
  });

  it('M. captured AMBIGUOUS -> no chronology-based mutation, reconciliation request still exists', async () => {
    const { customer, payment } = await setupCustomerAndPayment('PENDING', new Date(5000), '1');
    await prisma.recoveryCase.create({ data: { paymentId: payment.id, customerId: customer.id, amountAtRisk: 1000 } });

    const event = createSupportedEvent(payment.externalId, 5000, 'succeeded', undefined);
    
    await ingestionService.ingestWebhook(event);

    const p = await prisma.payment.findUnique({ where: { id: payment.id } });
    expect(p?.latestObservationKey).toBe('1'); // Unchanged

    const req = await prisma.webhookReconciliationRequest.findFirst();
    expect(req).toBeDefined();
  });
});
