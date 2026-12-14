import { describe, it, expect, vi } from 'vitest';
import { RazorpayExecutionGateway } from './gateway-adapter';

describe('RazorpayExecutionGateway (Step 19)', () => {
  const baseInput = {
    caseId: 'case_1',
    paymentId: 'pay_local_1',
    customerId: 'cust_1',
    actionType: 'SEND_PAYMENT_LINK' as const,
    attemptNumber: 1,
    amountPaise: 50000,
    reason: 'Test link',
  };

  const baseCtx = {
    attemptId: 'att_1',
    paymentExternalId: 'pay_rzp_1',
    failureCode: 'CARD_EXPIRED',
    currency: 'INR',
    customerName: 'Aarav',
    customerEmail: 'aarav@example.com',
    customerPhone: '+919999999999',
  };

  it('creates Razorpay payment link with idempotent reference_id = attemptId', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'plink_123', short_url: 'https://rzp.io/i/abc', status: 'created' }), {
        status: 200,
      })
    );

    const gw = new RazorpayExecutionGateway({
      keyId: 'rzp_test_k',
      keySecret: 'rzp_test_s',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const { result } = await gw.generatePaymentLink(baseInput, baseCtx);
    expect(result.success).toBe(true);
    expect(result.referenceId).toBe('plink_123');
    expect(result.metadata?.linkUrl).toBe('https://rzp.io/i/abc');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.razorpay.com/v1/payment_links');
    const body = JSON.parse(init.body as string);
    expect(body.amount).toBe(50000);
    expect(body.reference_id).toBe('att_1');
  });

  it('captures authorized payments during retryPayment and declines failed non-capturable payments', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'pay_rzp_1', status: 'authorized', amount: 50000, currency: 'INR' }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'pay_rzp_1', status: 'captured' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'pay_rzp_1', status: 'failed', amount: 50000, currency: 'INR' }), {
          status: 200,
        })
      );

    const gw = new RazorpayExecutionGateway({
      keyId: 'rzp_test_k',
      keySecret: 'rzp_test_s',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const retryInput = { ...baseInput, actionType: 'RETRY_PAYMENT' as const };
    const captured = await gw.retryPayment(retryInput, baseCtx);
    expect(captured.result.success).toBe(true);
    expect(captured.paymentStatusUpdate).toBe('SUCCESS');

    const declined = await gw.retryPayment(retryInput, baseCtx);
    expect(declined.result.success).toBe(false);
    expect(declined.paymentStatusUpdate).toBeUndefined();
  });
});
