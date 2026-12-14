<div align="center">

# AI Revenue Recovery Agent

**Autonomous, policy-governed failed payment recovery, webhook reconciliation, and operations console.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?style=for-the-badge&logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=for-the-badge&logo=next.js&logoColor=white)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)

</div>

---

## 💡 Overview

Payment failures happen for distinct reasons—transient gateway errors, network timeouts, insufficient balances, expired cards, or bank declines. Treating every decline with an identical retry loop wastes gateway attempts and degrades customer experience.

**AI Revenue Recovery Agent** solves this by pairing semantic AI reasoning with deterministic financial governance:

- **AI Advises, Deterministic Code Decides:** An LLM reasoner analyzes sanitized payment timelines and Standard Operating Procedures (SOPs) to diagnose failures and propose strategies (`RETRY_PAYMENT`, `SEND_PAYMENT_LINK`, `NOTIFY_CUSTOMER`, or `ESCALATE_TO_HUMAN`).
- **Strict Execution Boundaries:** Every recommendation passes through Zod schema validation, an AST-based dynamic policy evaluator, a deterministic safety guard, and a finite state machine before any recovery tool executes.
- **Authoritative Reconciliation & Ops Control:** Incoming Razorpay and test-provider webhooks enqueue durable reconciliation jobs processed by a lease-fenced background worker, backed by an authenticated Next.js Ops Console for human review and policy management.

---

## ✨ Key Capabilities

- **🧠 Structured AI Diagnosis & Planning:** Dedicated diagnosis and strategy reasoners powered by OpenRouter / OpenAI-compatible models (or the deterministic `BASELINE` provider) turn raw gateway history into Zod-validated JSON recommendations.
- **⚖️ Dual-Layer Policy & Safety Engine:** `AuthorizationService` evaluates dynamic AST business rules alongside hard `SafetyGuard` constraints (amount thresholds, retry caps, cooldown windows, and terminal-state protection), with support for `LEGACY`, `SHADOW`, and `NEW` authorization modes.
- **🔄 Finite State Machine with CAS Concurrency:** `StateMachineService` governs all 15 `RecoveryCase` states using atomic `updateMany` compare-and-swap transitions and persists full `AuditEvent` and `AgentDecision` traces.
- **🛡️ Idempotent Tool Execution:** `RecoveryToolExecutor` separates attempt reservation (`RecoveryAttempt`), gateway execution (`RazorpayExecutionGateway` or `SimulatedGatewayAdapter`), and outcome verification (`OutcomeVerifier`) against persisted payment records.
- **🪝 Raw-Body Webhook Ingestion & Lease-Fenced Worker:** `IngestionService` verifies raw-body HMAC signatures (`RazorpayProviderAdapter` and `TestProviderAdapter`), deduplicates via SHA-256 payload fingerprints, and queues `WebhookReconciliationRequest` jobs consumed by `ReconciliationWorker` using `leaseVersion` fencing and exponential backoff.
- **⏱️ Continuous Background Runtime:** `RecoveryRuntime` drains pending reconciliations and wakes eligible `DETECTED`, `REASSESSMENT_PENDING`, `RETRY_PENDING`, and ready `WAITING_FOR_CUSTOMER` cases with overlap protection and graceful shutdown.
- **🖥️ Role-Based Ops Console:** A Next.js App Router dashboard (`apps/web`) backed by `scrypt` password hashing, revocable `HttpOnly` database sessions, and `ADMIN` / `REVIEWER` permissions for inspecting case timelines, triggering human actions, monitoring reconciliations, and managing policies and operators.
- **🗄️ Dual Database Workflow:** Runs out of the box on SQLite for fast local development and includes a parity-matched PostgreSQL schema and Docker Compose configuration for production deployment.

---

## 🛠️ Tech Stack

| Layer | Technologies |
|---|---|
| **Monorepo & Runtime** | npm workspaces, Node.js (`>=20`), TypeScript `5`, `tsx` |
| **Backend API & Worker** | Express `5`, `cors`, `dotenv`, Node `crypto` (`scrypt`, HMAC-SHA256, `timingSafeEqual`) |
| **Database & ORM** | Prisma `6` (`@prisma/client`), SQLite (local), PostgreSQL `16` (Docker Compose) |
| **AI & Schema Validation** | OpenAI SDK `7` (OpenRouter-compatible), Zod `3` |
| **Gateway Integration** | Razorpay REST API (`payments`, `payments/:id/capture`, `payment_links`) & Webhooks |
| **Frontend Ops Console** | Next.js `16` (App Router + API rewrites), React `19`, Tailwind CSS `4` |
| **Verification & Tooling** | Vitest `4`, Supertest `7`, ESLint `9` |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    WH["Provider Webhook<br/>(Razorpay / Test Provider)"] -->|Raw Body + HMAC| ING["IngestionService<br/>(ExternalEvent + Queue)"]
    ING -->|WebhookReconciliationRequest| RW["ReconciliationWorker<br/>(Lease-Fenced CAS)"]
    RW -->|GET /payments/:id| GW["Authoritative Provider API"]
    RW -->|Wake Case| DB[("Prisma Database<br/>Payment · Case · Audit · Evidence")]

    RT["RecoveryRuntime<br/>(Scheduler Loop)"] -->|Dispatch Eligible Cases| ORC["AgentOrchestrator"]
    ORC -->|Sanitized Timeline| LLM["Diagnosis & Planning<br/>Reasoner (Zod Validated)"]
    LLM -->|Proposed Action| AUTH["AuthorizationService<br/>(PolicyAST + SafetyGuard)"]
    AUTH -->|Approved| TOOLS["RecoveryToolExecutor<br/>(GatewayExecutionAdapter)"]
    TOOLS --> VER["OutcomeVerifier"]
    VER --> DB

    UI["Next.js Ops Console<br/>(ADMIN / REVIEWER)"] -->|/api/* Rewrite| API["Express Auth & Ops API"]
    API --> DB
```

### Recovery Case Lifecycle

Cases progress deterministically through the state machine in [`apps/api/src/agent/state/machine.ts`](apps/api/src/agent/state/machine.ts):

`DETECTED` → `DIAGNOSING` → `DIAGNOSED` → `STRATEGY_PENDING` → `POLICY_CHECK` → `ACTION_APPROVED` → `EXECUTING` → `VERIFYING`

Outcomes resolve to `RECOVERED`, `ESCALATED`, `CLOSED`, `WAITING_FOR_CUSTOMER`, `RETRY_PENDING`, `REASSESSMENT_PENDING`, or `POLICY_DENIED`.

---

## 📁 Project Structure

```text
.
├── docker-compose.yml              # PostgreSQL 16 service definition
├── package.json                    # Monorepo workspace scripts (apps/api, apps/web)
└── apps/
    ├── api/
    │   ├── .env.example            # API, database, worker, Razorpay, and AI env template
    │   ├── package.json
    │   ├── prisma/
    │   │   ├── schema.prisma               # SQLite Prisma schema
    │   │   ├── schema.postgres.prisma      # PostgreSQL Prisma schema
    │   │   └── migrations/                 # Versioned SQL migrations
    │   └── src/
    │       ├── app.ts                      # Express app wiring (raw webhooks, CORS, routes, error boundary)
    │       ├── server.ts                   # HTTP server, RecoveryRuntime loop, graceful shutdown
    │       ├── config/                     # Unified config, orchestration & authorization mode settings
    │       ├── controllers/                # BaseController, HealthController, AuthController, OpsController
    │       ├── middleware/                 # Auth/RBAC middleware & global error boundary
    │       ├── repositories/               # Operator, Policy, and RecoveryCase Prisma repositories
    │       ├── routes/                     # Health, Auth, Ops, and Webhook routers
    │       ├── services/                   # AuthService, OpsService, RecoveryRuntime
    │       ├── validators/                 # Zod request validators
    │       ├── seed/                       # Deterministic case, dynamic policy, and operator seeders
    │       ├── evaluation/                 # Offline evaluation engine, budget tracker & simulator
    │       └── agent/
    │           ├── authorization/          # Unified AuthorizationService (Business Policy + SafetyGuard)
    │           ├── evidence/               # Collector, sanitizer, timeline, IngestionService, adapters & worker
    │           ├── orchestrator/           # Main RecoveryCase state-loop orchestrator & resume logic
    │           ├── policy/                 # SOP rules, AST parser/evaluator, field registry & SafetyGuard
    │           ├── reasoner/               # Diagnosis & planning prompts, Zod schemas & OpenRouter provider
    │           ├── state/                  # Finite state machine & CAS StateMachineService
    │           ├── tools/                  # Idempotent tool executor & Razorpay/Simulated gateways
    │           └── verifier/               # Authoritative database OutcomeVerifier
    └── web/
        ├── next.config.ts                  # Same-origin /api/* rewrite proxy to API server
        ├── package.json
        └── src/
            ├── app/                        # Next.js App Router layout, styles & root entry
            ├── components/
            │   └── OpsDashboard.tsx        # Authenticated Ops Console (Cases, Reconciliations, Policies, Operators)
            └── lib/
                └── api.ts                  # Typed fetch client & INR paise formatting utilities
```

---

## 🚀 Getting Started

### Prerequisites

- **Node.js** `>=20.0.0` and **npm**
- **Docker** (optional, for running PostgreSQL locally via `docker-compose.yml`)

### 1. Clone & Install

```bash
git clone https://github.com/gireesh2658/finance_recovery_system.git
cd finance_recovery_system
npm install
```

### 2. Configure Environment

Create `apps/api/.env` from `apps/api/.env.example`:

```bash
cp apps/api/.env.example apps/api/.env
```

<details>
<summary><strong>Environment Variables Reference</strong></summary>

| Variable | Description | Default / Example |
|---|---|---|
| `PORT` | API HTTP port | `4000` |
| `NODE_ENV` | Runtime mode (`development`, `production`) | `development` |
| `API_PREFIX` | Base prefix for API routes | `/api` |
| `CORS_ORIGIN` | Allowed frontend origin(s), comma-separated | `http://localhost:3001` |
| `DATABASE_URL` | Prisma connection string | `"file:./dev.db"` |
| `WORKER_ENABLED` | Enable background `RecoveryRuntime` polling | `true` |
| `WORKER_POLL_INTERVAL_MS` | Poll interval in milliseconds | `5000` |
| `WORKER_MAX_RECONCILIATIONS_PER_TICK` | Max webhook jobs processed per tick | `10` |
| `WORKER_MAX_CASES_PER_TICK` | Max recovery cases dispatched per tick | `5` |
| `SESSION_COOKIE_NAME` | `HttpOnly` cookie name for operator sessions | `recovery_session` |
| `SESSION_TTL_HOURS` | Operator session lifetime in hours | `24` |
| `RAZORPAY_MODE` | Gateway mode (`SIMULATED` or `LIVE`) | `SIMULATED` |
| `RAZORPAY_KEY_ID` | Razorpay API Key ID (required for `LIVE`) | — |
| `RAZORPAY_KEY_SECRET` | Razorpay API Key Secret (required for `LIVE`) | — |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook HMAC secret | — |
| `RAZORPAY_API_BASE_URL` | Razorpay API base URL | `https://api.razorpay.com/v1` |
| `RAZORPAY_TIMEOUT_MS` | HTTP request timeout for Razorpay calls | `10000` |
| `AI_PROVIDER` | Reasoner implementation (`OPENROUTER` or `BASELINE`) | `BASELINE` |
| `OPENROUTER_API_KEY` | API key for OpenRouter / compatible endpoint | — |
| `OPENROUTER_MODEL` | Model identifier for reasoning requests | `google/gemma-4-31b-it:free` |
| `OPENROUTER_BASE_URL` | OpenAI-compatible chat completions base URL | `https://openrouter.ai/api/v1` |
| `AI_TIMEOUT_MS` | LLM call timeout in milliseconds | `30000` |
| `AUTHORIZATION_MODE` | Policy engine mode (`LEGACY`, `SHADOW`, `NEW`) | `SHADOW` |
| `API_INTERNAL_ORIGIN` | Upstream API URL used by Next.js rewrites (`apps/web`) | `http://127.0.0.1:4000` |
| `SEED_ADMIN_EMAIL` | Optional email for initial `ADMIN` operator seed | `admin@recovery.local` |
| `SEED_ADMIN_PASSWORD` | Optional password for initial `ADMIN` operator seed | Generated if omitted |
| `SEED_REVIEWER_EMAIL` | Optional email for initial `REVIEWER` operator seed | `reviewer@recovery.local` |
| `SEED_REVIEWER_PASSWORD` | Optional password for initial `REVIEWER` operator seed | Generated if omitted |
| `POSTGRES_USER` | PostgreSQL user for `docker-compose.yml` | `recovery` |
| `POSTGRES_PASSWORD` | PostgreSQL password for `docker-compose.yml` | `recovery_local_dev` |
| `POSTGRES_DB` | PostgreSQL database name for `docker-compose.yml` | `recovery_db` |

</details>

### 3. Initialize Database & Seed Data

For local SQLite development:

```bash
npx prisma migrate dev --schema=apps/api/prisma/schema.prisma
npm run db:seed --workspace=apps/api
npm run seed:operators --workspace=apps/api
```

For PostgreSQL with Docker Compose:

```bash
docker compose up -d postgres
# Set DATABASE_URL="postgresql://recovery:recovery_local_dev@localhost:5432/recovery_db?schema=public" in apps/api/.env
npm run prisma:pg:push --workspace=apps/api
npm run prisma:pg:generate --workspace=apps/api
npm run seed:operators --workspace=apps/api
```

### 4. Run the Application

Start the API + background worker (`http://localhost:4000`) and the Next.js Ops Console (`http://localhost:3001`):

```bash
npm run dev:api
```

In a second terminal:

```bash
npm run dev:web
```

Build both workspaces for production:

```bash
npm run typecheck
npm run build
```

---

## 💻 Usage

### Ops Console Walkthrough (`http://localhost:3001`)

1. Sign in with the `ADMIN` (`admin@recovery.local`) or `REVIEWER` (`reviewer@recovery.local`) account created by `seed:operators`.
2. **Recovery Cases Tab:** Filter cases by status (`DETECTED`, `WAITING_FOR_CUSTOMER`, `REASSESSMENT_PENDING`, `RECOVERED`, `ESCALATED`, `CLOSED`) or search by case ID, payment external ID, or diagnosis code. Click any case to inspect its payment summary, evidence timeline, audit log, and perform state-machine-guarded actions (`Escalate`, `Close Case`, or Admin-only `Trigger Reassessment`).
3. **Reconciliations Tab:** Monitor incoming webhook reconciliation jobs, attempt counts, claim timestamps, and completion states.
4. **Policies Tab:** View active SOP and AST-based dynamic rules; `ADMIN` operators can enable/disable rules or create new validated policies.
5. **Operators Tab (`ADMIN` only):** Provision new `ADMIN` or `REVIEWER` accounts and activate or deactivate operator access.

### Webhook Ingestion Example

Send a raw JSON webhook payload to `POST /api/webhooks/test-provider` targeting an existing payment's `externalId`:

```bash
curl -X POST http://localhost:4000/api/webhooks/test-provider \
  -H "Content-Type: application/json" \
  -d '{
    "id": "evt_demo_001",
    "paymentId": "pay_demo_001",
    "type": "charge.succeeded",
    "status": "captured",
    "amount": 50000,
    "currency": "INR",
    "created": 1734160000,
    "sequence": 1
  }'
```

For live Razorpay webhooks, configure `RAZORPAY_MODE=LIVE`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in `apps/api/.env` and route signed `payment.captured` / `payment.failed` events to `POST /api/webhooks/razorpay`.

<details>
<summary><strong>REST API Endpoints Reference</strong></summary>

| Method & Path | Access | Description |
|---|---|---|
| `GET /api/health` | Public | API service health check |
| `POST /api/webhooks/:provider` | Signature-verified | Raw-body webhook ingestion (`razorpay`, `test-provider`) |
| `POST /api/auth/login` | Public | Authenticate operator and issue `HttpOnly` session cookie |
| `POST /api/auth/logout` | Authenticated | Revoke active operator session |
| `GET /api/auth/me` | Authenticated | Return current authenticated operator profile |
| `GET /api/ops/overview` | `ADMIN`, `REVIEWER` | Aggregate recovery metrics and queue counts |
| `GET /api/ops/cases` | `ADMIN`, `REVIEWER` | Paginated, filterable list of recovery cases |
| `GET /api/ops/cases/:id` | `ADMIN`, `REVIEWER` | Full case detail with attempts, decisions, evidence & audit events |
| `POST /api/ops/cases/:id/action` | `ADMIN`, `REVIEWER` | Execute `ESCALATE`, `CLOSE`, or `TRIGGER_REASSESSMENT` (`ADMIN` only) |
| `GET /api/ops/reconciliations` | `ADMIN`, `REVIEWER` | Recent `WebhookReconciliationRequest` records |
| `GET /api/ops/policies` | `ADMIN`, `REVIEWER` | List recovery and dynamic authorization policies |
| `POST /api/ops/policies` | `ADMIN` | Create and AST-validate a new policy rule |
| `PATCH /api/ops/policies/:id` | `ADMIN` | Update policy active state, priority, or description |
| `GET /api/ops/operators` | `ADMIN` | List console operators |
| `POST /api/ops/operators` | `ADMIN` | Create a new `ADMIN` or `REVIEWER` operator |
| `PATCH /api/ops/operators/:id` | `ADMIN` | Update operator role, name, password, or active status |

</details>
