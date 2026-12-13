import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { extractPdfTextFree } from '../cloudflare-worker/hybrid-fleet/documents/pdf-text-extract.js';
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

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-folder-test-'));
const origin = 'https://hybrid-folder.fixture.invalid';
const recovery = 'R'.repeat(43);
const pin = '4917';
const bikeAlpha = randomUUID();
const bikeBeta = randomUUID();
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

async function makeBlankScannedPdf() {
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
      d1Databases: { FLEET_DB: 'fleet-folder-db' },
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
        FLEET_COMPLIANCE_SYNC: '1',
        FLEET_RECOVERY_CREDENTIAL_SHA256: sha256Hex(Buffer.from(recovery)),
        FLEET_PIN_PEPPER: 'synthetic-folder-pepper-'.repeat(3),
        ...flags
      }
    }));
    return {
      db: await runtime.getD1Database('FLEET_DB'),
      r2: await runtime.getR2Bucket('FLEET_DOCUMENTS')
    };
  }

  // 1. Check disabled flag behavior first
  await startWorker({ FLEET_DIGITAL_FOLDER: '0', FLEET_COMPLIANCE_SYNC: '0' });
  const disabledRes = await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/folder/documents?machineId=bike-1`);
  assert.equal(disabledRes.status, 404);
  await runtime.dispose();

  // 2. Start enabled worker and apply migrations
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
    '0020_fleet_digital_folder.sql'
  ]) {
    await applyMigrationFile(db, path.join('cloudflare-worker/hybrid-fleet/migrations', mig));
  }

  const epoch = (await db.prepare('SELECT epoch FROM fleet_rehearsal_state WHERE id=1').first()).epoch;
  const writerId = 'folder-sync-writer-0001';
  const writerSecret = 'S'.repeat(48);
  const readerId = 'folder-sync-reader-0001';
  const readerSecret = 'R'.repeat(48);
  const writerToken = `${writerId}.${writerSecret}`;
  const readerToken = `${readerId}.${readerSecret}`;

  await db.batch([
    db.prepare('INSERT INTO fleet_sync_credentials(id, secret_sha256, scope, expires_at) VALUES(?,?,?,?)')
      .bind(writerId, sha256Hex(Buffer.from(writerSecret)), 'sync-read-write', Date.now() + 86400000),
    db.prepare('INSERT INTO fleet_sync_credentials(id, secret_sha256, scope, expires_at) VALUES(?,?,?,?)')
      .bind(readerId, sha256Hex(Buffer.from(readerSecret)), 'sync-read', Date.now() + 86400000),
    db.prepare('INSERT INTO fleet_baseline(id, epoch, manifest, verified_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, JSON.stringify({ sourceCursor: 1 }), Date.now()),
    db.prepare('INSERT INTO fleet_baseline_projection(id, epoch, state) VALUES(1, ?, ?)')
      .bind(epoch, 'verified'),
    db.prepare('INSERT INTO fleet_baseline_ledger(id, epoch, state, started_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, 'ready', new Date().toISOString()),
    db.prepare('INSERT INTO fleet_workspace_authority(id, epoch, credential_id, source_cursor, journal_cursor, applied_cursor, accepted_at) VALUES(1, ?, ?, 1, 0, 0, ?)')
      .bind(epoch, writerId, Date.now()),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeAlpha, bikeAlpha, '', 1, 0, JSON.stringify({ name: 'YMX 1234', brand: 'Yamaha', model: 'Crypton', currentKm: 12000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeBeta, bikeBeta, '', 1, 0, JSON.stringify({ name: 'KTE 5678', brand: 'Honda', model: 'Supra', currentKm: 5000 }))
  ]);

  // 3. Verify unauthorized access is rejected before login
  const unauthDocs = await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/folder/documents?machineId=${bikeAlpha}`);
  assert.equal(unauthDocs.status, 401);
  const unauthSync = await runtime.dispatchFetch(`${origin}/api/fleet-sync/v1/compliance-state`);
  assert.equal(unauthSync.status, 401);

  // Enroll & login PIN session
  const enrollRes = await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/enroll`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recoveryCredential: recovery, pin })
  });
  assert.equal(enrollRes.status, 200);

  const loginRes = await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/login`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin })
  });
  assert.equal(loginRes.status, 200);
  const { csrf } = await loginRes.json();
  const cookieHeader = loginRes.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => c.startsWith('__Host-fleetSession=')).join('; ');
  assert.ok(cookieHeader.includes('__Host-fleetSession='));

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

  // 4. PDF extraction unit checks
  const registrationPdf = await makeTextPdf(['ADEIA KYKLOFORIAS', 'Plate: YMX 1234', 'Date: 15/01/2026']);
  const regSha = sha256Hex(registrationPdf);
  const extractedText = await extractPdfTextFree(registrationPdf);
  assert.equal(extractedText.ok, true);
  assert.ok(extractedText.text.includes('YMX 1234'));

  const scannedPdf = await makeBlankScannedPdf();
  const scannedRes = await extractPdfTextFree(scannedPdf);
  assert.equal(scannedRes.ok, false);
  assert.equal(scannedRes.reason, 'pdf_text_unavailable_or_scanned');

  // 5. Reject CSRF missing, non-PDF bytes, bad digest, and invalid date
  const noCsrfForm = new FormData();
  noCsrfForm.set('file', new File([registrationPdf], 'reg.pdf', { type: 'application/pdf' }));
  const noCsrfReq = new Request(`${origin}/api/fleet-web/v1/folder/documents`, { method: 'POST', body: noCsrfForm });
  const noCsrfRes = await runtime.dispatchFetch(noCsrfReq.url, {
    method: 'POST',
    headers: { Cookie: cookieHeader, Origin: origin, 'Content-Type': noCsrfReq.headers.get('Content-Type') },
    body: await noCsrfReq.arrayBuffer()
  });
  assert.equal(noCsrfRes.status, 403);

  const badBytesForm = new FormData();
  badBytesForm.set('operationId', 'op-bad-bytes-00001');
  badBytesForm.set('machineId', bikeAlpha);
  badBytesForm.set('category', 'registration');
  badBytesForm.set('title', 'Bad File');
  badBytesForm.set('file', new File([Buffer.from('not a pdf at all')], 'fake.pdf', { type: 'application/pdf' }));
  assert.equal((await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: badBytesForm })).status, 422);

  const badDigestForm = new FormData();
  badDigestForm.set('operationId', 'op-bad-digest-0001');
  badDigestForm.set('machineId', bikeAlpha);
  badDigestForm.set('category', 'registration');
  badDigestForm.set('title', 'Bad Digest');
  badDigestForm.set('sha256', '0'.repeat(64));
  badDigestForm.set('file', new File([registrationPdf], 'reg.pdf', { type: 'application/pdf' }));
  assert.equal((await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: badDigestForm })).status, 422);

  // 6. Upload real PDF for bike-alpha (registration)
  const form1 = new FormData();
  form1.set('operationId', 'op-doc-create-0001');
  form1.set('machineId', bikeAlpha);
  form1.set('category', 'registration');
  form1.set('title', 'Άδεια Κυκλοφορίας');
  form1.set('documentDate', '2026-01-15');
  form1.set('notes', 'Πρωτότυπο έγγραφο');
  form1.set('sha256', regSha);
  form1.set('file', new File([registrationPdf], '../unsafe/άδεια.pdf', { type: 'application/pdf' }));

  const create1Res = await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: form1 });
  assert.equal(create1Res.status, 201);
  const create1 = await create1Res.json();
  assert.equal(create1.saved, true);
  assert.equal(create1.replayed, false);
  assert.equal(create1.deduplicatedBytes, false);
  assert.equal(create1.document.sha256, regSha);
  assert.equal(create1.document.originalFilename, 'άδεια.pdf');
  assert.equal(create1.document.revision, 1);

  // Idempotent replay with same operationId + payload
  const replay1Res = await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: form1 });
  assert.equal(replay1Res.status, 200);
  const replay1 = await replay1Res.json();
  assert.equal(replay1.replayed, true);
  assert.equal(replay1.document.id, create1.document.id);

  // Conflict when same operationId reused with different title
  const conflictForm = new FormData();
  conflictForm.set('operationId', 'op-doc-create-0001');
  conflictForm.set('machineId', bikeAlpha);
  conflictForm.set('category', 'registration');
  conflictForm.set('title', 'Άλλος Τίτλος');
  conflictForm.set('file', new File([registrationPdf], 'άδεια.pdf', { type: 'application/pdf' }));
  assert.equal((await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: conflictForm })).status, 409);

  // 7. Deduplication without losing associations: upload identical bytes to bike-beta & link existingDocumentId on bike-alpha
  const form2 = new FormData();
  form2.set('operationId', 'op-doc-create-0002');
  form2.set('machineId', bikeBeta);
  form2.set('category', 'other');
  form2.set('title', 'Κοινό Έντυπο');
  form2.set('file', new File([registrationPdf], 'copy.pdf', { type: 'application/pdf' }));
  const create2Res = await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: form2 });
  assert.equal(create2Res.status, 201);
  const create2 = await create2Res.json();
  assert.equal(create2.deduplicatedBytes, true);
  assert.equal(create2.document.sha256, regSha);
  assert.notEqual(create2.document.id, create1.document.id);

  // Reuse existingDocumentId on same machine vs cross-machine rejection
  const crossMachineRes = await webFetch('/api/fleet-web/v1/folder/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-doc-cross-0003',
      machineId: bikeBeta,
      category: 'purchase',
      title: 'Cross-machine attempt',
      existingDocumentId: create1.document.id
    })
  });
  assert.equal(crossMachineRes.status, 409);

  const linkSameMachineRes = await webFetch('/api/fleet-web/v1/folder/documents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-doc-link-0004',
      machineId: bikeAlpha,
      category: 'purchase',
      title: 'Συσχετισμένο Παραστατικό',
      existingDocumentId: create1.document.id
    })
  });
  assert.equal(linkSameMachineRes.status, 201);
  const linkDoc = await linkSameMachineRes.json();
  assert.equal(linkDoc.deduplicatedBytes, true);
  assert.equal((await r2.list()).objects.length, 1);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fleet_document_blobs').first()).n, 1);

  // 8. View (inline) & Download (attachment) + tamper protection
  const viewRes = await webFetch(create1.document.viewUrl);
  assert.equal(viewRes.status, 200);
  assert.equal(viewRes.headers.get('Content-Type'), 'application/pdf');
  assert.equal(viewRes.headers.get('X-Fleet-Sha256'), regSha);
  assert.ok(viewRes.headers.get('Content-Disposition').startsWith('inline;'));
  assert.deepEqual(new Uint8Array(await viewRes.arrayBuffer()), registrationPdf);

  const dlRes = await webFetch(create1.document.downloadUrl);
  assert.equal(dlRes.status, 200);
  assert.ok(dlRes.headers.get('Content-Disposition').startsWith('attachment;'));
  assert.deepEqual(new Uint8Array(await dlRes.arrayBuffer()), registrationPdf);

  // 9. Update metadata, CAS check, Archive & Restore with full history
  const patchRes = await webFetch(`/api/fleet-web/v1/folder/documents/${create1.document.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-doc-patch-0005',
      expectedRevision: 1,
      title: 'Άδεια Κυκλοφορίας (Ενημερωμένη)',
      notes: 'Διορθωμένη σημείωση'
    })
  });
  assert.equal(patchRes.status, 200);
  assert.equal((await patchRes.json()).document.revision, 2);

  // Stale revision rejected
  const stalePatch = await webFetch(`/api/fleet-web/v1/folder/documents/${create1.document.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'op-doc-stale-0006',
      expectedRevision: 1,
      title: 'Stale'
    })
  });
  assert.equal(stalePatch.status, 409);

  // Archive & Restore
  const archRes = await webFetch(`/api/fleet-web/v1/folder/documents/${create1.document.id}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId: 'op-doc-arch-0007', expectedRevision: 2, reason: 'Αντικατάσταση' })
  });
  assert.equal(archRes.status, 200);
  assert.equal((await archRes.json()).document.archived, true);

  const activeList = await (await webFetch(`/api/fleet-web/v1/folder/documents?machineId=${bikeAlpha}`)).json();
  assert.equal(activeList.summary.activeCount, 1);
  assert.equal(activeList.summary.archivedCount, 1);

  const restoreRes = await webFetch(`/api/fleet-web/v1/folder/documents/${create1.document.id}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operationId: 'op-doc-rest-0008', expectedRevision: 3, reason: 'Επαναφορά' })
  });
  assert.equal(restoreRes.status, 200);
  assert.equal((await restoreRes.json()).document.archived, false);

  const detail = await (await webFetch(`/api/fleet-web/v1/folder/documents/${create1.document.id}`)).json();
  assert.equal(detail.history.length, 4);
  assert.deepEqual(detail.history.map(h => h.action), ['restored', 'archived', 'updated', 'created']);

  // 10. Compliance Sync & Android Replica / Offline / Backup & Restore proof
  const syncFetch = (urlPath, { token = readerToken, method = 'GET', body } = {}) => {
    const headers = { Authorization: `Bearer ${token}`, 'X-Fleet-Epoch': epoch };
    if (body) headers['Content-Type'] = 'application/json';
    return runtime.dispatchFetch(origin + urlPath, { method, headers, body: body ? JSON.stringify(body) : undefined });
  };

  // Unreferenced sha256 rejected
  assert.equal((await syncFetch(`/api/fleet-sync/v1/compliance-document?sha256=${'a'.repeat(64)}`)).status, 404);
  // Read-only credential cannot ACK
  assert.equal((await syncFetch('/api/fleet-sync/v1/compliance-ack', {
    token: readerToken, method: 'POST', body: { cursor: 1 }
  })).status, 403);

  const replicaDbPath = path.join(tempDir, 'android-replica.sqlite');
  const replicaBlobDir = path.join(tempDir, 'android-blobs');
  const replicaDb = openComplianceReplica(replicaDbPath, epoch);

  const syncResult = await syncComplianceReplica({
    db: replicaDb,
    blobDir: replicaBlobDir,
    epoch,
    pullDelta: async cursor => {
      const r = await syncFetch(`/api/fleet-sync/v1/compliance-delta?cursor=${cursor}`);
      assert.equal(r.status, 200);
      return r.json();
    },
    pullDocument: async sha => {
      const r = await syncFetch(`/api/fleet-sync/v1/compliance-document?sha256=${sha}`);
      assert.equal(r.status, 200);
      return new Uint8Array(await r.arrayBuffer());
    },
    ackCursor: async cursor => {
      const r = await syncFetch('/api/fleet-sync/v1/compliance-ack', {
        token: writerToken, method: 'POST', body: { cursor }
      });
      assert.equal(r.status, 200);
    }
  });
  assert.equal(syncResult.applied, 6);
  assert.equal(syncResult.cursor, 6);

  const syncState = await (await syncFetch('/api/fleet-sync/v1/compliance-state')).json();
  assert.equal(syncState.headCursor, 6);
  assert.equal(syncState.ackedCursor, 6);

  // Offline local read when Cloud is unavailable
  const offlineFile = readOfflineCompliancePdf(replicaDb, replicaBlobDir, create1.document.id);
  assert.deepEqual(offlineFile.bytes, registrationPdf);

  // Backup export & isolated restore verification
  const backup = exportComplianceBackup(replicaDb, replicaBlobDir);
  const restoredDb = restoreComplianceBackup(
    backup,
    path.join(tempDir, 'restored.sqlite'),
    path.join(tempDir, 'restored-blobs')
  );
  const restoredOffline = readOfflineCompliancePdf(restoredDb, path.join(tempDir, 'restored-blobs'), create1.document.id);
  assert.deepEqual(restoredOffline.bytes, registrationPdf);
  assert.equal(restoredDb.prepare('SELECT count(*) AS n FROM compliance_documents').get().n, 3);
  restoredDb.close();
  replicaDb.close();

  // Fail-closed check: tampered R2 object rejects read with 503
  await r2.put('sha256/' + regSha, Buffer.from('%PDF-1.4\nTampered\n%%EOF'), {
    httpMetadata: { contentType: 'application/pdf' }
  });
  const tamperedRead = await webFetch(create1.document.downloadUrl);
  assert.equal(tamperedRead.status, 503);

  console.log('PASS Fleet Digital Folder (#151): R2/D1 upload, dedup, SHA-256 tamper protection, history, sync ACK, offline read & backup restore.');
} finally {
  if (runtime) await runtime.dispose().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
