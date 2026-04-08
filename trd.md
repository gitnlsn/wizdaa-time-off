# Technical Requirement Document: Time-Off Microservice

## 1. Problem Statement

ExampleHR serves as the employee-facing interface for time-off requests, but the Human Capital Management (HCM) system (e.g., Workday, SAP) remains the source of truth for employment data including leave balances. We need a microservice that manages the full lifecycle of time-off requests while keeping balances in sync between both systems.

## 2. Actors & System Components

### 2.1 User Personas

| Persona | Role | Interacts With | Primary Needs |
|---------|------|----------------|---------------|
| **Employee** | Requests time off, views their balance | ExampleHR | Accurate balance display, instant feedback on request status |
| **Manager** | Approves or rejects direct reports' requests | ExampleHR | Confidence that balances are valid at approval time |

### 2.2 External Systems (not in our scope — mocked for testing)

**ExampleHR** — The employee-facing application. Employees use it to submit time-off requests and view their balances; managers use it to approve or reject requests. ExampleHR forwards time-off deductions to the HCM. It has its own database and services. We do not build or modify ExampleHR — it is a consumer of our microservice's API.

**HCM (Human Capital Management)** — An external enterprise system (e.g., Workday, SAP) that is the source of truth for time-off balances. The HCM has its own internal events that modify balances independently of ExampleHR — such as work anniversary accruals, year-end resets, and HR admin corrections. It exposes two integration points:
- **Realtime API** — per-employee balance lookup and time-off write (e.g., deduct 1 day for employeeId Y at locationId X)
- **Batch endpoint** — sends the full corpus of time-off balances (with all dimensions) to ExampleHR

HCM validation of requests is best-effort and **not guaranteed**.

### 2.3 System Diagram

```
┌───────────────────────────────────────────────────────────┐
│                    Direct Users                           │
│              Employee       Manager                       │
└──────────────┬────────────────┬────────────────────────────┘
               │                │
               ▼                ▼
┌───────────────────────────────────────────────────────────┐
│                  ExampleHR (external)                     │
│   - Employee: submit requests, view balances              │
│   - Manager: approve/reject requests                      │
│   - Forwards time-off deductions to HCM                   │
└──────────────────────────┬────────────────────────────────┘
                           │
                           ▼
┌───────────────────────────────────────────────────────────┐
│       Time-Off Microservice  ◄── our scope                │
│                                                           │
│  ┌──────────────┐ ┌──────────────┐ ┌───────────────────┐ │
│  │  Request      │ │  Balance     │ │  Sync             │ │
│  │  Lifecycle    │ │  Management  │ │  Engine           │ │
│  └──────────────┘ └──────────────┘ └─────────┬─────────┘ │
│                                               │           │
│  ┌────────────────────────────────────────────┘         │ │
│  │           SQLite (local state)                       │ │
│  └──────────────────────────────────────────────────────┘ │
└──────────────────────────┬────────────────────────────────┘
                           │
              ┌────────────┴────────────┐
              │ Realtime API            │ Batch Endpoint
              ▼                         ▼
┌───────────────────────────────────────────────────────────┐
│                 HCM System (external)                     │
│   - Source of truth for balances                          │
│   - Has internal events that update balances:             │
│       • HR admin corrections                              │
│       • Work anniversary accruals                         │
│       • Year-end resets                                   │
│   - Realtime API (per-employee lookup/write)              │
│   - Batch endpoint (full corpus sync)                     │
│   - Validation is best-effort, not guaranteed             │
└───────────────────────────────────────────────────────────┘
```

### 2.3 Interaction Flows

**Employee submits a request:**
Employee → ExampleHR Frontend → response back up the chain

**Manager approves a request:**
Manager → ExampleHR Frontend → HCM (confirm deduction)

**External balance change (indirect — not through our system):**
HCM (anniversary/reset/HR correction) → Batch sync or next realtime lookup

## 3. Key Challenges

### 3.1 Why Not Always Query the HCM Realtime API?

A naive approach would be to skip local state entirely and always fetch balances directly from the HCM. This doesn't work in practice for several reasons:

- **Latency** — Every balance check (page load, request submission, approval) would require a synchronous call to an external system. Enterprise HCMs like Workday are not optimized for low-latency, high-frequency reads — this degrades the user experience.
- **Rate limits / cost** — HCM APIs typically enforce rate limits or per-call pricing. Thousands of employees checking balances throughout the day would quickly exhaust quotas.
- **Availability coupling** — If the HCM goes down, ExampleHR goes down with it. Local state allows graceful degradation — show the last known balance with a "last synced at" timestamp instead of a blank screen.
- **Request lifecycle requires local state anyway** — The HCM has no concept of a "pending" request awaiting manager approval. ExampleHR must track in-flight requests and their reserved balances locally regardless.

This means we need a local cache with a sync strategy, which leads to the challenges below.

### 3.2 Stale Local Cache

ExampleHR must display balances to employees in real time, but can only know the HCM's state through periodic sync or on-demand lookups. Between syncs, the local balance can be **stale** — an employee may see 10 days available when the HCM has already adjusted it to 12 (anniversary bonus) or 8 (correction). Any UI decision based on local data risks being wrong.

### 3.3 Dual-Write / Split-Brain

Both ExampleHR (via time-off requests) and external processes (HR adjustments, anniversary grants, year-end resets) can modify balances in the HCM independently. This creates a split-brain scenario: ExampleHR's local ledger and the HCM can diverge at any moment. We need a conflict resolution strategy that always defers to the HCM as the authoritative source.

### 3.4 Unreliable HCM Validation

The HCM exposes an API that *should* reject invalid requests (insufficient balance, invalid dimension combinations), but this validation is **not guaranteed**. We cannot treat the HCM as a reliable gatekeeper. The microservice must maintain its own defensive validation layer — which in turn means maintaining local state that itself can drift.

### 3.5 Sync Mechanism Mismatch

The HCM provides two sync paths:

- **Realtime API** — single-record lookups/writes, low latency, but only gives a point-in-time snapshot for one employee.
- **Batch endpoint** — full corpus dump of all balances, eventually consistent, but introduces a window where realtime and batch data can contradict each other.

Reconciling these two data flows without losing writes or confusing users is a core design problem.

### 3.6 Balance Integrity During Request Lifecycle

A time-off request goes through multiple states (submitted, approved, rejected, cancelled). Between submission and approval, the underlying balance can change via HCM sync. We need to decide: do we re-validate at approval time? What happens if a previously valid request becomes invalid due to an external balance change?

### 3.7 Concurrency

Multiple requests from the same employee (or batch operations) can race against each other. Two 3-day requests submitted simultaneously against a 5-day balance should not both succeed. We need transactional guarantees at the local level even though the distributed system as a whole is eventually consistent.
