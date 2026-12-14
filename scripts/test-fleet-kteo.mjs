import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { analyzeMachineKteo, exportKteoCosts } from '../cloudflare-worker/hybrid-fleet/kteo/kteo-status.js';
import { extractKteoFromPdfBytes } from '../cloudflare-worker/hybrid-fleet/kteo/kteo-extract.js';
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

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-kteo-test-'));
const origin = 'https://hybrid-kteo.fixture.invalid';
const recovery = 'K'.repeat(43);
const pin = '8246';
const bikeRequired = randomUUID();
const bikeExempt = randomUUID();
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
  // 1. Pure domain semantics: unknown != compliant, not_required, and ZERO legal deadline guessing
  const unknownAnalysis = analyzeMachineKteo({ requirementStatus: 'unknown' }, []);
  assert.equal(unknownAnalysis.machineStatus, 'unknown');
  assert.equal(unknownAnalysis.compliant, false);
  assert.equal(unknownAnalysis.legalDeadlineEstimated, false);

  const exemptAnalysis = analyzeMachineKteo({ requirementStatus: 'not_required', reason: '50cc moped' }, []);
  assert.equal(exemptAnalysis.machineStatus, 'not_required');
  assert.equal(exemptAnalysis.compliant, true);

  const noNextDueAnalysis = analyzeMachineKteo(
    { requirementStatus: 'required' },
    [{ id: 'k1', inspectionDate: '2026-05-01', nextDueDate: null, resultStatus: 'passed', archived: false }]
  );
  assert.equal(noNextDueAnalysis.machineStatus, 'next_due_unknown');
  assert.equal(noNextDueAnalysis.compliant, false);
  assert.equal(noNextDueAnalysis.legalDeadlineEstimated, false);

  // 2. PDF extraction: extracts explicit nextDueDate when printed, emits warning (and null) when omitted
  const pdfWithoutNextDue = await makeTextPdf([
    'KTEO INSPECTION REPORT',
    'Station: AUTOTEST ATHENS',
    'Certificate No: KTEO-5544',
    'Plate: YMX 1234',
    'Inspection Date: 10/11/2026',
    'Fee: 35,00 EUR'
  ]);
  const extNoNext = await extractKteoFromPdfBytes(pdfWithoutNextDue, { name: 'YMX 1234', plateKey: 'YMX1234' });
  assert.equal(extNoNext.ok, true);
  assert.equal(extNoNext.fields.inspectionDate, '2026-11-10');
  assert.equal(extNoNext.fields.nextDueDate, null); // NEVER guessed!
  assert.equal(extNoNext.fields.costCents, 3500);
  assert.ok(extNoNext.warnings.some(w => w.code === 'next_due_not_found'));

  const pdfWithNextDue = await makeTextPdf([
    'KTEO INSPECTION REPORT',
    'Plate: ABZ 9999',
    'Inspection Date: 10/11/2026',
    'Next Inspection: 10/11/2028',
    'Fee: 35,00 EUR'
  ]);
  const extWithNext = await extractKteoFromPdfBytes(pdfWithNextDue, { name: 'YMX 1234', plateKey: 'YMX1234' });
  assert.equal(extWithNext.fields.nextDueDate, '2028-11-10');
  assert.ok(extWithNext.warnings.some(w => w.code === 'plate_mismatch'));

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
      d1Databases: { FLEET_DB: 'fleet-kteo-db' },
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
        FLEET_KTEO_ENABLED: '1',
        FLEET_COMPLIANCE_SYNC: '1',
        FLEET_RECOVERY_CREDENTIAL_SHA256: sha256Hex(Buffer.from(recovery)),
        FLEET_PIN_PEPPER: 'synthetic-kteo-pepper-'.repeat(3),
        ...flags
      }
    }));
    return {
      db: await runtime.getD1Database('FLEET_DB'),
      r2: await runtime.getR2Bucket('FLEET_DOCUMENTS')
    };
  }

  await startWorker({ FLEET_KTEO_ENABLED: '0' });
  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/kteo/summary`)).status, 404);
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
    '0022_fleet_kteo.sql'
  ]) {
    await applyMigrationFile(db, path.join('cloudflare-worker/hybrid-fleet/migrations', mig));
  }

  const epoch = (await db.prepare('SELECT epoch FROM fleet_rehearsal_state WHERE id=1').first()).epoch;
  const writerId = 'kteo-sync-writer-0001';
  const writerSecret = 'K'.repeat(48);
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
      .bind('machine', bikeRequired, bikeRequired, '', 1, 0, JSON.stringify({ name: 'YMX 1234', currentKm: 14000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeExempt, bikeExempt, '', 1, 0, JSON.stringify({ name: 'MOP 0050', currentKm: 4000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeUnknown, bikeUnknown, '', 1, 0, JSON.stringify({ name: 'UNK 9000', currentKm: 7000 }))
  ]);

  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/kteo/summary`)).status, 401);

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

  // Mark bikeExempt as not_required
  const exemptRes = await webFetch('/api/fleet-web/v1/kteo/requirement', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-kteo-req-00001',
      machineId: bikeExempt,
      requirementStatus: 'not_required',
      reason: 'Μοτοποδήλατο 50cc — δεν απαιτείται ΚΤΕΟ',
      expectedRevision: 0
    })
  });
  assert.equal(exemptRes.status, 200);
  assert.equal((await exemptRes.json()).status.machineStatus, 'not_required');

  // Create old KTEO record (without nextDueDate -> never guessed!) with PDF upload
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens' }).format(new Date());
  const addDays = (ymd, delta) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
  };

  const form1 = new FormData();
  form1.set('operationId', 'op-kteo-rec-00002');
  form1.set('machineId', bikeRequired);
  form1.set('inspectionDate', addDays(today, -365));
  form1.set('stationName', 'AUTOTEST ATHENS');
  form1.set('certificateNumber', 'KTEO-5544');
  form1.set('costCents', '3500');
  form1.set('file', new File([pdfWithoutNextDue], 'kteo-1.pdf', { type: 'application/pdf' }));
  const rec1Res = await webFetch('/api/fleet-web/v1/kteo', { method: 'POST', body: form1 });
  assert.equal(rec1Res.status, 201);
  const rec1 = await rec1Res.json();
  assert.equal(rec1.record.nextDueDate, null);
  assert.equal(rec1.status.machineStatus, 'next_due_unknown');
  assert.equal(rec1.status.compliant, false);

  // Add newer KTEO record with explicit nextDueDate due in 10 days -> keeps history!
  const dueSoonDate = addDays(today, 10);
  const rec2Res = await webFetch('/api/fleet-web/v1/kteo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-kteo-rec-00003',
      machineId: bikeRequired,
      inspectionDate: today,
      nextDueDate: dueSoonDate,
      stationName: 'KTEO HELLAS',
      costCents: null,
      existingDocumentId: rec1.record.documentId
    })
  });
  assert.equal(rec2Res.status, 201);
  const rec2 = await rec2Res.json();
  assert.equal(rec2.status.records.length, 2);
  assert.equal(rec2.status.machineStatus, 'due_soon');
  assert.equal(rec2.status.daysRemaining, 10);
  assert.equal((await r2.list()).objects.length, 1);

  // Manual correction on rec2
  const patchRes = await webFetch(`/api/fleet-web/v1/kteo/${rec2.record.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-kteo-patch-0004',
      expectedRevision: 1,
      nextDueDate: addDays(today, 90),
      costCents: 4000
    })
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.status.machineStatus, 'valid');
  assert.equal(patched.record.manualFields.nextDueDate, true);

  // Fleet summary
  const summary = await (await webFetch('/api/fleet-web/v1/kteo/summary')).json();
  assert.equal(summary.legalDeadlineEstimated, false);
  assert.equal(summary.counters.valid, 1);
  assert.equal(summary.counters.notRequired, 1);
  assert.equal(summary.counters.unknown, 1);

  // Cost export contract for #155
  const costs = await exportKteoCosts(db);
  assert.equal(costs.length, 2);

  // Sync + Backup/Restore verification
  const syncFetch = (urlPath, { method = 'GET', body } = {}) => {
    const headers = { Authorization: `Bearer ${writerToken}`, 'X-Fleet-Epoch': epoch };
    if (body) headers['Content-Type'] = 'application/json';
    return runtime.dispatchFetch(origin + urlPath, { method, headers, body: body ? JSON.stringify(body) : undefined });
  };
  const replicaDb = openComplianceReplica(path.join(tempDir, 'android-kteo.sqlite'), epoch);
  const blobDir = path.join(tempDir, 'android-kteo-blobs');
  await syncComplianceReplica({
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
  assert.equal(replicaDb.prepare('SELECT count(*) AS n FROM compliance_kteo_settings').get().n, 1);
  assert.equal(replicaDb.prepare('SELECT count(*) AS n FROM compliance_kteo_records').get().n, 2);
  assert.deepEqual(readOfflineCompliancePdf(replicaDb, blobDir, rec1.record.documentId).bytes, pdfWithoutNextDue);

  const backup = exportComplianceBackup(replicaDb, blobDir);
  const restoredDb = restoreComplianceBackup(
    backup,
    path.join(tempDir, 'restored-kteo.sqlite'),
    path.join(tempDir, 'restored-kteo-blobs')
  );
  assert.equal(restoredDb.prepare('SELECT count(*) AS n FROM compliance_kteo_records').get().n, 2);
  restoredDb.close();
  replicaDb.close();

  console.log('PASS Fleet KTEO (#153): unknown/not_required semantics, zero deadline guessing, history, dedup, manual edits, costs & sync/restore.');
} finally {
  if (runtime) await runtime.dispose().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
