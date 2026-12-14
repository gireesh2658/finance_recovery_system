export type OperatorRole = 'ADMIN' | 'REVIEWER';

export interface OperatorDTO {
  id: string;
  email: string;
  name: string;
  role: OperatorRole;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface OverviewStats {
  totalCases: number;
  recoveredCases: number;
  escalatedCases: number;
  waitingCases: number;
  activeCases: number;
  pendingReconciliations: number;
  failedReconciliations: number;
  totalAmountAtRiskPaise: number;
  totalAmountRecoveredPaise: number;
}

export interface CaseListItem {
  id: string;
  status: string;
  priority: string;
  amountAtRisk: number;
  amountRecovered: number;
  diagnosisCode: string | null;
  recommendedAction: string | null;
  attemptCount: number;
  reassessmentCount: number;
  updatedAt: string;
  payment: {
    id: string;
    externalId: string;
    amount: number;
    currency: string;
    status: string;
    method: string;
    failureCode: string | null;
    attemptedAt: string;
  } | null;
  customer: {
    id: string;
    externalId: string;
    name: string;
    email: string;
    riskTier: string;
  } | null;
}

export interface CaseDetail extends CaseListItem {
  diagnosisSummary: string | null;
  diagnosisConfidence: number | null;
  finalOutcome: string;
  createdAt: string;
  customer: {
    id: string;
    externalId: string;
    name: string;
    email: string;
    phone: string | null;
    riskTier: string;
    totalPayments: number;
    failedPayments: number;
  } | null;
  attempts: Array<{
    id: string;
    attemptNumber: number;
    actionType: string;
    status: string;
    policyCheckPassed: boolean;
    executionDurationMs: number | null;
    createdAt: string;
  }>;
  agentDecisions: Array<{
    id: string;
    step: string;
    rationale: string;
    confidence: number | null;
    modelUsed: string | null;
    durationMs: number;
    createdAt: string;
  }>;
  evidenceEvents: Array<{
    id: string;
    sourceEventId: string;
    source: string;
    eventType: string;
    payload: string;
    observedAt: string | null;
    createdAt: string;
  }>;
  auditEvents: Array<{
    id: string;
    eventType: string;
    actor: string;
    details: string;
    createdAt: string;
  }>;
}

export interface PolicyDTO {
  id: string;
  name: string;
  description: string;
  ruleType: string;
  conditions: string;
  isActive: boolean;
  priority: number;
  version: string | null;
  appliesToAction: string | null;
  effect: string | null;
}

export interface ReconciliationItem {
  id: string;
  provider: string;
  providerEventId: string;
  paymentId: string;
  status: string;
  attemptCount: number;
  lastError: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: { message?: string };
  };

  if (!res.ok || !json.success) {
    throw new ApiError(json.error?.message || `Request failed (${res.status})`, res.status);
  }

  return json.data as T;
}

export function formatPaise(paise: number): string {
  const rupees = paise / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(rupees);
}
