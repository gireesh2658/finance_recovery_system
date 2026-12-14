import express from 'express';
import { PrismaClient } from '@prisma/client';
import { IngestionService } from '../agent/evidence/ingestion.service';
import { WebhookProviderAdapter } from '../agent/evidence/provider/base-adapter';
import { TestProviderAdapter } from '../agent/evidence/provider/test-adapter';
import { RazorpayProviderAdapter } from '../agent/evidence/provider/razorpay-adapter';
import { config } from '../config';

const router = express.Router();
const prisma = new PrismaClient();
const ingestionService = new IngestionService(prisma);

// Registry of adapters
const adapters: Record<string, WebhookProviderAdapter> = {
  'test-provider': new TestProviderAdapter(),
  razorpay: new RazorpayProviderAdapter({
    keyId: config.razorpay.keyId,
    keySecret: config.razorpay.keySecret,
    webhookSecret: config.razorpay.webhookSecret,
    apiBaseUrl: config.razorpay.apiBaseUrl,
    timeoutMs: config.razorpay.timeoutMs,
  }),
};

// Express raw body middleware explicitly for this route so we preserve original bytes
router.post('/:provider', express.raw({ type: 'application/json' }), async (req, res) => {
  const provider = req.params.provider;
  const adapter = adapters[provider];

  if (!adapter) {
    return res.status(404).send('Provider adapter not found');
  }

  // 1. Raw Body & Signature Verification
  // The express.raw() middleware exposes the Buffer on req.body if configured correctly,
  // but if global json middleware ran, it might be an object. We assume the server binds
  // the webhook router *before* global json router, or we strictly enforce buffer.
  const rawBody = req.body instanceof Buffer ? req.body : Buffer.from(JSON.stringify(req.body));
  
  const result = adapter.verifyAndNormalize(rawBody, req.headers as Record<string, string | string[] | undefined>);

  // 2. HTTP Failure Semantics
  if (!result.isValid) {
    let httpStatusCode = 400;
    let eventType = 'WEBHOOK_MALFORMED';
    
    // In strict TS, if isValid is false, it could be a signature failure (with httpStatusCode) or a NormalizationFailure (with errorCode)
    if ('httpStatusCode' in result) {
       httpStatusCode = result.httpStatusCode as number;
       if (httpStatusCode === 401) eventType = 'WEBHOOK_AUTH_FAILED';
    } else if ('errorCode' in result) {
       // Domain normalization failure mapped to HTTP layer
       httpStatusCode = 422; // Unprocessable Entity
       eventType = `WEBHOOK_NORMALIZATION_FAILED_${result.errorCode}`;
    }

    // Log safe audit
    await prisma.auditEvent.create({
      data: {
        eventType,
        actor: 'SYSTEM',
        details: JSON.stringify({ provider, reason: result.errorReason }),
      }
    });
    return res.status(httpStatusCode).send(result.errorReason);
  }

  // 3. Ingestion Transaction
  try {
    const ingestResult = await ingestionService.ingestWebhook(result.normalizedEvent);
    
    // Both ACK and DROP (for duplicate/unknown/anomaly) safely return 200 to acknowledge the provider hook.
    // The provider's job is done. We handled the internal state correctly.
    if (ingestResult.status === 'ERROR') {
       return res.status(500).send(ingestResult.reason);
    }
    
    return res.status(200).json({ status: 'received' });
  } catch (error: any) {
    console.error('Webhook ingestion error:', error);
    return res.status(500).send('Internal Server Error');
  }
});

export default router;
