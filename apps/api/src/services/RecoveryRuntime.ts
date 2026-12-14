import type { PrismaClient } from '@prisma/client';
import type { ReconciliationWorker } from '../agent/evidence/reconciliation.worker';
import type { AgentOrchestrator } from '../agent/orchestrator';

export interface RecoveryRuntimeOptions {
  prisma: PrismaClient;
  worker: ReconciliationWorker;
  orchestrator: AgentOrchestrator;
  pollIntervalMs?: number;
  maxReconciliationsPerTick?: number;
  maxCasesPerTick?: number;
}

export interface RuntimeTickSummary {
  reconciliationsProcessed: number;
  casesProcessed: number;
  errors: string[];
}

/**
 * Deterministic background runtime scheduler.
 * Drains durable WebhookReconciliationRequests and dispatches eligible RecoveryCases
 * with single-process overlap protection and graceful shutdown support.
 */
export class RecoveryRuntime {
  private readonly prisma: PrismaClient;
  private readonly worker: ReconciliationWorker;
  private readonly orchestrator: AgentOrchestrator;
  private readonly pollIntervalMs: number;
  private readonly maxReconciliationsPerTick: number;
  private readonly maxCasesPerTick: number;

  private running = false;
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private activeTick: Promise<RuntimeTickSummary> | null = null;

  constructor(options: RecoveryRuntimeOptions) {
    this.prisma = options.prisma;
    this.worker = options.worker;
    this.orchestrator = options.orchestrator;
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.maxReconciliationsPerTick = options.maxReconciliationsPerTick ?? 10;
    this.maxCasesPerTick = options.maxCasesPerTick ?? 5;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.scheduleNext(0);
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.activeTick) {
      await this.activeTick;
    }
  }

  /**
   * Executes one full runtime tick:
   * 1) Drain WebhookReconciliationRequest queue up to maxReconciliationsPerTick
   * 2) Dispatch eligible RecoveryCases up to maxCasesPerTick
   */
  public async runTick(): Promise<RuntimeTickSummary> {
    if (this.activeTick) {
      return this.activeTick;
    }

    this.activeTick = this.executeTickInternal();
    try {
      return await this.activeTick;
    } finally {
      this.activeTick = null;
    }
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running || this.stopping) return;
    this.timer = setTimeout(async () => {
      try {
        await this.runTick();
      } catch (err) {
        console.error('[RecoveryRuntime] Unhandled tick error:', err);
      } finally {
        if (this.running && !this.stopping) {
          this.scheduleNext(this.pollIntervalMs);
        }
      }
    }, delayMs);
  }

  private async executeTickInternal(): Promise<RuntimeTickSummary> {
    const summary: RuntimeTickSummary = {
      reconciliationsProcessed: 0,
      casesProcessed: 0,
      errors: [],
    };

    // 1. Drain pending/stale WebhookReconciliationRequest items
    for (let i = 0; i < this.maxReconciliationsPerTick; i++) {
      if (this.stopping) break;
      try {
        const processed = await this.worker.processNext();
        if (!processed) break;
        summary.reconciliationsProcessed++;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        summary.errors.push(`reconciliation: ${msg}`);
        break;
      }
    }

    if (this.stopping) {
      return summary;
    }

    // 2. Fetch eligible RecoveryCases to advance/reassess
    const now = new Date();
    const eligibleCases = await this.prisma.recoveryCase.findMany({
      where: {
        OR: [
          {
            status: { in: ['DETECTED', 'REASSESSMENT_PENDING', 'RETRY_PENDING'] },
            OR: [{ nextRetryAfter: null }, { nextRetryAfter: { lte: now } }],
          },
          {
            status: 'WAITING_FOR_CUSTOMER',
            payment: { status: 'SUCCESS' },
          },
        ],
      },
      orderBy: [{ updatedAt: 'asc' }],
      take: this.maxCasesPerTick,
      select: { id: true },
    });

    for (const c of eligibleCases) {
      if (this.stopping) break;
      try {
        await this.orchestrator.processCase(c.id);
        summary.casesProcessed++;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        summary.errors.push(`case:${c.id}: ${msg}`);
      }
    }

    return summary;
  }
}
