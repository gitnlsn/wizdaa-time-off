# Time-Off Microservice

A NestJS microservice that manages the lifecycle of employee time-off requests and maintains balance integrity between ExampleHR and an external HCM (Human Capital Management) system.

## Problem

ExampleHR is the employee-facing interface for time-off requests, but the HCM system (e.g., Workday, SAP) is the source of truth for leave balances. Balances can change independently in the HCM (anniversary accruals, year-end resets, HR corrections), so keeping them in sync is the core challenge.

See [`trd.md`](trd.md) for the full Technical Requirements Document.

## Architecture

The microservice is organized into four modules:

- **Request Lifecycle** — Submit, approve, reject, and cancel time-off requests
- **Balance Management** — Track balances locally with a three-state model (total / reserved / deducted)
- **Sync Engine** — Batch sync and realtime refresh from HCM
- **HCM Integration** — HTTP client for HCM Realtime API and Batch Endpoint

**Key design decisions:**
- Balances are cached locally (SQLite) to avoid HCM latency coupling
- `BEGIN IMMEDIATE` transactions prevent double-booking
- Approval re-validates balance locally and against HCM (defensive dual-check)
- Batch sync detects drift and flags affected pending requests as `NEEDS_REVALIDATION`

## Tech Stack

- **NestJS 11** (TypeScript)
- **SQLite** via better-sqlite3
- **Jest** + **Supertest** for E2E testing

## Getting Started

### Prerequisites

- Node.js >= 18
- npm

### Install & Run

```bash
cd apps/time-off
npm install

# Development (with watch)
npm run start:dev

# Production build
npm run build
npm run start:prod
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `HCM_BASE_URL` | `http://localhost:3001` | HCM system base URL |
| `DB_PATH` | `./timeoff.db` | SQLite database file path |

## API Endpoints

### Requests

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/requests` | Submit a new time-off request |
| `PATCH` | `/requests/:id` | Update request status (APPROVED, REJECTED, CANCELLED) |

### Balances

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/balances/:empId` | Get all balances for an employee |
| `GET` | `/balances/:empId?locationId=X` | Get balance for a specific location |

### Sync

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/sync/batch` | Trigger full batch sync from HCM |
| `POST` | `/sync/refresh/:empId?locationId=X` | Refresh single balance from HCM |

## Testing

```bash
cd apps/time-off

# Run E2E tests
npm run test:e2e

# Run E2E tests with coverage report
npm run test:e2e:cov

# Run unit tests
npm run test

# Run unit tests with coverage
npm run test:cov
```

### Test Coverage

E2E tests cover all critical flows across 9 test suites (39 tests):

| Metric | Coverage |
|--------|----------|
| Statements | 92% |
| Branches | 73% |
| Functions | 85% |
| Lines | 92% |

Tests use an in-memory SQLite database and a mock HCM server (Express) for full isolation.

### Test Suites

1. **Submit Request** — Happy path, insufficient balance, validation
2. **Approve Request** — HCM confirmation, HCM rejection, balance race condition
3. **Reject Request** — Status release, invalid state transitions
4. **Cancel Pending** — Reservation release, state guards
5. **Cancel Approved** — HCM reversal success/failure
6. **Batch Sync** — Balance reconciliation, new employees, drift handling
7. **Drift Detection** — Increases, decreases, request flagging
8. **Realtime Lookup** — Single balance refresh
9. **Concurrency** — SQLite serialization prevents double-booking

## Project Structure

```
apps/time-off/
  src/
    balance/        # Balance tracking (total/reserved/deducted)
    database/       # SQLite initialization and schema
    hcm/            # HTTP client for HCM system
    request/        # Request lifecycle and state machine
    sync/           # Batch sync and drift detection
  test/
    flows/          # E2E test suites
    helpers/        # Mock HCM server, test utilities
```

## Request State Machine

```
PENDING --> APPROVED            (manager approves + HCM confirms)
PENDING --> REJECTED            (manager rejects)
PENDING --> CANCELLED           (employee cancels)
PENDING --> INVALID             (balance insufficient at approval)
PENDING --> NEEDS_REVALIDATION  (drift detected during sync)
PENDING --> FAILED              (HCM rejects deduction)
APPROVED --> CANCELLED          (employee cancels + HCM reversal)
APPROVED --> CANCEL_FAILED      (HCM reversal fails)
```
