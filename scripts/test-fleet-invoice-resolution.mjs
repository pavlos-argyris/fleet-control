import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');

const origin = 'https://resolution-180.invalid';
const pin = '6289';
const recovery = 'Q'.repeat(43);

const code = await build({
  entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'],
  bundle: true, write: false, format: 'esm', platform: 'neutral'
});
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: code.outputFiles[0].text, compatibilityDate: '2026-09-05',
  d1Databases: { FLEET_DB: 'resolution-180-db' }, r2Buckets: ['FLEET_DOCUMENTS'],
  bindings: {
    FLEET_REHEARSAL_ENABLED: '1', FLEET_WEB_READ_ENABLED: '1', FLEET_CLASSIC_UI: '1',
    FLEET_WORKSPACE_SCHEMA: '1', FLEET_WORKSPACE_AUTHORITY: '1', FLEET_WORKSPACE_DOCUMENTS: '1',
    FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_SERVICE_LIFECYCLE: '1', FLEET_INVOICE_PROCESSING: '1',
    FLEET_INVOICE_HOSTS: 'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER: 'resolution-test-pepper-'.repeat(3)
  }
}));

async function checked(res) {
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + await res.text());
  return res.json();
}

try {
  const db = await runtime.getD1Database('FLEET_DB');
  const migrationRoot = 'cloudflare-worker/hybrid-fleet/migrations';
  for (const file of (await readdir(migrationRoot)).sort()) {
    const sql = (await readFile(path.join(migrationRoot, file), 'utf8')).replace(/^--.*$/gm, '');
    const trigger = sql.indexOf('CREATE TRIGGER');
    const stmts = (trigger === -1 ? sql : sql.slice(0, trigger)).split(';').filter(v => v.trim());
    if (trigger !== -1) stmts.push(sql.slice(trigger));
    await db.batch(stmts.map(v => db.prepare(v)));
  }
  await db.prepare("INSERT INTO fleet_workspace_authority SELECT 1,epoch,'owner',0,0,0,1 FROM fleet_rehearsal_state").run();
  await db.prepare("INSERT INTO fleet_invoice_stage VALUES(1,'synthetic',0,1)").run();

  const call = (route, body, headers = {}) => runtime.dispatchFetch(origin + route, {
    method: body ? 'POST' : 'GET',
    headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });

  await checked(await call('/api/fleet-web/v1/enroll', { pin, recoveryCredential: recovery }));
  const loginRes = await call('/api/fleet-web/v1/login', { pin });
  const csrf = (await loginRes.json()).csrf;
  const auth = {
    Cookie: loginRes.headers.getSetCookie().find(v => v.startsWith('__Host-fleetSession=')).split(';')[0],
    'X-Fleet-CSRF': csrf
  };

  // Seed bike with 2 services
  const bikeId = randomUUID();
  const svcMatchId = randomUUID();
  const svcAltId = randomUUID();
  await checked(await call('/fleet-ui/api/sync/bike', {
    bike: {
      id: bikeId, name: 'ΡΣΥ 116', lastServiceKm: 4000, intervalKm: 1000,
      history: [
        { id: svcMatchId, type: 'service', km: 4000, date: '2026-11-16', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
      ]
    }
  }, auth));
  const snapBike = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth));
  await checked(await call('/fleet-ui/api/sync/bike', {
    bike: {
      ...snapBike.bike,
      history: [
        ...snapBike.bike.history,
        { id: svcAltId, type: 'service', km: 3000, date: '2026-09-10', oilChanged: false, tasks: ['Έλεγχος'] }
      ]
    }
  }, auth));

  const bucket = await runtime.getR2Bucket('FLEET_DOCUMENTS');
  const bytes = Buffer.from('%PDF-1.4\n%synthetic-180\n', 'utf8');
  const sha = createHash('sha256').update(bytes).digest('hex');
  await bucket.put('sha256/' + sha, bytes, { sha256: sha, httpMetadata: { contentType: 'application/pdf' } });

  const qrMatched = 'https://invoice.fixture.invalid/verified/matched-1116';
  const qrConflict = 'https://invoice.fixture.invalid/verified/conflict-2216';
  const qrHashMatched = createHash('sha256').update(qrMatched).digest('hex');
  const qrHashConflict = createHash('sha256').update(qrConflict).digest('hex');

  // Seed a confirmed invoice on svcMatchId with qrMatched
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(bikeId, randomUUID(), svcMatchId, JSON.stringify({
      name: 'ΤΔΑ-1611.pdf', contentType: 'application/pdf', sha256: sha, size: bytes.length,
      reviewedAt: '2026-11-16T12:00:00Z', qrUrl: qrMatched, totalAmount: '42.00'
    })).run();

  // Seed 1 review job pointing to existing qrMatched, 1 original_target_conflict pointing to qrConflict, and 1 queued job
  const jobMatched = randomUUID();
  const jobConflict = randomUUID();
  const jobQueued = randomUUID();
  const queuedQr = 'https://invoice.fixture.invalid/verified/queued-3316';
  const queuedHash = createHash('sha256').update(queuedQr).digest('hex');

  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','original_target_conflict',1,?)`)
    .bind(jobMatched, 'fp-m-1', bikeId, svcMatchId, qrHashMatched, JSON.stringify({ qrUrl: qrMatched, name: 'Row1.pdf' }), Date.now()).run();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','original_target_conflict',1,?)`)
    .bind(jobConflict, 'fp-c-2', bikeId, svcMatchId, qrHashConflict, JSON.stringify({ qrUrl: qrConflict, name: 'Row2.pdf' }), Date.now()).run();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'queued','',0,?)`)
    .bind(jobQueued, 'fp-q-3', bikeId, svcAltId, queuedHash, JSON.stringify({ qrUrl: queuedQr, name: 'Queued.pdf' }), Date.now()).run();

  // 1. Parity check: summary reviewCount === list non-confirmed review/error items; processing separated!
  const summary1 = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth));
  const list1 = await checked(await call('/fleet-ui/api/admin/service-documents', null, auth));
  assert.equal(summary1.reviewCount, 2);
  assert.equal(summary1.processingCount, 1);
  assert.equal(list1.documents.filter(d => d.status === 'error' || d.status === 'review').length, summary1.reviewCount);
  assert.equal(list1.documents.filter(d => d.status === 'processing').length, summary1.processingCount);

  // 2. check-existing resolves jobMatched against confirmed invoice on SAME target & drops reviewCount to 1
  const chkRes = await checked(await call('/fleet-ui/api/admin/service-documents/check-existing', { jobId: jobMatched }, auth));
  assert.equal(chkRes.resolved, true);
  const summary2 = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth));
  assert.equal(summary2.reviewCount, 1);

  // Also check-existing on a job whose confirmed invoice sits on a DIFFERENT service reports foundElsewhere cleanly
  const jobElsewhere = randomUUID();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','original_target_conflict',1,?)`)
    .bind(jobElsewhere, 'fp-else-1', bikeId, svcAltId, qrHashMatched, JSON.stringify({ qrUrl: qrMatched, name: 'Elsewhere.pdf' }), Date.now()).run();
  const elseRes = await checked(await call('/fleet-ui/api/admin/service-documents/check-existing', { jobId: jobElsewhere }, auth));
  assert.equal(elseRes.resolved, false);
  assert.equal(elseRes.reason, 'target_conflict');
  await db.prepare('DELETE FROM fleet_invoice_resolution_audit WHERE job_id=?').bind(jobElsewhere).run();
  await db.prepare('DELETE FROM fleet_invoice_jobs WHERE operation_id=?').bind(jobElsewhere).run();

  // 3. manual-link preview detects duplicate conflict on svcMatchId? Wait - qrConflict is NEW, so linking to svcAltId previews cleanly and confirms!
  const targets = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?targets=1', null, auth));
  assert(targets.targets.some(b => b.bikeId === bikeId && b.services.length === 2));
  const previewOk = await checked(await call('/fleet-ui/api/admin/service-documents/manual-link', {
    jobId: jobConflict, bikeId, entryId: svcAltId, previewOnly: true
  }, auth));
  assert.equal(previewOk.conflict, false);

  // 4. Logical dismiss removes jobConflict from reviewCount without deleting records, records audit, blocks legacy replay, and supports reopen!
  const dis = await checked(await call('/fleet-ui/api/admin/service-documents/dismiss', {
    jobId: jobConflict, reason: 'Διπλό παλιό τιμολόγιο', confirm: true
  }, auth));
  assert.equal(dis.dismissed, true);
  const summary3 = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth));
  assert.equal(summary3.reviewCount, 0);
  assert.equal(summary3.dismissedCount, 1);

  // Dismissed job must NOT reappear as active QR alert in bike view
  const bikeView = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth));
  assert.equal(bikeView.bike.history.some(e => e.invoiceJobs?.some(j => j.jobId === jobConflict)), false);

  // Audit check
  const inspectDis = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?dismissed=1', null, auth));
  assert.equal(inspectDis.dismissed.length, 1);
  assert.equal(inspectDis.dismissed[0].jobId, jobConflict);

  // Reopen brings reviewCount back to 1
  const reop = await checked(await call('/fleet-ui/api/admin/service-documents/reopen', {
    jobId: jobConflict, reason: 'Επανέλεγχος τιμολογίου', confirm: true
  }, auth));
  assert.equal(reop.reopened, true);
  const summary4 = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth));
  assert.equal(summary4.reviewCount, 1);
  assert.equal(summary4.dismissedCount, 0);

  // Confirm manual-link of jobConflict onto svcAltId (sets reviewedAt/updated target and resolves!)
  const linkDone = await checked(await call('/fleet-ui/api/admin/service-documents/manual-link', {
    jobId: jobConflict, bikeId, entryId: svcAltId, confirm: true
  }, auth));
  assert.equal(linkDone.linked, true);
  const summary5 = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth));
  assert.equal(summary5.reviewCount, 0, 'All review items resolved -> reviewCount must equal 0');

  // 5. Cold-DB (0001-0023 ONLY, no pre-run 0024 SQL) regression: Worker self-initializes 0024 safely via FLEET_DB
  const coldRuntime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: code.outputFiles[0].text, compatibilityDate: '2026-09-05',
    d1Databases: { FLEET_DB: 'resolution-180-cold-db' }, r2Buckets: ['FLEET_DOCUMENTS'],
    bindings: {
      FLEET_REHEARSAL_ENABLED: '1', FLEET_WEB_READ_ENABLED: '1', FLEET_CLASSIC_UI: '1',
      FLEET_WORKSPACE_SCHEMA: '1', FLEET_WORKSPACE_AUTHORITY: '1', FLEET_WORKSPACE_DOCUMENTS: '1',
      FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_SERVICE_LIFECYCLE: '1', FLEET_INVOICE_PROCESSING: '1',
      FLEET_INVOICE_HOSTS: 'invoice.fixture.invalid',
      FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
      FLEET_PIN_PEPPER: 'resolution-test-pepper-'.repeat(3)
    }
  }));
  try {
    const coldDb = await coldRuntime.getD1Database('FLEET_DB');
    for (const file of (await readdir(migrationRoot)).sort()) {
      if (file.startsWith('0024_')) continue;
      const sql = (await readFile(path.join(migrationRoot, file), 'utf8')).replace(/^--.*$/gm, '');
      const trigger = sql.indexOf('CREATE TRIGGER');
      const stmts = (trigger === -1 ? sql : sql.slice(0, trigger)).split(';').filter(v => v.trim());
      if (trigger !== -1) stmts.push(sql.slice(trigger));
      await coldDb.batch(stmts.map(v => coldDb.prepare(v)));
    }
    await coldDb.prepare("INSERT INTO fleet_workspace_authority SELECT 1,epoch,'owner',0,0,0,1 FROM fleet_rehearsal_state").run();
    await coldDb.prepare("INSERT INTO fleet_invoice_stage VALUES(1,'synthetic',0,1)").run();

    const coldCall = (route, body, headers = {}) => coldRuntime.dispatchFetch(origin + route, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined
    });
    await checked(await coldCall('/api/fleet-web/v1/enroll', { pin, recoveryCredential: recovery }));
    const coldLogin = await coldCall('/api/fleet-web/v1/login', { pin });
    const coldAuth = {
      Cookie: coldLogin.headers.getSetCookie().find(v => v.startsWith('__Host-fleetSession=')).split(';')[0],
      'X-Fleet-CSRF': (await coldLogin.json()).csrf
    };

    const coldBikeId = randomUUID(), coldSvcId = randomUUID(), coldJobId = randomUUID();
    const coldQr = 'https://invoice.fixture.invalid/cold-1';
    const coldQrHash = createHash('sha256').update(coldQr).digest('hex');
    await checked(await coldCall('/fleet-ui/api/sync/bike', {
      bike: { id: coldBikeId, name: 'ΚΜΡ 101', lastServiceKm: 4100, intervalKm: 1000,
        history: [{ id: coldSvcId, type: 'service', km: 4100, date: '2026-11-16', oilChanged: true, tasks: ['Λάδια'] }] }
    }, coldAuth));
    await coldDb.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
      VALUES(?,?,?,?,?,?,0,'review','original_target_conflict',1,?)`)
      .bind(coldJobId, 'fp-cold-1', coldBikeId, coldSvcId, coldQrHash, JSON.stringify({ qrUrl: coldQr, name: 'ColdRow.pdf' }), Date.now()).run();

    const preRecords = await coldDb.prepare('SELECT COUNT(*) AS n FROM fleet_records').first();
    const preJobs = await coldDb.prepare('SELECT COUNT(*) AS n FROM fleet_invoice_jobs').first();
    const coldSummary = await checked(await coldCall('/fleet-ui/api/admin/service-documents/summary', null, coldAuth));
    assert.equal(coldSummary.reviewCount, 1);
    const coldSettings = await checked(await coldCall('/fleet-ui/api/admin/maintenance-settings', null, coldAuth));
    assert.equal(coldSettings.revision, 0);
    assert.equal(coldSettings.settings.mileageCheckStaleDays, 7);
    const coldDismiss = await checked(await coldCall('/fleet-ui/api/admin/service-documents/dismiss', {
      jobId: coldJobId, reason: 'Έλεγχος cold DB 0024', confirm: true
    }, coldAuth));
    assert.equal(coldDismiss.dismissed, true);
    const coldReopen = await checked(await coldCall('/fleet-ui/api/admin/service-documents/reopen', {
      jobId: coldJobId, reason: 'Επαναφορά cold DB 0024', confirm: true
    }, coldAuth));
    assert.equal(coldReopen.reopened, true);

    const { results: created0024 } = await coldDb.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('fleet_central_settings','fleet_central_settings_audit','fleet_bike_maintenance_overrides','fleet_invoice_resolution_audit','fleet_invoice_dismissed')"
    ).all();
    assert.equal(created0024.length, 5, 'ensureSchema0024 must create all 5 tables on a 0001-0023 D1 database');
    const postRecords = await coldDb.prepare('SELECT COUNT(*) AS n FROM fleet_records').first();
    const postJobs = await coldDb.prepare('SELECT COUNT(*) AS n FROM fleet_invoice_jobs').first();
    assert.equal(postRecords.n, preRecords.n);
    assert.equal(postJobs.n, preJobs.n);
  } finally {
    await coldRuntime.dispose();
  }

  console.log('PASS test-fleet-invoice-resolution.mjs');
} finally {
  await runtime.dispose();
}
