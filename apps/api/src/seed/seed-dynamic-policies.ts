import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function seed() {
  // 1. AMOUNT_LIMIT compatibility policy
  // Legacy: if amountPaise > maxAmountPaise, deny.
  // Dynamic: if payment.amountPaise > 10000 -> DENY
  await prisma.policy.upsert({
    where: { name: 'DYN_COMPAT_AMOUNT_LIMIT' },
    update: {},
    create: {
      name: 'DYN_COMPAT_AMOUNT_LIMIT',
      description: 'LEGACY_COMPATIBILITY_DYNAMIC_POLICIES: Replicates AMOUNT_LIMIT rule.',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      isActive: true,
      priority: 100,
      version: '1.0.0',
      effectiveFrom: new Date(),
      appliesToAction: 'ALL_ACTIONS',
      effect: 'DENY',
      conditions: JSON.stringify({
        field: 'payment.amountPaise',
        operator: 'greaterThan',
        value: 1000000 // 10k INR
      })
    }
  });

  // 2. MAX_RETRIES compatibility policy
  // Legacy: if attemptCount >= maxRetries, deny.
  // Dynamic: if case.attemptCount >= 3 -> DENY
  await prisma.policy.upsert({
    where: { name: 'DYN_COMPAT_MAX_RETRIES' },
    update: {},
    create: {
      name: 'DYN_COMPAT_MAX_RETRIES',
      description: 'LEGACY_COMPATIBILITY_DYNAMIC_POLICIES: Replicates MAX_RETRIES rule. Exact semantics.',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      isActive: true,
      priority: 100,
      version: '1.0.0',
      effectiveFrom: new Date(),
      appliesToAction: 'RETRY_PAYMENT',
      effect: 'DENY',
      conditions: JSON.stringify({
        field: 'case.attemptCount',
        operator: 'greaterThanOrEqual',
        value: 3
      })
    }
  });

  // 3. INSUFFICIENT_FUNDS context policy
  // Legacy SOP allowed NOTIFY_CUSTOMER for INSUFFICIENT_FUNDS.
  // Dynamic uses AI Diagnosis instead of raw failureCode.
  await prisma.policy.upsert({
    where: { name: 'DYN_COMPAT_INSUFFICIENT_FUNDS' },
    update: {},
    create: {
      name: 'DYN_COMPAT_INSUFFICIENT_FUNDS',
      description: 'LEGACY_COMPATIBILITY_DYNAMIC_POLICIES: Allows NOTIFY_CUSTOMER when diagnosis is INSUFFICIENT_FUNDS. Corrected to match legacy SOP.',
      ruleType: 'DYNAMIC_BUSINESS_RULE',
      isActive: true,
      priority: 50,
      version: '1.0.0',
      effectiveFrom: new Date(),
      appliesToAction: 'NOTIFY_CUSTOMER',
      effect: 'ALLOW',
      conditions: JSON.stringify({
        field: 'diagnosis.category',
        operator: 'equals',
        value: 'INSUFFICIENT_FUNDS'
      })
    }
  });

  console.log('Dynamic policies seeded successfully.');
}

seed()
  .catch(e => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
