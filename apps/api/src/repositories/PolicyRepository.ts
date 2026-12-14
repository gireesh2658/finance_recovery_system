import type { PrismaClient } from '@prisma/client';

export class PolicyRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listAll() {
    return this.prisma.policy.findMany({
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async findById(id: string) {
    return this.prisma.policy.findUnique({ where: { id } });
  }

  async createPolicy(data: {
    name: string;
    description: string;
    ruleType: string;
    conditions: string;
    priority: number;
    isActive: boolean;
    version?: string;
    appliesToAction?: string;
    effect?: string;
  }) {
    return this.prisma.policy.create({ data });
  }

  async updatePolicy(
    id: string,
    data: { isActive?: boolean; priority?: number; description?: string }
  ) {
    return this.prisma.policy.update({
      where: { id },
      data,
    });
  }
}
