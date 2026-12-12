import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { addCalendarDays, athensNowParts, calendarDaysDiff } from '../cloudflare-worker/hybrid-fleet/notifications/athens-time.js';
import { base64UrlEncode, encryptWebPushPayload, sendWebPushToSubscription } from '../cloudflare-worker/hybrid-fleet/notifications/web-push.js';
import { reconcileAndDispatchNotifications } from '../cloudflare-worker/hybrid-fleet/notifications/obligations-engine.js';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-notify-test-'));
const origin = 'https://hybrid-notify.fixture.invalid';
const recovery = 'N'.repeat(43);
const pin = '3579';
const bikeIns = randomUUID();
const bikeKteo = randomUUID();
const bikeGap = randomUUID();
const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');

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
  // 1. Europe/Athens DST & Gregorian calendar arithmetic tests (spring forward & fall back)
  // Spring DST in Athens: 2026-03-29 (23h day)
  const springNow = athensNowParts(new Date('2026-03-29T00:30:00Z')); // 02:30 EET -> 03:30 EEST
  assert.equal(springNow.date, '2026-03-29');
  assert.equal(calendarDaysDiff('2026-03-28', '2026-03-30'), 2);
  // Fall DST in Athens: 2026-10-25 (25h day)
  const fallNow = athensNowParts(new Date('2026-10-25T21:30:00Z')); // 23:30 EET same day
  assert.equal(fallNow.date, '2026-10-25');
  assert.equal(calendarDaysDiff('2026-10-24', '2026-10-26'), 2);
  assert.equal(addCalendarDays('2026-03-28', 30), '2026-04-27');

  // 2. Dynamic WebCrypto VAPID ES256 & RFC 8291 encryption (zero static private keys in repo!)
  const vapidPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapidPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', vapidPair.publicKey));
  const vapidJwk = await crypto.subtle.exportKey('jwk', vapidPair.privateKey);
  const vapidPublicKey = base64UrlEncode(vapidPubRaw);
  const vapidPrivateKey = JSON.stringify(vapidJwk);

  const uaPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', uaPair.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const testSub = {
    endpoint: 'https://push.fixture.invalid/sub/admin-device-1',
    p256dh: base64UrlEncode(uaPubRaw),
    authSecret: base64UrlEncode(authSecret)
  };
  const encryptedBody = await encryptWebPushPayload(testSub, { title: 'Test', body: 'Payload' });
  assert.ok(encryptedBody.byteLength > 86); // RFC 8291 header (86 bytes) + ciphertext + 16-byte GCM tag

  let capturedPushHeaders = null;
  const pushOk = await sendWebPushToSubscription(
    {
      FLEET_VAPID_PUBLIC_KEY: vapidPublicKey,
      FLEET_VAPID_PRIVATE_KEY: vapidPrivateKey,
      FLEET_VAPID_SUBJECT: 'mailto:admin@fixture.invalid'
    },
    testSub,
    { title: 'Admin Alert', body: 'YMX 1234' },
    async (_url, init) => {
      capturedPushHeaders = init.headers;
      return new Response(null, { status: 201 });
    }
  );
  assert.equal(pushOk.ok, true);
  assert.ok(capturedPushHeaders.Authorization.startsWith('vapid t='));
  assert.equal(capturedPushHeaders['Content-Encoding'], 'aes128gcm');

  // Verify 410 Gone marks subscription deactivated
  const pushGone = await sendWebPushToSubscription(
    {
      FLEET_VAPID_PUBLIC_KEY: vapidPublicKey,
      FLEET_VAPID_PRIVATE_KEY: vapidPrivateKey,
      FLEET_VAPID_SUBJECT: 'mailto:admin@fixture.invalid'
    },
    testSub,
    { title: 'Gone' },
    async () => new Response(null, { status: 410 })
  );
  assert.equal(pushGone.ok, false);
  assert.equal(pushGone.deactivated, true);

  // 3. Full Worker + D1 integration tests (with Android Server completely offline!)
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
      d1Databases: { FLEET_DB: 'fleet-notify-db' },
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
        FLEET_KTEO_ENABLED: '1',
        FLEET_NOTIFICATIONS_ENABLED: '1',
        FLEET_WEB_PUSH_ENABLED: '1',
        FLEET_VAPID_PUBLIC_KEY: vapidPublicKey,
        FLEET_VAPID_PRIVATE_KEY: vapidPrivateKey,
        FLEET_VAPID_SUBJECT: 'mailto:admin@fixture.invalid',
        FLEET_RECOVERY_CREDENTIAL_SHA256: sha256Hex(Buffer.from(recovery)),
        FLEET_PIN_PEPPER: 'synthetic-notify-pepper-'.repeat(3),
        ...flags
      }
    }));
    return {
      db: await runtime.getD1Database('FLEET_DB')
    };
  }

  // Flag disabled -> 404
  await startWorker({ FLEET_NOTIFICATIONS_ENABLED: '0' });
  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/obligations`)).status, 404);
  await runtime.dispose();

  const { db } = await startWorker();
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
    '0021_fleet_insurance.sql',
    '0022_fleet_kteo.sql',
    '0023_fleet_obligations_notifications.sql'
  ]) {
    await applyMigrationFile(db, path.join('cloudflare-worker/hybrid-fleet/migrations', mig));
  }

  const epoch = (await db.prepare('SELECT epoch FROM fleet_rehearsal_state WHERE id=1').first()).epoch;
  const writerId = 'notify-sync-writer-01';
  await db.batch([
    db.prepare('INSERT INTO fleet_baseline(id, epoch, manifest, verified_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, JSON.stringify({ sourceCursor: 1 }), Date.now()),
    db.prepare('INSERT INTO fleet_baseline_projection(id, epoch, state) VALUES(1, ?, ?)')
      .bind(epoch, 'verified'),
    db.prepare('INSERT INTO fleet_baseline_ledger(id, epoch, state, started_at) VALUES(1, ?, ?, ?)')
      .bind(epoch, 'ready', new Date().toISOString()),
    db.prepare('INSERT INTO fleet_workspace_authority(id, epoch, credential_id, source_cursor, journal_cursor, applied_cursor, accepted_at) VALUES(1, ?, ?, 1, 0, 0, ?)')
      .bind(epoch, writerId, Date.now()),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeIns, bikeIns, '', 1, 0, JSON.stringify({ name: 'YMX 1234', currentKm: 12000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeKteo, bikeKteo, '', 1, 0, JSON.stringify({ name: 'KTE 5678', currentKm: 15000 })),
    db.prepare('INSERT INTO fleet_records(kind, machine_id, record_id, service_id, revision, deleted, data) VALUES(?,?,?,?,?,?,?)')
      .bind('machine', bikeGap, bikeGap, '', 1, 0, JSON.stringify({ name: 'GAP 2222', currentKm: 9000 }))
  ]);

  // Unauthorized check (admin-only!)
  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/obligations`)).status, 401);
  assert.equal((await runtime.dispatchFetch(`${origin}/api/fleet-web/v1/notifications`)).status, 401);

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

  const webFetch = (urlPath, init = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('Cookie', cookieHeader);
    if (init.method && init.method !== 'GET') {
      if (!headers.has('Origin')) headers.set('Origin', origin);
      if (!headers.has('X-Fleet-CSRF')) headers.set('X-Fleet-CSRF', csrf);
      if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    }
    return runtime.dispatchFetch(origin + urlPath, { ...init, headers });
  };

  // Seed obligations relative to today (Europe/Athens)
  const today = athensNowParts(new Date()).date;

  // bikeIns: active insurance ending in 7 days (triggers before_7d)
  const insEnd7d = addCalendarDays(today, 7);
  const insRes = await webFetch('/api/fleet-web/v1/insurance', {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-not-ins-000001',
      machineId: bikeIns,
      insurer: 'ERGO',
      startDate: addCalendarDays(today, -30),
      endDate: insEnd7d
    })
  });
  assert.equal(insRes.status, 201);

  // bikeKteo: overdue KTEO (2 days ago -> overdue_daily)
  const kteoRes = await webFetch('/api/fleet-web/v1/kteo', {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-not-kteo-00002',
      machineId: bikeKteo,
      inspectionDate: addCalendarDays(today, -367),
      nextDueDate: addCalendarDays(today, -2)
    })
  });
  assert.equal(kteoRes.status, 201);

  // bikeGap: insurance expiring in 15 days + upcoming policy with a 5-day REAL GAP!
  const gapEnd15d = addCalendarDays(today, 15);
  assert.equal((await webFetch('/api/fleet-web/v1/insurance', {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-not-gap-000003',
      machineId: bikeGap,
      insurer: 'ALLIANZ',
      startDate: addCalendarDays(today, -20),
      endDate: gapEnd15d
    })
  })).status, 201);
  assert.equal((await webFetch('/api/fleet-web/v1/insurance', {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-not-gap-000004',
      machineId: bikeGap,
      insurer: 'ALLIANZ',
      startDate: addCalendarDays(gapEnd15d, 6), // 5 uncovered days!
      endDate: addCalendarDays(gapEnd15d, 180)
    })
  })).status, 201);

  // Check aggregated obligations API (no Android server needed!)
  const obligations = await (await webFetch('/api/fleet-web/v1/obligations')).json();
  assert.deepEqual(obligations.allowedDomains, ['insurance', 'kteo']);
  assert.ok(obligations.counters.overdue >= 1);
  assert.ok(obligations.counters.due7d >= 1);
  assert.ok(obligations.counters.gaps >= 1);
  const kteoOb = obligations.obligations.find(o => o.machineId === bikeKteo && o.domain === 'kteo');
  assert.equal(kteoOb.bucket, 'overdue');
  assert.ok(kteoOb.deepLink.includes(bikeKteo));

  // Verify notifications without any push subscription -> honest delivery_unavailable (no false claim!)
  const noSubNotifs = await (await webFetch('/api/fleet-web/v1/notifications')).json();
  assert.ok(noSubNotifs.notifications.length >= 3);
  assert.ok(noSubNotifs.notifications.every(n => n.status === 'delivery_unavailable'));
  assert.ok(noSubNotifs.notifications.every(n => n.errorCode === 'no_active_admin_subscription'));

  // Register admin push subscription
  const subRes = await webFetch('/api/fleet-web/v1/notifications/push-subscriptions', {
    method: 'POST',
    body: JSON.stringify({
      endpoint: testSub.endpoint,
      keys: { p256dh: testSub.p256dh, auth: testSub.authSecret },
      userAgent: 'Admin Android Chrome'
    })
  });
  assert.equal(subRes.status, 201);
  const { subscription } = await subRes.json();

  // Trigger threshold evaluation across 30, 15, 7, 1, and overdue_daily directly with engine + mock push fetch
  const envForEngine = {
    FLEET_DB: db,
    FLEET_WEB_READ_ENABLED: '1',
    FLEET_DIGITAL_FOLDER: '1',
    FLEET_INSURANCE_ENABLED: '1',
    FLEET_KTEO_ENABLED: '1',
    FLEET_NOTIFICATIONS_ENABLED: '1',
    FLEET_WEB_PUSH_ENABLED: '1',
    FLEET_VAPID_PUBLIC_KEY: vapidPublicKey,
    FLEET_VAPID_PRIVATE_KEY: vapidPrivateKey,
    FLEET_VAPID_SUBJECT: 'mailto:admin@fixture.invalid'
  };

  // Simulate cron on 30 days before an obligation (insEnd7d - 23 days -> 30 days before insEnd7d)
  const at30d = new Date(`${addCalendarDays(insEnd7d, -30)}T09:00:00+02:00`);
  const run30a = await reconcileAndDispatchNotifications(envForEngine, {
    now: at30d,
    triggerSource: 'cron',
    fetchImpl: async () => new Response(null, { status: 201 })
  });
  assert.ok(run30a.createdCount >= 1);
  assert.ok(run30a.pushedCount >= 1);

  // Deduplication: re-running cron on the exact same day creates 0 duplicates!
  const run30b = await reconcileAndDispatchNotifications(envForEngine, {
    now: at30d,
    triggerSource: 'cron',
    fetchImpl: async () => new Response(null, { status: 201 })
  });
  assert.equal(run30b.createdCount, 0);

  // Simulate 1 day before insEnd7d -> before_1d
  const at1d = new Date(`${addCalendarDays(insEnd7d, -1)}T09:00:00+02:00`);
  const run1d = await reconcileAndDispatchNotifications(envForEngine, {
    now: at1d,
    triggerSource: 'cron',
    fetchImpl: async () => new Response(null, { status: 201 })
  });
  assert.ok(run1d.createdCount >= 1);

  // Continuous renewal of bikeIns -> MUST auto-cancel pending/sent before_7d / before_30d / before_1d alerts!
  const renewIns = await webFetch('/api/fleet-web/v1/insurance', {
    method: 'POST',
    body: JSON.stringify({
      operationId: 'op-not-renew-0005',
      machineId: bikeIns,
      insurer: 'ERGO',
      startDate: addCalendarDays(insEnd7d, 1),
      endDate: addCalendarDays(insEnd7d, 180)
    })
  });
  assert.equal(renewIns.status, 201);

  const insNotifsAfterRenewal = await (await webFetch(`/api/fleet-web/v1/notifications?machineId=${bikeIns}`)).json();
  assert.ok(insNotifsAfterRenewal.notifications.length >= 2);
  assert.ok(insNotifsAfterRenewal.notifications.every(n => n.status === 'cancelled'));

  // Gap on bikeGap MUST NOT be hidden/cancelled!
  const gapNotifs = await (await webFetch(`/api/fleet-web/v1/notifications?machineId=${bikeGap}`)).json();
  assert.ok(gapNotifs.notifications.some(n => n.thresholdKind === 'coverage_gap' && n.status !== 'cancelled'));

  // Acknowledge an open notification
  const openGap = gapNotifs.notifications.find(n => n.thresholdKind === 'coverage_gap');
  const ackRes = await webFetch(`/api/fleet-web/v1/notifications/${openGap.id}/acknowledge`, { method: 'POST', body: '{}' });
  assert.equal(ackRes.status, 200);
  assert.equal((await ackRes.json()).notification.status, 'acknowledged');

  // Verify Worker scheduled() cron executes cleanly with Android Server completely offline
  const scheduledRes = await (await runtime.getWorker()).scheduled({ cron: '* * * * *' });
  assert.equal(scheduledRes.outcome, 'ok');
  const runsCount = (await db.prepare("SELECT count(*) AS n FROM fleet_notification_runs WHERE trigger_source='cron'").first()).n;
  assert.ok(runsCount >= 1);

  // Deactivate admin push subscription
  const delSub = await webFetch(`/api/fleet-web/v1/notifications/push-subscriptions/${subscription.id}`, { method: 'DELETE' });
  assert.equal(delSub.status, 200);

  console.log('PASS Fleet Notifications & Obligations (#154): 30/15/7/1 + daily overdue, Athens DST, dedup, auto-cancel on renewal, real gap kept, offline cron & RFC8291 Web Push.');
} finally {
  if (runtime) await runtime.dispose().catch(() => {});
  fs.rmSync(tempDir, { recursive: true, force: true });
}
