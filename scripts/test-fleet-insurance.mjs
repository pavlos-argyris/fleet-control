import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  analyzeMachineInsurance,
  exportInsuranceCosts
} from '../cloudflare-worker/hybrid-fleet/insurance/insurance-status.js';
import { extractInsuranceFromPdfBytes } from '../cloudflare-worker/hybrid-fleet/insurance/insurance-extract.js';
import {
  exportComplianceBackup,
  openComplianceReplica,
  readOfflineCompliancePdf,
  restoreComplianceBackup,
  syncComplianceReplica
} from '../server-runtime/fleet-cloud-compliance.js';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-ins-test-'));
const origin = 'https://hybrid-insurance.fixture.invalid';
const recovery = 'I'.repeat(43);
const pin = '7351';
const bikeActive = randomUUID();
const bikeGap = randomUUID();
const bikeUnknown = randomUUID();
const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

async function makeTextPdf(lines) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  let y = 780;
  for (const line of lines) {
    page.drawText(line, { x: 48, y, size: 12, font });
    y -= 20;
  }
  return new Uint8Array(await doc.save());
}

async function makeBlankPdf() {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return new Uint8Array(await doc.save());
}

function splitSqlStatements(sqlText) {
  return sqlText
    .replace(/^--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map(s => s.trim())
    .filter(Boolean);
}

async function applyMigrationFile(db, relPath) {
  const raw = fs.readFileSync(relPath, 'utf8');
  if (raw.includes('CREATE TRIGGER')) {
    const idx = raw.indexOf('CREATE TRIGGER');
    const head = splitSqlStatements(raw.slice(0, idx));
    const tail = raw.slice(idx).trim();
    const stmts = head.map(s => db.prepare(s));
    if (tail) stmts.push(db.prepare(tail));
    await db.batch(stmts);
    return;
  }
  await db.batch(splitSqlStatements(raw).map(s => db.prepare(s)));
}

let runtime;
try {
  // 1. Pure domain engine tests: future-not-active, automatic transition, gaps, overlaps
  const samplePolicies = [
    { id: 'p1', machineId: bikeActive, startDate: '2026-01-01', startTime: '', endDate: '2026-06-30', endTime: '', archived: false },
    { id: 'p2', machineId: bikeActive, startDate: '2026-07-01', startTime: '', endDate: '2026-12-31', endTime: '', archived: false }
  ];
  const beforeTransition = analyzeMachineInsurance(samplePolicies, new Date('2026-06-20T10:00:00+03:00'));
  assert.equal(beforeTransition.activePolicy.id, 'p1');
  assert.equal(beforeTransition.upcomingPolicies.length, 1);
  assert.equal(beforeTransition.upcomingPolicies[0].id, 'p2');
  assert.equal(beforeTransition.renewedAhead, true);
  assert.equal(beforeTransition.continuousUntilDate, '2026-12-31');
  assert.equal(beforeTransition.machineStatus, 'active');
  assert.equal(beforeTransition.hasCoverageGap, false);

  // Automatic transition on 2026-07-01
  const afterTransition = analyzeMachineInsurance(samplePolicies, new Date('2026-07-01T00:05:00+03:00'));
  assert.equal(afterTransition.activePolicy.id, 'p2');
  assert.equal(afterTransition.upcomingPolicies.length, 0);
  assert.equal(afterTransition.latestExpiredPolicy.id, 'p1');

  // Future policy ONLY must never appear as active
  const futureOnly = analyzeMachineInsurance(
    [{ id: 'p-future', machineId: bikeGap, startDate: '2026-08-01', startTime: '', endDate: '2027-01-31', endTime: '', archived: false }],
    new Date('2026-07-15T12:00:00+03:00')
  );
  assert.equal(futureOnly.activePolicy, null);
  assert.equal(futureOnly.machineStatus, 'upcoming_only');
  assert.equal(futureOnly.hasCoverageGap, true);

  // Gap & overlap detection
  const gappedAndOverlapped = analyzeMachineInsurance([
    { id: 'g1', machineId: bikeGap, startDate: '2026-01-01', startTime: '', endDate: '2026-03-01', endTime: '', archived: false },
    { id: 'g2', machineId: bikeGap, startDate: '2026-03-05', startTime: '', endDate: '2026-06-01', endTime: '', archived: false },
    { id: 'g3', machineId: bikeGap, startDate: '2026-05-25', startTime: '', endDate: '2026-12-31', endTime: '', archived: false }
  ], new Date('2026-06-15T12:00:00+03:00'));
  assert.equal(gappedAndOverlapped.gaps.length, 1);
  assert.equal(gappedAndOverlapped.gaps[0].gapDays, 3);
  assert.equal(gappedAndOverlapped.gaps[0].fromDate, '2026-03-02');
  assert.equal(gappedAndOverlapped.gaps[0].toDate, '2026-03-04');
  assert.equal(gappedAndOverlapped.overlaps.length, 1);
  assert.equal(gappedAndOverlapped.overlaps[0].overlapDays, 8);

  // 2. Free PDF text extraction + plate mismatch warning + scanned PDF fallback
  const policyPdf = await makeTextPdf([
    'INTERAMERICAN INSURANCE POLICY',
    'Policy No: POL-998877',
    'Plate: ZZZ 9999',
    'Valid From: 01/12/2026 00:00',
    'Valid Until: 31/12/2026 23:59',
    'Total Premium: 145,50 EUR'
  ]);
  const extractOk = await extractInsuranceFromPdfBytes(policyPdf, { name: 'YMX 1234', plateKey: 'YMX1234' });
  assert.equal(extractOk.ok, true);
  assert.equal(extractOk.fields.insurer, 'INTERAMERICAN');
  assert.equal(extractOk.fields.policyNumber, 'POL-998877');
  assert.equal(extractOk.fields.startDate, '2026-12-01');
  assert.equal(extractOk.fields.endDate, '2026-12-31');
  assert.equal(extractOk.fields.costCents, 14550);
  assert.ok(extractOk.warnings.some(w => w.code === 'plate_mismatch'));

  const scannedExtract = await extractInsuranceFromPdfBytes(await makeBlankPdf(), { name: 'YMX 1234' });
  assert.equal(scannedExtract.ok, false);
  assert.equal(scannedExtract.extractionStatus, 'needs_review');

  // 3. Full Worker + D1 + R2 integration tests
  const compiled = await build({
    entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral'
  });

  async function startWorker(flags = {}) {
    runtime = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script: compiled.outputFiles[0].text,
      compatibilityDate: '2026-09-05',
      d1Databases: { FLEET_DB: 'fleet-insurance-db' },
      r2Buckets: ['FLEET_DOCUMENTS'],
      resourcePersistencePath: path.join(tempDir, 'persist'),
      bindings: {
        FLEET_REHEARSAL_ENABLED: '1',
        FLEET_BASELINE_TRANSFER: '1',
        FLEET_SOURCE_DELTA_TRANSFER: '1',
        FLEET_WEB_READ_ENABLED: '1',
        FLEET_WORKSPACE_SCHEMA: '1',
        FLEET_WORKSPACE_AUTHORITY: '1',
        FLEET_DIGITAL_FOLDER: '1',
        FLEET_INSURANCE_ENABLED: '1',
        FLEET_COMPLIANCE_SYNC: '1',
        FLEET_RECOVERY_CREDENTIAL_SHA256: sha256Hex(Buffer.from(recovery)),
        FLEET_PIN_PEPPER: 'synthetic-ins-pepper-'.repeat(3),
        ...flags
      }
    }));
    return {
      db: await runtime.getD1Database('FLEET_DB'),
      r2: await runtime.getR2Bucket('FLEET_DOCUMENTS')
    };
  }

  // Flag disabled -> 404
  await startWorker({ FLEET_INSURANCE_ENABLED: '0' });
  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/insurance/summary`)).status, 404);
  await runtime.dispose();

  const { db, r2 } = await startWorker();
  for (const mig of [
    '0001_rehearsal.sql',
    '0002_pin.sql',
    '0003_sync_device.sql',
    '0004_invoice_jobs.sql',
    '0005_baseline.sql',
    '0006_baseline_projection.sql',
    '0007_baseline_ledger.sql',
    '0008_baseline_invoice_import.sql',
    '0009_invoice_replica_files.sql',
    '0010_baseline_document_links.sql',
    '0011_source_deltas.sql',
    '0012_initial_media_budget.sql',
    '0013_source_ledger.sql',
    '0014_invoice_handoff.sql',
    '0015_fleet_web_reads.sql',
    '0016_fleet_workspace_authority.sql',
    '0017_web_pin_sessions.sql',
    '0020_fleet_digital_folder.sql',
    '0021_fleet_insurance.sql'
  ]) {
    await applyMigrationFile(db, path.join('cloudflare-worker/hybrid-fleet/migrations', mig));
  }

  const epoch = (await db.prepare('SELECT epoch FROM fleet_rehearsal_state WHERE id=1').first()).epoch;
  const writerId = 'ins-sync-writer-00001';
  const writerSecret = 'W'.repeat(48);
  const writerToken = `${writerId}.${writerSecret}`;
  await db.batch([
    db.prepare('INSERT INTO fleet_sync_credentials(id, secret_sha256, scope, expires_at) VALUES(?,?,?,?)')
      .bind(writerId, sha256Hex(Buffer.from(writerSecret)), 'sync-read-write', Date.now() + 86400000),
    db.prepare('INSERT INTO fleet_baseline(id, epoch, manifest, verified_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, JSON.stringify({ sourceCursor: 1 }), Date.now()),
    db.prepare('INSERT INTO fleet_baseline_projection(id, epoch, state) VALUES(1, ?, ?)')
      .bind(epoch, 'verified'),
    db.prepare('INSERT INTO fleet_baseline_ledger(id, epoch, state, started_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, 'ready', new Date().toISOString()),
    db.prepare('INSERT INTO fleet_workspace_authority(id, epoch, credential_id, source_cursor, journal_cursor, applied_cursor, accepted_at) VALUES(1, ?, ?, 1, 0, 0, ?)')
      .bind(epoch, writerId, Date.now()),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeActive, bikeActive, '', 1, 0, JSON.stringify({ name: 'YMX 1234', currentKm: 10000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeGap, bikeGap, '', 1, 0, JSON.stringify({ name: 'KTE 5678', currentKm: 8000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeUnknown, bikeUnknown, '', 1, 0, JSON.stringify({ name: 'AAA 0001', currentKm: 2000 }))
  ]);

  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/insurance/summary`)).status, 401);

  await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/enroll`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recoveryCredential: recovery, pin })
  });
  const loginRes = await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/login`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin })
  });
  const { csrf } = await loginRes.json();
  const cookieHeader = loginRes.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.startsWith('__Host-fleetSession=')).join('; ');

  const webFetch = async (urlPath, init = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('Cookie', cookieHeader);
    let body = init.body;
    if (init.method && init.method !== 'GET') {
      if (!headers.has('Origin')) headers.set('Origin', origin);
      if (!headers.has('X-Fleet-CSRF')) headers.set('X-Fleet-CSRF', csrf);
    }
    if (body instanceof FormData) {
      const formReq = new Request(origin + urlPath, { method: init.method || 'POST', body });
      headers.set('Content-Type', formReq.headers.get('Content-Type'));
      body = await formReq.arrayBuffer();
    }
    return runtime.dispatchFetch(origin + urlPath, { ...init, headers, body });
  };

  // Extract preview (must NOT write to DB)
  const extractForm = new FormData();
  extractForm.set('machineId', bikeActive);
  extractForm.set('file', new File([policyPdf], 'policy.pdf', { type: 'application/pdf' }));
  const extractRes = await webFetch('/api/fleet-web/v1/insurance/extract', { method: 'POST', body: extractForm });
  assert.equal(extractRes.status, 200);
  const extractData = await extractRes.json();
  assert.equal(extractData.ok, true);
  assert.ok(extractData.warnings.some(w => w.code === 'plate_mismatch'));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fleet_insurance_policies').first()).n, 0);

  // Confirm & create active policy (covering today: 2026-12-01 .. 2026-12-31) with PDF
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens' }).format(new Date());
  const addDays = (ymd, delta) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
  };
  const startActive = addDays(today, -10);
  const endActive = addDays(today, 10); // expiring within 30 days!
  const renewalStart = addDays(endActive, 1);
  const renewalEnd = addDays(renewalStart, 180);

  const createForm = new FormData();
  createForm.set('operationId', 'op-ins-create-0001');
  createForm.set('machineId', bikeActive);
  createForm.set('insurer', 'INTERAMERICAN');
  createForm.set('policyNumber', 'POL-998877');
  createForm.set('plateOnPolicy', 'ZZZ 9999');
  createForm.set('startDate', startActive);
  createForm.set('endDate', endActive);
  createForm.set('costCents', '14550');
  createForm.set('extractionStatus', 'extracted_confirmed');
  createForm.set('file', new File([policyPdf], 'policy-active.pdf', { type: 'application/pdf' }));

  const createRes = await webFetch('/api/fleet-web/v1/insurance', { method: 'POST', body: createForm });
  assert.equal(createRes.status, 201);
  const created1 = await createRes.json();
  assert.equal(created1.policy.costCents, 14550);
  assert.ok(created1.policy.documentId);
  assert.ok(created1.policy.mismatchWarnings.some(w => w.code === 'plate_mismatch'));
  assert.equal(created1.coverage.machineStatus, 'expiring_soon');

  // Verify Digital Folder shows the policy PDF without duplicating bytes
  const folderDocs = await (await webFetch(`/api/fleet-web/v1/folder/documents?machineId=${bikeActive}`)).json();
  assert.equal(folderDocs.summary.byCategory.insurance, 1);
  assert.equal((await r2.list()).objects.length, 1);

  // Idempotent replay
  const replayCreate = await webFetch('/api/fleet-web/v1/insurance', { method: 'POST', body: createForm });
  assert.equal(replayCreate.status, 200);
  assert.equal((await replayCreate.json()).replayed, true);

  // Renew BEFORE expiry reusing same PDF via existingDocumentId (or new PDF) -> keeps old policy + transitions to active
  const renewRes = await webFetch('/api/fleet-web/v1/insurance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-ins-renew-0002',
      machineId: bikeActive,
      insurer: 'INTERAMERICAN',
      policyNumber: 'POL-998878',
      plateOnPolicy: 'YMX 1234',
      startDate: renewalStart,
      endDate: renewalEnd,
      costCents: null, // unknown cost must remain null!
      existingDocumentId: created1.policy.documentId
    })
  });
  assert.equal(renewRes.status, 201);
  const renewed = await renewRes.json();
  assert.equal(renewed.policy.costCents, null);
  assert.equal(renewed.coverage.policies.length, 2); // old policy preserved!
  assert.equal(renewed.coverage.activePolicy.id, created1.policy.id);
  assert.equal(renewed.coverage.upcomingPolicies.length, 1);
  assert.equal(renewed.coverage.renewedAhead, true);
  assert.equal(renewed.coverage.machineStatus, 'active');
  assert.equal((await r2.list()).objects.length, 1);

  // Manual correction on renewed policy
  const patchRes = await webFetch(`/api/fleet-web/v1/insurance/${renewed.policy.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-ins-patch-0003',
      expectedRevision: 1,
      costCents: 16200,
      notes: 'Χειροκίνητη διόρθωση κόστους'
    })
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.policy.costCents, 16200);
  assert.equal(patched.policy.manualFields.costCents, true);

  // Policy without PDF + expired + gap on bikeGap
  const expiredRes = await webFetch('/api/fleet-web/v1/insurance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-ins-exp-00004',
      machineId: bikeGap,
      insurer: 'ERGO',
      startDate: addDays(today, -60),
      endDate: addDays(today, -5),
      costCents: null
    })
  });
  assert.equal(expiredRes.status, 201);

  // Fleet summary counters and filters
  const summary = await (await webFetch('/api/fleet-web/v1/insurance/summary')).json();
  assert.equal(summary.basedOnRecordedDataOnly, true);
  assert.equal(summary.counters.active, 1);
  assert.equal(summary.counters.expired, 1);
  assert.equal(summary.counters.unknown, 1);
  assert.equal(summary.counters.withGaps, 1);

  const expiredOnly = await (await webFetch('/api/fleet-web/v1/insurance/summary?status=expired')).json();
  assert.equal(expiredOnly.machines.length, 1);
  assert.equal(expiredOnly.machines[0].machineId, bikeGap);

  // Cost export contract for #155: unknown cost stays null, never 0
  const costs = await exportInsuranceCosts(db);
  assert.equal(costs.length, 3);
  const unknownCostRow = costs.find(c => c.machineId === bikeGap);
  assert.equal(unknownCostRow.costCents, null);
  assert.equal(unknownCostRow.costKnown, false);

  // History detail
  const detail = await (await webFetch(`/api/fleet-web/v1/insurance/${renewed.policy.id}`)).json();
  assert.equal(detail.history.length, 2);

  // Compliance sync + Android replica + Backup/Restore verification
  const syncFetch = (urlPath, { method = 'GET', body } = {}) => {
    const headers = { Authorization: `Bearer ${writerToken}`, 'X-Fleet-Epoch': epoch };
    if (body) headers['Content-Type'] = 'application/json';
    return runtime.dispatchFetch(origin + urlPath, { method, headers, body: body ? JSON.stringify(body) : undefined });
  };
  const replicaDb = openComplianceReplica(path.join(tempDir, 'android-ins.sqlite'), epoch);
  const blobDir = path.join(tempDir, 'android-ins-blobs');
  const syncRes = await syncComplianceReplica({
    db: replicaDb,
    blobDir,
    epoch,
    pullDelta: async c => (await syncFetch(`/api/fleet-sync/v1/compliance-delta?cursor=${c}`)).json(),
    pullDocument: async sha => new Uint8Array(await (await syncFetch(`/api/fleet-sync/v1/compliance-document?sha256=${sha}`)).arrayBuffer()),
    ackCursor: async c => {
      const r = await syncFetch('/api/fleet-sync/v1/compliance-ack', { method: 'POST', body: { cursor: c } });
      assert.equal(r.status, 200);
    }
  });
  assert.ok(syncRes.applied >= 4);
  assert.equal(replicaDb.prepare('SELECT count(*) AS n FROM compliance_insurance_policies').get().n, 3);
  const offlinePdf = readOfflineCompliancePdf(replicaDb, blobDir, created1.policy.documentId);
  assert.deepEqual(offlinePdf.bytes, policyPdf);

  const backup = exportComplianceBackup(replicaDb, blobDir);
  const restoredDb = restoreComplianceBackup(
    backup,
    path.join(tempDir, 'restored-ins.sqlite'),
    path.join(tempDir, 'restored-ins-blobs')
  );
  assert.equal(restoredDb.prepare('SELECT count(*) AS n FROM compliance_insurance_policies').get().n, 3);
  restoredDb.close();
  replicaDb.close();

  console.log('PASS Fleet Insurance (#152): coverage engine, transitions, gaps/overlaps, free PDF extract, dedup, manual edits, costs contract & sync/restore.');
} finally {
  if (runtime) await runtime.dispose().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
