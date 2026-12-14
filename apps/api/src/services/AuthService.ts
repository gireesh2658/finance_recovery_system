import crypto from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { OperatorRepository, SafeOperatorDTO, toSafeOperator } from '../repositories/OperatorRepository';
import { config } from '../config';

export class AuthError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
  }
}

export class AuthService {
  private readonly repo: OperatorRepository;

  constructor(private readonly prisma: PrismaClient) {
    this.repo = new OperatorRepository(prisma);
  }

  public static hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
    return `scrypt$${salt}$${derived}`;
  }

  public static verifyPassword(password: string, storedHash: string): boolean {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, hashHex] = parts;
    if (!salt || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }

  public static hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  public async login(email: string, password: string): Promise<{
    rawToken: string;
    expiresAt: Date;
    operator: SafeOperatorDTO;
  }> {
    const operator = await this.repo.findByEmail(email);
    if (!operator || !operator.isActive || !AuthService.verifyPassword(password, operator.passwordHash)) {
      throw new AuthError('Invalid email or password', 401);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = AuthService.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + config.auth.sessionTtlHours * 60 * 60 * 1000);

    await this.repo.createSession(operator.id, tokenHash, expiresAt);
    await this.prisma.auditEvent.create({
      data: {
        eventType: 'OPERATOR_LOGIN',
        actor: 'HUMAN',
        details: JSON.stringify({ operatorId: operator.id, email: operator.email, role: operator.role }),
      },
    });

    return {
      rawToken,
      expiresAt,
      operator: toSafeOperator(operator),
    };
  }

  public async authenticate(rawToken: string): Promise<SafeOperatorDTO | null> {
    if (!rawToken) return null;
    const tokenHash = AuthService.hashToken(rawToken);
    const session = await this.repo.findActiveSession(tokenHash);
    if (!session) return null;
    return toSafeOperator(session.operator);
  }

  public async logout(rawToken: string): Promise<void> {
    if (!rawToken) return;
    await this.repo.revokeSessionByTokenHash(AuthService.hashToken(rawToken));
  }

  public async listOperators(): Promise<SafeOperatorDTO[]> {
    return this.repo.listAll();
  }

  public async createOperator(
    actor: SafeOperatorDTO,
    input: { email: string; name: string; password: string; role: 'ADMIN' | 'REVIEWER' }
  ): Promise<SafeOperatorDTO> {
    const existing = await this.repo.findByEmail(input.email);
    if (existing) {
      throw new AuthError('An operator with that email already exists', 409);
    }

    const created = await this.repo.createOperator({
      email: input.email,
      name: input.name,
      passwordHash: AuthService.hashPassword(input.password),
      role: input.role,
    });

    await this.prisma.auditEvent.create({
      data: {
        eventType: 'OPERATOR_CREATED',
        actor: 'HUMAN',
        details: JSON.stringify({
          createdBy: actor.id,
          targetId: created.id,
          role: created.role,
        }),
      },
    });

    return created;
  }

  public async updateOperator(
    actor: SafeOperatorDTO,
    targetId: string,
    input: { role?: 'ADMIN' | 'REVIEWER'; isActive?: boolean; name?: string; password?: string }
  ): Promise<SafeOperatorDTO> {
    const target = await this.repo.findById(targetId);
    if (!target) {
      throw new AuthError('Operator not found', 404);
    }

    if (actor.id === targetId && input.isActive === false) {
      throw new AuthError('Cannot deactivate your own active account', 400);
    }

    const demotingAdmin =
      target.role === 'ADMIN' &&
      target.isActive &&
      (input.isActive === false || input.role === 'REVIEWER');

    if (demotingAdmin) {
      const adminCount = await this.repo.countActiveAdmins();
      if (adminCount <= 1) {
        throw new AuthError('Cannot deactivate or demote the last active ADMIN operator', 409);
      }
    }

    const updatePayload: { role?: string; isActive?: boolean; name?: string; passwordHash?: string } = {};
    if (input.role !== undefined) updatePayload.role = input.role;
    if (input.isActive !== undefined) updatePayload.isActive = input.isActive;
    if (input.name !== undefined) updatePayload.name = input.name.trim();
    if (input.password !== undefined) updatePayload.passwordHash = AuthService.hashPassword(input.password);

    const updated = await this.repo.updateOperator(targetId, updatePayload);

    await this.prisma.auditEvent.create({
      data: {
        eventType: 'OPERATOR_UPDATED',
        actor: 'HUMAN',
        details: JSON.stringify({
          updatedBy: actor.id,
          targetId: updated.id,
          role: updated.role,
          isActive: updated.isActive,
        }),
      },
    });

    return updated;
  }
}
