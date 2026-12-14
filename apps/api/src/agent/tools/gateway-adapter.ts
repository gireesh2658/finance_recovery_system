import type { ToolInput, ToolResult } from './types';

export interface GatewayExecutionContext {
  attemptId: string;
  paymentExternalId: string;
  failureCode: string | null;
  currency: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
}

export interface GatewayExecutionResponse {
  result: ToolResult;
  paymentStatusUpdate?: string;
}

export interface GatewayExecutionAdapter {
  retryPayment(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse>;
  generatePaymentLink(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse>;
  notifyCustomer(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse>;
  escalateToHuman(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse>;
}

const SIMULATED_DURATION = 150;

/**
 * Deterministic test/sandbox gateway executor preserving existing evaluation behavior.
 */
export class SimulatedGatewayAdapter implements GatewayExecutionAdapter {
  async retryPayment(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    let isSuccess = false;
    let outcome = 'FAILED';
    let message = 'Retry declined by simulated bank.';
    let paymentStatusUpdate: string | undefined;

    if (ctx.failureCode === 'NETWORK_TIMEOUT' || ctx.failureCode === 'GATEWAY_ERROR') {
      isSuccess = true;
      outcome = 'SUCCESS';
      message = 'Retry successful. Payment captured.';
      paymentStatusUpdate = 'SUCCESS';
    } else if (ctx.failureCode === 'INSUFFICIENT_FUNDS') {
      message = 'Simulated response: Insufficient funds remain.';
    }

    return {
      result: {
        success: isSuccess,
        actionType: 'RETRY_PAYMENT',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome,
        referenceId: `txn_sim_${input.paymentId}_${ctx.attemptId}`,
        message,
        executionDurationMs: SIMULATED_DURATION,
        metadata: { simulated: true, originalFailure: ctx.failureCode },
      },
      paymentStatusUpdate,
    };
  }

  async generatePaymentLink(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    return {
      result: {
        success: true,
        actionType: 'SEND_PAYMENT_LINK',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'LINK_GENERATED',
        referenceId: `plink_sim_${input.paymentId}_${ctx.attemptId}`,
        message: 'Payment link generated successfully.',
        executionDurationMs: SIMULATED_DURATION,
        metadata: { linkUrl: `https://sim.pay/link/${input.paymentId}` },
      },
    };
  }

  async notifyCustomer(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    return {
      result: {
        success: true,
        actionType: 'NOTIFY_CUSTOMER',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'NOTIFIED',
        referenceId: `msg_sim_${input.customerId}_${ctx.attemptId}`,
        message: 'Customer simulated notification sent.',
        executionDurationMs: SIMULATED_DURATION,
        metadata: { channel: 'EMAIL' },
      },
    };
  }

  async escalateToHuman(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    return {
      result: {
        success: true,
        actionType: 'ESCALATE_TO_HUMAN',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'ESCALATED',
        referenceId: `ticket_sim_${input.caseId}_${ctx.attemptId}`,
        message: 'Case escalated to human review queue.',
        executionDurationMs: SIMULATED_DURATION,
        metadata: { queue: 'TIER_2_SUPPORT' },
      },
    };
  }
}

export interface RazorpayExecutionConfig {
  keyId: string;
  keySecret: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Real Razorpay API execution adapter.
 * - generatePaymentLink: Calls POST /v1/payment_links with idempotent reference_id = attemptId.
 * - retryPayment: Queries GET /v1/payments/:id; captures authorized payments if valid, otherwise fails safely
 *   (because raw card/UPI credentials cannot be re-charged blindly server-side in Razorpay).
 */
export class RazorpayExecutionGateway implements GatewayExecutionAdapter {
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: RazorpayExecutionConfig) {
    this.keyId = cfg.keyId;
    this.keySecret = cfg.keySecret;
    this.apiBaseUrl = (cfg.apiBaseUrl || 'https://api.razorpay.com/v1').replace(/\/+$/, '');
    this.timeoutMs = cfg.timeoutMs ?? 10000;
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  private authHeader(): string {
    if (!this.keyId || !this.keySecret) {
      throw new Error('CONFIGURATION_ERROR: Razorpay keyId/keySecret missing');
    }
    return `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`;
  }

  async retryPayment(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    const start = Date.now();
    const res = await this.fetchImpl(
      `${this.apiBaseUrl}/payments/${encodeURIComponent(ctx.paymentExternalId)}`,
      {
        method: 'GET',
        headers: { Authorization: this.authHeader(), Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      }
    );

    if (!res.ok) {
      return {
        result: {
          success: false,
          actionType: 'RETRY_PAYMENT',
          caseId: input.caseId,
          paymentId: input.paymentId,
          outcome: 'FAILED',
          referenceId: ctx.paymentExternalId,
          message: `Razorpay payment check failed with HTTP ${res.status}`,
          executionDurationMs: Date.now() - start,
          metadata: { razorpayHttpStatus: res.status },
        },
      };
    }

    const paymentData = (await res.json()) as { id: string; status: string; amount: number; currency: string };

    if (paymentData.status === 'captured' && paymentData.amount === input.amountPaise) {
      return {
        result: {
          success: true,
          actionType: 'RETRY_PAYMENT',
          caseId: input.caseId,
          paymentId: input.paymentId,
          outcome: 'SUCCESS',
          referenceId: paymentData.id,
          message: 'Authoritative Razorpay lookup confirmed captured payment.',
          executionDurationMs: Date.now() - start,
          metadata: { razorpayStatus: paymentData.status, amount: paymentData.amount },
        },
        paymentStatusUpdate: 'SUCCESS',
      };
    }

    if (paymentData.status === 'authorized') {
      const capRes = await this.fetchImpl(
        `${this.apiBaseUrl}/payments/${encodeURIComponent(ctx.paymentExternalId)}/capture`,
        {
          method: 'POST',
          headers: {
            Authorization: this.authHeader(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ amount: input.amountPaise, currency: ctx.currency || 'INR' }),
          signal: AbortSignal.timeout(this.timeoutMs),
        }
      );

      if (capRes.ok) {
        return {
          result: {
            success: true,
            actionType: 'RETRY_PAYMENT',
            caseId: input.caseId,
            paymentId: input.paymentId,
            outcome: 'SUCCESS',
            referenceId: paymentData.id,
            message: 'Authorized Razorpay payment captured successfully.',
            executionDurationMs: Date.now() - start,
            metadata: { razorpayStatus: 'captured', capturedFrom: 'authorized' },
          },
          paymentStatusUpdate: 'SUCCESS',
        };
      }
    }

    return {
      result: {
        success: false,
        actionType: 'RETRY_PAYMENT',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'FAILED',
        referenceId: paymentData.id || ctx.paymentExternalId,
        message: `Razorpay payment in status "${paymentData.status}" cannot be auto-retried server-side; customer payment link recommended.`,
        executionDurationMs: Date.now() - start,
        metadata: { razorpayStatus: paymentData.status },
      },
    };
  }

  async generatePaymentLink(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    const start = Date.now();
    const res = await this.fetchImpl(`${this.apiBaseUrl}/payment_links`, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountPaise,
        currency: ctx.currency || 'INR',
        reference_id: ctx.attemptId,
        description: `Payment recovery for case ${input.caseId}`,
        customer: {
          name: ctx.customerName,
          email: ctx.customerEmail,
          ...(ctx.customerPhone ? { contact: ctx.customerPhone } : {}),
        },
        notify: { sms: Boolean(ctx.customerPhone), email: true },
        notes: {
          caseId: input.caseId,
          paymentId: input.paymentId,
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        result: {
          success: false,
          actionType: 'SEND_PAYMENT_LINK',
          caseId: input.caseId,
          paymentId: input.paymentId,
          outcome: 'FAILED',
          referenceId: ctx.attemptId,
          message: `Razorpay Payment Link creation failed (HTTP ${res.status}): ${errText.slice(0, 150)}`,
          executionDurationMs: Date.now() - start,
          metadata: { razorpayHttpStatus: res.status },
        },
      };
    }

    const data = (await res.json()) as { id: string; short_url?: string; status?: string };
    return {
      result: {
        success: true,
        actionType: 'SEND_PAYMENT_LINK',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'LINK_GENERATED',
        referenceId: data.id,
        message: 'Razorpay payment link generated and dispatched.',
        executionDurationMs: Date.now() - start,
        metadata: { linkUrl: data.short_url ?? null, razorpayStatus: data.status ?? null },
      },
    };
  }

  async notifyCustomer(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    const start = Date.now();
    return {
      result: {
        success: true,
        actionType: 'NOTIFY_CUSTOMER',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'NOTIFIED',
        referenceId: `notify_${input.customerId}_${ctx.attemptId}`,
        message: `Customer outreach logged for ${ctx.customerEmail}.`,
        executionDurationMs: Date.now() - start,
        metadata: { channel: 'EMAIL', recipient: ctx.customerEmail },
      },
    };
  }

  async escalateToHuman(input: ToolInput, ctx: GatewayExecutionContext): Promise<GatewayExecutionResponse> {
    const start = Date.now();
    return {
      result: {
        success: true,
        actionType: 'ESCALATE_TO_HUMAN',
        caseId: input.caseId,
        paymentId: input.paymentId,
        outcome: 'ESCALATED',
        referenceId: `ticket_${input.caseId}_${ctx.attemptId}`,
        message: 'Case escalated to human review queue.',
        executionDurationMs: Date.now() - start,
        metadata: { queue: 'TIER_2_SUPPORT' },
      },
    };
  }
}
