import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { confirmedServiceItems } from '../cloudflare-worker/hybrid-fleet/maintenance/service-items.js';
import { distinctServiceInvoices, serviceInvoiceFacts, withConfirmedMaintenance } from '../cloudflare-worker/hybrid-fleet/maintenance/service-work.js';

// 1. Manual-only service
const manualEntry = {
  id: 'svc-manual', type: 'service', date: '2026-10-01', km: 5000,
  tasks: ['Αλλαγή λαδιών', 'Έλεγχος αλυσίδας'],
  serviceLifecycle: { phase: 'completed', sentOn: '2026-10-01', manualFields: { tasks: true, oilChanged: true } }
};
const manualItems = confirmedServiceItems(manualEntry, []);
assert.equal(manualItems.length, 2);
assert.equal(manualItems.every(i => i.kind === 'work' && i.invoicedOnly === false && i.manual === true), true);

// 2. Multi-item confirmed invoice + noise filtering + generic Επισκευή + distinct sizes/positions/filters + smart duplicate folding
const rawLines = [
  'Κωδικός Περιγραφή Ποσότητα Τελικό',
  'Μεγάλο service 1 Τεμάχια 10,00',
  'Εργασία αλλαγής λαδιών 1 Τεμάχια 8,00',
  'Λάδι κινητήρα YAMALUBE 10W-40 1 Τεμάχια 11,50',
  'Φίλτρο λαδιού 1 Τεμάχια 5,50',
  'Φίλτρο αέρα 1 Τεμάχια 7,50',
  'Σιαγώνες φρένων πίσω 1 Τεμάχια 14,00',
  'Τακάκια φρένων εμπρός 1 Τεμάχια 16,00',
  'Μπουζί NGK C7HSA 1 Τεμάχια 4,50',
  'Ελαστικό 2.50–17 1 Τεμάχια 32,00',
  'Ελαστικό 2.75–17 1 Τεμάχια 36,00',
  'Αεροθάλαμος 1 Τεμάχια 8,00',
  'Κάλυμμα μαρσπιέ οδηγού 1 Τεμάχια 6,00',
  'Κάλυμμα μαρσπιέ οδηγού 1 Τεμάχια 6,00',
  'Επισκευή 1 Τεμάχια 12,00',
  'Όροι πληρωμής: Τοις μετρητοίς',
  'Συνολική Αξία: 177,00'
].join('\n');
const lineItems = [
  'Μεγάλο service',
  'Εργασία αλλαγής λαδιών',
  'Λάδι κινητήρα YAMALUBE 10W-40',
  'Φίλτρο λαδιού',
  'Φίλτρο αέρα',
  'Σιαγώνες φρένων πίσω',
  'Τακάκια φρένων εμπρός',
  'Μπουζί NGK C7HSA',
  'Ελαστικό 2.50–17',
  'Ελαστικό 2.75–17',
  'Αεροθάλαμος',
  'Κάλυμμα μαρσπιέ οδηγού',
  'Κάλυμμα μαρσπιέ οδηγού',
  'Επισκευή'
];
const shaA = 'a'.repeat(64);
const invDataA = {
  supplier: 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.', invoiceNumber: 'ΤΔΑ-900', invoiceDate: '2026-11-16',
  totalAmount: '177.00', sha256: shaA, reviewedAt: '2026-11-16T12:00:00Z',
  lineItems, rawText: rawLines
};
// Retry duplicate record with identical shaA + evidence must collapse cleanly without double counting
const distinct = distinctServiceInvoices([
  { record_id: 'pdf:' + shaA, data: JSON.stringify(invDataA) },
  { record_id: 'inv-retry-dup', data: JSON.stringify(invDataA) }
]);
assert.equal(distinct.length, 1);

const multiEntry = {
  id: 'svc-multi', type: 'service', date: '2026-11-16', km: 30192,
  tasks: ['Μεγάλο service', 'Αλλαγή λαδιών', 'Μπουζί NGK C7HSA'],
  serviceLifecycle: { phase: 'completed', sentOn: '2026-11-16' }
};
const items = confirmedServiceItems(multiEntry, distinct);
const labels = items.map(i => i.label);

// Exact dedup assertions:
assert.equal(items.filter(i => i.label.startsWith('Αλλαγή λαδιών')).length, 1, 'Manual Αλλαγή λαδιών + Εργασία αλλαγής λαδιών + Λάδι 10W-40 must fold into ONE entry');
assert.equal(items.filter(i => i.label === 'Μεγάλο service').length, 1);
assert.equal(items.filter(i => i.label === 'Μπουζί NGK C7HSA').length, 1, 'Manual + OCR Μπουζί NGK C7HSA must fold cleanly to 1 entry with qty=1');
assert.equal(items.find(i => i.label === 'Μπουζί NGK C7HSA').quantity, 1);
assert(labels.includes('Φίλτρο λαδιού'));
assert(labels.includes('Φίλτρο αέρα'));
assert(labels.includes('Σιαγώνες φρένων πίσω'));
assert(labels.includes('Τακάκια φρένων εμπρός'));
assert(labels.includes('Ελαστικό 2.50–17'));
assert(labels.includes('Ελαστικό 2.75–17'));
assert(labels.includes('Αεροθάλαμος'));
assert(labels.includes('Επισκευή'), 'Generic Επισκευή must stay Επισκευή without invented details');
assert.equal(items.find(i => i.label === 'Κάλυμμα μαρσπιέ οδηγού').quantity, 2, 'Two distinct invoice lines on same invoice must sum quantity accurately');
assert.equal(items.find(i => i.label === 'Φίλτρο λαδιού').invoicedOnly, true);
assert.equal(items.find(i => i.label === 'Μεγάλο service').invoicedOnly, false);

// 3. Part-only oil purchase NEVER resets oil maintenance cycle
const partOnlyOilEntry = {
  id: 'svc-oil-part', type: 'service', date: '2026-11-18', km: 31000,
  tasks: ['Έλεγχος αλυσίδας'], oilChanged: false,
  serviceLifecycle: { phase: 'completed', sentOn: '2026-11-18' }
};
const shaB = 'b'.repeat(64);
const oilPartInv = distinctServiceInvoices([{
  record_id: 'pdf:' + shaB,
  data: JSON.stringify({
    supplier: 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.', invoiceNumber: 'ΤΔΑ-901', invoiceDate: '2026-11-18',
    totalAmount: '12.00', sha256: shaB, reviewedAt: '2026-11-18T10:00:00Z',
    lineItems: ['Λάδι κινητήρα YAMALUBE 10W-40']
  })
}]);
const oilPartItems = confirmedServiceItems(partOnlyOilEntry, oilPartInv);
assert.equal(oilPartItems.some(i => i.invoicedOnly === true && /YAMALUBE/.test(i.label)), true);
const maintCheck = withConfirmedMaintenance(partOnlyOilEntry, oilPartInv);
assert.equal(maintCheck.oilChanged, false, 'Buying engine oil line on invoice without oil change labor must NOT reset oilChanged cycle');
assert.equal(serviceInvoiceFacts(distinct).invoiceTotalCents, 17700, 'Invoice total must not be double-counted');

// 4. Older service without serviceLifecycle + unconfirmed OCR job excluded + work correction + delete invoice live API
const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');
const origin = 'https://items-183.invalid';
const pin = '7391';
const recovery = 'R'.repeat(43);
const code = await build({ entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'], bundle: true, write: false, format: 'esm', platform: 'neutral' });
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: code.outputFiles[0].text, compatibilityDate: '2026-09-05',
  d1Databases: { FLEET_DB: 'items-183-db' }, r2Buckets: ['FLEET_DOCUMENTS'],
  bindings: {
    FLEET_REHEARSAL_ENABLED: '1', FLEET_WEB_READ_ENABLED: '1', FLEET_CLASSIC_UI: '1',
    FLEET_WORKSPACE_SCHEMA: '1', FLEET_WORKSPACE_AUTHORITY: '1', FLEET_WORKSPACE_DOCUMENTS: '1',
    FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_SERVICE_LIFECYCLE: '1', FLEET_INVOICE_PROCESSING: '1',
    FLEET_INVOICE_HOSTS: 'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER: 'items-183-pepper-'.repeat(3)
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

  const bikeId = randomUUID(), oldSvcId = randomUUID();
  await checked(await call('/fleet-ui/api/sync/bike', 'POST', {
    bike: {
      id: bikeId, name: 'ΚΜΛ 404', lastServiceKm: 9000, intervalKm: 1000,
      history: [{ id: oldSvcId, type: 'service', km: 9000, date: '2026-06-15', tasks: ['Γενικός έλεγχος'] }]
    }
  }, auth));

  const shaC = createHash('sha256').update('%PDF-old-service').digest('hex');
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(bikeId, 'pdf:' + shaC, oldSvcId, JSON.stringify({
      name: 'ΤΔΑ-OLD.pdf', sha256: shaC, size: 1200, contentType: 'application/pdf',
      reviewedAt: '2026-06-15T12:00:00Z', supplier: 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.', invoiceNumber: 'ΤΔΑ-OLD',
      invoiceDate: '2026-06-15', totalAmount: '25.00',
      lineItems: ['Γενικός έλεγχος', 'Μπουζί NGK C7HSA', 'Φίλτρο αέρα']
    })).run();
  // Unconfirmed review job on the SAME service must NOT leak into confirmedItems
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','invoice_read_incomplete',1,?)`)
    .bind(randomUUID(), 'fp-unconf', bikeId, oldSvcId, createHash('sha256').update('unconf').digest('hex'),
      JSON.stringify({ qrUrl: 'https://invoice.fixture.invalid/unconf', lineItems: ['Υποτιθέμενο μη επιβεβαιωμένο εξάρτημα'] }), Date.now()).run();

  const view1 = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, 'GET', null, auth));
  const oldSvc = view1.bike.history.find(e => e.id === oldSvcId);
  assert.equal(oldSvc.confirmedItems.length, 3);
  assert(oldSvc.confirmedItems.some(i => i.label === 'Μπουζί NGK C7HSA' && i.invoicedOnly === true));
  assert(oldSvc.confirmedItems.some(i => i.label === 'Φίλτρο αέρα' && i.invoicedOnly === true));
  assert.equal(oldSvc.confirmedItems.some(i => /Υποτιθέμενο/.test(i.label)), false);

  // Removing attachment updates confirmedItems immediately without touching manual task
  await checked(await call('/fleet-ui/api/service-documents', 'DELETE', {
    bikeId, entryId: oldSvcId, key: 'service-documents/fleet-ui/' + [bikeId, oldSvcId, 'invoice', 'pdf:' + shaC].map(encodeURIComponent).join('/')
  }, auth));
  const view2 = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, 'GET', null, auth));
  const afterDel = view2.bike.history.find(e => e.id === oldSvcId);
  assert.deepEqual(afterDel.confirmedItems.map(i => i.label), ['Γενικός έλεγχος']);

  console.log('PASS test-fleet-invoice-items-183.mjs');
} finally {
  await runtime.dispose();
}
