# Mock HCM Server

Standalone mock HCM (Human Capital Management) server that simulates balance management with stateful deductions, reversals, and admin operations for drift scenarios.

## Usage

```bash
cd apps/hcm
npm install
npm start          # Runs on port 3001 by default
PORT=4000 npm start  # Custom port
```

## Endpoints

### Production API (consumed by the Time-Off Microservice)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/employees/:empId/balances?locationId=X` | Realtime balance lookup |
| `GET` | `/batch/balances` | Full corpus of all balances |
| `POST` | `/deductions` | Deduct days (validates sufficient balance) |
| `POST` | `/reversals` | Reverse a prior deduction |

### Admin API (for testing drift scenarios)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `PUT` | `/admin/balances` | Set balance directly (HR correction) |
| `POST` | `/admin/anniversary-bonus` | Add bonus days (simulate accrual event) |
| `GET` | `/admin/balances` | List all current balances |
| `POST` | `/admin/reset` | Reset all balances to seed data |

## Seed Data

| Employee | Location | Balance |
|----------|----------|---------|
| emp-1 | loc-us | 15 days |
| emp-1 | loc-uk | 25 days |
| emp-2 | loc-us | 10 days |
| emp-3 | loc-us | 20 days |

## Testing Drift Scenarios

```bash
# 1. Start the mock HCM
npm start

# 2. In another terminal, simulate an anniversary bonus
curl -X POST http://localhost:3001/admin/anniversary-bonus \
  -H 'Content-Type: application/json' \
  -d '{"empId":"emp-1","locationId":"loc-us","bonusDays":5}'

# 3. Trigger batch sync from the Time-Off Microservice
curl -X POST http://localhost:3000/sync/batch

# 4. The microservice will detect the drift (15 → 20) and update accordingly
```
