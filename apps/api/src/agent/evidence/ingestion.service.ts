import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import { AuthorityClass, NormalizedExternalEvent, SupportStatus, ReconciliationMode } from './types';

export class IngestionService {
  constructor(private prisma: PrismaClient) {}

  /**
   * Sorts the keys of an object recursively to ensure deterministic JSON stringification.
   */
  private sortKeys(obj: any): any {
    if (obj === null || typeof obj !== 'object') {
      return obj;
    }
    if (Array.isArray(obj)) {
      return obj.map(item => this.sortKeys(item));
    }
    const sortedKeys = Object.keys(obj).sort();
    const result: Record<string, any> = {};
    for (const key of sortedKeys) {
      result[key] = this.sortKeys(obj[key]);
    }
    return result;
  }

  /**
   * Generates a canonical SHA-256 fingerprint from the normalized input.
   */
  public generateFingerprint(input: any): string {
    const canonicalStr = JSON.stringify(this.sortKeys(input));
    return crypto.createHash('sha256').update(canonicalStr).digest('hex');
  }

  /**
   * Ingests a validated external event.
   */
  public async ingestWebhook(event: NormalizedExternalEvent): Promise<{ status: 'ACK' | 'DROP' | 'ERROR'; reason?: string; httpCode: number }> {
    const fingerprint = this.generateFingerprint(event.canonicalFingerprintInput);

    // 1. Resolve Payment First
    const paymentId = 'paymentId' in event ? event.paymentId : undefined;
    if (!paymentId) {
      return { status: 'DROP', reason: 'Missing paymentId', httpCode: 400 };
    }

    const payment = await this.prisma.payment.findUnique({
      where: { externalId: paymentId },
      include: { recoveryCase: true },
    });

    if (!payment) {
      await this.logAudit({
        eventType: 'WEBHOOK_UNKNOWN_PAYMENT',
        actor: 'SYSTEM',
        details: JSON.stringify({ provider: event.provider, providerEventId: event.providerEventId, paymentId: event.paymentId }),
      });
      // Do not store ExternalEvent. Safe ack/reject based on provider config. (404/200)
      return { status: 'DROP', reason: 'Unknown payment', httpCode: 200 };
    }

    // 2. Unsupported event handling
    if (event.supportStatus === SupportStatus.UNSUPPORTED) {
      try {
        await this.prisma.externalEvent.create({
          data: {
            provider: event.provider,
            providerEventId: event.providerEventId,
            paymentId: payment.externalId,
            eventType: event.eventType,
            authorityClass: null, // explicitly null for unsupported
            observedAt: event.observedAt,
            providerSequence: event.providerSequence,
            payloadFingerprint: fingerprint,
            payload: JSON.stringify(event.metadata),
          }
        });
        await this.logAudit({
          eventType: 'WEBHOOK_UNSUPPORTED_EVENT',
          actor: 'SYSTEM',
          details: JSON.stringify({ provider: event.provider, providerEventId: event.providerEventId }),
        });
      } catch (err: any) {
        if (err.code === 'P2002') {
          // just ignore duplicate unsupported events
        } else {
          throw err;
        }
      }
      return { status: 'ACK', httpCode: 200 };
    }

    // 3. Supported Event Pipeline
    const incomingSeqStr = event.providerSequence != null ? event.providerSequence.toString() : null;
    const ordering = this.determineObservationOrder(
      payment.latestObservationAt,
      payment.latestObservationKey,
      event.observedAt,
      incomingSeqStr
    );

    const reconciliationRequired = event.reconciliationMode === ReconciliationMode.API_RECONCILIATION_REQUIRED || ordering === 'AMBIGUOUS';

    try {
      await this.prisma.$transaction(async (tx) => {
        // 1. Atomic insertion of ExternalEvent
        await tx.externalEvent.create({
          data: {
            provider: event.provider,
            providerEventId: event.providerEventId,
            paymentId: payment.externalId,
            eventType: event.eventType,
            authorityClass: event.authorityClass,
            observedAt: event.observedAt,
            providerSequence: event.providerSequence,
            payloadFingerprint: fingerprint,
            payload: JSON.stringify(event.metadata),
          }
        });

        // 2. Insert Reconciliation Request if required
        if (reconciliationRequired) {
          await tx.webhookReconciliationRequest.create({
             data: {
               provider: event.provider,
               providerEventId: event.providerEventId,
               paymentId: payment.externalId,
             }
          });
          await tx.auditEvent.create({
            data: {
              caseId: payment.recoveryCase?.id,
              eventType: 'WEBHOOK_RECONCILIATION_REQUESTED',
              actor: 'SYSTEM',
              details: JSON.stringify({ provider: event.provider, providerEventId: event.providerEventId }),
            }
          });
        }

        // 3. Evidence Projection
        if (payment.recoveryCase) {
          await tx.evidenceEvent.create({
            data: {
              caseId: payment.recoveryCase.id,
              sourceEventId: `webhook_${event.provider}_${event.providerEventId}`,
              source: 'EXTERNAL_WEBHOOK',
              eventType: event.eventType,
              payload: JSON.stringify({
                providerCode: event.eventType,
                providerMessage: event.claimedStatus,
                providerMetadata: event.metadata,
              }),
              observedAt: event.observedAt,
            }
          });
        }

        // 4. Chronological State Mutation
        if (ordering === 'OLDER' || ordering === 'SAME' || ordering === 'AMBIGUOUS') {
          // No local state mutation.
          return;
        }

        if (ordering === 'NEWER') {
          let newStatus = payment.status;
          let isLifecycleValid = false;

          if (event.authorityClass === AuthorityClass.AUTHORITATIVE_SUCCESS) {
            if (payment.status === 'PENDING' || payment.status === 'FAILED') {
              newStatus = 'SUCCESS';
              isLifecycleValid = true;
            }
          } else if (event.authorityClass === AuthorityClass.AUTHORITATIVE_FAILURE) {
            if (payment.status === 'PENDING') {
              newStatus = 'FAILED';
              isLifecycleValid = true;
            }
          }

          // If reconciliation is required (e.g. captured), DO NOT mutate Payment.status to SUCCESS.
          if (reconciliationRequired) {
             // We only update the chronological revision tracker, but keep the status unchanged.
             newStatus = payment.status;
          }

          const isSuccessToFailedAnomaly = payment.status === 'SUCCESS' && event.authorityClass === AuthorityClass.AUTHORITATIVE_FAILURE;
          if (!isLifecycleValid && isSuccessToFailedAnomaly) {
             await tx.auditEvent.create({
                data: {
                  caseId: payment.recoveryCase?.id,
                  eventType: 'WEBHOOK_STATE_ANOMALY',
                  actor: 'SYSTEM',
                  details: JSON.stringify({ reason: 'SUCCESS -> FAILED prohibited', eventId: event.providerEventId }),
                }
             });
          }

          // Payment CAS
          const updateResult = await tx.payment.updateMany({
            where: {
              id: payment.id,
              latestObservationAt: payment.latestObservationAt,
              latestObservationKey: payment.latestObservationKey,
            },
            data: {
              status: newStatus,
              latestObservationAt: event.observedAt,
              latestObservationKey: incomingSeqStr,
            }
          });

          if (updateResult.count === 0) {
            throw new Error('STALE_READ_CAS_FAILED');
          }

          if (isLifecycleValid && newStatus !== payment.status) {
             await tx.auditEvent.create({
                data: {
                  caseId: payment.recoveryCase?.id,
                  eventType: 'WEBHOOK_RECONCILED',
                  actor: 'SYSTEM',
                  details: JSON.stringify({ oldStatus: payment.status, newStatus, eventId: event.providerEventId }),
                }
              });
             
             // Case Wake-Up CAS (Only if state changed and it's valid)
             if (payment.recoveryCase) {
               if (payment.recoveryCase.status === 'WAITING_FOR_CUSTOMER' || payment.recoveryCase.status === 'RETRY_PENDING') {
                 const nextState = newStatus === 'SUCCESS' ? 'RECOVERED' : 'REASSESSMENT_PENDING';
                 const caseUpdateResult = await tx.recoveryCase.updateMany({
                   where: {
                     id: payment.recoveryCase.id,
                     status: payment.recoveryCase.status, // CAS check on case state
                   },
                   data: {
                     status: nextState,
                   }
                 });
     
                 if (caseUpdateResult.count > 0) {
                   await tx.auditEvent.create({
                     data: {
                       caseId: payment.recoveryCase.id,
                       eventType: 'WEBHOOK_CASE_WAKEUP',
                       actor: 'SYSTEM',
                       details: JSON.stringify({ oldState: payment.recoveryCase.status, newState: nextState, trigger: event.eventType }),
                     }
                   });
                 }
               }
             }
          }
        }
      });
    } catch (error: any) {
      if (error.code === 'P2002') {
        // Find existing ExternalEvent to confirm if it's the specific constraint violation we care about.
        const existingExternalEvent = await this.prisma.externalEvent.findUnique({
          where: { provider_providerEventId: { provider: event.provider, providerEventId: event.providerEventId } }
        });

        if (existingExternalEvent) {
          // This IS a duplicate webhook delivery since ExternalEvent exists.
          if (existingExternalEvent.payloadFingerprint !== fingerprint) {
            await this.logAudit({
              eventType: 'WEBHOOK_INTEGRITY_ANOMALY',
              actor: 'SYSTEM',
              details: JSON.stringify({ provider: event.provider, providerEventId: event.providerEventId, mismatch: true }),
            });
            return { status: 'DROP', reason: 'Integrity anomaly: payload modified on retry', httpCode: 200 };
          }

          // Safe Repair for Reconciliation Request
          if (reconciliationRequired) {
            const existingReq = await this.prisma.webhookReconciliationRequest.findUnique({
              where: { provider_providerEventId: { provider: event.provider, providerEventId: event.providerEventId } }
            });
            if (!existingReq) {
              try {
                await this.prisma.$transaction(async (tx) => {
                  await tx.webhookReconciliationRequest.create({
                    data: {
                      provider: event.provider,
                      providerEventId: event.providerEventId,
                      paymentId: payment.externalId,
                    }
                  });
                  await tx.auditEvent.create({
                    data: {
                      caseId: payment.recoveryCase?.id,
                      eventType: 'WEBHOOK_RECONCILIATION_REQUESTED',
                      actor: 'SYSTEM',
                      details: JSON.stringify({ provider: event.provider, providerEventId: event.providerEventId, repaired: true }),
                    }
                  });
                });
              } catch (repairErr: any) {
                if (repairErr.code === 'P2002') {
                  // Concurrent repair already succeeded
                } else {
                  throw repairErr;
                }
              }
            }
          }

          return { status: 'ACK', reason: 'Duplicate event handled', httpCode: 200 };
        } else {
          // It's a P2002 from something else! Don't misclassify.
          throw error;
        }
      }
      throw error; // Unexpected error
    }

    return { status: 'ACK', httpCode: 200 };
  }

  private determineObservationOrder(
    currentObsAt: Date | null,
    currentSeqKey: string | null,
    incomingObsAt: Date,
    incomingSeqKey: string | null
  ): 'NEWER' | 'SAME' | 'OLDER' | 'AMBIGUOUS' {
    if (!currentObsAt) return 'NEWER';

    const currentMs = currentObsAt.getTime();
    const incomingMs = incomingObsAt.getTime();

    if (incomingMs > currentMs) return 'NEWER';
    if (incomingMs < currentMs) return 'OLDER';

    // Equal timestamp
    if (currentSeqKey && incomingSeqKey) {
      const currSeq = parseInt(currentSeqKey, 10);
      const incSeq = parseInt(incomingSeqKey, 10);
      if (!isNaN(currSeq) && !isNaN(incSeq)) {
        if (incSeq > currSeq) return 'NEWER';
        if (incSeq < currSeq) return 'OLDER';
        return 'SAME';
      }
    }

    return 'AMBIGUOUS';
  }

  private async logAudit(data: any) {
    await this.prisma.auditEvent.create({ data });
  }
}
