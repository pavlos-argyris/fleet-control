import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { buildPartsCatalog } from '../cloudflare-worker/hybrid-fleet/maintenance/parts-analytics.js';
import { confirmedServiceItems } from '../cloudflare-worker/hybrid-fleet/maintenance/service-items.js';
import { distinctServiceInvoices } from '../cloudflare-worker/hybrid-fleet/maintenance/service-work.js';

function makeSvc(id, date, km, lineItems, opts = {}) {
  const sha = createHash('sha256').update(id).digest('hex');
  const invRows = lineItems.length ? [{
    record_id: 'pdf:' + sha,
    data: JSON.stringify({
      supplier: opts.supplier || 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.',
      invoiceNumber: 'INV-' + id,
      invoiceDate: date,
      totalAmount: opts.totalAmount || '40.00',
      sha256: sha,
      reviewedAt: date + 'T12:00:00Z',
      lineItems,
      rawText: lineItems.map((l, idx) => `${l} 1 Τεμάχια ${idx + 5},00`).join('\n')
    })
  }] : [];
  const distinct = distinctServiceInvoices(invRows);
  const entry = {
    id, type: 'service', date, km, tasks: opts.tasks || [],
    workshop: opts.supplier || 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.',
    notes: opts.notes || '',
    serviceLifecycle: opts.noLifecycle ? undefined : { phase: 'completed', sentOn: date },
    confirmedItems: confirmedServiceItems({ id, type: 'service', date, km, tasks: opts.tasks || [] }, distinct)
  };
  return entry;
}

const bikeA = {
  id: 'bike-a', name: 'ΑΒΓ 123', currentKm: 32500, make: 'YAMAHA', model: 'CRYPTON S',
  history: [
    makeSvc('a1', '2026-04-05', 13450, ['Σιαγώνες φρένων', 'Ελαστικό 2.50–17', 'Ελαστικό 2.75–17', 'Φίλτρο αέρα', 'Ντίζα συμπλέκτη']),
    makeSvc('a2', '2026-08-12', 21800, ['Σιαγώνες φρένων', 'Μπουζί NGK C7HSA', 'Φίλτρο λαδιού'], { tasks: ['Σιαγώνες φρένων', 'Μπουζί NGK C7HSA'] }),
    makeSvc('a3', '2026-11-16', 30192, ['Σιαγώνες φρένων', 'ΕΛΑΣΤΙΚΟ ΓΙΑ ΠΑΠΙ 2.50-17'], { noLifecycle: true })
  ]
};
const bikeB = {
  id: 'bike-b', name: 'ΔΕΖ 456', currentKm: 45000, make: 'HONDA', model: 'ASTREA',
  history: [
    makeSvc('b1', '2026-05-01', 35000, ['Σιαγώνες φρένων', 'Τακάκια φρένων εμπρός']),
    makeSvc('b2', '2026-11-10', 42350, ['Σιαγώνες φρένων']) // 7.350 km interval
  ]
};
const bikeSingle = {
  id: 'bike-c', name: 'ΘΙΚ 789', currentKm: 5200,
  history: [
    makeSvc('c1', '2026-09-01', 4000, ['Σιαγώνες φρένων']),
    makeSvc('c2', '2026-10-01', null, ['Φίλτρο λαδιού']), // unknown km
    makeSvc('c3', '2026-11-01', 1000, ['Φίλτρο λαδιού'], { notes: 'Αλλαγή κοντέρ / reset' }) // reset km -> invalid
  ]
};

// 1. Exact chronological interval math on Σιαγώνες φρένων: 13.450 -> 21.800 (8.350) -> 30.192 (8.392), avg 8.371!
const brakeRes = buildPartsCatalog([bikeA, bikeB, bikeSingle], { q: 'σιαγώνες', sort: 'avg_desc' });
assert.equal(brakeRes.comparison.rows[0].bikeId, 'bike-a');
assert.equal(brakeRes.comparison.rows[0].avgIntervalKm, 8371);
assert.equal(brakeRes.comparison.rows[0].lastIntervalKm, 8392);
assert.equal(brakeRes.comparison.rows[0].kmSinceLastChange, 2308);
assert.equal(brakeRes.comparison.rows[1].bikeId, 'bike-b');
assert.equal(brakeRes.comparison.rows[1].avgIntervalKm, 7350);
assert.equal(brakeRes.comparison.rows[2].bikeId, 'bike-c');
assert.equal(brakeRes.comparison.rows[2].avgIntervalKm, null, 'Single change must show null (Ανεπαρκές ιστορικό), not 0');
assert.equal(brakeRes.comparison.rows[2].statusLabel, 'Ανεπαρκές ιστορικό');
// Fleet average = round((8350 + 8392 + 7350) / 3) = 8031
assert.equal(brakeRes.comparison.fleetAvgKm, 8031);
assert.equal(brakeRes.comparison.sampleIntervals, 3);
assert.equal(brakeRes.comparison.sampleBikes, 2);

// Bidirectional sort avg_asc places bike-b (7350) before bike-a (8371), while insufficient remains at bottom
const brakeAsc = buildPartsCatalog([bikeA, bikeB, bikeSingle], { q: 'σιαγώνες', sort: 'avg_asc' });
assert.equal(brakeAsc.comparison.rows[0].bikeId, 'bike-b');
assert.equal(brakeAsc.comparison.rows[1].bikeId, 'bike-a');
assert.equal(brakeAsc.comparison.rows[2].bikeId, 'bike-c');

// 2. Synonyms, accents, singular/plural & part codes + zero false merging
assert.equal(buildPartsCatalog([bikeA], { q: 'λάστιχο' }).totalEvents, 3, 'λάστιχο must find all tyre sizes (2.50-17 x2 + 2.75-17)');
assert.equal(buildPartsCatalog([bikeA], { q: 'ελαστικά' }).totalEvents, 3);
assert.equal(buildPartsCatalog([bikeA], { q: 'ΕΛΑΣΤΙΚΟ ΓΙΑ ΠΑΠΙ' }).totalEvents, 3);
// Distinct 2.50-17 (2 events on a1 & a3) vs 2.75-17 (1 event on a1) never mixed! Two tyres in same service a1 do NOT create consecutive interval!
const tyre250 = buildPartsCatalog([bikeA], { q: 'λάστιχα', comparableKey: 'tyres|tyre|2.50-17||' });
assert.equal(tyre250.comparison.rows[0].avgIntervalKm, 30192 - 13450);
assert.equal(tyre250.comparison.rows[0].validIntervalCount, 1);

const plugs = buildPartsCatalog([bikeA], { q: 'C7HSA' });
assert.equal(plugs.totalEvents, 1, 'Manual + OCR Μπουζί C7HSA must dedup to 1 event on same service');
assert.equal(plugs.events[0].code, 'C7HSA');

// «φρένα» groups shoes + pads without equating them; «φίλτρο» finds both air & oil filters cleanly
const brakesGroup = buildPartsCatalog([bikeB], { q: 'φρένα' });
assert(brakesGroup.comparableOptions.some(o => o.key.includes('brake_shoes')));
assert(brakesGroup.comparableOptions.some(o => o.key.includes('brake_pads')));
const filterSearch = buildPartsCatalog([bikeA], { q: 'φίλτρο' });
assert.equal(filterSearch.comparableOptions.length, 2, 'Air filter and oil filter must stay distinct');

// Dynamic non-hardcoded category
const cable = buildPartsCatalog([bikeA], { q: 'ντίζα' });
assert.equal(cable.categories.some(c => c.label === 'Ντίζα'), true);

// Reset / unknown km guard -> Μη διαθέσιμο
const invalidKm = buildPartsCatalog([bikeSingle], { category: 'filters' });
assert.equal(invalidKm.comparison.rows[0].avgIntervalKm, null);
assert.equal(invalidKm.comparison.rows[0].status, 'unavailable');

// Period rule: dateFrom 2026-10-01 includes completed interval 21.800 -> 30.192 (8.392) using preceding a2 change!
const period = buildPartsCatalog([bikeA], { q: 'σιαγώνες', dateFrom: '2026-10-01', dateTo: '2026-12-01' });
assert.equal(period.events.length, 1);
assert.equal(period.events[0].deltaKm, 8392);
assert.equal(period.comparison.rows[0].avgIntervalKm, 8392);

// 3. Full Worker GET /fleet-ui/api/admin/parts-history endpoint + delete reflection
const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');
const origin = 'https://parts-183.invalid';
const pin = '9524';
const recovery = 'P'.repeat(43);
const code = await build({ entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'], bundle: true, write: false, format: 'esm', platform: 'neutral' });
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: code.outputFiles[0].text, compatibilityDate: '2026-09-05',
  d1Databases: { FLEET_DB: 'parts-183-db' }, r2Buckets: ['FLEET_DOCUMENTS'],
  bindings: {
    FLEET_REHEARSAL_ENABLED: '1', FLEET_WEB_READ_ENABLED: '1', FLEET_CLASSIC_UI: '1',
    FLEET_WORKSPACE_SCHEMA: '1', FLEET_WORKSPACE_AUTHORITY: '1', FLEET_WORKSPACE_DOCUMENTS: '1',
    FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_SERVICE_LIFECYCLE: '1', FLEET_INVOICE_PROCESSING: '1',
    FLEET_INVOICE_HOSTS: 'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER: 'parts-183-pepper-'.repeat(3)
  }
}));
const checked = async res => { if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + await res.text()); return res.json(); };
try {
  const db = await runtime.getD1Database('FLEET_DB');
  const migrationRoot = 'cloudflare-worker/hybrid-fleet/migrations';
  for (const file of (await readdir(migrationRoot)).sort()) {
    const sql = (await readFile(path.join(migrationRoot, file), 'utf8')).replace(/^--.*$/gm, '');
    const trig = sql.indexOf('CREATE TRIGGER');
    const stmts = (trig === -1 ? sql : sql.slice(0, trig)).split(';').filter(v => v.trim());
    if (trig !== -1) stmts.push(sql.slice(trig));
    await db.batch(stmts.map(v => db.prepare(v)));
  }
  await db.prepare("INSERT INTO fleet_workspace_authority SELECT 1,epoch,'owner',0,0,0,1 FROM fleet_rehearsal_state").run();
  await db.prepare("INSERT INTO fleet_invoice_stage VALUES(1,'synthetic',0,1)").run();

  const call = (route, method, body, headers = {}) => runtime.dispatchFetch(origin + route, {
    method,
    headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  await checked(await call('/api/fleet-web/v1/enroll', 'POST', { pin, recoveryCredential: recovery }));
  const login = await call('/api/fleet-web/v1/login', 'POST', { pin });
  const auth = {
    Cookie: login.headers.getSetCookie().find(v => v.startsWith('__Host-fleetSession=')).split(';')[0],
    'X-Fleet-CSRF': (await login.json()).csrf
  };

  const b1 = randomUUID(), s1 = randomUUID();
  await checked(await call('/fleet-ui/api/sync/bike', 'POST', {
    bike: { id: b1, name: 'ΧΧΧ 100', lastServiceKm: 12000, intervalKm: 1000,
      history: [{ id: s1, type: 'service', km: 12000, date: '2026-11-16', tasks: ['Γενικός έλεγχος'] }] }
  }, auth));
  const sha = createHash('sha256').update('parts-pdf-1').digest('hex');
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(b1, 'pdf:' + sha, s1, JSON.stringify({
      name: 'ΤΔΑ-PARTS.pdf', sha256: sha, size: 800, contentType: 'application/pdf',
      reviewedAt: '2026-11-16T12:00:00Z', supplier: 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.', invoiceNumber: 'ΤΔΑ-999',
      invoiceDate: '2026-11-16', totalAmount: '25.00',
      lineItems: ['Μπουζί NGK C7HSA', 'Φίλτρο αέρα']
    })).run();

  const partsApi = await checked(await call('/fleet-ui/api/admin/parts-history?q=C7HSA', 'GET', null, auth));
  assert.equal(partsApi.totalEvents, 1);
  assert.equal(partsApi.events[0].plate, 'ΧΧΧ 100');

  await checked(await call('/fleet-ui/api/service-documents', 'DELETE', {
    bikeId: b1, entryId: s1, key: 'service-documents/fleet-ui/' + [b1, s1, 'invoice', 'pdf:' + sha].map(encodeURIComponent).join('/')
  }, auth));
  const afterDel = await checked(await call('/fleet-ui/api/admin/parts-history?q=C7HSA', 'GET', null, auth));
  assert.equal(afterDel.totalEvents, 0, 'Deleted invoice part must disappear immediately from parts-history');

  console.log('PASS test-fleet-parts-history-183.mjs');
} finally {
  await runtime.dispose();
}
