import { WebhookVerificationResult } from '../types';

export interface WebhookProviderAdapter {
  /**
   * Verifies the signature of the incoming webhook using the raw body buffer.
   * Also performs initial parsing if valid.
   */
  verifyAndNormalize(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>
  ): WebhookVerificationResult;
}
