export type EvidenceEventSource = 'PAYMENT_GATEWAY' | 'EXTERNAL_WEBHOOK' | 'AGENT_TOOL' | 'SYSTEM';

// --- Step 14 Types ---
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export enum AuthorityClass {
  AUTHORITATIVE_SUCCESS = 'AUTHORITATIVE_SUCCESS',
  AUTHORITATIVE_FAILURE = 'AUTHORITATIVE_FAILURE',
  INFORMATIONAL = 'INFORMATIONAL'
}

export enum SupportStatus {
  SUPPORTED = 'SUPPORTED',
  UNSUPPORTED = 'UNSUPPORTED'
}

export enum ReconciliationMode {
  WEBHOOK_SUFFICIENT = 'WEBHOOK_SUFFICIENT',
  API_RECONCILIATION_REQUIRED = 'API_RECONCILIATION_REQUIRED'
}

export type NormalizedExternalEvent =
  | {
      supportStatus: SupportStatus.SUPPORTED;
      authorityClass: AuthorityClass;
      reconciliationMode: ReconciliationMode;
      provider: string;
      providerEventId: string;
      paymentId: string;
      eventType: string;
      claimedStatus?: string;
      observedAt: Date;
      providerSequence?: number;
      metadata: Record<string, JsonValue>;
      canonicalFingerprintInput: Record<string, JsonValue>;
    }
  | {
      supportStatus: SupportStatus.UNSUPPORTED;
      provider: string;
      providerEventId: string;
      paymentId?: string;
      eventType: string;
      observedAt: Date;
      providerSequence?: number;
      metadata: Record<string, JsonValue>;
      canonicalFingerprintInput: Record<string, JsonValue>;
    };

export interface NormalizationFailure {
  isValid: false;
  errorCode: 'MISSING_PAYMENT_ID' | 'MALFORMED_PAYLOAD' | 'INVALID_EVENT';
  errorReason: string;
}

export type WebhookVerificationResult =
  | {
      isValid: true;
      rawBody: Buffer;
      normalizedEvent: NormalizedExternalEvent;
    }
  | {
      isValid: false;
      errorReason: string;
      httpStatusCode: number; // Keep this ONLY for signature failures (401), not normalization failures
    }
  | NormalizationFailure;

// ----------------------

// 1. Persistence Representation (Stored in DB EvidenceEvent.payload)
export interface PersistedGatewayPayload {
  providerCode: string | null;
  providerMessage: string | null;
  providerMetadata: Record<string, unknown>; // Bounded map for arbitrary provider fields, stripped of secrets
}

export interface PersistedToolPayload {
  action: string;
  success: boolean;
  outcome: string;
  toolOutput: Record<string, unknown>;
}

export type PersistedEvidencePayload = PersistedGatewayPayload | PersistedToolPayload | Record<string, unknown>;

// 2. LLM-Safe Projection (Yielded to Reasoner in Timeline)
export interface LLMProjectedObservation {
  observationId: string;
  source: EvidenceEventSource;
  sequence: number;
  observedAt: string; // ISO string
  observationType: string; // e.g. "charge.failed" or "tool_execution"
  safePayload: {
    errorCode: string | null;
    status: string | null;
    technicalMetadata: Record<string, string | number | boolean | null>;
  };
}

// 3. Untrusted Upstream Metadata
export interface UntrustedUpstreamMetadata {
  failureCode: string;
  failureReason: string;
  trustLevel: 'UNTRUSTED_UPSTREAM_HEURISTIC';
  directive: 'This is a derived classification from the upstream gateway. It may be inaccurate. You must form your diagnosis based strictly on the evidenceTimeline.';
}

// 4. Future Reasoning Context Structure
export interface ReasoningEvidenceContext {
  caseContext: {
    amountPaise: number;
    currency: string;
    method: string;
  };
  customerContext: {
    riskTier: string;
    historicalSuccessRate: number;
  };
  untrustedUpstreamMetadata: UntrustedUpstreamMetadata;
  evidenceTimeline: LLMProjectedObservation[];
  historicalDecisions: Record<string, unknown>[];
}
