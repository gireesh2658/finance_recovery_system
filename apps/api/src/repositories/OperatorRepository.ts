import type { PrismaClient, Operator, OperatorSession } from '@prisma/client';

export interface SafeOperatorDTO {
  id: string;
  email: string;
  name: string;
  role: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export function toSafeOperator(op: Operator): SafeOperatorDTO {
  return {
    id: op.id,
    email: op.email,
    name: op.name,
    role: op.role,
    isActive: op.isActive,
    lastLoginAt: op.lastLoginAt,
    createdAt: op.createdAt,
  };
}

export class OperatorRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByEmail(email: string): Promise<Operator | null> {
    return this.prisma.operator.findUnique({ where: { email: email.toLowerCase().trim() } });
  }

  async findById(id: string): Promise<Operator | null> {
    return this.prisma.operator.findUnique({ where: { id } });
  }

  async countActiveAdmins(): Promise<number> {
    return this.prisma.operator.count({
      where: { role: 'ADMIN', isActive: true },
    });
  }

  async listAll(): Promise<SafeOperatorDTO[]> {
    const ops = await this.prisma.operator.findMany({
      orderBy: [{ createdAt: 'asc' }],
    });
    return ops.map(toSafeOperator);
  }

  async createOperator(data: {
    email: string;
    name: string;
    passwordHash: string;
    role: string;
  }): Promise<SafeOperatorDTO> {
    const op = await this.prisma.operator.create({
      data: {
        email: data.email.toLowerCase().trim(),
        name: data.name.trim(),
        passwordHash: data.passwordHash,
        role: data.role,
      },
    });
    return toSafeOperator(op);
  }

  async updateOperator(
    id: string,
    data: { role?: string; isActive?: boolean; name?: string; passwordHash?: string }
  ): Promise<SafeOperatorDTO> {
    const op = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.operator.update({
        where: { id },
        data,
      });
      // Immediately revoke all sessions if deactivated, role changed, or password reset
      if (data.isActive === false || data.role !== undefined || data.passwordHash !== undefined) {
        await tx.operatorSession.updateMany({
          where: { operatorId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return updated;
    });
    return toSafeOperator(op);
  }

  async createSession(operatorId: string, tokenHash: string, expiresAt: Date): Promise<OperatorSession> {
    return this.prisma.$transaction(async (tx) => {
      await tx.operator.update({
        where: { id: operatorId },
        data: { lastLoginAt: new Date() },
      });
      return tx.operatorSession.create({
        data: { operatorId, tokenHash, expiresAt },
      });
    });
  }

  async findActiveSession(tokenHash: string) {
    const now = new Date();
    return this.prisma.operatorSession.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: now },
        operator: { isActive: true },
      },
      include: { operator: true },
    });
  }

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    await this.prisma.operatorSession.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
