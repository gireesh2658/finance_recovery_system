import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import { ReconciliationProvider } from './provider/reconciliation.interface';
import { canTransition } from '../state/machine';

const MAX_ATTEMPTS = 5;
const STALE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

export class ReconciliationWorker {
  constructor(private prisma: PrismaClient, private provider: ReconciliationProvider) {}

  /**
   * Main entrypoint for processing a single pending request.
   * Returns true if a request was processed, false if queue is empty.
   */
  public async processNext(): Promise<boolean> {
    const claim = await this.claimNextRequest();
    if (!claim) return false;

    await this.processRequest(claim.id, claim.leaseVersion);
    return true;
  }

  private async claimNextRequest(): Promise<{ id: string; leaseVersion: string } | null> {
    const now = new Date();
    const staleTime = new Date(now.getTime() - STALE_THRESHOLD_MS);

    // Find a candidate
    const candidate = await this.prisma.webhookReconciliationRequest.findFirst({
      where: {
        OR: [
          // Normal claim
          {
            status: 'PENDING',
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
          // Stale reclaim
          {
            status: 'IN_PROGRESS',
            claimedAt: { lt: staleTime },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!candidate) return null;

    const newLease = crypto.randomUUID();

    // Atomic CAS claim
    const claimResult = await this.prisma.webhookReconciliationRequest.updateMany({
      where: {
        id: candidate.id,
        status: candidate.status,
        leaseVersion: candidate.leaseVersion, // Ensure no one else claimed it since we read
      },
      data: {
        status: 'IN_PROGRESS',
        claimedAt: now,
        attemptCount: { increment: 1 },
        leaseVersion: newLease,
      },
    });

    if (claimResult.count === 0) {
      return null; // Lost the race, let next iteration pick up another
    }

    try {
      // Record RECONCILIATION_CLAIMED audit
      const payment = await this.prisma.payment.findUnique({ where: { id: candidate.paymentId }, include: { recoveryCase: true } });
      if (payment) {
        await this.logAuditWithoutTransaction({
          caseId: payment.recoveryCase?.id,
          eventType: 'RECONCILIATION_CLAIMED',
          actor: 'SYSTEM',
          details: JSON.stringify({ requestId: candidate.id, leaseVersion: newLease }),
        });
      }
    } catch(e) {}

    return { id: candidate.id, leaseVersion: newLease };
  }

  private async processRequest(requestId: string, workerLease: string): Promise<void> {
    // 1. Re-read the request to get the latest state and verify we still own it early
    const request = await this.prisma.webhookReconciliationRequest.findUnique({
      where: { id: requestId },
    });

    if (!request || request.status !== 'IN_PROGRESS' || request.leaseVersion !== workerLease) return;

    const attemptNumber = request.attemptCount;

    // 2. Load the local Payment
    const payment = await this.prisma.payment.findUnique({
      where: { id: request.paymentId },
      include: { recoveryCase: true },
    });

    if (!payment) {
      await this.terminalFailure(requestId, workerLease, 'Payment not found');
      return;
    }

    // 3. Obtain authoritative state (OUTSIDE DATABASE TRANSACTION)
    let authoritativeState;
    try {
      authoritativeState = await this.provider.fetchAuthoritativeState(payment.externalId);
    } catch (error: any) {
      await this.handleProviderFailure(requestId, workerLease, request.attemptCount, error.message);
      return;
    }

    // 4. Validate Identity
    if (authoritativeState.providerPaymentId !== payment.externalId) {
      await this.recordAnomalyAndFail(
        requestId,
        workerLease,
        payment.recoveryCase?.id,
        'PROVIDER_PAYMENT_ID_MISMATCH',
        `Identity mismatch. Expected ${payment.externalId}, got ${authoritativeState.providerPaymentId}`
      );
      return;
    }

    // 5. Evaluate Transition Matrix
    const localStatus = payment.status;
    const providerStatus = authoritativeState.status;
    let newStatus = localStatus;
    let allowUpdate = false;

    if (localStatus === 'PENDING') {
      if (providerStatus === 'SUCCESS') {
        newStatus = 'SUCCESS';
        allowUpdate = true;
      } else if (providerStatus === 'FAILED') {
        newStatus = 'FAILED';
        allowUpdate = true;
      } else if (providerStatus === 'PENDING') {
        // NO-OP
      }
    } else if (localStatus === 'FAILED') {
      if (providerStatus === 'SUCCESS') {
        newStatus = 'SUCCESS';
        allowUpdate = true;
      } else if (providerStatus === 'FAILED' || providerStatus === 'PENDING') {
        // NO-OP
      }
    } else if (localStatus === 'SUCCESS') {
      if (providerStatus === 'FAILED' || providerStatus === 'PENDING') {
        // DENY/NO-OP -> Anomaly
        await this.logAuditWithoutTransaction({
          caseId: payment.recoveryCase?.id,
          eventType: 'AUTHORITATIVE_DOWNGRADE_ATTEMPT',
          actor: 'SYSTEM',
          details: JSON.stringify({ current: 'SUCCESS', attempted: providerStatus, paymentId: payment.id }),
        });
      }
      // NO-OP
    }

    // 6. Evaluate Financial Amount Constraints (Only if upgrading to SUCCESS)
    if (newStatus === 'SUCCESS' && localStatus !== 'SUCCESS') {
      if (authoritativeState.status === 'SUCCESS' && payment.amount !== authoritativeState.amountPaise) {
        await this.recordAnomalyAndFail(
          requestId,
          workerLease,
          payment.recoveryCase?.id,
          'FINANCIAL_AMOUNT_MISMATCH',
          `Amount mismatch. Expected ${payment.amount}, got ${authoritativeState.amountPaise}`
        );
        return;
      }
    }

    // 7. Atomic Local Finalization Transaction
    try {
      await this.prisma.$transaction(async (tx) => {
        // A. Payment Reconciliation (Dedicated CAS avoiding latestObservationAt)
        let statusChanged = false;
        if (allowUpdate && newStatus !== localStatus) {
          const paymentCasConstraint = newStatus === 'SUCCESS' ? { not: 'SUCCESS' } : { equals: 'PENDING' };
          
          const updateCount = await tx.payment.updateMany({
            where: {
              id: payment.id,
              status: paymentCasConstraint,
            },
            data: {
              status: newStatus,
            },
          });

          if (updateCount.count > 0) {
            statusChanged = true;
            await tx.auditEvent.create({
              data: {
                caseId: payment.recoveryCase?.id,
                eventType: 'PAYMENT_STATUS_CHANGED',
                actor: 'SYSTEM',
                details: JSON.stringify({ oldStatus: localStatus, newStatus, source: 'AUTHORITATIVE_API' }),
              },
            });
          }
        }

        // B. Evidence Event
        if (payment.recoveryCase) {
          await tx.evidenceEvent.create({
            data: {
              caseId: payment.recoveryCase.id,
              sourceEventId: `reconciliation:${requestId}:${attemptNumber}`,
              source: 'AUTHORITATIVE_API',
              eventType: `payment.${providerStatus.toLowerCase()}`,
              payload: JSON.stringify({
                fetchTimestamp: authoritativeState.fetchTimestamp,
                status: authoritativeState.status,
              }),
              observedAt: authoritativeState.fetchTimestamp,
            },
          });
        }

        // C. Case Wake-Up
        if (statusChanged && payment.recoveryCase) {
          const currentCaseStatus = payment.recoveryCase.status as any;
          let nextCaseStatus: string | null = null;

          if (newStatus === 'SUCCESS') {
            if (canTransition(currentCaseStatus, 'RECOVERED')) {
              nextCaseStatus = 'RECOVERED';
            }
          } else if (newStatus === 'FAILED') {
            if (canTransition(currentCaseStatus, 'REASSESSMENT_PENDING')) {
              nextCaseStatus = 'REASSESSMENT_PENDING';
            }
          }

          if (nextCaseStatus) {
            const caseUpdate = await tx.recoveryCase.updateMany({
              where: { id: payment.recoveryCase.id, status: currentCaseStatus },
              data: { status: nextCaseStatus },
            });

            if (caseUpdate.count > 0) {
              await tx.auditEvent.create({
                data: {
                  caseId: payment.recoveryCase.id,
                  eventType: 'CASE_WOKEN_UP',
                  actor: 'SYSTEM',
                  details: JSON.stringify({ oldState: currentCaseStatus, newState: nextCaseStatus }),
                },
              });
            }
          }
        }

        // D. Audit RECONCILIATION_COMPLETED
        await tx.auditEvent.create({
          data: {
            caseId: payment.recoveryCase?.id,
            eventType: 'RECONCILIATION_COMPLETED',
            actor: 'SYSTEM',
            details: JSON.stringify({ requestId, newStatus, attemptNumber }),
          },
        });

        // E. Request Finalization Fence
        const finishResult = await tx.webhookReconciliationRequest.updateMany({
          where: { id: requestId, leaseVersion: workerLease },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
          },
        });

        if (finishResult.count === 0) {
          throw new Error('LEASE_LOST');
        }
      });
    } catch (error: any) {
      if (error.message === 'LEASE_LOST') {
        // Rollback occurred. Log it cleanly outside the failed transaction.
        await this.logAuditWithoutTransaction({
          caseId: payment.recoveryCase?.id,
          eventType: 'LEASE_LOST',
          actor: 'SYSTEM',
          details: JSON.stringify({ requestId }),
        });
      } else {
        throw error;
      }
    }
  }

  private async handleProviderFailure(requestId: string, leaseVersion: string, attemptCount: number, errorMsg: string) {
    if (attemptCount >= MAX_ATTEMPTS) {
      await this.terminalFailure(requestId, leaseVersion, `Max attempts reached. Last error: ${errorMsg}`);
    } else {
      // Exponential backoff (e.g., attempt^2 minutes)
      const nextAttempt = new Date(Date.now() + Math.pow(attemptCount, 2) * 60 * 1000);
      try {
        await this.prisma.webhookReconciliationRequest.updateMany({
          where: { id: requestId, leaseVersion },
          data: {
            status: 'PENDING',
            nextAttemptAt: nextAttempt,
            lastError: errorMsg,
          },
        });
        // If lease lost, it's fine, we just don't requeue it under this worker.
      } catch (e) {
        // Ignore DB errors on requeue (like busy), the lease will eventually expire
      }
    }
  }

  private async terminalFailure(requestId: string, leaseVersion: string, reason: string) {
    try {
      const res = await this.prisma.webhookReconciliationRequest.updateMany({
        where: { id: requestId, leaseVersion },
        data: {
          status: 'FAILED',
          lastError: reason,
          completedAt: new Date(),
        },
      });

      if (res.count > 0) {
        // Retrieve caseId if possible
        const req = await this.prisma.webhookReconciliationRequest.findUnique({ where: { id: requestId } });
        if (req) {
          const pay = await this.prisma.payment.findUnique({ where: { id: req.paymentId }, include: { recoveryCase: true } });
          await this.logAuditWithoutTransaction({
            caseId: pay?.recoveryCase?.id,
            eventType: 'RECONCILIATION_FAILED',
            actor: 'SYSTEM',
            details: JSON.stringify({ requestId, reason }),
          });
        }
      }
    } catch (e) {
      // Ignore
    }
  }

  private async recordAnomalyAndFail(requestId: string, leaseVersion: string, caseId: string | undefined, eventType: string, reason: string) {
    await this.logAuditWithoutTransaction({
      caseId,
      eventType,
      actor: 'SYSTEM',
      details: JSON.stringify({ requestId, reason }),
    });
    await this.terminalFailure(requestId, leaseVersion, reason);
  }

  private async logAuditWithoutTransaction(data: any) {
    try {
      await this.prisma.auditEvent.create({ data });
    } catch (e) {
      // Ignore
    }
  }
}
