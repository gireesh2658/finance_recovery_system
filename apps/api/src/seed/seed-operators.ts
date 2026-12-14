import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { AuthService } from '../services/AuthService';

/**
 * Idempotent bootstrap script to seed initial Ops Console operators.
 * Reads SEED_ADMIN_PASSWORD / SEED_REVIEWER_PASSWORD from environment,
 * or generates strong one-time passwords for initial local setup.
 */
async function seedOperators() {
  const prisma = new PrismaClient();
  try {
    const defaults = [
      {
        email: process.env.SEED_ADMIN_EMAIL || 'admin@recovery.local',
        name: 'Primary Ops Admin',
        password: process.env.SEED_ADMIN_PASSWORD,
        role: 'ADMIN',
      },
      {
        email: process.env.SEED_REVIEWER_EMAIL || 'reviewer@recovery.local',
        name: 'Case Reviewer',
        password: process.env.SEED_REVIEWER_PASSWORD,
        role: 'REVIEWER',
      },
    ];

    for (const op of defaults) {
      const existing = await prisma.operator.findUnique({ where: { email: op.email } });
      if (!existing) {
        const generated = !op.password;
        const passwordToUse = op.password || crypto.randomBytes(12).toString('base64url');
        await prisma.operator.create({
          data: {
            email: op.email,
            name: op.name,
            passwordHash: AuthService.hashPassword(passwordToUse),
            role: op.role,
          },
        });
        if (generated) {
          console.log(`Seeded ${op.role}: ${op.email} (generated password: ${passwordToUse})`);
        } else {
          console.log(`Seeded ${op.role}: ${op.email} (using password from environment)`);
        }
      } else {
        console.log(`Already exists (${op.role}): ${op.email}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

void seedOperators();
