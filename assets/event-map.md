# Event Map: Time-Off Microservice

## Context

The Time-Off Microservice sits between ExampleHR (employee-facing) and HCM (source of truth for balances). Events flow across three boundaries: user actions via ExampleHR, internal microservice state transitions, and external HCM integration. This map captures every event flow in the system as Mermaid sequence diagrams.

---

## Diagram 0: High-Level System Overview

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

---

## Flow 1: Employee Submits Time-Off Request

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

---

## Flow 2: Manager Approves Request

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

---

## Flow 3: Manager Rejects Request

```mermaid
sequenceDiagram
    actor Manager
    participant EHR as ExampleHR
    participant RL as Request Lifecycle
    participant DB as SQLite

    Manager->>EHR: Reject request (requestId)
    EHR->>RL: PATCH /requests/:id {status: REJECTED}

    RL->>DB: SELECT request WHERE id = :id
    DB-->>RL: Request details (status=PENDING, days reserved)

    RL->>DB: BEGIN TRANSACTION
    RL->>DB: UPDATE request (status=REJECTED)
    RL->>DB: UPDATE balance (release reserved days)
    RL->>DB: COMMIT

    RL-->>EHR: 200 OK (REJECTED)
    EHR-->>Manager: Request rejected

    Note over DB: No HCM call needed -<br/>balance was only reserved locally,<br/>never deducted in HCM
```

---

## Flow 4: Request Cancellation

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

---

## Flow 5: Batch Sync from HCM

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

---

## Flow 6: Realtime Balance Lookup

```mermaid
sequenceDiagram
    participant BM as Balance Management
    participant DB as SQLite
    participant HCM as HCM Realtime API

    Note over BM: Triggered on-demand:<br/>pre-approval check, explicit refresh, stale cache

    BM->>HCM: GET /employees/:empId/balances?locationId=:locId
    HCM-->>BM: {balance: 12, asOf: timestamp}

    BM->>DB: SELECT balance WHERE empId, locationId
    DB-->>BM: Local balance record

    alt Balances match
        BM->>DB: UPDATE balance SET synced_at = NOW
    else Balances differ
        Note over BM: HCM is authoritative
        BM->>DB: UPDATE balance SET amount = HCM value, synced_at = NOW
    end
```

---

## Flow 7: External HCM Balance Changes (Discovered Indirectly)

```mermaid
sequenceDiagram
    participant INT as HCM Internal Event
    participant HCM as HCM System
    participant SE as Sync Engine
    participant BM as Balance Management
    participant DB as SQLite

    Note over INT: Anniversary accrual,<br/>year-end reset,<br/>HR admin correction

    INT->>HCM: Modify balance internally (e.g., +5 days)

    Note over HCM,DB: Local state is now stale.<br/>Microservice is unaware.

    alt Discovered via batch sync
        SE->>HCM: GET /batch/balances (scheduled)
        HCM-->>SE: Updated corpus
        SE->>DB: Detect drift, update local balance
        SE->>DB: Flag affected in-flight requests
    else Discovered via realtime lookup
        BM->>HCM: GET /employees/:empId/balances
        HCM-->>BM: New balance
        BM->>DB: Update local balance
    end

    alt Balance decreased & in-flight requests exceed new balance
        DB->>DB: Flag requests as NEEDS_REVALIDATION
    end
```

---

## Flow 8: Concurrency / Race Condition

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

---

## Flow 9: Balance Drift Detection & Resolution

```mermaid
sequenceDiagram
    participant SE as Sync Engine
    participant DB as SQLite
    participant HCM as HCM System

    Note over DB: Local: 10 days<br/>PENDING reservation: 3 days<br/>Available: 7 days

    SE->>HCM: GET /batch/balances
    HCM-->>SE: empId=123 balance = 6 days

    SE->>SE: DRIFT: HCM=6, local=10, delta=-4

    SE->>DB: BEGIN TRANSACTION
    SE->>DB: UPDATE balance SET total = 6, synced_at = NOW

    SE->>DB: SELECT PENDING requests WHERE empId=123
    DB-->>SE: 1 request for 3 days

    SE->>SE: New available = 6 - 3 = 3 (still sufficient)

    alt Reservations still valid
        SE->>DB: COMMIT
        SE->>DB: INSERT drift_event (old=10, new=6, resolved=true)
    else Reservations exceed new balance
        SE->>DB: UPDATE request SET status=NEEDS_REVALIDATION
        SE->>DB: COMMIT
        SE->>DB: INSERT drift_event (old=10, new=6, resolved=false)
        Note over SE: Manager notified to re-review
    end
```

---

## Event Summary

| # | Flow | Trigger | HCM Call? | State Changes |
|---|------|---------|-----------|---------------|
| 1 | Submit request | Employee action | No | Request created (PENDING), balance reserved |
| 2 | Approve request | Manager action | Yes (deduct) | Request APPROVED or FAILED, balance confirmed or released |
| 3 | Reject request | Manager action | No | Request REJECTED, reservation released |
| 4 | Cancel request | Employee action | Only if APPROVED (reverse) | Request CANCELLED or CANCEL_FAILED |
| 5 | Batch sync | Scheduled/webhook | Yes (read) | Balances reconciled, drifted requests flagged |
| 6 | Realtime lookup | On-demand | Yes (read) | Single balance updated |
| 7 | External HCM change | HCM internal | Discovered via 5 or 6 | Balance updated indirectly |
| 8 | Concurrent requests | Simultaneous submissions | No | SQLite serialization prevents double-booking |
| 9 | Drift resolution | Sync detects mismatch | Yes (read) | HCM value adopted, affected requests flagged |

## Request State Machine

```
PENDING --> APPROVED (manager approves + HCM confirms)
PENDING --> REJECTED (manager rejects)
PENDING --> CANCELLED (employee cancels before approval)
PENDING --> INVALID (balance changed, no longer sufficient)
PENDING --> NEEDS_REVALIDATION (drift detected during sync)
APPROVED --> CANCELLED (employee cancels + HCM reversal succeeds)
APPROVED --> CANCEL_FAILED (HCM reversal fails)
PENDING --> FAILED (HCM rejects deduction at approval time)
```
