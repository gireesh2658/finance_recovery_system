import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';
import { RazorpayProviderAdapter } from './razorpay-adapter';
import { AuthorityClass, ReconciliationMode, SupportStatus } from '../types';

const WEBHOOK_SECRET = 'rzp_whsec_test_123456';

function signBody(body: string, secret = WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(Buffer.from(body, 'utf-8')).digest('hex');
}

describe('RazorpayProviderAdapter (Step 19)', () => {
  it('rejects missing or invalid HMAC-SHA256 webhook signatures with 401', () => {
    const adapter = new RazorpayProviderAdapter({
      keyId: 'rzp_test_1',
      keySecret: 'sec_1',
      webhookSecret: WEBHOOK_SECRET,
    });

    const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1' } } } }));

    const missing = adapter.verifyAndNormalize(rawBody, {});
    expect(missing.isValid).toBe(false);
    if (!missing.isValid && 'httpStatusCode' in missing) {
      expect(missing.httpStatusCode).toBe(401);
    }

    const tampered = adapter.verifyAndNormalize(rawBody, {
      'x-razorpay-signature': 'deadbeef'.repeat(8),
    });
    expect(tampered.isValid).toBe(false);
    if (!tampered.isValid && 'httpStatusCode' in tampered) {
      expect(tampered.httpStatusCode).toBe(401);
    }
  });

  it('normalizes payment.captured as AUTHORITATIVE_SUCCESS requiring API reconciliation', () => {
    const adapter = new RazorpayProviderAdapter({
      keyId: 'rzp_test_1',
      keySecret: 'sec_1',
      webhookSecret: WEBHOOK_SECRET,
    });

    const body = JSON.stringify({
      entity: 'event',
      event: 'payment.captured',
      created_at: 1700000000,
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_123',
            amount: 50000,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
            order_id: 'order_123',
          },
        },
      },
    });

    const res = adapter.verifyAndNormalize(Buffer.from(body, 'utf-8'), {
      'x-razorpay-signature': signBody(body),
      'x-razorpay-event-id': 'evt_rzp_001',
    });

    expect(res.isValid).toBe(true);
    if (res.isValid && res.normalizedEvent.supportStatus === SupportStatus.SUPPORTED) {
      expect(res.normalizedEvent.provider).toBe('razorpay');
      expect(res.normalizedEvent.providerEventId).toBe('evt_rzp_001');
      expect(res.normalizedEvent.paymentId).toBe('pay_rzp_123');
      expect(res.normalizedEvent.authorityClass).toBe(AuthorityClass.AUTHORITATIVE_SUCCESS);
      expect(res.normalizedEvent.reconciliationMode).toBe(ReconciliationMode.API_RECONCILIATION_REQUIRED);
    }
  });

  it('normalizes payment.failed, payment.authorized, and unsupported events accurately', () => {
    const adapter = new RazorpayProviderAdapter({
      keyId: 'rzp_test_1',
      keySecret: 'sec_1',
      webhookSecret: WEBHOOK_SECRET,
    });

    const failedBody = JSON.stringify({
      event: 'payment.failed',
      created_at: 1700000010,
      payload: { payment: { entity: { id: 'pay_rzp_fail', status: 'failed', error_code: 'BAD_REQUEST_ERROR' } } },
    });
    const failedRes = adapter.verifyAndNormalize(Buffer.from(failedBody), {
      'x-razorpay-signature': signBody(failedBody),
      'x-razorpay-event-id': 'evt_fail_1',
    });
    expect(failedRes.isValid).toBe(true);
    if (failedRes.isValid && failedRes.normalizedEvent.supportStatus === SupportStatus.SUPPORTED) {
      expect(failedRes.normalizedEvent.authorityClass).toBe(AuthorityClass.AUTHORITATIVE_FAILURE);
      expect(failedRes.normalizedEvent.reconciliationMode).toBe(ReconciliationMode.WEBHOOK_SUFFICIENT);
    }

    const authBody = JSON.stringify({
      event: 'payment.authorized',
      created_at: 1700000020,
      payload: { payment: { entity: { id: 'pay_rzp_auth', status: 'authorized' } } },
    });
    const authRes = adapter.verifyAndNormalize(Buffer.from(authBody), {
      'x-razorpay-signature': signBody(authBody),
      'x-razorpay-event-id': 'evt_auth_1',
    });
    expect(authRes.isValid).toBe(true);
    if (authRes.isValid && authRes.normalizedEvent.supportStatus === SupportStatus.SUPPORTED) {
      expect(authRes.normalizedEvent.authorityClass).toBe(AuthorityClass.INFORMATIONAL);
    }

    const refundBody = JSON.stringify({
      event: 'refund.processed',
      created_at: 1700000030,
      payload: { payment: { entity: { id: 'pay_rzp_ref' } } },
    });
    const refundRes = adapter.verifyAndNormalize(Buffer.from(refundBody), {
      'x-razorpay-signature': signBody(refundBody),
      'x-razorpay-event-id': 'evt_ref_1',
    });
    expect(refundRes.isValid).toBe(true);
    if (refundRes.isValid) {
      expect(refundRes.normalizedEvent.supportStatus).toBe(SupportStatus.UNSUPPORTED);
    }
  });

  it('fetchAuthoritativeState verifies Basic Auth and maps captured/failed/authorized responses', async () => {
    const fetchMock = vi.fn();
    const adapter = new RazorpayProviderAdapter({
      keyId: 'rzp_test_key',
      keySecret: 'rzp_test_sec',
      webhookSecret: WEBHOOK_SECRET,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'pay_rzp_1', status: 'captured', amount: 75000 }), { status: 200 })
    );
    const captured = await adapter.fetchAuthoritativeState('pay_rzp_1');
    expect(captured.status).toBe('SUCCESS');
    if (captured.status === 'SUCCESS') {
      expect(captured.amountPaise).toBe(75000);
      expect(captured.providerPaymentId).toBe('pay_rzp_1');
    }
    const callHeaders = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(callHeaders.Authorization).toBe(`Basic ${Buffer.from('rzp_test_key:rzp_test_sec').toString('base64')}`);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'pay_rzp_2', status: 'failed' }), { status: 200 })
    );
    const failed = await adapter.fetchAuthoritativeState('pay_rzp_2');
    expect(failed.status).toBe('FAILED');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'pay_rzp_3', status: 'authorized' }), { status: 200 })
    );
    const pending = await adapter.fetchAuthoritativeState('pay_rzp_3');
    expect(pending.status).toBe('PENDING');
  });

  it('fetchAuthoritativeState fails closed on HTTP error, missing credentials, or malformed payload', async () => {
    const noCreds = new RazorpayProviderAdapter({ keyId: '', keySecret: '', webhookSecret: '' });
    await expect(noCreds.fetchAuthoritativeState('pay_1')).rejects.toThrow(/CONFIGURATION_ERROR/);

    const fetchMock = vi.fn();
    const adapter = new RazorpayProviderAdapter({
      keyId: 'k',
      keySecret: 's',
      webhookSecret: WEBHOOK_SECRET,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    fetchMock.mockResolvedValueOnce(new Response('Gateway Error', { status: 502 }));
    await expect(adapter.fetchAuthoritativeState('pay_1')).rejects.toThrow(/RAZORPAY_API_ERROR/);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'pay_1', status: 'captured', amount: 'bad' }), { status: 200 }));
    await expect(adapter.fetchAuthoritativeState('pay_1')).rejects.toThrow(/RAZORPAY_MALFORMED_RESPONSE/);
  });
});
