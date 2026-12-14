import crypto from 'crypto';
import {
  AuthorityClass,
  JsonValue,
  NormalizedExternalEvent,
  ReconciliationMode,
  SupportStatus,
  WebhookVerificationResult,
} from '../types';
import { WebhookProviderAdapter } from './base-adapter';
import { AuthoritativePaymentState, ReconciliationProvider } from './reconciliation.interface';

export interface RazorpayAdapterConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface RazorpayPaymentEntity {
  id?: string;
  amount?: number;
  currency?: string;
  status?: string;
  method?: string;
  order_id?: string;
  error_code?: string | null;
  error_description?: string | null;
  created_at?: number;
}

interface RazorpayWebhookPayload {
  entity?: string;
  event?: string;
  created_at?: number;
  payload?: {
    payment?: {
      entity?: RazorpayPaymentEntity;
    };
  };
}

/**
 * Production-grade Razorpay adapter implementing both:
 * 1. WebhookProviderAdapter: HMAC-SHA256 raw-body verification and strict normalization.
 * 2. ReconciliationProvider: Direct Basic-Auth Razorpay REST API authoritative state fetch.
 */
export class RazorpayProviderAdapter implements WebhookProviderAdapter, ReconciliationProvider {
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: RazorpayAdapterConfig) {
    this.keyId = config.keyId;
    this.keySecret = config.keySecret;
    this.webhookSecret = config.webhookSecret;
    this.apiBaseUrl = (config.apiBaseUrl || 'https://api.razorpay.com/v1').replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 10000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  public verifyAndNormalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>
  ): WebhookVerificationResult {
    if (!this.webhookSecret) {
      return {
        isValid: false,
        errorReason: 'Razorpay webhook secret is not configured',
        httpStatusCode: 401,
      };
    }

    const signatureHeader = this.getHeader(headers, 'x-razorpay-signature');
    if (!signatureHeader) {
      return {
        isValid: false,
        errorReason: 'Missing x-razorpay-signature header',
        httpStatusCode: 401,
      };
    }

    const expectedHex = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');

    if (!this.safeHexEquals(signatureHeader, expectedHex)) {
      return {
        isValid: false,
        errorReason: 'Invalid Razorpay webhook signature',
        httpStatusCode: 401,
      };
    }

    let payload: RazorpayWebhookPayload;
    try {
      payload = JSON.parse(rawBody.toString('utf-8')) as RazorpayWebhookPayload;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isValid: false,
        errorCode: 'MALFORMED_PAYLOAD',
        errorReason: `Malformed Razorpay webhook JSON: ${msg}`,
      };
    }

    if (!payload || typeof payload !== 'object' || typeof payload.event !== 'string') {
      return {
        isValid: false,
        errorCode: 'MALFORMED_PAYLOAD',
        errorReason: 'Missing Razorpay webhook event field',
      };
    }

    const paymentEntity = payload.payload?.payment?.entity;
    const paymentId = paymentEntity?.id;
    const createdAtSeconds =
      typeof payload.created_at === 'number'
        ? payload.created_at
        : typeof paymentEntity?.created_at === 'number'
          ? paymentEntity.created_at
          : Math.floor(Date.now() / 1000);

    const eventIdHeader = this.getHeader(headers, 'x-razorpay-event-id');
    const providerEventId =
      eventIdHeader ||
      `rzp_${payload.event}_${paymentId || 'unknown'}_${createdAtSeconds}`;

    const sanitizedMetadata: Record<string, JsonValue> = {
      orderId: paymentEntity?.order_id ?? null,
      method: paymentEntity?.method ?? null,
      currency: paymentEntity?.currency ?? null,
      amount: typeof paymentEntity?.amount === 'number' ? paymentEntity.amount : null,
      errorCode: paymentEntity?.error_code ?? null,
      errorDescription: paymentEntity?.error_description ?? null,
    };

    const canonicalFingerprintInput: Record<string, JsonValue> = {
      event: payload.event,
      paymentId: paymentId ?? null,
      amount: typeof paymentEntity?.amount === 'number' ? paymentEntity.amount : null,
      currency: paymentEntity?.currency ?? null,
      status: paymentEntity?.status ?? null,
    };

    const baseEvent = {
      provider: 'razorpay',
      providerEventId,
      eventType: payload.event,
      observedAt: new Date(createdAtSeconds * 1000),
      metadata: sanitizedMetadata,
      canonicalFingerprintInput,
    };

    if (payload.event === 'payment.captured' || payload.event === 'order.paid' || payload.event === 'payment_link.paid') {
      if (!paymentId) {
        return {
          isValid: false,
          errorCode: 'MISSING_PAYMENT_ID',
          errorReason: 'Missing payload.payment.entity.id for Razorpay payment event',
        };
      }
      return {
        isValid: true,
        rawBody,
        normalizedEvent: {
          ...baseEvent,
          paymentId,
          supportStatus: SupportStatus.SUPPORTED,
          authorityClass: AuthorityClass.AUTHORITATIVE_SUCCESS,
          reconciliationMode: ReconciliationMode.API_RECONCILIATION_REQUIRED,
          claimedStatus: paymentEntity?.status,
        },
      };
    }

    if (payload.event === 'payment.failed') {
      if (!paymentId) {
        return {
          isValid: false,
          errorCode: 'MISSING_PAYMENT_ID',
          errorReason: 'Missing payload.payment.entity.id for payment.failed',
        };
      }
      return {
        isValid: true,
        rawBody,
        normalizedEvent: {
          ...baseEvent,
          paymentId,
          supportStatus: SupportStatus.SUPPORTED,
          authorityClass: AuthorityClass.AUTHORITATIVE_FAILURE,
          reconciliationMode: ReconciliationMode.WEBHOOK_SUFFICIENT,
          claimedStatus: paymentEntity?.status,
        },
      };
    }

    if (payload.event === 'payment.authorized') {
      if (!paymentId) {
        return {
          isValid: false,
          errorCode: 'MISSING_PAYMENT_ID',
          errorReason: 'Missing payload.payment.entity.id for payment.authorized',
        };
      }
      return {
        isValid: true,
        rawBody,
        normalizedEvent: {
          ...baseEvent,
          paymentId,
          supportStatus: SupportStatus.SUPPORTED,
          authorityClass: AuthorityClass.INFORMATIONAL,
          reconciliationMode: ReconciliationMode.WEBHOOK_SUFFICIENT,
          claimedStatus: paymentEntity?.status,
        },
      };
    }

    // Unsupported Razorpay events (e.g. refund.*, subscription.*)
    return {
      isValid: true,
      rawBody,
      normalizedEvent: {
        ...baseEvent,
        ...(paymentId ? { paymentId } : {}),
        supportStatus: SupportStatus.UNSUPPORTED,
      } as NormalizedExternalEvent,
    };
  }

  public async fetchAuthoritativeState(externalPaymentId: string): Promise<AuthoritativePaymentState> {
    if (!this.keyId || !this.keySecret) {
      throw new Error('CONFIGURATION_ERROR: Razorpay API credentials (keyId/keySecret) are not configured');
    }

    const authToken = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const url = `${this.apiBaseUrl}/payments/${encodeURIComponent(externalPaymentId)}`;

    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${authToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`RAZORPAY_API_ERROR: HTTP ${response.status} fetching payment ${externalPaymentId}: ${errorText.slice(0, 200)}`);
    }

    const data = (await response.json()) as RazorpayPaymentEntity;
    if (!data || typeof data !== 'object' || typeof data.id !== 'string' || typeof data.status !== 'string') {
      throw new Error('RAZORPAY_MALFORMED_RESPONSE: Missing payment id or status in authoritative response');
    }

    const fetchTimestamp = new Date();

    if (data.status === 'captured') {
      if (typeof data.amount !== 'number' || !Number.isInteger(data.amount) || data.amount < 0) {
        throw new Error('RAZORPAY_MALFORMED_RESPONSE: Invalid integer paise amount for captured payment');
      }
      return {
        status: 'SUCCESS',
        providerPaymentId: data.id,
        amountPaise: data.amount,
        fetchTimestamp,
        raw: data,
      };
    }

    if (data.status === 'failed') {
      return {
        status: 'FAILED',
        providerPaymentId: data.id,
        fetchTimestamp,
        raw: data,
      };
    }

    if (data.status === 'created' || data.status === 'authorized') {
      return {
        status: 'PENDING',
        providerPaymentId: data.id,
        fetchTimestamp,
        raw: data,
      };
    }

    throw new Error(`RAZORPAY_UNEXPECTED_STATUS: Unsupported authoritative payment status "${data.status}"`);
  }

  private getHeader(headers: Record<string, string | string[] | undefined>, key: string): string | undefined {
    const val = headers[key] ?? headers[key.toLowerCase()];
    if (Array.isArray(val)) return val[0];
    return val;
  }

  private safeHexEquals(provided: string, expected: string): boolean {
    const cleanProvided = provided.trim().toLowerCase();
    if (!/^[0-9a-f]+$/.test(cleanProvided) || cleanProvided.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(Buffer.from(cleanProvided, 'hex'), Buffer.from(expected, 'hex'));
  }
}
