import type { PrismaClient } from '@prisma/client';

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!user || !domain) return '***';
  const visible = user.slice(0, 2);
  return `${visible}***@${domain}`;
}

function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  if (phone.length <= 4) return '****';
  return `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}`;
}

export class RecoveryCaseRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getOverviewStats() {
    const [
      totalCases,
      recoveredCases,
      escalatedCases,
      waitingCases,
      activeCases,
      pendingReconciliations,
      failedReconciliations,
      aggregates,
    ] = await Promise.all([
      this.prisma.recoveryCase.count(),
      this.prisma.recoveryCase.count({ where: { status: 'RECOVERED' } }),
      this.prisma.recoveryCase.count({ where: { status: 'ESCALATED' } }),
      this.prisma.recoveryCase.count({ where: { status: 'WAITING_FOR_CUSTOMER' } }),
      this.prisma.recoveryCase.count({
        where: { status: { notIn: ['RECOVERED', 'ESCALATED', 'CLOSED'] } },
      }),
      this.prisma.webhookReconciliationRequest.count({ where: { status: { in: ['PENDING', 'IN_PROGRESS'] } } }),
      this.prisma.webhookReconciliationRequest.count({ where: { status: 'FAILED' } }),
      this.prisma.recoveryCase.aggregate({
        _sum: { amountAtRisk: true, amountRecovered: true },
      }),
    ]);

    return {
      totalCases,
      recoveredCases,
      escalatedCases,
      waitingCases,
      activeCases,
      pendingReconciliations,
      failedReconciliations,
      totalAmountAtRiskPaise: aggregates._sum.amountAtRisk ?? 0,
      totalAmountRecoveredPaise: aggregates._sum.amountRecovered ?? 0,
    };
  }

  async listCases(params: {
    status?: string;
    priority?: string;
    search?: string;
    page: number;
    limit: number;
  }) {
    const where: Record<string, unknown> = {};
    if (params.status) where.status = params.status;
    if (params.priority) where.priority = params.priority;
    if (params.search) {
      const q = params.search.trim();
      where.OR = [
        { id: { contains: q } },
        { diagnosisCode: { contains: q } },
        { payment: { externalId: { contains: q } } },
        { customer: { externalId: { contains: q } } },
      ];
    }

    const [total, items] = await Promise.all([
      this.prisma.recoveryCase.count({ where }),
      this.prisma.recoveryCase.findMany({
        where,
        include: {
          payment: {
            select: {
              id: true,
              externalId: true,
              amount: true,
              currency: true,
              status: true,
              method: true,
              failureCode: true,
              attemptedAt: true,
            },
          },
          customer: {
            select: {
              id: true,
              externalId: true,
              name: true,
              email: true,
              riskTier: true,
            },
          },
        },
        orderBy: [{ updatedAt: 'desc' }],
        skip: (params.page - 1) * params.limit,
        take: params.limit,
      }),
    ]);

    return {
      total,
      page: params.page,
      limit: params.limit,
      items: items.map((c) => ({
        ...c,
        customer: c.customer
          ? {
              ...c.customer,
              email: maskEmail(c.customer.email),
            }
          : null,
      })),
    };
  }

  async getCaseDetail(caseId: string) {
    const c = await this.prisma.recoveryCase.findUnique({
      where: { id: caseId },
      include: {
        payment: true,
        customer: true,
        attempts: { orderBy: { attemptNumber: 'asc' } },
        agentDecisions: { orderBy: { createdAt: 'asc' } },
        evidenceEvents: { orderBy: [{ observedAt: 'asc' }, { createdAt: 'asc' }] },
        auditEvents: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!c) return null;

    return {
      ...c,
      customer: c.customer
        ? {
            id: c.customer.id,
            externalId: c.customer.externalId,
            name: c.customer.name,
            email: maskEmail(c.customer.email),
            phone: maskPhone(c.customer.phone),
            riskTier: c.customer.riskTier,
            totalPayments: c.customer.totalPayments,
            failedPayments: c.customer.failedPayments,
          }
        : null,
    };
  }

  async listReconciliations(limit = 50) {
    return this.prisma.webhookReconciliationRequest.findMany({
      orderBy: [{ createdAt: 'desc' }],
      take: limit,
    });
  }
}
