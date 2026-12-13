import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseInvoiceText } from '../cloudflare-worker/src/invoice-extraction.js';
import { parseImpactTables } from '../cloudflare-worker/hybrid-fleet/invoices/impact-layout.js';
import { CANONICAL_YAMAHA_NOULAS, extractIssuerAndRecipient, resolveInvoiceSupplier } from '../cloudflare-worker/hybrid-fleet/invoices/supplier-normalization.js';

// 1. Issuer vs Recipient extraction in PDF text
const rawPdfText = [
  'Στοιχεία Εκδότη',
  'Επωνυμία: ΝΟΥΛΑΣ Ο.Ε.',
  'ΑΦΜ: 099999999',
  'Στοιχεία Πελάτη',
  'Επωνυμία: ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ',
  'ΑΦΜ: 088888888',
  'Περιγραφή Ποσότητα Τελικό',
  'Αλλαγή λαδιών 1 Τεμάχια 15,00',
  'Συνολική Αξία: 15,00'
].join('\n');
const parsedPdf = parseInvoiceText(rawPdfText);
assert.equal(parsedPdf.data.supplier, 'ΝΟΥΛΑΣ Ο.Ε.', 'parseInvoiceText must pick issuer Επωνυμία, never recipient');
const parties = extractIssuerAndRecipient(rawPdfText);
assert.equal(parties.issuerName, 'ΝΟΥΛΑΣ Ο.Ε.');
assert.equal(parties.recipientName, 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ');

// 2. Corrupted recipient-as-supplier & spelling variants normalized to CANONICAL_YAMAHA_NOULAS
for (const variant of ['ΝΟΥΛΑΣ Ο.Ε.', 'Yamaha Νούλας ΟΕ', 'Νουλας Ο.Ε', 'YAMAHA ΝΟΥΛΑΣ']) {
  const res = resolveInvoiceSupplier({ supplier: variant });
  assert.equal(res.supplier, CANONICAL_YAMAHA_NOULAS);
}
const fixedLeaked = resolveInvoiceSupplier({ supplier: 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ', rawText: rawPdfText });
assert.equal(fixedLeaked.supplier, CANONICAL_YAMAHA_NOULAS);
assert.equal(fixedLeaked.replacedRecipient, true);

// Blank supplier with Noulas issuer in rawText
const fixedBlank = resolveInvoiceSupplier({ supplier: '', rawText: rawPdfText });
assert.equal(fixedBlank.supplier, CANONICAL_YAMAHA_NOULAS);

// 3. Leaked recipient on non-Noulas workshop must NOT guess YAMAHA ΝΟΥΛΑΣ Ο.Ε.
const otherRaw = [
  'Στοιχεία Εκδότη',
  'Επωνυμία: ΜΟΤΟ ΚΕΝΤΡΟ ΠΕΙΡΑΙΑ Ο.Ε.',
  'Στοιχεία Λήπτη',
  'Επωνυμία: ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ'
].join('\n');
const otherFixed = resolveInvoiceSupplier({ supplier: 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ', rawText: otherRaw });
assert.equal(otherFixed.supplier, 'ΜΟΤΟ ΚΕΝΤΡΟ ΠΕΙΡΑΙΑ Ο.Ε.');

// Genuinely different suppliers (other workshop, KTEO, insurance) preserved verbatim
for (const genuine of ['ΜΟΤΟ ΚΕΝΤΡΟ ΠΕΙΡΑΙΑ Ο.Ε.', 'ΚΤΕΟ ΑΤΤΙΚΗΣ', 'ΑΣΦΑΛΕΙΑ ΣΥΝΘΕΤΙΚΗ Α.Ε.']) {
  assert.equal(resolveInvoiceSupplier({ supplier: genuine }).supplier, genuine);
}

// Recipient leaked with no issuer anywhere -> strip recipient name cleanly & flag review
const ambiguousLeaked = resolveInvoiceSupplier({
  supplier: 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ',
  rawText: 'Στοιχεία Πελάτη\nΕπωνυμία: ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ\nΑΦΜ: 088888888'
});
assert.equal(ambiguousLeaked.supplier, '');
assert.equal(ambiguousLeaked.needsReview, true);

// 4. Impact layout in-table section headings
const tableHeaders = ['Κωδικός', 'Περιγραφή', 'Ποσότητα', 'M.M.', 'Ποσότητα 2', 'Μονάδα μέτρησης EN', 'Τιμή Μονάδας', 'Εκπτ. 1 %', 'Έκπτ. 1', 'Εκπτ. 2 %', 'Εκπτ. 2', 'Εκπτ. 3 %', 'Εκπτ. 3', 'Καθαρή Αξία', 'Σύνολο Εκπτώσεων', 'Κατηγορία Φ.Π.Α', 'Σύνολο Φ.Π.Α', 'Τελικό'];
const impact = parseImpactTables([
  { section: '', rows: [{ cells: tableHeaders }, { cells: ['K1', 'Φίλτρο αέρα', '1', 'Τεμ', '1', 'EA', '10,00', '0', '0', '0', '0', '0', '0', '10,00', '0', '24%', '2,40', '12,40'] }] },
  { section: '', rows: [
    { cells: ['Στοιχεία Πελάτη'] }, { cells: ['Επωνυμία', 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ'] },
    { cells: ['Στοιχεία Εκδότη'] }, { cells: ['Επωνυμία', 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.'] }
  ] },
  { section: '', rows: [
    { cells: ['Σύνολο Καθαρού Ποσού', '10,00'] },
    { cells: ['Σύνολο Φ.Π.Α', '2,40'] },
    { cells: ['Συνολική Αξία', '12,40'] },
    { cells: ['Σειρά Παραστατικού', 'ΤΔΑ'] },
    { cells: ['ΑΑ Παραστατικού', '501'] },
    { cells: ['Ημερομηνία Έκδοσης', '16/11/2026'] },
    { cells: ['Μοναδικός Αριθμός Καταχώρησης Παραστατικού', '987654321098'] }
  ] }
]);
assert.equal(impact.ok, true);
assert.equal(impact.data.supplier, 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.');

// 5. End-to-end Worker: retroactive read, dry-run/confirmed backfill without losing PDF/fiscal/rawText, manual edit preserved across retries
const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');
const origin = 'https://supplier-183.invalid';
const pin = '8412';
const recovery = 'S'.repeat(43);
const code = await build({ entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'], bundle: true, write: false, format: 'esm', platform: 'neutral' });
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: code.outputFiles[0].text, compatibilityDate: '2026-09-05',
  d1Databases: { FLEET_DB: 'supplier-183-db' }, r2Buckets: ['FLEET_DOCUMENTS'],
  bindings: {
    FLEET_REHEARSAL_ENABLED: '1', FLEET_WEB_READ_ENABLED: '1', FLEET_CLASSIC_UI: '1',
    FLEET_WORKSPACE_SCHEMA: '1', FLEET_WORKSPACE_AUTHORITY: '1', FLEET_WORKSPACE_DOCUMENTS: '1',
    FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_SERVICE_LIFECYCLE: '1', FLEET_INVOICE_PROCESSING: '1',
    FLEET_INVOICE_HOSTS: 'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER: 'supplier-183-pepper-'.repeat(3)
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

  const bikeId = randomUUID(), svc1 = randomUUID(), svc2 = randomUUID();
  await checked(await call('/fleet-ui/api/sync/bike', 'POST', {
    bike: {
      id: bikeId, name: 'ΝΤΣ 777', lastServiceKm: 10000, intervalKm: 1000,
      history: [{ id: svc1, type: 'service', km: 10000, date: '2026-11-16', tasks: ['Αλλαγή λαδιών'], workshop: 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ' }]
    }
  }, auth));
  const snap1 = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, 'GET', null, auth));
  await checked(await call('/fleet-ui/api/sync/bike', 'POST', {
    bike: {
      ...snap1.bike,
      history: [...snap1.bike.history, { id: svc2, type: 'service', km: 8000, date: '2026-08-10', tasks: ['ΚΤΕΟ'], workshop: 'ΚΤΕΟ ΠΕΡΙΣΤΕΡΙΟΥ' }]
    }
  }, auth));

  const sha1 = createHash('sha256').update('noulas-pdf').digest('hex');
  const sha2 = createHash('sha256').update('kteo-pdf').digest('hex');
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(bikeId, 'pdf:' + sha1, svc1, JSON.stringify({
      name: 'ΤΔΑ-777.pdf', sha256: sha1, size: 900, contentType: 'application/pdf',
      reviewedAt: '2026-11-16T12:00:00Z', supplier: 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ',
      invoiceNumber: 'ΤΔΑ-777', invoiceDate: '2026-11-16', totalAmount: '15.00', mark: '111222333444',
      lineItems: ['Αλλαγή λαδιών'], rawText: rawPdfText
    })).run();
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(bikeId, 'pdf:' + sha2, svc2, JSON.stringify({
      name: 'ΑΠΥ-ΚΤΕΟ.pdf', sha256: sha2, size: 700, contentType: 'application/pdf',
      reviewedAt: '2026-08-10T10:00:00Z', supplier: 'ΚΤΕΟ ΠΕΡΙΣΤΕΡΙΟΥ',
      invoiceNumber: 'ΚΤΕΟ-12', invoiceDate: '2026-08-10', totalAmount: '25.00',
      lineItems: ['Τεχνικός έλεγχος ΚΤΕΟ']
    })).run();

  // Retroactive history read fixes svc1 immediately and keeps KTEO unchanged
  const histRead = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, 'GET', null, auth));
  const e1 = histRead.bike.history.find(e => e.id === svc1);
  const e2 = histRead.bike.history.find(e => e.id === svc2);
  assert.equal(e1.invoiceData.supplier, CANONICAL_YAMAHA_NOULAS);
  assert.equal(e1.attachments[0].ocr.rawSupplier, 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ');
  assert.equal(e2.invoiceData.supplier, 'ΚΤΕΟ ΠΕΡΙΣΤΕΡΙΟΥ');

  // Dry-run backfill finds 1 candidate; confirmed backfill updates stored invoice safely & preserves rawText/mark/totalAmount; replay is idempotent
  const dry = await checked(await call('/fleet-ui/api/admin/suppliers/backfill', 'POST', { dryRun: true }, auth));
  assert.equal(dry.matched, 1);
  const done = await checked(await call('/fleet-ui/api/admin/suppliers/backfill', 'POST', { confirm: true }, auth));
  assert.equal(done.updated, 1);
  const storedRow = JSON.parse((await db.prepare("SELECT data FROM fleet_records WHERE kind='invoice' AND record_id=?").bind('pdf:' + sha1).first()).data);
  assert.equal(storedRow.supplier, CANONICAL_YAMAHA_NOULAS);
  assert.equal(storedRow.rawSupplier, 'ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ ΙΚΕ');
  assert.equal(storedRow.rawText, rawPdfText);
  assert.equal(storedRow.mark, '111222333444');
  assert.equal(storedRow.totalAmount, '15.00');
  const idempotent = await checked(await call('/fleet-ui/api/admin/suppliers/backfill', 'POST', { confirm: true }, auth));
  assert.equal(idempotent.matched, 0);

  // Manual correction overrides invoice supplier & survives subsequent reads
  const snapBeforeEdit = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, 'GET', null, auth));
  await checked(await call(`/fleet-ui/api/admin/fleet/${bikeId}/history/${svc1}/edit`, 'POST', {
    date: e1.date, km: e1.km, tasks: ['Αλλαγή λαδιών'], workshop: 'ΧΕΙΡΟΚΙΝΗΤΟ ΣΥΝΕΡΓΕΙΟ', cost: '15.00',
    oilChanged: true, majorService: false, cloudRevision: e1.cloudRevision, cloudMachineRevision: snapBeforeEdit.bike.cloudRevision
  }, auth));
  const afterManual = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeId, 'GET', null, auth));
  assert.equal(afterManual.bike.history.find(e => e.id === svc1).invoiceData.supplier, 'ΧΕΙΡΟΚΙΝΗΤΟ ΣΥΝΕΡΓΕΙΟ');

  console.log('PASS test-fleet-supplier-normalization-183.mjs');
} finally {
  await runtime.dispose();
}
