import { AuthorityClass, NormalizedExternalEvent, WebhookVerificationResult, JsonValue, SupportStatus, ReconciliationMode } from '../types';
import { WebhookProviderAdapter } from './base-adapter';
import { ReconciliationProvider, AuthoritativePaymentState } from './reconciliation.interface';

// For deterministic testing, we allow injecting mock responses globally or per payment ID
export const testProviderMockState = new Map<string, AuthoritativePaymentState | Error>();

export class TestProviderAdapter implements WebhookProviderAdapter, ReconciliationProvider {
  async fetchAuthoritativeState(externalPaymentId: string): Promise<AuthoritativePaymentState> {
    const mock = testProviderMockState.get(externalPaymentId);
    if (mock instanceof Error) {
      throw mock;
    }
    if (mock) {
      return mock;
    }
    // Default fallback mock if not set explicitly
    return {
      status: 'PENDING',
      providerPaymentId: externalPaymentId,
      fetchTimestamp: new Date(),
      raw: { defaultMock: true }
    };
  }

  verifyAndNormalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>
  ): WebhookVerificationResult {
    const signature = headers['x-test-signature'];
    const expectedByteHash = headers['x-test-byte-hash'];
    
    if (signature === 'invalid') {
      return {
        isValid: false,
        errorReason: 'Invalid signature',
        httpStatusCode: 401,
      };
    }
    
    if (expectedByteHash) {
      const crypto = require('crypto');
      const actualHash = crypto.createHash('sha256').update(rawBody).digest('hex');
      if (actualHash !== expectedByteHash) {
        return {
          isValid: false,
          errorReason: 'Raw byte signature mismatch',
          httpStatusCode: 401,
        };
      }
    }

    try {
      const bodyStr = rawBody.toString('utf-8');
      const payload = JSON.parse(bodyStr);

      if (payload.malformed === true) {
        return {
          isValid: false,
          errorCode: 'MALFORMED_PAYLOAD',
          errorReason: 'Malformed payload explicitly flagged',
        };
      }

      if (!payload.paymentId) {
        return {
          isValid: false,
          errorCode: 'MISSING_PAYMENT_ID',
          errorReason: 'Missing required payment identifier',
        };
      }

      const canonicalFingerprintInput: Record<string, JsonValue> = {
        type: payload.type,
        amount: payload.amount,
        currency: payload.currency,
        status: payload.status,
      };

      const baseEvent = {
        provider: 'test-provider',
        providerEventId: payload.id,
        eventType: payload.type,
        observedAt: new Date(payload.created * 1000), // Assuming unix timestamp
        providerSequence: payload.sequence,
        metadata: payload.metadata || {},
        canonicalFingerprintInput,
      };

      if (payload.type === 'charge.succeeded') {
        return {
          isValid: true,
          rawBody,
          normalizedEvent: {
            ...baseEvent,
            paymentId: payload.paymentId,
            supportStatus: SupportStatus.SUPPORTED,
            authorityClass: AuthorityClass.AUTHORITATIVE_SUCCESS,
            reconciliationMode: ReconciliationMode.API_RECONCILIATION_REQUIRED,
            claimedStatus: payload.status,
          }
        };
      } else if (payload.type === 'charge.failed') {
        return {
          isValid: true,
          rawBody,
          normalizedEvent: {
            ...baseEvent,
            paymentId: payload.paymentId,
            supportStatus: SupportStatus.SUPPORTED,
            authorityClass: AuthorityClass.AUTHORITATIVE_FAILURE,
            reconciliationMode: ReconciliationMode.WEBHOOK_SUFFICIENT,
            claimedStatus: payload.status,
          }
        };
      } else if (payload.type === 'charge.authorized') {
        return {
          isValid: true,
          rawBody,
          normalizedEvent: {
            ...baseEvent,
            paymentId: payload.paymentId,
            supportStatus: SupportStatus.SUPPORTED,
            authorityClass: AuthorityClass.INFORMATIONAL,
            reconciliationMode: ReconciliationMode.WEBHOOK_SUFFICIENT,
            claimedStatus: payload.status,
          }
        };
      } else {
        // UNSUPPORTED event
        return {
          isValid: true,
          rawBody,
          normalizedEvent: {
            ...baseEvent,
            paymentId: payload.paymentId, // Optional in strictly unsup, but domain test adapter returns it
            supportStatus: SupportStatus.UNSUPPORTED,
          } as NormalizedExternalEvent
        };
      }
    } catch (error: any) {
      return {
        isValid: false,
        errorCode: 'MALFORMED_PAYLOAD',
        errorReason: `JSON Parsing error: ${error.message}`,
      };
    }
  }
}
