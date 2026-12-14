import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  buildFleetComparison,
  computeFleetFinancials,
  computePeriodDistance,
  resolveFinancialPeriod
} from '../cloudflare-worker/hybrid-fleet/financials/financial-engine.js';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

// 1. Pure engine tests with known fixtures
const fixedNow = new Date('2026-11-20T10:00:00Z'); // Europe/Athens: 2026-11-20
const yearPeriod = resolveFinancialPeriod({ period: 'year' }, fixedNow);
assert.equal(yearPeriod.fromDate, '2026-01-01');
assert.equal(yearPeriod.toDate, '2026-11-20');

const monthPeriod = resolveFinancialPeriod({ period: 'month' }, fixedNow);
assert.equal(monthPeriod.fromDate, '2026-11-01');
assert.equal(monthPeriod.toDate, '2026-11-20');

// Distance calculations: real delta, rollback detection, zero distance, insufficient readings
const dValid = computePeriodDistance([
  { id: 'r1', date: '2026-01-05', km: 10000 },
  { id: 'r2', date: '2026-06-15', km: 18500 },
  { id: 'r3', date: '2026-11-10', km: 28500 }
], '2026-01-01', '2026-11-20');
assert.equal(dValid.distanceKm, 18500);
assert.equal(dValid.status, 'valid');

const dRollback = computePeriodDistance([
  { id: 'r1', date: '2026-01-05', km: 20000 },
  { id: 'r2', date: '2026-05-01', km: 12000 }
], '2026-01-01', '2026-11-20');
assert.equal(dRollback.distanceKm, null);
assert.equal(dRollback.status, 'anomalous_odometer');

const dZero = computePeriodDistance([
  { id: 'r1', date: '2026-01-05', km: 10000 },
  { id: 'r2', date: '2026-05-01', km: 10000 }
], '2026-01-01', '2026-11-20');
assert.equal(dZero.distanceKm, 0);
assert.equal(dZero.status, 'zero_distance');

const dInsuff = computePeriodDistance([
  { id: 'r1', date: '2026-01-05', km: 10000 }
], '2026-01-01', '2026-11-20');
assert.equal(dInsuff.distanceKm, null);
assert.equal(dInsuff.status, 'insufficient_readings');

// Known accounting fixtures:
// Bike A:
//   - Service s1 (2026-10-28): manual cost '999.00' IGNORED because confirmed invoice inv1 (25.00 gross / 20.16 net) exists -> counted ONCE!
//   - Service s2 (2026-11-16): TWO distinct confirmed PDFs (100.00 + 44.50 = 144.50 gross; 80.65 + 35.89 = 116.54 net) -> summed!
//   - Service s3 (2026-11-18): cancelled -> excluded!
//   - Service s4 (2026-11-19): initial odometer entry ('Αρχική ένδειξη') -> excluded from expenses!
//   - Insurance: 72.00 once on 2026-06-21
//   - KTEO: 30.00 on 2026-02-15
//   - Purchase: 2150.00 on 2026-01-10 (strictly excluded from operating & €/1000km!)
//   - Distance: 10000 -> 28500 = 18500 km -> gross total = 2500 + 14450 + 7200 + 3000 = 27150 cents (271.50 €)
// Bike B:
//   - Shared invoice across Bike B and Bike C -> NOT double-counted! Placed in unallocatedSharedInvoices!
//   - Zero km -> €/1000km unavailable, ranked in comparison.unavailable!
const machines = [
  { id: 'bike-a', name: 'ΑΒΓ 123', brand: 'Yamaha', model: 'Crypton' },
  { id: 'bike-b', name: 'ΗΚΜ 789', brand: 'Honda', model: 'Innova' },
  { id: 'bike-c', name: 'ΤΥΧ 125', brand: 'Sym', model: 'VF' }
];
const sha1 = 'a'.repeat(64), sha2 = 'b'.repeat(64), sha3 = 'c'.repeat(64), shaShared = 'd'.repeat(64);
const servicesByMachine = new Map([
  ['bike-a', [
    { id: 's1', date: '2026-10-28', km: 20000, cost: '999.00', tasks: ['Αλλαγή λαδιών'], oilChanged: true },
    { id: 's2', date: '2026-11-16', km: 28500, tasks: ['Μεγάλο service'], majorService: true },
    { id: 's3', date: '2026-11-18', km: 28600, cost: '50.00', lifecycle: 'cancelled', tasks: ['Service'] },
    { id: 's4', date: '2026-01-15', km: 10000, cost: '100.00', notes: 'Αρχική ένδειξη', tasks: ['Αρχική'] }
  ]],
  ['bike-b', [
    { id: 'sb1', date: '2026-04-01', km: 5000, cost: '100.00', tasks: ['Επισκευή'] },
    { id: 'sb2', date: '2026-05-01', km: 5000, tasks: ['Κοινό τιμολόγιο'] }
  ]],
  ['bike-c', [
    { id: 'sc1', date: '2026-05-01', km: 9000, tasks: ['Κοινό τιμολόγιο'] }
  ]]
]);
const invoicesByMachine = new Map([
  ['bike-a', new Map([
    ['s1', [{ record_id: 'i1', data: JSON.stringify({ sha256: sha1, reviewedAt: '2026-11-01T10:00:00Z', invoiceDate: '2026-10-28', supplier: 'Workshop', invoiceNumber: '1', totalAmount: '25.00', netAmount: '20.16', lineItems: ['Αλλαγή λαδιών'] }) }]],
    ['s2', [
      { record_id: 'i2a', data: JSON.stringify({ sha256: sha2, reviewedAt: '2026-11-17T10:00:00Z', invoiceDate: '2026-11-16', supplier: 'Workshop', invoiceNumber: '2', totalAmount: '100.00', netAmount: '80.65', lineItems: ['Service'] }) },
      { record_id: 'i2b', data: JSON.stringify({ sha256: sha3, reviewedAt: '2026-11-17T10:00:00Z', invoiceDate: '2026-11-16', supplier: 'Workshop', invoiceNumber: '3', totalAmount: '44.50', netAmount: '35.89', lineItems: ['Ανταλλακτικά'] }) }
    ]]
  ])],
  ['bike-b', new Map([
    ['sb2', [{ record_id: 'ish1', data: JSON.stringify({ sha256: shaShared, reviewedAt: '2026-05-02T10:00:00Z', invoiceDate: '2026-05-01', supplier: 'Parts Co', invoiceNumber: 'SH-99', totalAmount: '200.00', netAmount: '161.29', lineItems: ['Ανταλλακτικά'] }) }]]
  ])],
  ['bike-c', new Map([
    ['sc1', [{ record_id: 'ish2', data: JSON.stringify({ sha256: shaShared, reviewedAt: '2026-05-02T10:00:00Z', invoiceDate: '2026-05-01', supplier: 'Parts Co', invoiceNumber: 'SH-99', totalAmount: '200.00', netAmount: '161.29', lineItems: ['Ανταλλακτικά'] }) }]]
  ])]
]);
const readingsByMachine = new Map([
  ['bike-a', [
    { id: 'm1', date: '2026-01-15', km: 10000 },
    { id: 'm2', date: '2026-11-16', km: 28500 }
  ]],
  ['bike-b', [
    { id: 'mb1', date: '2026-04-01', km: 5000 },
    { id: 'mb2', date: '2026-05-01', km: 5000 }
  ]],
  ['bike-c', [
    { id: 'mc1', date: '2026-02-01', km: 4000 },
    { id: 'mc2', date: '2026-10-01', km: 14000 }
  ]]
]);
const insuranceCosts = [
  { policyId: 'pol1', machineId: 'bike-a', insurer: 'ERGO', startDate: '2026-06-21', endDate: '2026-12-20', costCents: 7200, costKnown: true },
  { policyId: 'pol2', machineId: 'bike-c', insurer: 'ALLIANZ', startDate: '2026-03-01', endDate: '2026-09-01', costCents: null, costKnown: false }
];
const kteoCosts = [
  { recordId: 'kt1', machineId: 'bike-a', inspectionDate: '2026-02-15', nextDueDate: '2028-02-15', stationName: 'KTEO', costCents: 3000, costKnown: true }
];
const profilesByMachine = new Map([
  ['bike-a', { machineId: 'bike-a', purchaseCostCents: 215000, purchaseDate: '2026-01-10', revision: 1 }]
]);

const grossReport = computeFleetFinancials({
  machines, servicesByMachine, invoicesByMachine, readingsByMachine, insuranceCosts, kteoCosts, profilesByMachine,
  periodInfo: yearPeriod, basis: 'gross', now: fixedNow
});

const bikeAGross = grossReport.machines.find(m => m.machineId === 'bike-a');
assert.equal(bikeAGross.totals.serviceCents, 16950); // 25.00 + 100.00 + 44.50 = 169.50 € (never +999, never +50 cancelled, never +100 initial!)
assert.equal(bikeAGross.totals.insuranceCents, 7200);
assert.equal(bikeAGross.totals.kteoCents, 3000);
assert.equal(bikeAGross.totals.operatingTotalCents, 27150);
assert.equal(bikeAGross.distance.distanceKm, 18500);
assert.equal(bikeAGross.metrics.operatingPer1000KmCents, Math.round((27150 * 1000) / 18500)); // 1468 cents (14.68 €/1000km)
assert.equal(bikeAGross.metrics.maintenancePer1000KmCents, Math.round((16950 * 1000) / 18500));
assert.equal(bikeAGross.purchase.costCents, 215000);
assert.equal(bikeAGross.purchase.totalInvestedCents, 215000 + 27150);

// Shared invoice never double-counted, flagged in unallocatedSharedInvoices
assert.equal(grossReport.coverage.unallocatedSharedCount, 1);
assert.equal(grossReport.machines.find(m => m.machineId === 'bike-b').totals.serviceCents, 10000);
assert.equal(grossReport.machines.find(m => m.machineId === 'bike-c').totals.serviceCents, 0);
assert.equal(grossReport.machines.find(m => m.machineId === 'bike-c').coverage.unknownCostCount, 1); // null insurance cost != 0!

// Fleet parity: exact sum of machine totals
assert.equal(
  grossReport.totals.operatingTotalCents,
  grossReport.machines.reduce((s, m) => s + m.totals.operatingTotalCents, 0)
);

// Weighted fleet €/1000km: eligible machines are bike-a (18500km, 27150c) and bike-c (10000km, 0c) -> NOT bike-b (0km)
assert.equal(grossReport.weightedMetrics.eligibleDistanceKm, 28500);
assert.equal(grossReport.weightedMetrics.operatingPer1000KmCents, Math.round((27150 * 1000) / 28500));

// Net basis: never mixes gross insurance/KTEO into net totals, never invents VAT!
const netReport = computeFleetFinancials({
  machines, servicesByMachine, invoicesByMachine, readingsByMachine, insuranceCosts, kteoCosts, profilesByMachine,
  periodInfo: yearPeriod, basis: 'net', now: fixedNow
});
const bikeANet = netReport.machines.find(m => m.machineId === 'bike-a');
assert.equal(bikeANet.totals.serviceCents, 2016 + 8065 + 3589);
assert.equal(bikeANet.totals.insuranceCents, 0);
assert.equal(bikeANet.totals.kteoCents, 0);
assert.ok(bikeANet.coverage.netUnavailableCount >= 2);

// Comparison sorting + unavailable bottom section
const cmp = buildFleetComparison(grossReport, { scope: 'operating', sort: 'cost_per_1000km', dir: 'desc' });
assert.equal(cmp.ranked[0].machineId, 'bike-a');
assert.equal(cmp.ranked[1].machineId, 'bike-c');
assert.equal(cmp.unavailable.length, 1);
assert.equal(cmp.unavailable[0].machineId, 'bike-b');

// 2. Live Worker API + write invalidation parity test
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-182-fin-'));
let runtime;
try {
  const compiled = await build({
    entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral'
  });
  const origin = 'https://hybrid-182-fin.fixture.invalid';
  const recovery = 'F'.repeat(43);
  const pin = '7391';
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: compiled.outputFiles[0].text,
    compatibilityDate: '2026-09-05',
    d1Databases: { FLEET_DB: 'fleet-182-fin-db' },
    r2Buckets: ['FLEET_DOCUMENTS'],
    bindings: {
      FLEET_REHEARSAL_ENABLED: '1',
      FLEET_BASELINE_TRANSFER: '1',
      FLEET_SOURCE_DELTA_TRANSFER: '1',
      FLEET_WEB_READ_ENABLED: '1',
      FLEET_CLASSIC_UI: '1',
      FLEET_WORKSPACE_SCHEMA: '1',
      FLEET_WORKSPACE_AUTHORITY: '1',
      FLEET_WORKSPACE_MAINTENANCE: '1',
      FLEET_SERVICE_LIFECYCLE: '1',
      FLEET_RECOVERY_CREDENTIAL_SHA256: sha256Hex(Buffer.from(recovery)),
      FLEET_PIN_PEPPER: 'synthetic-182-fin-pepper-'.repeat(3)
    }
  }));
  const db = await runtime.getD1Database('FLEET_DB');
  const applyMig = async rel => {
    const raw = fs.readFileSync(rel, 'utf8').replace(/^--.*$/gm, '');
    const idx = raw.indexOf('CREATE TRIGGER');
    const head = (idx === -1 ? raw : raw.slice(0, idx)).split(/;\s*(?:\r?\n|$)/).map(s => s.trim()).filter(Boolean);
    const stmts = head.map(s => db.prepare(s));
    if (idx !== -1) stmts.push(db.prepare(raw.slice(idx).trim()));
    await db.batch(stmts);
  };
  for (const mig of [
    '0001_rehearsal.sql', '0002_pin.sql', '0003_sync_device.sql', '0004_invoice_jobs.sql',
    '0005_baseline.sql', '0006_baseline_projection.sql', '0007_baseline_ledger.sql',
    '0008_baseline_invoice_import.sql', '0009_invoice_replica_files.sql', '0010_baseline_document_links.sql',
    '0011_source_deltas.sql', '0012_initial_media_budget.sql', '0013_source_ledger.sql',
    '0014_invoice_handoff.sql', '0015_fleet_web_reads.sql', '0016_fleet_workspace_authority.sql',
    '0017_web_pin_sessions.sql', '0018_invoice_recovery.sql', '0019_invoice_reconciliation.sql',
    '0024_fleet_maintenance_and_invoice_resolution.sql'
  ]) {
    await applyMig(path.join('cloudflare-worker/hybrid-fleet/migrations', mig));
  }

  const epoch = (await db.prepare('SELECT epoch FROM fleet_rehearsal_state WHERE id=1').first()).epoch;
  const bike1 = randomUUID();
  await db.batch([
    db.prepare('INSERT INTO fleet_baseline(id, epoch, manifest, verified_at) VALUES(1, ?, ?, ?)').bind(epoch, JSON.stringify({ sourceCursor: 1 }), Date.now()),
    db.prepare('INSERT INTO fleet_baseline_projection(id, epoch, state) VALUES(1, ?, ?)').bind(epoch, 'verified'),
    db.prepare('INSERT INTO fleet_baseline_ledger(id, epoch, state, started_at) VALUES(1, ?, ?, ?)').bind(epoch, 'ready', new Date().toISOString()),
    db.prepare('INSERT INTO fleet_workspace_authority(id, epoch, credential_id, source_cursor, journal_cursor, applied_cursor, accepted_at) VALUES(1, ?, ?, 1, 0, 0, ?)').bind(epoch, 'w1', Date.now()),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bike1, bike1, '', 1, 0, JSON.stringify({ name: 'ΚΜΧ 100', currentKm: 15000, lastServiceKm: 12000, intervalKm: 3000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('service', bike1, randomUUID(), '', 1, 0, JSON.stringify({ date: '2026-02-01', km: 10000, cost: '45.00', tasks: ['Service'] })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('mileage', bike1, randomUUID(), '', 1, 0, JSON.stringify({ date: '2026-10-01', km: 15000 }))
  ]);

  await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/enroll`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recoveryCredential: recovery, pin })
  });
  const loginRes = await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/login`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin })
  });
  const { csrf } = await loginRes.json();
  const cookie = loginRes.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.startsWith('__Host-fleetSession=')).join('; ');
  const wf = (p, init = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('Cookie', cookie);
    if (init.method && init.method !== 'GET') {
      headers.set('Origin', origin);
      headers.set('X-Fleet-CSRF', csrf);
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    }
    return runtime.dispatchFetch(origin + p, { ...init, headers });
  };

  const beforeRes = await wf(`/api/fleet-web/v1/financials/machine/${bike1}?period=all`);
  assert.equal(beforeRes.status, 200);
  const before = await beforeRes.json();
  assert.equal(before.totals.serviceCents, 4500);
  assert.equal(before.distance.distanceKm, 5000);

  // Add an insurance policy in 2026 and verify immediate financial update across machine, fleet & comparison
  const todayYear = new Date().toISOString().slice(0, 4);
  assert.equal((await wf('/api/fleet-web/v1/insurance', {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-182-fin-ins-01',
      machineId: bike1,
      insurer: 'ERGO',
      startDate: `${todayYear}-03-01`,
      endDate: `${todayYear}-09-01`,
      costCents: 7200
    })
  })).status, 201);

  const afterMachine = await (await wf(`/api/fleet-web/v1/financials/machine/${bike1}?period=all`)).json();
  const afterFleet = await (await wf('/api/fleet-web/v1/financials/fleet?period=all')).json();
  const afterCmp = await (await wf('/api/fleet-web/v1/financials/comparison?period=all')).json();
  assert.equal(afterMachine.totals.operatingTotalCents, 4500 + 7200);
  assert.equal(afterFleet.totals.operatingTotalCents, 4500 + 7200);
  assert.equal(afterCmp.ranked[0].costCents, 4500 + 7200);

  console.log('PASS test-fleet-182-financials.mjs: Exact cents, dedup, shared invoice guard, net/gross separation, period distance & rollback guard, purchase isolation, fleet/per-bike parity & live update verified.');
} finally {
  if (runtime) await runtime.dispose().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
