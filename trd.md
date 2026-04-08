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

## 4. Proposed Solution

### 4.1 Architecture Overview

The microservice is organized into three internal modules — Request Lifecycle, Balance Management, and Sync Engine — backed by a local SQLite database. It communicates with the HCM via its Realtime API (single-record lookups/writes) and Batch Endpoint (full corpus sync).

```mermaid
graph TB
    subgraph Actors
        EMP[Employee]
        MGR[Manager]
    end

    subgraph ExampleHR["ExampleHR (External)"]
        EHRUI[ExampleHR UI / API Gateway]
    end

    subgraph TimeOff["Time-Off Microservice (Our Scope)"]
        RL[Request Lifecycle]
        BM[Balance Management]
        SE[Sync Engine]
        DB[(SQLite)]
    end

    subgraph HCM["HCM System (External)"]
        RT[Realtime API]
        BA[Batch Endpoint]
        INT[Internal Events<br/>accrual / reset / correction]
    end

    EMP -- "submit / cancel request<br/>view balance" --> EHRUI
    MGR -- "approve / reject request" --> EHRUI

    EHRUI -- "POST /requests<br/>PATCH /requests/:id" --> RL
    EHRUI -- "GET /balances/:empId" --> BM

    RL -- "validate & reserve" --> BM
    BM -- "read/write" --> DB
    RL -- "read/write" --> DB
    SE -- "reconcile" --> DB

    BM -- "deduct / reverse / lookup" --> RT
    SE -- "pull full corpus" --> BA

    INT -- "modifies balances<br/>independently" --> BA
    INT -- "reflected in" --> RT
```

### 4.2 Request State Machine

A time-off request transitions through the following states. Each transition corresponds to a user action, an HCM response, or a sync-driven revalidation.

```
PENDING --> APPROVED (manager approves + HCM confirms deduction)
PENDING --> REJECTED (manager rejects)
PENDING --> CANCELLED (employee cancels before approval)
PENDING --> INVALID (balance changed, no longer sufficient)
PENDING --> NEEDS_REVALIDATION (drift detected during sync)
PENDING --> FAILED (HCM rejects deduction at approval time)
APPROVED --> CANCELLED (employee cancels + HCM reversal succeeds)
APPROVED --> CANCEL_FAILED (HCM reversal fails)
```

### 4.3 Request Submission (Addresses §3.4 Defensive Validation)

When an employee submits a request, the microservice validates the balance locally and reserves it — without calling the HCM. This gives instant feedback while guarding against insufficient balance, even when HCM validation is unreliable.

```mermaid
sequenceDiagram
    actor Employee
    participant EHR as ExampleHR
    participant RL as Request Lifecycle
    participant BM as Balance Management
    participant DB as SQLite

    Employee->>EHR: Submit time-off request<br/>(empId, locationId, dates, type)
    EHR->>RL: POST /requests

    RL->>BM: Validate balance locally
    BM->>DB: SELECT balance WHERE empId, locationId
    DB-->>BM: Current balance (e.g., 10 days)

    alt Sufficient balance
        BM-->>RL: Validation passed
        RL->>DB: BEGIN TRANSACTION
        RL->>DB: INSERT request (status=PENDING)
        RL->>DB: UPDATE balance (reserve deduction)
        RL->>DB: COMMIT
        RL-->>EHR: 201 Created (request with PENDING status)
        EHR-->>Employee: Request submitted successfully
    else Insufficient balance
        BM-->>RL: Validation failed (insufficient balance)
        RL-->>EHR: 422 Unprocessable Entity
        EHR-->>Employee: Insufficient balance
    end
```

### 4.4 Request Approval (Addresses §3.6 Balance Integrity)

At approval time, the microservice re-validates the local balance (which may have changed via sync since submission), then calls the HCM Realtime API to confirm the deduction. This two-phase check addresses the gap between submission and approval.

```mermaid
sequenceDiagram
    actor Manager
    participant EHR as ExampleHR
    participant RL as Request Lifecycle
    participant BM as Balance Management
    participant DB as SQLite
    participant HCM as HCM Realtime API

    Manager->>EHR: Approve request (requestId)
    EHR->>RL: PATCH /requests/:id {status: APPROVED}

    RL->>DB: SELECT request WHERE id = :id
    DB-->>RL: Request details (empId, locationId, days)

    RL->>BM: Re-validate balance (may have changed via sync)
    BM->>DB: SELECT balance WHERE empId, locationId
    DB-->>BM: Current balance

    alt Balance still sufficient
        BM-->>RL: Re-validation passed

        RL->>HCM: POST /deductions (empId, locationId, days)

        alt HCM confirms deduction
            HCM-->>RL: 200 OK (deduction confirmed)
            RL->>DB: BEGIN TRANSACTION
            RL->>DB: UPDATE request (status=APPROVED)
            RL->>DB: UPDATE balance (confirm deduction, clear reservation)
            RL->>DB: COMMIT
            RL-->>EHR: 200 OK (APPROVED)
            EHR-->>Manager: Request approved
        else HCM rejects deduction
            HCM-->>RL: 409/422 (rejected)
            RL->>DB: UPDATE request (status=FAILED)
            RL->>DB: UPDATE balance (release reservation)
            RL-->>EHR: 409 Conflict (HCM rejected)
            EHR-->>Manager: Approval failed - balance conflict
        end
    else Balance no longer sufficient
        BM-->>RL: Re-validation failed
        RL->>DB: UPDATE request (status=INVALID)
        RL->>DB: UPDATE balance (release reservation)
        RL-->>EHR: 409 Conflict (balance changed)
        EHR-->>Manager: Cannot approve - balance insufficient
    end
```

### 4.5 Cancellation (Addresses §3.3 Dual-Write)

Cancelling a PENDING request only touches local state. Cancelling an APPROVED request requires reversing the HCM deduction — if the reversal fails, the request enters CANCEL_FAILED for manual resolution.

```mermaid
sequenceDiagram
    actor Employee
    participant EHR as ExampleHR
    participant RL as Request Lifecycle
    participant DB as SQLite
    participant HCM as HCM Realtime API

    Employee->>EHR: Cancel request (requestId)
    EHR->>RL: PATCH /requests/:id {status: CANCELLED}

    RL->>DB: SELECT request WHERE id = :id
    DB-->>RL: Request details (status, empId, locationId, days)

    alt Request was PENDING (not yet approved)
        RL->>DB: BEGIN TRANSACTION
        RL->>DB: UPDATE request (status=CANCELLED)
        RL->>DB: UPDATE balance (release reserved days)
        RL->>DB: COMMIT
        RL-->>EHR: 200 OK (cancelled)
        EHR-->>Employee: Request cancelled
    else Request was APPROVED (already deducted in HCM)
        RL->>HCM: POST /reversals (empId, locationId, days)

        alt HCM reversal succeeds
            HCM-->>RL: 200 OK (reversal confirmed)
            RL->>DB: BEGIN TRANSACTION
            RL->>DB: UPDATE request (status=CANCELLED)
            RL->>DB: UPDATE balance (restore deducted days)
            RL->>DB: COMMIT
            RL-->>EHR: 200 OK (cancelled + reversed)
            EHR-->>Employee: Request cancelled, balance restored
        else HCM reversal fails
            HCM-->>RL: 500/409 (reversal failed)
            RL->>DB: UPDATE request (status=CANCEL_FAILED)
            RL-->>EHR: 502 Bad Gateway (HCM reversal failed)
            EHR-->>Employee: Cancellation failed - contact HR
        end
    end
```

### 4.6 Batch Sync & Drift Resolution (Addresses §3.2, §3.3, §3.5)

The Sync Engine periodically pulls the full balance corpus from the HCM Batch Endpoint. It compares each record against local state, adopts the HCM value (authoritative), and flags any in-flight requests that are no longer valid under the new balance.

```mermaid
sequenceDiagram
    participant HCM as HCM Batch Endpoint
    participant SE as Sync Engine
    participant DB as SQLite

    Note over SE: Triggered on schedule or webhook

    SE->>HCM: GET /batch/balances (full corpus)
    HCM-->>SE: All balances [{empId, locationId, balance, ...}]

    SE->>DB: SELECT all local balances
    DB-->>SE: Local balance records

    loop For each employee+location in HCM corpus
        SE->>SE: Compare HCM balance vs local balance

        alt No drift
            SE->>SE: Skip
        else Drift detected (HCM != local)
            SE->>DB: UPDATE balance SET amount = HCM value, synced_at = NOW
            SE->>DB: SELECT PENDING requests WHERE empId, locationId
            DB-->>SE: In-flight requests

            alt In-flight requests exceed new balance
                SE->>DB: UPDATE request SET status=NEEDS_REVALIDATION
            end

            SE->>DB: INSERT sync_log (empId, old, new, drift_amount)
        end
    end

    SE->>DB: UPDATE sync_metadata (last_batch_sync = NOW)
```

### 4.7 Concurrency Control (Addresses §3.7)

SQLite's `BEGIN IMMEDIATE` transaction mode serializes writes, preventing double-booking. Two concurrent requests against the same balance are processed sequentially — the second sees the reduced balance left by the first.

```mermaid
sequenceDiagram
    actor EmpA as Employee (Tab 1)
    actor EmpB as Employee (Tab 2)
    participant RL as Request Lifecycle
    participant DB as SQLite

    Note over DB: Balance: 5 days available

    par Simultaneous submissions
        EmpA->>RL: POST /requests (3 days)
        EmpB->>RL: POST /requests (3 days)
    end

    RL->>DB: BEGIN IMMEDIATE TRANSACTION [A]
    RL->>DB: SELECT balance (5 days)
    RL->>DB: 5 >= 3 -> INSERT request A, UPDATE balance to 2
    RL->>DB: COMMIT [A]
    RL-->>EmpA: 201 Created

    RL->>DB: BEGIN IMMEDIATE TRANSACTION [B]
    RL->>DB: SELECT balance (2 days)
    RL->>DB: 2 >= 3 -> INSUFFICIENT
    RL->>DB: ROLLBACK [B]
    RL-->>EmpB: 422 Insufficient balance

    Note over DB: SQLite BEGIN IMMEDIATE<br/>serializes writes.<br/>No double-booking possible.
```

### 4.8 Event Summary

| # | Flow | Trigger | HCM Call? | State Changes |
|---|------|---------|-----------|---------------|
| 1 | Submit request | Employee action | No | Request created (PENDING), balance reserved |
| 2 | Approve request | Manager action | Yes (deduct) | Request APPROVED or FAILED, balance confirmed or released |
| 3 | Reject request | Manager action | No | Request REJECTED, reservation released |
| 4 | Cancel request | Employee action | Only if APPROVED (reverse) | Request CANCELLED or CANCEL_FAILED |
| 5 | Batch sync | Scheduled/webhook | Yes (read) | Balances reconciled, drifted requests flagged |
| 6 | Realtime lookup | On-demand | Yes (read) | Single balance updated |
| 7 | External HCM change | HCM internal | Discovered via sync | Balance updated indirectly |
| 8 | Concurrent requests | Simultaneous submissions | No | SQLite serialization prevents double-booking |
| 9 | Drift resolution | Sync detects mismatch | Yes (read) | HCM value adopted, affected requests flagged |

## 5. Alternatives Considered

### 5.1 No Local State — Always Query HCM (Rejected)

**Approach:** Skip the local cache entirely. Every balance check, request validation, and approval calls the HCM Realtime API directly.

**Why rejected:** As discussed in §3.1, this couples our availability to the HCM, introduces unacceptable latency for page loads, and doesn't eliminate the need for local state — we still need to track pending requests, which the HCM has no concept of. Rate limits on enterprise HCMs also make this impractical at scale.

**Trade-off:** We accepted eventual consistency in exchange for responsiveness and independence.

### 5.2 Event Sourcing / CQRS (Deferred)

**Approach:** Model every balance mutation as an immutable event (BalanceReserved, DeductionConfirmed, SyncDriftDetected, etc.). Derive current state by replaying the event log. Use CQRS to separate the read model (balance queries) from the write model (state transitions).

**Why deferred:** Event sourcing provides excellent auditability and makes it trivial to answer "what happened between sync X and sync Y?" However, it introduces significant infrastructure complexity (event store, projections, eventual consistency of read models) that is disproportionate for the current scale. Our sync_logs table already captures drift events for auditing.

**When to reconsider:** If the system needs to support undo/replay, multi-region replication, or complex event-driven workflows (e.g., cascading approval chains), event sourcing becomes more justified.

### 5.3 Optimistic Locking vs. Pessimistic Locking (Pessimistic Chosen)

**Approach (optimistic):** Allow concurrent requests to proceed without locks. Add a `version` column to balances; on write, check that the version hasn't changed since read. If it has, retry.

**Approach (pessimistic — chosen):** Use SQLite's `BEGIN IMMEDIATE` to serialize all writes to a given balance. Only one transaction can hold the write lock at a time.

**Why pessimistic was chosen:** SQLite is inherently single-writer. `BEGIN IMMEDIATE` leverages this constraint rather than fighting it. Optimistic locking would add retry logic, version columns, and complexity — all to work around a concurrency model that SQLite already handles natively. For a microservice with a single SQLite database, pessimistic locking is simpler and equally correct.

**When to reconsider:** If we migrate to PostgreSQL or another multi-writer database, optimistic locking (or `SELECT ... FOR UPDATE`) may offer better throughput under high concurrency.

### 5.4 Polling vs. Webhook-Driven Sync (Polling Chosen Initially)

**Approach (polling):** The microservice triggers batch sync on a schedule (e.g., every 15 minutes) via `POST /sync/batch`.

**Approach (webhook):** The HCM pushes balance change notifications to a webhook endpoint on our microservice in real time.

**Why polling was chosen initially:** Not all HCM systems support outbound webhooks. Polling is universally compatible and simpler to implement. It also gives us control over sync timing and load.

**Trade-off:** Polling introduces a staleness window (up to the poll interval) where local balances may not reflect HCM changes. For most time-off use cases, a 15-minute staleness window is acceptable — employees don't typically need sub-minute balance accuracy.

**Future enhancement:** If the HCM supports webhooks, adding a `POST /sync/webhook` endpoint to receive push notifications would reduce staleness to near-zero for supported HCMs, while keeping polling as a fallback.

### 5.5 Auto-Recovery vs. Manual Flagging of Drifted Requests (Manual Chosen)

**Approach (auto-recovery):** When batch sync detects that a pending request's balance is no longer sufficient, automatically cancel the request and notify the employee.

**Approach (manual — chosen):** Flag the request as `NEEDS_REVALIDATION` and require a human (manager or HR) to re-review it.

**Why manual was chosen:** Auto-cancellation creates a poor employee experience — an employee might see their approved-pending request disappear without context. It also makes assumptions about business policy (maybe the manager would still approve a borderline request). Flagging preserves human judgment and avoids false negatives from sync timing issues (e.g., a balance dip that gets corrected in the next sync cycle).

**Trade-off:** Flagged requests require manual intervention, which could accumulate if drift is frequent. The sync_logs table helps HR identify patterns and root causes.
