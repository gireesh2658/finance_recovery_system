import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../app';
import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';

const prisma = new PrismaClient();

describe('Step 14G: Raw-Body Integration Test', () => {
  beforeEach(async () => {
    await prisma.auditEvent.deleteMany();
    await prisma.evidenceEvent.deleteMany();
    await prisma.externalEvent.deleteMany();
    await prisma.recoveryAttempt.deleteMany();
    await prisma.agentDecision.deleteMany();
    await prisma.recoveryCase.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.customer.deleteMany();
  });

  afterEach(async () => {
    await prisma.$disconnect();
  });

  it('P. Raw-body signature validation receives original bytes', async () => {
    // 1. Setup Data
    const customer = await prisma.customer.create({
      data: { externalId: 'c_raw_test', name: 'Raw Test', email: 'raw@test.com', phone: '123' },
    });
    
    const paymentId = `pay_${Date.now()}`;
    await prisma.payment.create({
      data: {
        externalId: paymentId,
        customerId: customer.id,
        amount: 1000,
        method: 'CARD',
        status: 'PENDING',
        attemptedAt: new Date(),
      },
    });

    // 2. Construct Payload with explicit whitespace formatting
    // If express.json() runs first, this formatting will be lost,
    // and the resulting signature hash will not match.
    const rawPayloadString = `{
      "id": "evt_raw_${Date.now()}",
      "paymentId": "${paymentId}",
      "type": "charge.failed",
      "status": "failed",
      "amount": 1000,
      "currency": "INR",
      "created": ${Math.floor(Date.now() / 1000)},
      "sequence": 1,
      "metadata": {
        "test": true
      }
    }`;

    // Compute exactly what the bytes hash to
    const expectedHash = crypto.createHash('sha256').update(Buffer.from(rawPayloadString, 'utf-8')).digest('hex');

    // 3. Test exact bytes preserved
    const responseSuccess = await request(app)
      .post('/api/webhooks/test-provider')
      .set('Content-Type', 'application/json')
      .set('x-test-byte-hash', expectedHash)
      .send(rawPayloadString); // .send(string) bypasses supertest's JSON stringify

    expect(responseSuccess.status).toBe(200);
    expect(responseSuccess.body.status).toBe('received');

    // Verify it reached ingestion layer
    const extEvents = await prisma.externalEvent.findMany();
    expect(extEvents.length).toBe(1);

    // 4. Test altered bytes fail signature
    const alteredPayloadString = rawPayloadString.replace('"test": true', '"test":true'); // removed space
    
    const responseFail = await request(app)
      .post('/api/webhooks/test-provider')
      .set('Content-Type', 'application/json')
      .set('x-test-byte-hash', expectedHash) // original hash, but altered payload
      .send(alteredPayloadString);

    expect(responseFail.status).toBe(401);
    expect(responseFail.text).toContain('Raw byte signature mismatch');

    // Verify it did NOT reach ingestion layer
    const extEventsAfterFail = await prisma.externalEvent.findMany();
    expect(extEventsAfterFail.length).toBe(1); // Still 1, no new event
  });
});
