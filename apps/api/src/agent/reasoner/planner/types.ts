import { z } from 'zod';
import { SupportedActionsEnum } from '../../policy/types';

export const PlanStepSchema = z.object({
  stepNumber: z.number().int().positive(),
  action: SupportedActionsEnum,
  rationale: z.string().min(1),
  supportingEvidence: z.array(z.string()).describe("Array of observation IDs supporting this step"),
  prerequisites: z.array(z.string()).optional(),
  expectedOutcome: z.string().min(1),
  riskConsiderations: z.string().optional()
});

export const FallbackStrategySchema = z.object({
  condition: z.string(),
  action: SupportedActionsEnum,
  rationale: z.string()
});

export const PlanOutcomeSchema = z.object({
  outcome: z.literal('PLAN'),
  steps: z.array(PlanStepSchema).min(1),
  fallbackStrategies: z.array(FallbackStrategySchema).default([]),
  stopConditions: z.array(z.string()).default([]),
  uncertainty: z.string().optional()
});

export const NoSafePlanOutcomeSchema = z.object({
  outcome: z.literal('NO_SAFE_PLAN'),
  reason: z.string().min(1),
  missingEvidence: z.array(z.string()).default([]),
  stopConditions: z.array(z.string()).default([])
});

export const RecoveryPlanSchema = z.discriminatedUnion('outcome', [
  PlanOutcomeSchema,
  NoSafePlanOutcomeSchema
]);

export type RecoveryPlan = z.infer<typeof RecoveryPlanSchema>;

export interface IPlannerProvider {
  plan(prompt: string): Promise<{ rawJson: unknown, model: string, latencyMs: number }>;
}

export interface RecoveryPlanResultWrapper {
  success: boolean;
  data?: RecoveryPlan;
  error?: string;
  model: string;
  promptVersion: string;
  latencyMs: number;
}
