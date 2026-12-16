import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');

const origin = 'https://lifecycle-180.invalid';
const pin = '6289';
const recovery = 'R'.repeat(43);

const code = await build({
  entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'],
  bundle: true, write: false, format: 'esm', platform: 'neutral'
});
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: code.outputFiles[0].text, compatibilityDate: '2026-09-05',
  d1Databases: { FLEET_DB: 'lifecycle-180-db' }, r2Buckets: ['FLEET_DOCUMENTS'],
  bindings: {
    FLEET_REHEARSAL_ENABLED: '1', FLEET_WEB_READ_ENABLED: '1', FLEET_CLASSIC_UI: '1',
    FLEET_WORKSPACE_SCHEMA: '1', FLEET_WORKSPACE_AUTHORITY: '1', FLEET_WORKSPACE_DOCUMENTS: '1',
    FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_SERVICE_LIFECYCLE: '1', FLEET_INVOICE_PROCESSING: '1',
    FLEET_INVOICE_HOSTS: 'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER: 'lifecycle-test-pepper-'.repeat(3)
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

  const call = (route, body, headers = {}) => runtime.dispatchFetch(origin + route, {
    method: body ? 'POST' : 'GET',
    headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });

  await checked(await call('/api/fleet-web/v1/enroll', { pin, recoveryCredential: recovery }));
  const loginRes = await call('/api/fleet-web/v1/login', { pin });
  assert.equal(loginRes.status, 200);
  const csrf = (await loginRes.json()).csrf;
  const auth = {
    Cookie: loginRes.headers.getSetCookie().find(v => v.startsWith('__Host-fleetSession=')).split(';')[0],
    'X-Fleet-CSRF': csrf
  };

  // Seed machine with 2 pending nextServiceNotes
  const bikeId = randomUUID();
  const baseDate = '2026-12-01';
  const idFront = randomUUID();
  const idCheck = randomUUID();
  const idOil = randomUUID();
  const noteFront = { id: idFront, text: 'Τακάκια εμπρός', status: 'pending', createdAt: baseDate + 'T09:00:00.000Z', updatedAt: baseDate + 'T09:00:00.000Z', sourceEntryId: '', completedEntryId: '' };
  const noteCheck = { id: idCheck, text: 'Έλεγχος αλυσίδας', status: 'pending', createdAt: baseDate + 'T09:01:00.000Z', updatedAt: baseDate + 'T09:01:00.000Z', sourceEntryId: '', completedEntryId: '' };
  const noteOil = { id: idOil, text: 'Αλλαγή λαδιών', status: 'pending', createdAt: baseDate + 'T09:02:00.000Z', updatedAt: baseDate + 'T09:02:00.000Z', sourceEntryId: '', completedEntryId: '' };

  await checked(await call('/fleet-ui/api/sync/bike', {
    bike: {
      id: bikeId, name: 'ΖΧΜ 180', lastServiceKm: 5000, intervalKm: 2000,
      history: [{ id: randomUUID(), type: 'service', km: 5000, date: '2026-10-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }]
    }
  }, auth));
  const initSnap = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth));
  await checked(await call('/fleet-ui/api/sync/bike', {
    bike: {
      ...initSnap.bike,
      cloudNotesBasis: JSON.stringify(initSnap.bike.nextServiceNotes || []),
      nextServiceNotes: [noteFront, noteCheck, noteOil]
    }
  }, auth));

  // 1. Workshop SEND with transferNextNotes + idempotent replay
  const entryId1 = randomUUID();
  const opSend1 = randomUUID();
  const sent1 = await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: opSend1, bikeId, entryId: entryId1, revision: 0, action: 'send',
    data: { date: '2026-12-10', km: 6200, notes: 'Πρωινή παράδοση', transferNextNotes: true }
  }, auth));
  assert.equal(sent1.entry.lifecycle, 'in_workshop');
  assert.equal(sent1.entry.transferredNotes.length, 3);
  const bikeAfterSend1 = (await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth))).bike;
  assert.equal(bikeAfterSend1.nextServiceNotes.filter(n => n.status === 'pending').length, 0, 'Pending notes must move cleanly on send');

  // Replay exact same operationId -> returns same entry idempotently without duplicating
  const replaySent = await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: opSend1, bikeId, entryId: entryId1, revision: 0, action: 'send',
    data: { date: '2026-12-10', km: 6200, notes: 'Πρωινή παράδοση', transferNextNotes: true }
  }, auth));
  assert.equal(replaySent.entry.id, entryId1);

  // Add a NEW pending note AFTER sending to workshop
  const bikeSnap = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth));
  const idNewer = randomUUID();
  const newerNote = { id: idNewer, text: 'Έλεγχος κόρνας', status: 'pending', createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z', sourceEntryId: '', completedEntryId: '' };
  await checked(await call('/fleet-ui/api/sync/bike', {
    bike: {
      ...bikeSnap.bike,
      cloudNotesBasis: JSON.stringify(bikeSnap.bike.nextServiceNotes),
      nextServiceNotes: [...bikeSnap.bike.nextServiceNotes, newerNote]
    }
  }, auth));

  // 2. CANCEL_SEND: restores the 3 transferred notes without deleting the newer note & ignores cancelled km in metrics
  const revAfterNote = (await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth))).entry?.cloudRevision ?? sent1.entry.cloudRevision;
  const cancelled = await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: randomUUID(), bikeId, entryId: entryId1, revision: sent1.entry.cloudRevision, action: 'cancel_send',
    data: { reason: 'Αναβολή επίσκεψης' }
  }, auth));
  assert.equal(cancelled.entry.lifecycle, 'cancelled');
  const bikeAfterCancel = (await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth))).bike;
  const pendingAfterCancel = bikeAfterCancel.nextServiceNotes.filter(n => n.status === 'pending').map(n => n.id);
  assert.equal(pendingAfterCancel.includes(idFront), true);
  assert.equal(pendingAfterCancel.includes(idCheck), true);
  assert.equal(pendingAfterCancel.includes(idOil), true);
  assert.equal(pendingAfterCancel.includes(idNewer), true, 'Newer note must NEVER be overwritten on cancel_send');

  const cardAfterCancel = (await checked(await call('/fleet-ui/api/sync?paged=1&view=cards', null, auth))).bikes.find(b => b.id === bikeId);
  assert.equal(cardAfterCancel.currentKm, 5000, 'Cancelled service km (6200) must not advance currentKm');

  // 3. Re-send new workshop service, RECEIVE without invoice, COMPLETE manually with negative-guard tasks
  const entryId2 = randomUUID();
  const sent2 = await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: randomUUID(), bikeId, entryId: entryId2, revision: 0, action: 'send',
    data: { date: '2026-12-12', km: 6400, transferNextNotes: true }
  }, auth));
  const rec2 = await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: randomUUID(), bikeId, entryId: entryId2, revision: sent2.entry.cloudRevision, action: 'receive',
    data: { date: '2026-12-12' }
  }, auth));
  assert.equal(rec2.entry.lifecycle, 'received');

  // Confirm ONLY 'Αλλαγή λαδιών', 'Τακάκια πίσω' (rear != front!), and 'Αντικατάσταση αλυσίδας' (replace != check!)
  const comp2 = await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: randomUUID(), bikeId, entryId: entryId2, revision: rec2.entry.cloudRevision, action: 'complete',
    data: { tasks: ['Αλλαγή λαδιών', 'Τακάκια πίσω', 'Αντικατάσταση αλυσίδας'], oilChanged: true }
  }, auth));
  const bikeAfterComp2 = (await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth))).bike;
  const entry2View = bikeAfterComp2.history.find(e => e.id === entryId2);
  assert.equal(entry2View.lifecycle, 'completed');
  assert.deepEqual(entry2View.confirmedSentNotes.map(n => n.id), [idOil], 'Only strictly matched oil note should be confirmed');
  assert.deepEqual(
    entry2View.unconfirmedSentNotes.map(n => n.id).sort(),
    [idCheck, idFront, idNewer].sort(),
    'Front brake, chain-check & newer notes must remain unconfirmed (no rear/replace false positives)'
  );

  // 4. Transfer an unconfirmed sent note back to Next Service
  await checked(await call('/fleet-ui/api/admin/service-lifecycle', {
    operationId: randomUUID(), bikeId, entryId: entryId2, revision: comp2.entry.cloudRevision, action: 'followup_note',
    data: { noteId: idFront, text: 'Τακάκια εμπρός' }
  }, auth));
  const bikeAfterCarry = (await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth))).bike;
  assert(
    bikeAfterCarry.nextServiceNotes.some(n => n.status === 'pending' && n.text === 'Τακάκια εμπρός'),
    'Transferred unconfirmed note must return to pending nextServiceNotes'
  );

  // 5. Save and read Central Settings + Bike Override
  const cfgSave = await checked(await call('/fleet-ui/api/admin/maintenance-settings', {
    expectedRevision: 0,
    reason: 'Τεστ ρυθμίσεων',
    config: {
      defaultHomeSort: 'priority',
      mileageCheckStaleDays: 5,
      categories: [
        { id: 'oil', name: 'Λάδια', builtIn: true, enabled: true, archived: false, tiers: [{ fromKm: 0, toKm: null, everyKm: 1500, everyDays: 120, warnKm: 250, warnDays: 10 }] },
        { id: 'major', name: 'Μεγάλο service', builtIn: true, enabled: true, archived: false, tiers: [{ fromKm: 0, toKm: null, everyKm: 10000, everyDays: 365, warnKm: 500, warnDays: 14 }] }
      ]
    }
  }, auth));
  assert.equal(cfgSave.saved, true);
  assert.equal(cfgSave.revision, 1);

  const ovSave = await checked(await call('/fleet-ui/api/admin/maintenance-settings/bike', {
    bikeId, expectedRevision: 0,
    overrides: { oil: { mode: 'custom', tiers: [{ fromKm: 0, toKm: null, everyKm: 3000, everyDays: 0, warnKm: 400, warnDays: 0 }] } },
    localCategories: [{ id: 'local-1', name: 'Ρύθμιση αλυσίδας', enabled: true, terms: ['αλυσίδας'], tiers: [{ fromKm: 0, toKm: null, everyKm: 1000, everyDays: 0, warnKm: 200, warnDays: 0 }] }]
  }, auth));
  assert.equal(ovSave.saved, true);
  const viewCheck = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, null, auth));
  assert.equal(viewCheck.maintenanceSummary.items.find(i => i.id === 'oil').source, 'override');
  assert.equal(viewCheck.maintenanceSummary.items.find(i => i.id === 'local-1').source, 'local');

  // 6. Issue #189 Cards vs History vs Summary D1 Parity
  await checked(await call('/fleet-ui/api/admin/maintenance-settings', {
    expectedRevision: 1,
    reason: 'Επαναφορά κεντρικών ρυθμίσεων για parity #189',
    config: {
      defaultHomeSort: 'alpha',
      mileageCheckStaleDays: 7,
      categories: [
        { id: 'oil', name: 'Λάδια', builtIn: true, enabled: true, archived: false, tiers: [] },
        { id: 'major', name: 'Μεγάλο service', builtIn: true, enabled: true, archived: false, tiers: [] }
      ]
    }
  }, auth));

  async function seedD1Bike(machine, historyEntries) {
    await db.prepare(
      "INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('machine',?,?, '', 1, 0, ?)"
    ).bind(machine.id, machine.id, JSON.stringify(machine)).run();
    for (const h of historyEntries) {
      const kind = h.type === 'check' ? 'mileage' : 'service';
      await db.prepare(
        "INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES(?,?,?,'',1,0,?)"
      ).bind(kind, machine.id, h.id, JSON.stringify(h)).run();
    }
  }

  const pickSummaryParity = s => ({
    statusKey: s.statusKey,
    statusLabel: s.statusLabel,
    remainingKm: s.remainingKm,
    remainingDays: s.remainingDays,
    primaryCategoryId: s.primaryCategoryId,
    primaryTriggerReason: s.primaryTriggerReason,
    needsReview: s.needsReview,
    primaryNeedsReview: s.primaryNeedsReview,
    reviewCode: s.reviewCode
  });

  const faId = randomUUID();
  await seedD1Bike({
    id: faId, name: 'ΣΥΝ 1891', currentKm: 2924, intervalKm: 2500, lastServiceKm: 1066, nextServiceKm: 3566,
    lastCheckedAt: '2026-12-10', createdAt: '2026-11-23T12:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    {
      id: randomUUID(), type: 'service', km: 0, date: '2026-11-25', oilChanged: true,
      notes: 'Αρχική ένδειξη αλλαγής λαδιών', tasks: ['Αρχική ένδειξη αλλαγής λαδιών'],
      createdAt: '2026-11-25T09:00:00Z', updatedAt: '2026-11-25T09:00:00Z'
    },
    {
      id: randomUUID(), type: 'service', km: 1066, date: '2026-11-23', oilChanged: true,
      tasks: ['Αλλαγή λαδιών'],
      serviceLifecycle: { phase: 'completed', sentOn: '2026-11-23', receivedOn: '2026-11-23', completion: { source: 'manual', at: '2026-11-23T12:00:00Z' } },
      createdAt: '2026-11-23T12:00:00Z', updatedAt: '2026-11-23T12:00:00Z'
    }
  ]);

  const fbId = randomUUID();
  await seedD1Bike({
    id: fbId, name: 'ΣΥΝ 1892', currentKm: 91053, intervalKm: 2000, lastServiceKm: 91053, nextServiceKm: 93053,
    lastCheckedAt: '2026-12-10', createdAt: '2026-10-08T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    { id: randomUUID(), type: 'service', km: 91053, date: '2026-10-08', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    { id: randomUUID(), type: 'service', km: 87105, date: '2026-10-09', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]);

  const initOnlyId = randomUUID();
  await seedD1Bike({
    id: initOnlyId, name: 'ΣΥΝ 1893', currentKm: 1400, intervalKm: 2000, lastServiceKm: 1000, nextServiceKm: 3000,
    lastCheckedAt: '2026-12-10', createdAt: '2026-01-01T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    { id: randomUUID(), type: 'service', km: 1000, date: '2026-01-01', oilChanged: true, notes: 'Αρχική ένδειξη αλλαγής λαδιών', tasks: ['Αρχική ένδειξη αλλαγής λαδιών'] }
  ]);

  const zeroRealId = randomUUID();
  await seedD1Bike({
    id: zeroRealId, name: 'ΣΥΝ 1894', currentKm: 400, intervalKm: 2000, lastServiceKm: 0, nextServiceKm: 2000,
    lastCheckedAt: '2026-12-10', createdAt: '2026-11-20T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    { id: randomUUID(), type: 'service', km: 0, date: '2026-11-20', oilChanged: true, notes: 'Πρώτη αλλαγή λαδιών', tasks: ['Αλλαγή λαδιών'] }
  ]);

  const resetId = randomUUID();
  await seedD1Bike({
    id: resetId, name: 'ΣΥΝ 1895', currentKm: 1100, intervalKm: 2000, lastServiceKm: 500, nextServiceKm: 2500,
    lastCheckedAt: '2026-12-10', createdAt: '2026-06-01T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    { id: randomUUID(), type: 'service', km: 95000, date: '2026-06-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    { id: randomUUID(), type: 'service', km: 500, date: '2026-10-01', oilChanged: true, notes: 'Αλλαγή κοντέρ', tasks: ['Αλλαγή λαδιών'] }
  ]);

  const majorLegacyId = randomUUID();
  await seedD1Bike({
    id: majorLegacyId, name: 'ΣΥΝ 1896', currentKm: 29700, intervalKm: 2000, lastServiceKm: 29000, nextServiceKm: 31000,
    hasMajorService: true, lastMajorServiceKm: 20000, lastMajorServiceMilestoneKm: 20000, nextMajorServiceKm: 30000, majorServiceTargetKm: 30000,
    lastCheckedAt: '2026-12-10', createdAt: '2026-05-01T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    { id: randomUUID(), type: 'service', km: 29000, date: '2026-11-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]);

  const dayKmId = randomUUID();
  await seedD1Bike({
    id: dayKmId, name: 'ΣΥΝ 1897', currentKm: 5100, intervalKm: 2000, lastServiceKm: 5000, nextServiceKm: 7000,
    lastCheckedAt: '2026-12-10', createdAt: '2025-01-01T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z'
  }, [
    { id: randomUUID(), type: 'service', km: 5000, date: '2025-01-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]);
  await checked(await call('/fleet-ui/api/admin/maintenance-settings/bike', {
    bikeId: dayKmId, expectedRevision: 0,
    overrides: { oil: { mode: 'custom', tiers: [{ fromKm: 0, toKm: null, everyKm: 2000, everyDays: 90, warnKm: 300, warnDays: 10 }] } },
    localCategories: []
  }, auth));

  const cardsSnap = await checked(await call('/fleet-ui/api/sync?paged=1&view=cards', null, auth));
  const expectedParity = [
    [faId, { statusKey: 'ok', remainingKm: 642, needsReview: false }],
    [fbId, { statusKey: 'ok', remainingKm: 2000, needsReview: true, reviewCode: 'chronology_km_date_mismatch' }],
    [initOnlyId, { statusKey: 'ok', remainingKm: 1600, needsReview: false }],
    [zeroRealId, { statusKey: 'ok', remainingKm: 1600, needsReview: false }],
    [resetId, { statusKey: 'ok', remainingKm: 1400, needsReview: false }],
    [majorLegacyId, { statusKey: 'soon', remainingKm: 300, primaryCategoryId: 'major', needsReview: false }],
    [dayKmId, { statusKey: 'overdue', primaryTriggerReason: 'days', remainingKm: 1900 }]
  ];

  for (const [id, exp] of expectedParity) {
    const cardBike = cardsSnap.bikes.find(b => b.id === id);
    const histSnap = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + id, null, auth));
    const sumSnap = await checked(await call('/fleet-ui/api/sync/bike?view=summary&id=' + id, null, auth));
    const pCard = pickSummaryParity(cardBike.maintenanceSummary);
    const pHist = pickSummaryParity(histSnap.maintenanceSummary);
    const pSum = pickSummaryParity(sumSnap.bike.maintenanceSummary);
    assert.deepEqual(pCard, pHist, `Cards vs History parity failed for ${id}`);
    assert.deepEqual(pHist, pSum, `History vs Summary parity failed for ${id}`);
    for (const [k, v] of Object.entries(exp)) {
      assert.equal(pCard[k], v, `Expected ${k}=${v} for ${id}, got ${pCard[k]}`);
    }
    if (id === initOnlyId) {
      assert.equal(histSnap.maintenanceSummary.items.find(i => i.id === 'oil').lastDate, '');
    }
    if (id === zeroRealId) {
      const zeroOil = histSnap.maintenanceSummary.items.find(i => i.id === 'oil');
      assert.equal(zeroOil.lastKm, 0);
      assert.equal(zeroOil.lastDate, '2026-11-20');
    }
    if (id === dayKmId) {
      assert(pCard.remainingDays < 0, 'Day+Km override must report negative remainingDays when calendar expired');
    }
  }

  console.log('PASS test-fleet-service-lifecycle-180.mjs');
} finally {
  await runtime.dispose();
}
