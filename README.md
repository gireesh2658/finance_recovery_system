# AI Revenue Recovery Agent

An AI-assisted, policy-controlled failed payment recovery and reconciliation platform. An untrusted LLM diagnoses payment failures and recommends strategies, while deterministic authorization policies, safety guardrails, a finite state machine, and a lease-fenced reconciliation worker control every state transition and financial side effect.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| Backend API & Worker | Node.js (>=20), Express 5, TypeScript, `tsx` |
| Database & ORM | Prisma (`sqlite` dev default + `postgresql` production schema) |
| AI Integration | OpenAI SDK (OpenRouter / Ollama-compatible) + `BASELINE` fallback |
| Validation | Zod |
| Gateway Integration | `RazorpayProviderAdapter`, `RazorpayExecutionGateway`, `TestProviderAdapter` |
| Frontend (`apps/web`) | Next.js 16, React 19, Tailwind CSS v4 |
| Testing | Vitest, Supertest |

---

## Architecture Highlights

1. **AI Reasoning Without Financial Authority:** `AgentOrchestrator` strips PII, builds an `EvidenceTimeline`, and sends context + application SOP to `OpenRouterReasonerProvider` (or `BASELINE`). LLM JSON outputs are Zod-validated and never mutate payments directly.
2. **Fail-Closed Policy & Safety Guard:** `AuthorizationService` independently evaluates AST-based dynamic business policies (`PolicyEvaluator`) and hard safety constraints (`SafetyGuard`), with safety always taking precedence.
3. **Finite State Machine + CAS Transitions:** `StateMachineService` enforces valid transitions via conditional `updateMany` compare-and-swap queries and logs `AuditEvent` / `EvidenceEvent` records.
4. **Webhook Ingestion & Lease-Fenced Reconciliation:** `POST /api/webhooks/:provider` verifies raw-body HMAC signatures (`RazorpayProviderAdapter` / `TestProviderAdapter`), deduplicates via `ExternalEvent`, and queues `WebhookReconciliationRequest`. `ReconciliationWorker` uses `leaseVersion` fencing, queries authoritative provider state outside DB transactions, validates external payment ID and integer paise amount, and commits updates atomically.
5. **Background Runtime & RBAC Ops Console:** `RecoveryRuntime` continuously drains reconciliations and wakes eligible cases, while `apps/web` provides a role-protected (`ADMIN` / `REVIEWER`) Ops Console backed by `scrypt` passwords and revocable `HttpOnly` DB sessions.

---

## Local Setup

```bash
npm install
npx prisma migrate dev --schema=apps/api/prisma/schema.prisma
npm run db:seed --workspace=apps/api
npm run seed:operators --workspace=apps/api
```

Configure `apps/api/.env` from `apps/api/.env.example`, then start both apps:

```bash
npm run dev:api   # API + Worker Runtime on http://localhost:4000
npm run dev:web   # Next.js Ops Console on http://localhost:3001
```

---

## Verification

```bash
npm run typecheck
npm run build
cd apps/api && npx vitest run
```

---

## PostgreSQL Cutover

```bash
docker compose up -d postgres
# Update DATABASE_URL in apps/api/.env to postgresql://recovery:recovery_local_dev@localhost:5432/recovery_db?schema=public
npm run prisma:pg:push --workspace=apps/api
npm run prisma:pg:generate --workspace=apps/api
npm run seed:operators --workspace=apps/api
```
