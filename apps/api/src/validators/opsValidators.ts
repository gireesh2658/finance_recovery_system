import { z } from 'zod';

export const OperatorRoleEnum = z.enum(['ADMIN', 'REVIEWER']);
export type OperatorRole = z.infer<typeof OperatorRoleEnum>;

export const LoginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
});

export const CreateOperatorSchema = z.object({
  email: z.string().email().max(255),
  name: z.string().min(2).max(120),
  password: z.string().min(8).max(128),
  role: OperatorRoleEnum.default('REVIEWER'),
});

export const UpdateOperatorSchema = z.object({
  role: OperatorRoleEnum.optional(),
  isActive: z.boolean().optional(),
  name: z.string().min(2).max(120).optional(),
  password: z.string().min(8).max(128).optional(),
});

export const ListCasesQuerySchema = z.object({
  status: z.string().max(64).optional(),
  priority: z.string().max(32).optional(),
  search: z.string().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const HumanCaseActionSchema = z.object({
  action: z.enum(['ESCALATE', 'CLOSE', 'TRIGGER_REASSESSMENT']),
  reason: z.string().min(3).max(500),
});

export const CreatePolicySchema = z.object({
  name: z.string().min(3).max(120),
  description: z.string().min(3).max(500),
  ruleType: z.enum([
    'MAX_RETRIES',
    'COOLDOWN',
    'AMOUNT_LIMIT',
    'ALLOWED_ACTIONS',
    'TIME_WINDOW',
    'DYNAMIC_BUSINESS_RULE',
  ]),
  conditions: z.string().min(2),
  priority: z.number().int().min(0).max(1000).default(50),
  isActive: z.boolean().default(true),
  version: z.string().max(32).optional(),
  appliesToAction: z.string().max(64).optional(),
  effect: z.enum(['ALLOW', 'DENY', 'REQUIRE_ESCALATION']).optional(),
});

export const UpdatePolicySchema = z.object({
  isActive: z.boolean().optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  description: z.string().min(3).max(500).optional(),
});
