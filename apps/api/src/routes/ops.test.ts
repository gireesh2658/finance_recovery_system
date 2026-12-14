import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../app';
import { AuthService } from '../services/AuthService';

const prisma = new PrismaClient();
const app = createApp(prisma);

describe('Operator Auth, RBAC & Management REST APIs (Step 20)', () => {
  let adminCookie: string;
  let reviewerCookie: string;
  let adminId: string;
  let reviewerId: string;
  let sampleCaseId: string;

  beforeEach(async () => {
    await prisma.operatorSession.deleteMany({});
    await prisma.operator.deleteMany({});
    await prisma.auditEvent.deleteMany({});
    await prisma.evidenceEvent.deleteMany({});
    await prisma.agentDecision.deleteMany({});
    await prisma.recoveryAttempt.deleteMany({});
    await prisma.webhookReconciliationRequest.deleteMany({});
    await prisma.externalEvent.deleteMany({});
    await prisma.recoveryCase.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.customer.deleteMany({});
    await prisma.policy.deleteMany({});

    const admin = await prisma.operator.create({
      data: {
        email: 'admin@test.local',
        name: 'Admin',
        passwordHash: AuthService.hashPassword('AdminSecret123!'),
        role: 'ADMIN',
      },
    });
    adminId = admin.id;

    const reviewer = await prisma.operator.create({
      data: {
        email: 'reviewer@test.local',
        name: 'Reviewer',
        passwordHash: AuthService.hashPassword('ReviewerSecret123!'),
        role: 'REVIEWER',
      },
    });
    reviewerId = reviewer.id;

    const cust = await prisma.customer.create({
      data: {
        externalId: 'cust_api_1',
        name: 'Priya Sharma',
        email: 'priya.sharma@example.com',
        phone: '+919876543210',
        riskTier: 'LOW',
      },
    });
    const pay = await prisma.payment.create({
      data: {
        externalId: 'pay_api_1',
        customerId: cust.id,
        amount: 125000,
        status: 'FAILED',
        method: 'CARD',
        failureCode: 'CARD_EXPIRED',
        attemptedAt: new Date(),
      },
    });
    const rc = await prisma.recoveryCase.create({
      data: {
        paymentId: pay.id,
        customerId: cust.id,
        status: 'WAITING_FOR_CUSTOMER',
        amountAtRisk: 125000,
      },
    });
    sampleCaseId = rc.id;

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.local', password: 'AdminSecret123!' });
    adminCookie = adminLogin.headers['set-cookie'][0];

    const revLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'reviewer@test.local', password: 'ReviewerSecret123!' });
    reviewerCookie = revLogin.headers['set-cookie'][0];
  });

  it('rejects unauthenticated requests to /api/ops/* and /api/auth/me', async () => {
    const res1 = await request(app).get('/api/ops/overview');
    expect(res1.status).toBe(401);

    const res2 = await request(app).get('/api/auth/me');
    expect(res2.status).toBe(401);
  });

  it('enforces RBAC: REVIEWER can read cases and mask PII, but cannot create policies or manage operators', async () => {
    const casesRes = await request(app).get('/api/ops/cases').set('Cookie', reviewerCookie);
    expect(casesRes.status).toBe(200);
    expect(casesRes.body.data.items).toHaveLength(1);
    expect(casesRes.body.data.items[0].customer.email).toBe('pr***@example.com');

    const detailRes = await request(app).get(`/api/ops/cases/${sampleCaseId}`).set('Cookie', reviewerCookie);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.customer.phone).toBe('*********3210');

    const policyAttempt = await request(app)
      .post('/api/ops/policies')
      .set('Cookie', reviewerCookie)
      .send({
        name: 'TEST_POLICY',
        description: 'Blocked for reviewer',
        ruleType: 'AMOUNT_LIMIT',
        conditions: JSON.stringify({ maxAmount: 50000 }),
      });
    expect(policyAttempt.status).toBe(403);

    const opAttempt = await request(app).get('/api/ops/operators').set('Cookie', reviewerCookie);
    expect(opAttempt.status).toBe(403);
  });

  it('allows ADMIN to create policies, blocks malformed policy JSON, and validates StateMachine on human actions', async () => {
    const badPolicy = await request(app)
      .post('/api/ops/policies')
      .set('Cookie', adminCookie)
      .send({
        name: 'BAD_JSON',
        description: 'Broken JSON',
        ruleType: 'AMOUNT_LIMIT',
        conditions: '{not valid json',
      });
    expect(badPolicy.status).toBe(400);

    const okPolicy = await request(app)
      .post('/api/ops/policies')
      .set('Cookie', adminCookie)
      .send({
        name: 'HIGH_VALUE_GUARD',
        description: 'Cap retries',
        ruleType: 'AMOUNT_LIMIT',
        conditions: JSON.stringify({ maxAmount: 200000 }),
        priority: 80,
      });
    expect(okPolicy.status).toBe(201);

    // REVIEWER cannot trigger manual reassessment (ADMIN only)
    const revAction = await request(app)
      .post(`/api/ops/cases/${sampleCaseId}/action`)
      .set('Cookie', reviewerCookie)
      .send({ action: 'TRIGGER_REASSESSMENT', reason: 'Manual wake' });
    expect(revAction.status).toBe(403);

    // ADMIN triggers valid WAITING_FOR_CUSTOMER -> REASSESSMENT_PENDING via StateMachine
    const adminAction = await request(app)
      .post(`/api/ops/cases/${sampleCaseId}/action`)
      .set('Cookie', adminCookie)
      .send({ action: 'TRIGGER_REASSESSMENT', reason: 'Customer confirmed payment retry' });
    expect(adminAction.status).toBe(200);
    expect(adminAction.body.data.nextState).toBe('REASSESSMENT_PENDING');

    // Invalid transition REASSESSMENT_PENDING -> CLOSED must be blocked by StateMachine (409)
    const invalidTransition = await request(app)
      .post(`/api/ops/cases/${sampleCaseId}/action`)
      .set('Cookie', adminCookie)
      .send({ action: 'CLOSE', reason: 'Skip directly to closed' });
    expect(invalidTransition.status).toBe(409);
  });

  it('revokes sessions immediately on operator deactivation and protects the last active ADMIN', async () => {
    // Protect last active admin from self-deactivation or demotion
    const selfDisable = await request(app)
      .patch(`/api/ops/operators/${adminId}`)
      .set('Cookie', adminCookie)
      .send({ isActive: false });
    expect(selfDisable.status).toBe(400);

    const lastAdminDemote = await request(app)
      .patch(`/api/ops/operators/${adminId}`)
      .set('Cookie', adminCookie)
      .send({ role: 'REVIEWER' });
    expect(lastAdminDemote.status).toBe(409);

    // Deactivating reviewer immediately invalidates reviewerCookie
    const disableReviewer = await request(app)
      .patch(`/api/ops/operators/${reviewerId}`)
      .set('Cookie', adminCookie)
      .send({ isActive: false });
    expect(disableReviewer.status).toBe(200);

    const revAfterDisable = await request(app).get('/api/ops/overview').set('Cookie', reviewerCookie);
    expect(revAfterDisable.status).toBe(401);

    // Logout revokes adminCookie
    await request(app).post('/api/auth/logout').set('Cookie', adminCookie);
    const adminAfterLogout = await request(app).get('/api/auth/me').set('Cookie', adminCookie);
    expect(adminAfterLogout.status).toBe(401);
  });
});
