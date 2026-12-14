'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  apiFetch,
  CaseDetail,
  CaseListItem,
  formatPaise,
  OperatorDTO,
  OverviewStats,
  PolicyDTO,
  ReconciliationItem,
} from '@/lib/api';

type TabKey = 'cases' | 'reconciliations' | 'policies' | 'operators';

function statusBadge(status: string): string {
  switch (status) {
    case 'RECOVERED':
    case 'COMPLETED':
    case 'SUCCESS':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    case 'ESCALATED':
    case 'FAILED':
    case 'POLICY_DENIED':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    case 'WAITING_FOR_CUSTOMER':
    case 'REASSESSMENT_PENDING':
    case 'PENDING':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    default:
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
}

export default function OpsDashboard() {
  const [operator, setOperator] = useState<OperatorDTO | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<TabKey>('cases');
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [cases, setCases] = useState<CaseListItem[]>([]);
  const [casesTotal, setCasesTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCase, setSelectedCase] = useState<CaseDetail | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  const [reconciliations, setReconciliations] = useState<ReconciliationItem[]>([]);
  const [policies, setPolicies] = useState<PolicyDTO[]>([]);
  const [operators, setOperators] = useState<OperatorDTO[]>([]);

  // New Policy form (ADMIN)
  const [newPolicyName, setNewPolicyName] = useState('');
  const [newPolicyDesc, setNewPolicyDesc] = useState('');
  const [newPolicyType, setNewPolicyType] = useState('AMOUNT_LIMIT');
  const [newPolicyCond, setNewPolicyCond] = useState('{"maxAmount": 250000}');
  const [newPolicyPriority, setNewPolicyPriority] = useState(60);

  // New Operator form (ADMIN)
  const [newOpEmail, setNewOpEmail] = useState('');
  const [newOpName, setNewOpName] = useState('');
  const [newOpPassword, setNewOpPassword] = useState('');
  const [newOpRole, setNewOpRole] = useState<'ADMIN' | 'REVIEWER'>('REVIEWER');

  const loadDashboardData = useCallback(
    async (op: OperatorDTO) => {
      try {
        const qs = new URLSearchParams();
        if (statusFilter) qs.set('status', statusFilter);
        if (searchQuery.trim()) qs.set('search', searchQuery.trim());

        const [ov, caseData, reconData, polData] = await Promise.all([
          apiFetch<OverviewStats>('/api/ops/overview'),
          apiFetch<{ items: CaseListItem[]; total: number }>(`/api/ops/cases?${qs.toString()}`),
          apiFetch<{ items: ReconciliationItem[] }>('/api/ops/reconciliations'),
          apiFetch<{ items: PolicyDTO[] }>('/api/ops/policies'),
        ]);

        setOverview(ov);
        setCases(caseData.items);
        setCasesTotal(caseData.total);
        setReconciliations(reconData.items);
        setPolicies(polData.items);

        if (op.role === 'ADMIN') {
          const opsData = await apiFetch<{ items: OperatorDTO[] }>('/api/ops/operators');
          setOperators(opsData.items);
        } else {
          setOperators([]);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setOperator(null);
        }
      }
    },
    [statusFilter, searchQuery]
  );

  useEffect(() => {
    apiFetch<{ operator: OperatorDTO }>('/api/auth/me')
      .then((res) => {
        setOperator(res.operator);
        return loadDashboardData(res.operator);
      })
      .catch(() => {
        setOperator(null);
      })
      .finally(() => setAuthChecked(true));
  }, [loadDashboardData]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setBusy(true);
    try {
      const res = await apiFetch<{ operator: OperatorDTO }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      setOperator(res.operator);
      setLoginPassword('');
      await loadDashboardData(res.operator);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setOperator(null);
    setSelectedCase(null);
  }

  async function openCase(caseId: string) {
    setActionFeedback(null);
    const detail = await apiFetch<CaseDetail>(`/api/ops/cases/${caseId}`);
    setSelectedCase(detail);
  }

  async function submitHumanAction(action: 'ESCALATE' | 'CLOSE' | 'TRIGGER_REASSESSMENT') {
    if (!selectedCase || !actionReason.trim()) {
      setActionFeedback('Please provide a clear reason (min 3 characters).');
      return;
    }
    setActionFeedback(null);
    try {
      await apiFetch(`/api/ops/cases/${selectedCase.id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action, reason: actionReason.trim() }),
      });
      setActionReason('');
      setActionFeedback(`Action ${action} applied via StateMachine.`);
      await openCase(selectedCase.id);
      if (operator) await loadDashboardData(operator);
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Action rejected');
    }
  }

  async function togglePolicy(policy: PolicyDTO) {
    await apiFetch(`/api/ops/policies/${policy.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: !policy.isActive }),
    });
    if (operator) await loadDashboardData(operator);
  }

  async function handleCreatePolicy(e: React.FormEvent) {
    e.preventDefault();
    setActionFeedback(null);
    try {
      await apiFetch('/api/ops/policies', {
        method: 'POST',
        body: JSON.stringify({
          name: newPolicyName,
          description: newPolicyDesc,
          ruleType: newPolicyType,
          conditions: newPolicyCond,
          priority: Number(newPolicyPriority),
        }),
      });
      setNewPolicyName('');
      setNewPolicyDesc('');
      if (operator) await loadDashboardData(operator);
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Failed to create policy');
    }
  }

  async function handleCreateOperator(e: React.FormEvent) {
    e.preventDefault();
    setActionFeedback(null);
    try {
      await apiFetch('/api/ops/operators', {
        method: 'POST',
        body: JSON.stringify({
          email: newOpEmail,
          name: newOpName,
          password: newOpPassword,
          role: newOpRole,
        }),
      });
      setNewOpEmail('');
      setNewOpName('');
      setNewOpPassword('');
      if (operator) await loadDashboardData(operator);
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Failed to create operator');
    }
  }

  async function toggleOperatorStatus(opItem: OperatorDTO) {
    setActionFeedback(null);
    try {
      await apiFetch(`/api/ops/operators/${opItem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !opItem.isActive }),
      });
      if (operator) await loadDashboardData(operator);
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Failed to update operator');
    }
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center">
        <p className="text-sm text-slate-400">Verifying session...</p>
      </div>
    );
  }

  if (!operator) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl">
          <div className="mb-6">
            <span className="inline-block rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              AI Revenue Recovery Agent
            </span>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight">Operator Console Sign In</h1>
            <p className="mt-1 text-sm text-slate-400">
              Role-protected access for payment recovery reviewers and policy admins.
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-400">Email</label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="admin@recovery.local"
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-slate-400">Password</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="••••••••••••"
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {authError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              {busy ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-slate-900/70 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white">AI Revenue Recovery Console</h1>
            <p className="text-xs text-slate-400">
              Deterministic Policy Enforcement · Razorpay &amp; Reconciliation Ops
            </p>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-sm font-medium text-slate-200">{operator.name}</div>
              <div className="text-xs text-slate-400">
                {operator.email} ·{' '}
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300">
                  {operator.role}
                </span>
              </div>
            </div>
            <button
              onClick={handleLogout}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-6 space-y-6">
        {/* KPI Grid */}
        {overview && (
          <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs uppercase tracking-wider text-slate-400">Revenue At Risk</p>
              <p className="mt-1 text-2xl font-semibold text-white">{formatPaise(overview.totalAmountAtRiskPaise)}</p>
              <p className="mt-1 text-xs text-slate-400">{overview.totalCases} total cases</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs uppercase tracking-wider text-slate-400">Revenue Recovered</p>
              <p className="mt-1 text-2xl font-semibold text-emerald-400">
                {formatPaise(overview.totalAmountRecoveredPaise)}
              </p>
              <p className="mt-1 text-xs text-slate-400">{overview.recoveredCases} recovered</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs uppercase tracking-wider text-slate-400">Escalated / Waiting</p>
              <p className="mt-1 text-2xl font-semibold text-amber-300">
                {overview.escalatedCases} / {overview.waitingCases}
              </p>
              <p className="mt-1 text-xs text-slate-400">{overview.activeCases} active pipeline</p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <p className="text-xs uppercase tracking-wider text-slate-400">Reconciliation Queue</p>
              <p className="mt-1 text-2xl font-semibold text-sky-300">{overview.pendingReconciliations}</p>
              <p className="mt-1 text-xs text-rose-400">{overview.failedReconciliations} failed</p>
            </div>
          </section>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex gap-2">
            {(
              [
                ['cases', `Recovery Cases (${casesTotal})`],
                ['reconciliations', `Reconciliations (${reconciliations.length})`],
                ['policies', `Policies (${policies.length})`],
                ...(operator.role === 'ADMIN' ? [['operators', `Operators (${operators.length})`]] : []),
              ] as Array<[TabKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => {
                  setActiveTab(key);
                  setActionFeedback(null);
                }}
                className={`rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                  activeTab === key
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            onClick={() => operator && loadDashboardData(operator)}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Refresh
          </button>
        </div>

        {actionFeedback && (
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200">
            {actionFeedback}
          </div>
        )}

        {/* TAB 1: CASES */}
        {activeTab === 'cases' && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className={selectedCase ? 'lg:col-span-7 space-y-4' : 'lg:col-span-12 space-y-4'}>
              <div className="flex flex-wrap gap-3">
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search case ID, payment externalId, diagnosis..."
                  className="flex-1 min-w-[220px] rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-white"
                >
                  <option value="">All Statuses</option>
                  <option value="DETECTED">DETECTED</option>
                  <option value="WAITING_FOR_CUSTOMER">WAITING_FOR_CUSTOMER</option>
                  <option value="REASSESSMENT_PENDING">REASSESSMENT_PENDING</option>
                  <option value="RECOVERED">RECOVERED</option>
                  <option value="ESCALATED">ESCALATED</option>
                  <option value="CLOSED">CLOSED</option>
                </select>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-slate-900 text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Case / Payment</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Amount</th>
                      <th className="px-4 py-3">Diagnosis / Action</th>
                      <th className="px-4 py-3">Customer</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {cases.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => openCase(c.id)}
                        className={`cursor-pointer transition hover:bg-slate-800/50 ${
                          selectedCase?.id === c.id ? 'bg-slate-800/70' : ''
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="font-mono text-[11px] text-white">{c.id.slice(0, 12)}...</div>
                          <div className="text-[11px] text-slate-400">{c.payment?.externalId ?? '—'}</div>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`rounded border px-2 py-0.5 text-[10px] font-medium ${statusBadge(c.status)}`}>
                            {c.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-200">{formatPaise(c.amountAtRisk)}</td>
                        <td className="px-4 py-3">
                          <div className="text-slate-200">{c.diagnosisCode ?? 'Pending'}</div>
                          <div className="text-[11px] text-slate-400">{c.recommendedAction ?? '—'}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-200">{c.customer?.name ?? '—'}</div>
                          <div className="text-[11px] text-slate-400">{c.customer?.email ?? '—'}</div>
                        </td>
                      </tr>
                    ))}
                    {cases.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                          No recovery cases match the current filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedCase && (
              <aside className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-900/80 p-5 space-y-5">
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Case Inspector</h2>
                    <p className="font-mono text-[11px] text-slate-400">{selectedCase.id}</p>
                  </div>
                  <button
                    onClick={() => setSelectedCase(null)}
                    className="text-xs text-slate-400 hover:text-white"
                  >
                    Close
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs">
                  <div>
                    <span className="text-slate-400">Status:</span>{' '}
                    <span className="font-medium text-white">{selectedCase.status}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Payment:</span>{' '}
                    <span className="font-medium text-white">{selectedCase.payment?.status}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">At Risk:</span>{' '}
                    <span className="font-medium text-white">{formatPaise(selectedCase.amountAtRisk)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Recovered:</span>{' '}
                    <span className="font-medium text-emerald-400">{formatPaise(selectedCase.amountRecovered)}</span>
                  </div>
                </div>

                {/* Human Action Panel */}
                <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <p className="text-xs font-medium text-slate-300">Operator Review Actions (StateMachine Guarded)</p>
                  <input
                    value={actionReason}
                    onChange={(e) => setActionReason(e.target.value)}
                    placeholder="Audit reason (required)..."
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => submitHumanAction('ESCALATE')}
                      className="rounded bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/30"
                    >
                      Escalate
                    </button>
                    <button
                      onClick={() => submitHumanAction('CLOSE')}
                      className="rounded bg-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-600"
                    >
                      Close Case
                    </button>
                    {operator.role === 'ADMIN' && (
                      <button
                        onClick={() => submitHumanAction('TRIGGER_REASSESSMENT')}
                        className="rounded bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/30"
                      >
                        Trigger Reassessment (Admin)
                      </button>
                    )}
                  </div>
                </div>

                {/* Evidence Timeline */}
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Evidence Events ({selectedCase.evidenceEvents.length})
                  </h3>
                  <div className="max-h-40 space-y-2 overflow-y-auto pr-1">
                    {selectedCase.evidenceEvents.map((ev) => (
                      <div key={ev.id} className="rounded border border-slate-800 bg-slate-950/60 p-2 text-[11px]">
                        <div className="flex justify-between text-slate-300">
                          <span className="font-medium">{ev.eventType}</span>
                          <span className="text-slate-500">{ev.source}</span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[10px] text-slate-400">{ev.payload}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Audit Trail */}
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Audit Trail ({selectedCase.auditEvents.length})
                  </h3>
                  <div className="max-h-40 space-y-2 overflow-y-auto pr-1">
                    {selectedCase.auditEvents.map((au) => (
                      <div key={au.id} className="rounded border border-slate-800 bg-slate-950/60 p-2 text-[11px]">
                        <div className="flex justify-between text-slate-300">
                          <span className="font-medium">{au.eventType}</span>
                          <span className="text-slate-500">{au.actor}</span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[10px] text-slate-400">{au.details}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </aside>
            )}
          </div>
        )}

        {/* TAB 2: RECONCILIATIONS */}
        {activeTab === 'reconciliations' && (
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-900 text-slate-400">
                <tr>
                  <th className="px-4 py-3">Provider / Event</th>
                  <th className="px-4 py-3">Payment ID</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Attempts</th>
                  <th className="px-4 py-3">Last Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {reconciliations.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-white">{r.provider}</div>
                      <div className="font-mono text-[11px] text-slate-400">{r.providerEventId}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-300">{r.paymentId}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded border px-2 py-0.5 text-[10px] ${statusBadge(r.status)}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-300">{r.attemptCount}</td>
                    <td className="px-4 py-3 text-rose-300">{r.lastError ?? '—'}</td>
                  </tr>
                ))}
                {reconciliations.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No webhook reconciliation requests recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 3: POLICIES */}
        {activeTab === 'policies' && (
          <div className="space-y-6">
            {operator.role === 'ADMIN' && (
              <form
                onSubmit={handleCreatePolicy}
                className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 md:grid-cols-6"
              >
                <input
                  required
                  value={newPolicyName}
                  onChange={(e) => setNewPolicyName(e.target.value)}
                  placeholder="Policy Name"
                  className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white md:col-span-1"
                />
                <input
                  required
                  value={newPolicyDesc}
                  onChange={(e) => setNewPolicyDesc(e.target.value)}
                  placeholder="Description"
                  className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white md:col-span-2"
                />
                <select
                  value={newPolicyType}
                  onChange={(e) => setNewPolicyType(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="AMOUNT_LIMIT">AMOUNT_LIMIT</option>
                  <option value="MAX_RETRIES">MAX_RETRIES</option>
                  <option value="COOLDOWN">COOLDOWN</option>
                  <option value="ALLOWED_ACTIONS">ALLOWED_ACTIONS</option>
                  <option value="DYNAMIC_BUSINESS_RULE">DYNAMIC_BUSINESS_RULE</option>
                </select>
                <input
                  required
                  value={newPolicyCond}
                  onChange={(e) => setNewPolicyCond(e.target.value)}
                  placeholder='{"maxAmount": 250000}'
                  className="rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                />
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={newPolicyPriority}
                    onChange={(e) => setNewPolicyPriority(Number(e.target.value))}
                    className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    className="flex-1 rounded bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                  >
                    Add Policy
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2">
              {policies.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white">{p.name}</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                        {p.ruleType}
                      </span>
                      <span className="text-slate-500">priority {p.priority}</span>
                    </div>
                    <p className="text-slate-400">{p.description}</p>
                    <p className="font-mono text-[11px] text-slate-500">{p.conditions}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span
                      className={`rounded border px-2 py-0.5 text-[10px] ${
                        p.isActive
                          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-700 bg-slate-800 text-slate-400'
                      }`}
                    >
                      {p.isActive ? 'ACTIVE' : 'DISABLED'}
                    </span>
                    {operator.role === 'ADMIN' && (
                      <button
                        onClick={() => togglePolicy(p)}
                        className="rounded border border-slate-700 px-3 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                      >
                        {p.isActive ? 'Disable' : 'Enable'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: OPERATORS (ADMIN ONLY) */}
        {activeTab === 'operators' && operator.role === 'ADMIN' && (
          <div className="space-y-6">
            <form
              onSubmit={handleCreateOperator}
              className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 md:grid-cols-5"
            >
              <input
                type="email"
                required
                value={newOpEmail}
                onChange={(e) => setNewOpEmail(e.target.value)}
                placeholder="operator@company.com"
                className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                required
                value={newOpName}
                onChange={(e) => setNewOpName(e.target.value)}
                placeholder="Full Name"
                className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <input
                type="password"
                required
                minLength={8}
                value={newOpPassword}
                onChange={(e) => setNewOpPassword(e.target.value)}
                placeholder="Password (min 8 chars)"
                className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
              <select
                value={newOpRole}
                onChange={(e) => setNewOpRole(e.target.value as 'ADMIN' | 'REVIEWER')}
                className="rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                <option value="REVIEWER">REVIEWER</option>
                <option value="ADMIN">ADMIN</option>
              </select>
              <button
                type="submit"
                className="rounded bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Create Operator
              </button>
            </form>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-900 text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Operator</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Last Login</th>
                    <th className="px-4 py-3 text-right">Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {operators.map((opItem) => (
                    <tr key={opItem.id}>
                      <td className="px-4 py-3">
                        <div className="font-medium text-white">{opItem.name}</div>
                        <div className="text-slate-400">{opItem.email}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-emerald-300">{opItem.role}</td>
                      <td className="px-4 py-3">{opItem.isActive ? 'Active' : 'Disabled'}</td>
                      <td className="px-4 py-3 text-slate-400">
                        {opItem.lastLoginAt ? new Date(opItem.lastLoginAt).toLocaleString() : 'Never'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => toggleOperatorStatus(opItem)}
                          disabled={opItem.id === operator.id}
                          className="rounded border border-slate-700 px-3 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                        >
                          {opItem.isActive ? 'Disable' : 'Enable'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
