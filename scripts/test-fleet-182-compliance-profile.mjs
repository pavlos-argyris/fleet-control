import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { extractRegistrationFromText } from '../cloudflare-worker/hybrid-fleet/documents/registration-extract.js';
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

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-182-comp-'));
const origin = 'https://hybrid-182-comp.fixture.invalid';
const recovery = 'C'.repeat(43);
const pin = '8214';
const bikeAlpha = randomUUID();
const bikeBeta = randomUUID();
const bikeGamma = randomUUID();
const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

async function makeMultiPageRegistrationPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  p1.drawText('(A) Registration: ABE 123', { x: 48, y: 780, size: 12, font });
  p1.drawText('(B) First Registration: 15/03/2023', { x: 48, y: 760, size: 12, font });
  p1.drawText('(D.1) Make: YAMAHA', { x: 48, y: 740, size: 12, font });
  p1.drawText('(D.3) Model: CRYPTON S 115', { x: 48, y: 720, size: 12, font });
  p1.drawText('(E) VIN: JYA12345678901234', { x: 48, y: 700, size: 12, font });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('(P.1) Capacity: 114 cc', { x: 48, y: 780, size: 12, font });
  p2.drawText('(P.2) Power: 7.0 kW', { x: 48, y: 760, size: 12, font });
  p2.drawText('(P.3) Fuel: PETROL', { x: 48, y: 740, size: 12, font });
  p2.drawText('(R) Color: BLUE', { x: 48, y: 720, size: 12, font });
  p2.drawText('(S.1) Seats: 2', { x: 48, y: 700, size: 12, font });
  p2.drawText('(C.1) Holder: SYNTHETIC FLEET OWNER', { x: 48, y: 680, size: 12, font });
  p2.drawText('(J) Category: L3e', { x: 48, y: 660, size: 12, font });
  p2.drawText('(G) 105 kg', { x: 48, y: 640, size: 12, font });
  return new Uint8Array(await doc.save());
}

function makeScannedImageOnlyPdf() {
  // Minimal valid PDF containing an image XObject and zero text operators
  const stream = 'q 100 0 0 100 0 0 cm /Im0 Do Q';
  const body = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >> endobj\n4 0 obj << /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\x80\nendstream\nendobj\n5 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF`;
  return new TextEncoder().encode(body);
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
  // 1. Unit check Greek registration extraction + low-confidence + plate mismatch
  const greekSample = [
    '(A) Αρ. Κυκλοφορίας: ΑΒΕ 123',
    '(B) Ημ. 1ης Κυκλοφορίας: 10/04/2022',
    '(D.1) Μάρκα: YAMAHA',
    '(D.3) Μοντέλο: T115',
    '(E) Αρ. Πλαισίου: MHY12345678900001',
    '(P.1) Κυβισμός: 114 cc',
    '(P.3) Καύσιμο: Βενζίνη',
    '(R) Χρώμα: Μπλε',
    '(S.1) Θέσεις: 2',
    '(C.1) Κάτοχος: ΣΥΝΘΕΤΙΚΟΣ ΙΔΙΟΚΤΗΤΗΣ'
  ].join('\n');
  const regParsed = extractRegistrationFromText(greekSample, { name: 'ΖΧΜ 999' });
  assert.equal(regParsed.fields.plateOnLicense.value, 'ΑΒΕ 123');
  assert.equal(regParsed.fields.make.value, 'YAMAHA');
  assert.equal(regParsed.fields.displacementCc.value, 114);
  assert.equal(regParsed.fields.firstRegistrationDate.value, '2022-04-10');
  assert.equal(regParsed.fields.seats.value, 2);
  assert.ok(regParsed.warnings.some(w => w.code === 'plate_mismatch'));

  // 2. Worker integration: ONLY apply migrations up to 0019 + 0024 to verify ensureFleetNextSchema cold-start self-init!
  const compiled = await build({
    entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral'
  });

  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: compiled.outputFiles[0].text,
    compatibilityDate: '2026-09-05',
    d1Databases: { FLEET_DB: 'fleet-182-comp-db' },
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
      FLEET_PIN_PEPPER: 'synthetic-182-comp-pepper-'.repeat(3)
    }
  }));

  const db = await runtime.getD1Database('FLEET_DB');
  for (const mig of [
    '0001_rehearsal.sql', '0002_pin.sql', '0003_sync_device.sql', '0004_invoice_jobs.sql',
    '0005_baseline.sql', '0006_baseline_projection.sql', '0007_baseline_ledger.sql',
    '0008_baseline_invoice_import.sql', '0009_invoice_replica_files.sql', '0010_baseline_document_links.sql',
    '0011_source_deltas.sql', '0012_initial_media_budget.sql', '0013_source_ledger.sql',
    '0014_invoice_handoff.sql', '0015_fleet_web_reads.sql', '0016_fleet_workspace_authority.sql',
    '0017_web_pin_sessions.sql', '0024_fleet_maintenance_and_invoice_resolution.sql'
  ]) {
    await applyMigrationFile(db, path.join('cloudflare-worker/hybrid-fleet/migrations', mig));
  }

  const epoch = (await db.prepare('SELECT epoch FROM fleet_rehearsal_state WHERE id=1').first()).epoch;
  const syncSecret = 'S'.repeat(48);
  const syncSecretHash = sha256Hex(Buffer.from(syncSecret));
  const writerId = 'comp-sync-writer-01';

  await db.batch([
    db.prepare('INSERT INTO fleet_sync_credentials(id, secret_sha256, scope, expires_at) VALUES(?,?,?,?)')
      .bind(writerId, syncSecretHash, 'sync-read-write', Date.now() + 86400000),
    db.prepare('INSERT INTO fleet_baseline(id, epoch, manifest, verified_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, JSON.stringify({ sourceCursor: 1 }), Date.now()),
    db.prepare('INSERT INTO fleet_baseline_projection(id, epoch, state) VALUES(1, ?, ?)')
      .bind(epoch, 'verified'),
    db.prepare('INSERT INTO fleet_baseline_ledger(id, epoch, state, started_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, 'ready', new Date().toISOString()),
    db.prepare('INSERT INTO fleet_workspace_authority(id, epoch, credential_id, source_cursor, journal_cursor, applied_cursor, accepted_at) VALUES(1, ?, ?, 1, 0, 0, ?)')
      .bind(epoch, writerId, Date.now()),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeAlpha, bikeAlpha, '', 1, 0, JSON.stringify({ name: 'ΑΒΕ 123', currentKm: 12000, lastServiceKm: 11000, intervalKm: 3000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeBeta, bikeBeta, '', 1, 0, JSON.stringify({ name: 'ΔΕΖ 456', currentKm: 8000, lastServiceKm: 7000, intervalKm: 3000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeGamma, bikeGamma, '', 1, 0, JSON.stringify({ name: 'ΝΟΡ 124', currentKm: 4000, lastServiceKm: 3000, intervalKm: 3000 }))
  ]);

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
    } else if (body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return runtime.dispatchFetch(origin + urlPath, { ...init, headers, body });
  };

  // Auto-init check: first call to /api/fleet-web/v1/folder/completeness succeeds without 0020-0023/0025 SQL applied!
  const compInit = await webFetch('/api/fleet-web/v1/folder/completeness');
  assert.equal(compInit.status, 200);
  const compInitData = await compInit.json();
  assert.equal(compInitData.totalMachines, 3);
  assert.equal(compInitData.summary.registration.completeCount, 0);

  // 3. Multi-page Registration PDF upload + extraction + confirm profile + syncToMachineCard via applyFleetEdit
  const regPdf = await makeMultiPageRegistrationPdf();
  const upForm = new FormData();
  upForm.append('operationId', 'op-182-reg-up-0001');
  upForm.append('machineId', bikeAlpha);
  upForm.append('category', 'registration');
  upForm.append('title', 'Άδεια κυκλοφορίας');
  upForm.append('file', new Blob([regPdf], { type: 'application/pdf' }), 'adeia-abg123.pdf');
  const upRes = await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: upForm });
  assert.equal(upRes.status, 201);
  const regDocId = (await upRes.json()).document.id;

  const extRes = await webFetch(`/api/fleet-web/v1/vehicles/${bikeAlpha}/registration/extract`, {
    method: 'POST',
    body: JSON.stringify({ documentId: regDocId })
  });
  assert.equal(extRes.status, 200);
  const extData = await extRes.json();
  assert.equal(extData.ok, true);
  assert.equal(extData.pageCount, 2);
  assert.equal(extData.fields.make.value, 'YAMAHA');
  assert.equal(extData.fields.model.value, 'CRYPTON S 115');
  assert.equal(extData.fields.vin.value, 'JYA12345678901234');
  assert.equal(extData.fields.displacementCc.value, 114);
  assert.equal(extData.fields.color.value, 'BLUE');

  // Save confirmed profile
  const saveProfRes = await webFetch(`/api/fleet-web/v1/vehicles/${bikeAlpha}/profile`, {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-182-prof-save-01',
      expectedRevision: 0,
      plateOnLicense: 'ΑΒΕ 123',
      make: 'YAMAHA',
      model: 'CRYPTON S 115',
      displacementCc: 114,
      vin: 'JYA12345678901234',
      firstRegistrationDate: '2023-03-15',
      fuel: 'PETROL',
      powerKw: '7.0 kW',
      color: 'BLUE',
      seats: 2,
      holderName: 'SYNTHETIC FLEET OWNER',
      categoryCode: 'L3e',
      registrationDocumentId: regDocId,
      fromRegistrationReview: true,
      extractionStatus: 'extracted_confirmed',
      syncToMachineCard: true
    })
  });
  assert.equal(saveProfRes.status, 200);

  // Verify applyFleetEdit updated fleet_records AND fleet_mutations!
  const mRowAfter = await db.prepare("SELECT revision, data FROM fleet_records WHERE kind='machine' AND machine_id=?").bind(bikeAlpha).first();
  assert.equal(mRowAfter.revision, 2);
  assert.equal(JSON.parse(mRowAfter.data).brand, 'YAMAHA');
  assert.equal(JSON.parse(mRowAfter.data).model, 'CRYPTON S 115');
  const mutRow = await db.prepare("SELECT kind, machine_id FROM fleet_mutations WHERE machine_id=?").bind(bikeAlpha).first();
  assert.equal(mutRow.kind, 'machine');

  // Verify blank value does NOT overwrite existing non-empty fields!
  const blankUpdateRes = await webFetch(`/api/fleet-web/v1/vehicles/${bikeAlpha}/profile`, {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-182-prof-blank-2',
      expectedRevision: 1,
      make: '',
      color: ''
    })
  });
  assert.equal(blankUpdateRes.status, 200);
  assert.equal((await blankUpdateRes.json()).profile.make, 'YAMAHA');

  // Verify plate & VIN change blocked without explicit confirmation AND VIN collision blocked across active machines!
  const vinChangeBlocked = await webFetch(`/api/fleet-web/v1/vehicles/${bikeAlpha}/profile`, {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-182-prof-vin-blk',
      expectedRevision: 2,
      vin: 'NEW12345678909999'
    })
  });
  assert.equal(vinChangeBlocked.status, 409);
  assert.equal((await vinChangeBlocked.json()).error, 'vin_change_confirmation_required');

  const vinCollision = await webFetch(`/api/fleet-web/v1/vehicles/${bikeBeta}/profile`, {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-182-prof-vin-col',
      expectedRevision: 0,
      vin: 'JYA12345678901234'
    })
  });
  assert.equal(vinCollision.status, 409);
  assert.equal((await vinCollision.json()).error, 'vin_collision_active_machine');

  // 4. Scanned image-only PDF: original PDF saved safely, extraction returns honest needs_ocr (never guesses!)
  const scannedPdf = makeScannedImageOnlyPdf();
  const scanUpForm = new FormData();
  scanUpForm.append('operationId', 'op-182-reg-scan-03');
  scanUpForm.append('machineId', bikeBeta);
  scanUpForm.append('category', 'registration');
  scanUpForm.append('title', 'Άδεια σαρωμένη');
  scanUpForm.append('file', new Blob([scannedPdf], { type: 'application/pdf' }), 'scanned.pdf');
  const scanUpRes = await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: scanUpForm });
  assert.equal(scanUpRes.status, 201);
  const scanDocId = (await scanUpRes.json()).document.id;

  const scanExtRes = await webFetch(`/api/fleet-web/v1/vehicles/${bikeBeta}/registration/extract`, {
    method: 'POST',
    body: JSON.stringify({ documentId: scanDocId })
  });
  assert.equal(scanExtRes.status, 200);
  const scanExtData = await scanExtRes.json();
  assert.equal(scanExtData.ok, false);
  assert.equal(scanExtData.isImageOnly, true);
  assert.equal(scanExtData.extractionStatus, 'needs_ocr');

  // 5. Purchase cost linked separately to purchase PDF
  const purchUp = new FormData();
  purchUp.append('operationId', 'op-182-purch-doc-4');
  purchUp.append('machineId', bikeAlpha);
  purchUp.append('category', 'purchase');
  purchUp.append('title', 'Τιμολόγιο αγοράς');
  purchUp.append('documentDate', '2023-03-15');
  purchUp.append('file', new Blob([regPdf], { type: 'application/pdf' }), 'purchase.pdf');
  const purchDocId = (await (await webFetch('/api/fleet-web/v1/folder/documents', { method: 'POST', body: purchUp })).json()).document.id;

  const purchSave = await webFetch(`/api/fleet-web/v1/vehicles/${bikeAlpha}/purchase`, {
    method: 'PUT',
    body: JSON.stringify({
      operationId: 'op-182-purch-save-5',
      expectedRevision: 2,
      purchaseCostCents: 215000,
      purchaseDate: '2023-03-15',
      purchaseDocumentId: purchDocId,
      purchaseNotes: 'Αγορά καινούργιου'
    })
  });
  assert.equal(purchSave.status, 200);
  assert.equal((await purchSave.json()).profile.purchaseCostCents, 215000);

  // 6. Completeness projection: KTEO not_required excluded from denominator; unknown tracked separately; expired insurance PDF ≠ active coverage
  await webFetch('/api/fleet-web/v1/kteo/requirement', {
    method: 'PUT',
    body: JSON.stringify({ operationId: 'op-182-kteo-nr-06', machineId: bikeGamma, requirementStatus: 'not_required', reason: 'Κάτω των 50cc' })
  });
  await webFetch('/api/fleet-web/v1/kteo/requirement', {
    method: 'PUT',
    body: JSON.stringify({ operationId: 'op-182-kteo-req-7', machineId: bikeAlpha, requirementStatus: 'required', reason: '114cc' })
  });
  const expInsForm = new FormData();
  expInsForm.append('operationId', 'op-182-ins-exp-08');
  expInsForm.append('machineId', bikeAlpha);
  expInsForm.append('insurer', 'ALLIANZ');
  expInsForm.append('startDate', '2024-01-01');
  expInsForm.append('endDate', '2024-06-30');
  expInsForm.append('costCents', '7200');
  expInsForm.append('file', new Blob([regPdf], { type: 'application/pdf' }), 'old-ins.pdf');
  assert.equal((await webFetch('/api/fleet-web/v1/insurance', { method: 'POST', body: expInsForm })).status, 201);

  const compAfter = await (await webFetch('/api/fleet-web/v1/folder/completeness')).json();
  assert.equal(compAfter.summary.registration.completeCount, 2); // bikeAlpha + bikeBeta
  assert.equal(compAfter.summary.insurance.completeCount, 1);
  assert.equal(compAfter.summary.insurance.activeCoverageCount, 0);
  assert.equal(compAfter.summary.insurance.expiredOnlyPdfCount, 1); // PDF exists, coverage expired!
  assert.equal(compAfter.summary.kteo.requiredCount, 1); // Only bikeAlpha required; bikeGamma not_required excluded; bikeBeta unknown separate
  assert.equal(compAfter.summary.kteo.notRequiredCount, 1);
  assert.equal(compAfter.summary.kteo.unknownRequirementCount, 1);
  assert.deepEqual(compAfter.machines.map(m => m.machineName), ['ΑΒΕ 123', 'ΔΕΖ 456', 'ΝΟΡ 124']);

  // 7. Compliance SQLite sync & isolated restore proof including vehicle_profiles + purchase cost + PDFs!
  const syncFetch = (p, init = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${writerId}.${syncSecret}`);
    headers.set('X-Fleet-Epoch', epoch);
    return runtime.dispatchFetch(origin + p, { ...init, headers });
  };

  const sqlitePath = path.join(tempDir, 'replica.sqlite');
  const blobDir = path.join(tempDir, 'blobs');
  const replicaDb = openComplianceReplica(sqlitePath, epoch);
  const syncRes = await syncComplianceReplica({
    db: replicaDb,
    blobDir,
    epoch,
    pullDelta: async cursor => (await syncFetch(`/api/fleet-sync/v1/compliance-delta?cursor=${cursor}`)).json(),
    pullDocument: async sha => {
      const r = await syncFetch(`/api/fleet-sync/v1/compliance-document?sha256=${sha}`);
      assert.equal(r.status, 200);
      return new Uint8Array(await r.arrayBuffer());
    },
    ackCursor: async cursor => {
      await syncFetch('/api/fleet-sync/v1/compliance-ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cursor })
      });
    }
  });
  assert.ok(syncRes.applied >= 4);
  const syncedProf = replicaDb.prepare('SELECT * FROM compliance_vehicle_profiles WHERE machine_id=?').get(bikeAlpha);
  assert.ok(syncedProf);
  assert.equal(JSON.parse(syncedProf.data_json).purchaseCostCents, 215000);
  const offlineReg = readOfflineCompliancePdf(replicaDb, blobDir, regDocId);
  assert.equal(offlineReg.bytes.byteLength, regPdf.byteLength);

  // Isolated backup export & restore proof
  const backup = exportComplianceBackup(replicaDb, blobDir);
  replicaDb.close();
  const restoredPath = path.join(tempDir, 'restored.sqlite');
  const restoredBlobs = path.join(tempDir, 'restored-blobs');
  const restoredDb = restoreComplianceBackup(backup, restoredPath, restoredBlobs);
  const restoredProf = restoredDb.prepare('SELECT * FROM compliance_vehicle_profiles WHERE machine_id=?').get(bikeAlpha);
  assert.equal(JSON.parse(restoredProf.data_json).vin, 'JYA12345678901234');
  assert.equal(readOfflineCompliancePdf(restoredDb, restoredBlobs, regDocId).bytes.byteLength, regPdf.byteLength);
  restoredDb.close();

  console.log('PASS test-fleet-182-compliance-profile.mjs: Cold-start D1 init, multi-page registration extract, scanned needs_ocr, plate/VIN collision guard, completeness parity, and SQLite sync/restore verified.');
} finally {
  if (runtime) await runtime.dispose().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
