import express from 'express';

const app = express();
app.use(express.json());

// ── In-memory balance store ──────────────────────────────────────────
// Key: "empId:locationId" → { balance: number }
const balances = new Map();

function key(empId, locationId) {
  return `${empId}:${locationId}`;
}

function getBalance(empId, locationId) {
  return balances.get(key(empId, locationId))?.balance ?? 0;
}

function setBalance(empId, locationId, balance) {
  balances.set(key(empId, locationId), { balance });
}

// ── Seed data ────────────────────────────────────────────────────────
// Pre-populate with sample employees so the microservice has data to sync
const seeds = [
  { empId: 'emp-1', locationId: 'loc-us', balance: 15 },
  { empId: 'emp-1', locationId: 'loc-uk', balance: 25 },
  { empId: 'emp-2', locationId: 'loc-us', balance: 10 },
  { empId: 'emp-3', locationId: 'loc-us', balance: 20 },
];
for (const s of seeds) {
  setBalance(s.empId, s.locationId, s.balance);
}

// ── Realtime API: Get balance for a single employee+location ─────────
app.get('/employees/:empId/balances', (req, res) => {
  const { empId } = req.params;
  const locationId = req.query.locationId;

  if (!locationId) {
    return res.status(400).json({ error: 'locationId query param required' });
  }

  const balance = getBalance(empId, locationId);
  res.json({
    empId,
    locationId,
    balance,
    asOf: new Date().toISOString(),
  });
});

// ── Batch endpoint: Return all balances ──────────────────────────────
app.get('/batch/balances', (_req, res) => {
  const result = [];
  for (const [k, v] of balances) {
    const [empId, locationId] = k.split(':');
    result.push({ empId, locationId, balance: v.balance });
  }
  res.json(result);
});

// ── Deduction: Reduce balance (called when request is approved) ──────
app.post('/deductions', (req, res) => {
  const { empId, locationId, days } = req.body;

  if (!empId || !locationId || days == null) {
    return res.status(400).json({ ok: false, message: 'Missing required fields: empId, locationId, days' });
  }

  const current = getBalance(empId, locationId);

  if (days > current) {
    return res.status(409).json({
      ok: false,
      message: `Insufficient balance: requested ${days} days but only ${current} available`,
    });
  }

  setBalance(empId, locationId, current - days);
  console.log(`[DEDUCTION] ${empId}@${locationId}: ${current} → ${current - days} (−${days})`);
  res.json({ ok: true });
});

// ── Reversal: Restore balance (called when approved request is cancelled) ──
app.post('/reversals', (req, res) => {
  const { empId, locationId, days } = req.body;

  if (!empId || !locationId || days == null) {
    return res.status(400).json({ ok: false, message: 'Missing required fields: empId, locationId, days' });
  }

  const current = getBalance(empId, locationId);
  setBalance(empId, locationId, current + days);
  console.log(`[REVERSAL] ${empId}@${locationId}: ${current} → ${current + days} (+${days})`);
  res.json({ ok: true });
});

// ── Admin: Set balance directly (simulates HR corrections, anniversary bonuses) ──
app.put('/admin/balances', (req, res) => {
  const { empId, locationId, balance } = req.body;

  if (!empId || !locationId || balance == null) {
    return res.status(400).json({ error: 'Missing required fields: empId, locationId, balance' });
  }

  const old = getBalance(empId, locationId);
  setBalance(empId, locationId, balance);
  console.log(`[ADMIN] ${empId}@${locationId}: ${old} → ${balance}`);
  res.json({ ok: true, old, new: balance });
});

// ── Admin: Simulate anniversary bonus for an employee ────────────────
app.post('/admin/anniversary-bonus', (req, res) => {
  const { empId, locationId, bonusDays } = req.body;

  if (!empId || !locationId || bonusDays == null) {
    return res.status(400).json({ error: 'Missing required fields: empId, locationId, bonusDays' });
  }

  const current = getBalance(empId, locationId);
  setBalance(empId, locationId, current + bonusDays);
  console.log(`[ANNIVERSARY] ${empId}@${locationId}: ${current} → ${current + bonusDays} (+${bonusDays} bonus)`);
  res.json({ ok: true, old: current, new: current + bonusDays });
});

// ── Admin: List all balances (for debugging) ─────────────────────────
app.get('/admin/balances', (_req, res) => {
  const result = [];
  for (const [k, v] of balances) {
    const [empId, locationId] = k.split(':');
    result.push({ empId, locationId, balance: v.balance });
  }
  res.json(result);
});

// ── Admin: Reset all data to seed values ─────────────────────────────
app.post('/admin/reset', (_req, res) => {
  balances.clear();
  for (const s of seeds) {
    setBalance(s.empId, s.locationId, s.balance);
  }
  console.log('[RESET] All balances restored to seed values');
  res.json({ ok: true, message: 'Reset to seed data' });
});

// ── Start server ─────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Mock HCM server running on http://localhost:${PORT}`);
  console.log(`Seeded ${seeds.length} balance records`);
  console.log('');
  console.log('Endpoints:');
  console.log('  GET  /employees/:empId/balances?locationId=X  — Realtime balance lookup');
  console.log('  GET  /batch/balances                          — Full corpus sync');
  console.log('  POST /deductions                              — Deduct balance');
  console.log('  POST /reversals                               — Reverse deduction');
  console.log('  PUT  /admin/balances                          — Set balance (HR correction)');
  console.log('  POST /admin/anniversary-bonus                 — Simulate anniversary bonus');
  console.log('  GET  /admin/balances                          — List all balances');
  console.log('  POST /admin/reset                             — Reset to seed data');
});
