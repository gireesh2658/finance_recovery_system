import type { PersistedGatewayPayload, LLMProjectedObservation } from './types';

export class EvidenceSanitizer {
  
  /**
   * INGRESS SANITIZATION:
   * Safely parses arbitrary JSON and aggressively strips known secret keys.
   * This runs BEFORE persistence to ensure secrets never hit the database.
   */
  static sanitizeForPersistence(rawPayload: string): PersistedGatewayPayload {
    let parsed: any = {};
    try {
      if (rawPayload && typeof rawPayload === 'string') {
        parsed = JSON.parse(rawPayload);
      } else if (typeof rawPayload === 'object') {
        parsed = rawPayload;
      }
    } catch {
      // If parsing fails, we treat it as an opaque string in the metadata rather than dropping it entirely.
      return {
        providerCode: null,
        providerMessage: null,
        providerMetadata: { unparsed_raw: rawPayload }
      };
    }

    if (typeof parsed !== 'object' || parsed === null) {
      return {
        providerCode: null,
        providerMessage: null,
        providerMetadata: { raw_value: parsed }
      };
    }

    // 1. Recursive Secret Stripping
    const stripSecrets = (obj: any): any => {
      if (typeof obj !== 'object' || obj === null) return obj;
      if (Array.isArray(obj)) return obj.map(stripSecrets);

      const cleanObj: any = {};
      const secretKeys = ['password', 'secret', 'token', 'key', 'cvv', 'cvc', 'cardnumber', 'pan', 'ssn'];
      
      for (const [key, value] of Object.entries(obj)) {
        const lowerKey = key.toLowerCase();
        if (secretKeys.some(sk => lowerKey.includes(sk))) {
          cleanObj[key] = '[REDACTED]';
        } else {
          cleanObj[key] = stripSecrets(value);
        }
      }
      return cleanObj;
    };

    const safeObj = stripSecrets(parsed);

    // 2. Extract standard diagnostic fields heuristically
    const providerCode = safeObj.error_code || safeObj.code || safeObj.error || safeObj.status || null;
    const providerMessage = safeObj.message || safeObj.bank_message || safeObj.error_message || safeObj.description || null;

    return {
      providerCode: providerCode ? String(providerCode) : null,
      providerMessage: providerMessage ? String(providerMessage) : null,
      providerMetadata: safeObj
    };
  }

  /**
   * LLM PROJECTION SANITIZATION:
   * Takes a PersistedGatewayPayload and projects it into an LLM-safe format.
   * This strips highly variable or customer-controlled strings (like descriptions)
   * that could contain prompt injections, leaving only structural/technical metadata.
   */
  static projectForLLM(
    observationId: string,
    persisted: any, 
    source: 'PAYMENT_GATEWAY' | 'EXTERNAL_WEBHOOK' | 'AGENT_TOOL' | 'SYSTEM',
    sequence: number,
    observedAt: string,
    observationType: string
  ): LLMProjectedObservation {
    
    const technicalMetadata: Record<string, string | number | boolean | null> = {};

    // For tools, we preserve specific fields safely
    if (source === 'AGENT_TOOL' && persisted.toolOutput) {
       technicalMetadata.action = typeof persisted.action === 'string' ? persisted.action : 'UNKNOWN';
       technicalMetadata.success = Boolean(persisted.success);
       technicalMetadata.outcome = typeof persisted.outcome === 'string' ? persisted.outcome : 'UNKNOWN';
       
       if (persisted.toolOutput.simulated !== undefined) {
         technicalMetadata.simulated = Boolean(persisted.toolOutput.simulated);
       }
    } 
    // For Gateway, we preserve structural integers and short codes, but strip long strings
    else if (persisted.providerMetadata) {
      for (const [k, v] of Object.entries(persisted.providerMetadata)) {
        // Skip explicitly stringy/message fields that might carry injection payload
        if (k.toLowerCase().includes('message') || k.toLowerCase().includes('description')) {
           continue;
        }
        
        if (typeof v === 'number' || typeof v === 'boolean') {
          technicalMetadata[k] = v;
        } else if (typeof v === 'string') {
          // Only keep relatively short strings (likely enum codes, not essays)
          if (v.length < 50) {
            technicalMetadata[k] = v;
          }
        }
      }
    }

    return {
      observationId,
      source,
      sequence,
      observedAt,
      observationType,
      safePayload: {
        errorCode: persisted.providerCode || (persisted.action ? null : 'UNKNOWN'),
        status: persisted.success !== undefined ? (persisted.success ? 'SUCCESS' : 'FAILED') : null,
        technicalMetadata
      }
    };
  }
}
