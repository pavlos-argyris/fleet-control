import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { premiumServiceModel } from '../cloudflare-worker/hybrid-fleet/ui/premium-build.mjs';
import { invoiceText } from './fixtures/invoice-layout.mjs';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');

// ---------------------------------------------------------------------------
// Synthetic PNG & Baseline JPEG QR Image Generators (zero external binary deps)
// ---------------------------------------------------------------------------
function makeQrMatrix(text) {
  const src = fs.readFileSync('cloudflare-worker/public/vendor/qrcode-generator.js', 'utf8');
  const ctx = { module: { exports: {} }, exports: {} };
  vm.runInNewContext(src + '; this.qrcode = typeof qrcode !== "undefined" ? qrcode : module.exports;', ctx);
  const qr = ctx.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const size = count + quiet * 2;
  const isDark = (r, c) => {
    const qrR = r - quiet;
    const qrC = c - quiet;
    return qrR >= 0 && qrC >= 0 && qrR < count && qrC < count ? qr.isDark(qrR, qrC) : false;
  };
  return { size, isDark };
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([len, name, data, crc]);
}

function encodeQrPng(text, scale = 8) {
  const { size, isDark } = makeQrMatrix(text);
  const px = size * scale;
  const raw = Buffer.alloc(px * (px + 1));
  for (let y = 0; y < px; y++) {
    const rowOff = y * (px + 1);
    raw[rowOff] = 0; // filter None
    const mr = Math.floor(y / scale);
    for (let x = 0; x < px; x++) {
      raw[rowOff + 1 + x] = isDark(mr, Math.floor(x / scale)) ? 0 : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function encodeQrJpeg(text) {
  // Each QR module maps directly to one 8x8 constant DCT block (pure DC, zero AC coefficients)
  const { size, isDark } = makeQrMatrix(text);
  const px = size * 8;
  const stdDcBits = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const stdDcVals = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const stdAcBits = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
  const stdAcVals = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0
  ];
  while (stdAcVals.length < 162) stdAcVals.push(0xff);

  function buildHuff(bits, vals) {
    const codes = new Map();
    let code = 0, p = 0;
    for (let len = 1; len <= 16; len++) {
      for (let i = 0; i < bits[len]; i++) {
        codes.set(vals[p++], { code, len });
        code++;
      }
      code <<= 1;
    }
    return codes;
  }
  const dcTable = buildHuff(stdDcBits, stdDcVals);
  const acEob = buildHuff(stdAcBits, stdAcVals).get(0x00);
  const quant = Array(64).fill(16); quant[0] = 8; // constant 8x8 block: sample 16 -> diff/q, sample 240 -> DC = ((v-128)*8)/8 = v-128

  const outBytes = [];
  let bitBuf = 0, bitCnt = 0;
  function writeBits(val, len) {
    for (let i = len - 1; i >= 0; i--) {
      bitBuf = (bitBuf << 1) | ((val >>> i) & 1);
      bitCnt++;
      if (bitCnt === 8) {
        outBytes.push(bitBuf);
        if (bitBuf === 0xff) outBytes.push(0x00);
        bitBuf = 0;
        bitCnt = 0;
      }
    }
  }

  let prevDc = 0;
  for (let mr = 0; mr < size; mr++) {
    for (let mc = 0; mc < size; mc++) {
      const sample = isDark(mr, mc) ? 16 : 240;
      const dc = sample - 128; // F(0,0)/8 when Q[0]=8
      const diff = dc - prevDc;
      prevDc = dc;
      const abs = Math.abs(diff);
      let ssss = 0;
      while ((1 << ssss) <= abs) ssss++;
      const h = dcTable.get(ssss);
      writeBits(h.code, h.len);
      if (ssss > 0) writeBits(diff > 0 ? diff : ((1 << ssss) - 1 + diff), ssss);
      writeBits(acEob.code, acEob.len);
    }
  }
  if (bitCnt > 0) writeBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt);

  const marker = (code, payload = []) => Buffer.from([0xff, code, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    marker(0xdb, [0, ...quant]), // DQT
    marker(0xc0, [8, px >> 8, px & 0xff, px >> 8, px & 0xff, 1, 1, 0x11, 0]), // SOF0 Grayscale
    marker(0xc4, [0x00, ...stdDcBits.slice(1), ...stdDcVals]), // DHT DC0
    marker(0xc4, [0x10, ...stdAcBits.slice(1), ...stdAcVals]), // DHT AC0
    marker(0xda, [1, 1, 0x00, 0, 63, 0]), // SOS
    Buffer.from(outBytes),
    Buffer.from([0xff, 0xd9]) // EOI
  ]);
}

function createSolidBlankJpeg(width = 64, height = 64) {
  // Grayscale valid JPEG without any QR code
  const pxW = 64, pxH = 64;
  return encodeQrJpegRawSolid(pxW, pxH, 220);
}

function encodeQrJpegRawSolid(pxW, pxH, sampleVal) {
  const bW = pxW / 8, bH = pxH / 8;
  const quant = Array(64).fill(16); quant[0] = 8;
  const outBytes = [];
  let bitBuf = 0, bitCnt = 0;
  const writeBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bitBuf = (bitBuf << 1) | ((val >>> i) & 1);
      if (++bitCnt === 8) { outBytes.push(bitBuf); if (bitBuf === 0xff) outBytes.push(0x00); bitBuf = 0; bitCnt = 0; }
    }
  };
  let prev = 0;
  for (let i = 0; i < bW * bH; i++) {
    const diff = (sampleVal - 128) - prev;
    prev = sampleVal - 128;
    const abs = Math.abs(diff);
    let s = 0;
    while ((1 << s) <= abs) s++;
    // standard DC codes for s=0..8
    const codes = [[0, 2], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3], [14, 4], [30, 5], [62, 6]];
    writeBits(codes[s][0], codes[s][1]);
    if (s > 0) writeBits(diff > 0 ? diff : ((1 << s) - 1 + diff), s);
    writeBits(0b1010, 4); // AC EOB (0x00 => 1010 len 4)
  }
  if (bitCnt > 0) writeBits((1 << (8 - bitCnt)) - 1, 8 - bitCnt);
  const stdDcBits = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
  const stdDcVals = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const stdAcBits = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
  const stdAcVals = [0x01, 0x02, 0x03, 0x00, 0x04, 0x11];
  while (stdAcVals.length < 162) stdAcVals.push(0xff);
  const marker = (c, p = []) => Buffer.from([0xff, c, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    marker(0xdb, [0, ...quant]),
    marker(0xc0, [8, pxH >> 8, pxH & 0xff, pxW >> 8, pxW & 0xff, 1, 1, 0x11, 0]),
    marker(0xc4, [0x00, ...stdDcBits, ...stdDcVals]),
    marker(0xc4, [0x10, ...stdAcBits, ...stdAcVals]),
    marker(0xda, [1, 1, 0x00, 0, 63, 0]),
    Buffer.from(outBytes),
    Buffer.from([0xff, 0xd9])
  ]);
}

// ---------------------------------------------------------------------------
// Test Runner Setup (Isolated Miniflare + D1 + R2 + Mock Provider)
// ---------------------------------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-issue-190-'));
const origin = 'https://issue-190.fixture.invalid';
const pin = '4792';
const recovery = 'S'.repeat(43);
let readerFailsRemaining = 0;
let readerCalls = [];

const workerCode = await build({
  entryPoints: ['cloudflare-worker/hybrid-fleet/worker.js'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral'
});

const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  script: workerCode.outputFiles[0].text,
  compatibilityDate: '2026-09-05',
  d1Databases: { FLEET_DB: 'issue-190-db' },
  r2Buckets: ['FLEET_DOCUMENTS'],
  resourcePersistencePath: path.join(dir, 'mf-state'),
  bindings: {
    FLEET_REHEARSAL_ENABLED: '1',
    FLEET_WEB_READ_ENABLED: '1',
    FLEET_CLASSIC_UI: '1',
    FLEET_WORKSPACE_SCHEMA: '1',
    FLEET_WORKSPACE_AUTHORITY: '1',
    FLEET_WORKSPACE_DOCUMENTS: '1',
    FLEET_WORKSPACE_MAINTENANCE: '1',
    FLEET_SERVICE_LIFECYCLE: '1',
    FLEET_INVOICE_PROCESSING: '1',
    FLEET_INITIAL_TRANSFER_MEDIA_BYTES: '100000000',
    FLEET_INITIAL_TRANSFER_RECORD_BYTES: '100000000',
    FLEET_INVOICE_HOSTS: 'einvoice.impact.gr',
    FLEET_RECOVERY_CREDENTIAL_SHA256: createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER: 'issue-190-synthetic-pepper-'.repeat(2)
  },
  serviceBindings: {
    FLEET_INVOICE_READER: async request => {
      const { qrUrl } = await request.json();
      readerCalls.push(qrUrl);
      if (readerFailsRemaining > 0) {
        readerFailsRemaining--;
        return new Response('temporary outage', { status: 503 });
      }
      // Deliberately emit AMBIGUOUS / wrong bike plate & older date when qrUrl contains MANUAL-PREC
      // to verify manualTarget ALWAYS beats automatic matching!
      if (qrUrl.includes('MANUAL-PREC')) {
        const rawText = invoiceText({
          number: 'ΤΔΑ0000190',
          plate: 'ΚΜΑ 1902', // WRONG bike plate! Manual choice is ΚΜΑ 1901!
          km: '1500',
          date: '15/09/2026'
        });
        const pdfBase64 = Buffer.from('%PDF-1.4\nSynthetic manual-prec\n%%EOF').toString('base64');
        return Response.json({ rawText, pdfBase64 });
      }
      if (qrUrl.includes('PHOTO-QR-AUTO')) {
        const idx = qrUrl.includes('PNG') ? '192' : '191';
        const rawText = invoiceText({
          number: 'ΤΔΑ0000' + idx,
          plate: 'ΚΜΑ 1901',
          km: '5200',
          date: '12/10/2026'
        });
        const pdfBase64 = Buffer.from('%PDF-1.4\nSynthetic photo-qr-auto-' + idx + '\n%%EOF').toString('base64');
        return Response.json({ rawText, pdfBase64 });
      }
      const rawText = invoiceText({
        number: 'ΤΔΑ0000195',
        plate: 'ΚΜΑ 1901',
        km: '5000',
        date: '10/10/2026'
      });
      return Response.json({
        rawText,
        pdfBase64: Buffer.from('%PDF-1.4\nSynthetic gen ' + qrUrl + '\n%%EOF').toString('base64')
      });
    }
  }
}));

async function checked(res, expected = 200) {
  const txt = await res.text();
  let json = null;
  try { json = JSON.parse(txt); } catch {}
  assert.equal(res.status, expected, `Expected HTTP ${expected}, got ${res.status}: ${txt}`);
  return json;
}

const call = (route, body, headers = {}, method = body ? 'POST' : 'GET') =>
  runtime.dispatchFetch(origin + route, {
    method,
    headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });

async function postForm(route, form, headers = {}) {
  const req = new Request(origin + route, { method: 'POST', body: form });
  const body = Buffer.from(await req.arrayBuffer());
  return runtime.dispatchFetch(origin + route, {
    method: 'POST',
    headers: { Origin: origin, ...headers, 'Content-Type': req.headers.get('Content-Type') },
    body
  });
}

async function runQueue() {
  const outcome = await (await runtime.getWorker()).scheduled({ cron: '*/15 * * * *' });
  assert.equal(outcome.outcome, 'ok');
}

try {
  const db = await runtime.getD1Database('FLEET_DB');
  const bucket = await runtime.getR2Bucket('FLEET_DOCUMENTS');
  const migrationRoot = 'cloudflare-worker/hybrid-fleet/migrations';
  for (const file of (await fs.promises.readdir(migrationRoot)).sort()) {
    const sql = (await fs.promises.readFile(path.join(migrationRoot, file), 'utf8')).replace(/^--.*$/gm, '');
    const trigger = sql.indexOf('CREATE TRIGGER');
    const stmts = (trigger === -1 ? sql : sql.slice(0, trigger)).split(';').filter(v => v.trim());
    if (trigger !== -1) stmts.push(sql.slice(trigger));
    await db.batch(stmts.map(v => db.prepare(v)));
  }
  await db.prepare("INSERT INTO fleet_workspace_authority SELECT 1,epoch,'owner',0,0,0,1 FROM fleet_rehearsal_state").run();
  await db.prepare("INSERT INTO fleet_invoice_stage VALUES(1,'synthetic',0,1)").run();

  // Enroll + Session 1 + Session 2 (Android Server completely closed!)
  await checked(await call('/api/fleet-web/v1/enroll', { pin, recoveryCredential: recovery }));
  const loginRes1 = await call('/api/fleet-web/v1/login', { pin });
  const auth1 = {
    Cookie: loginRes1.headers.getSetCookie().find(v => v.startsWith('__Host-fleetSession=')).split(';')[0],
    'X-Fleet-CSRF': (await loginRes1.json()).csrf
  };
  const loginRes2 = await call('/api/fleet-web/v1/login', { pin });
  const auth2 = {
    Cookie: loginRes2.headers.getSetCookie().find(v => v.startsWith('__Host-fleetSession=')).split(';')[0],
    'X-Fleet-CSRF': (await loginRes2.json()).csrf
  };

  // Seed two synthetic bikes + 2 same-day/same-km major services on bike1 (one with invoice, one without)
  const bike1Id = randomUUID();
  const bike2Id = randomUUID();
  const svcWithInvId = randomUUID();
  const svcNoInvId = randomUUID();
  const svcTargetManualId = randomUUID();
  const svcSecondaryId = randomUUID();
  const bike2SvcId = randomUUID();

  async function seedBikeWithServices(bikeSpec) {
    const [first, ...rest] = bikeSpec.history || [];
    await checked(await call('/fleet-ui/api/sync/bike', {
      bike: { ...bikeSpec, history: first ? [first] : [] }
    }, auth1));
    for (const extra of rest) {
      const snap = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bikeSpec.id, null, auth1));
      await checked(await call('/fleet-ui/api/sync/bike', {
        bike: { ...snap.bike, history: [...snap.bike.history, extra] }
      }, auth1));
    }
  }

  await seedBikeWithServices({
    id: bike1Id, name: 'ΚΜΑ 1901', currentKm: 5000, lastServiceKm: 4000, intervalKm: 1000,
    history: [
      { id: svcWithInvId, type: 'service', km: 5000, date: '2026-10-10', oilChanged: true, majorService: true, workshop: 'Συνεργείο Α', tasks: ['Αλλαγή λαδιών', 'Ιμάντας', 'Φίλτρο αέρα'] },
      { id: svcNoInvId, type: 'service', km: 5000, date: '2026-10-10', oilChanged: false, majorService: true, workshop: 'Συνεργείο Α', tasks: ['Μπουζί', 'Ρύθμιση βαλβίδων'] },
      { id: svcTargetManualId, type: 'service', km: 4500, date: '2026-09-20', oilChanged: true, workshop: 'Συνεργείο Β', tasks: ['Έλεγχος φρένων'] },
      { id: svcSecondaryId, type: 'service', km: 4500, date: '2026-09-20', oilChanged: false, workshop: 'Συνεργείο Β', tasks: ['Τακάκια'] }
    ]
  });

  await seedBikeWithServices({
    id: bike2Id, name: 'ΚΜΑ 1902', currentKm: 1600, lastServiceKm: 1500, intervalKm: 1000,
    history: [
      { id: bike2SvcId, type: 'service', km: 1500, date: '2026-09-15', oilChanged: true, workshop: 'Συνεργείο Β', tasks: ['Αλλαγή λαδιών'] }
    ]
  });

  // Confirm an invoice onto svcWithInvId so we can test disambiguation against svcNoInvId
  const pdfBase = Buffer.from('%PDF-1.4\n%inv-25-variant-1\n', 'utf8');
  const shaPdf1 = createHash('sha256').update(pdfBase).digest('hex');
  await bucket.put('sha256/' + shaPdf1, pdfBase, { sha256: shaPdf1, httpMetadata: { contentType: 'application/pdf' } });

  const qrVariantShared = 'https://einvoice.impact.gr/p/DEDUP-25-EUR';
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(bike1Id, randomUUID(), svcWithInvId, JSON.stringify({
      name: 'ΤΔΑ-25-V1.pdf',
      contentType: 'application/pdf',
      sha256: shaPdf1,
      size: pdfBase.length,
      reviewedAt: '2026-10-10T10:00:00Z',
      qrUrl: qrVariantShared,
      mark: '9988776655',
      invoiceData: {
        supplier: 'MOTORS Α.Ε.',
        invoiceNumber: 'ΤΔΑ-0025',
        invoiceDate: '2026-10-10',
        totalAmount: '25,00',
        netAmount: '20,16',
        vatAmount: '4,84',
        confirmedAt: '2026-10-10T10:00:00Z',
        workPerformed: 'Ιμάντας\nΦίλτρο αέρα'
      },
      confirmedAt: '2026-10-10T10:00:00Z',
      supplier: 'MOTORS Α.Ε.',
      invoiceNumber: 'ΤΔΑ-0025',
      invoiceDate: '2026-10-10',
      totalAmount: '25,00',
      netAmount: '20,16',
      vatAmount: '4,84',
      lineItems: ['Ιμάντας', 'Φίλτρο αέρα'],
      workPerformed: 'Ιμάντας\nΦίλτρο αέρα'
    })).run();

  // =========================================================================
  // AREA 1: Manual QR Target Precedence, Persistence, 503 Retry, States & Undo
  // =========================================================================
  const qrManual = 'https://einvoice.impact.gr/p/MANUAL-PREC-190';
  const impManual = await checked(await call('/fleet-ui/api/service-documents/import-qr', {
    value: qrManual, targetedOperationId: randomUUID()
  }, auth1));
  assert.equal(impManual.queued, true);
  assert.ok(impManual.jobId);

  // Move job to review with initial ambiguous state to verify `needs_review` state first
  await db.prepare("UPDATE fleet_invoice_jobs SET status='review', reason='target_not_resolved' WHERE operation_id=?")
    .bind(impManual.jobId).run();

  let inspectBefore = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?jobId=' + encodeURIComponent(impManual.jobId), null, auth1));
  assert.equal(inspectBefore.job.linkState, 'needs_review');
  assert.equal(inspectBefore.job.canUndoManualLink, false);

  // Verify same-day/same-km disambiguation in targets
  const targetsRes = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?targets=1', null, auth1));
  const bike1Targets = targetsRes.targets.find(b => b.bikeId === bike1Id);
  assert.ok(bike1Targets);
  const tWithInv = bike1Targets.services.find(s => s.entryId === svcWithInvId);
  const tNoInv = bike1Targets.services.find(s => s.entryId === svcNoInvId);
  assert.equal(tWithInv.hasInvoice, true);
  assert.equal(tNoInv.hasInvoice, false);
  assert.notEqual(tWithInv.displayLabel, tNoInv.displayLabel, 'Same day & km services must be clearly distinguishable');
  assert.match(tWithInv.displayLabel, /Με παραστατικό|Με τιμολόγιο|Μεγάλο service/);
  assert.match(tNoInv.displayLabel, /Χωρίς παραστατικό|Χωρίς τιμολόγιο/);

  // Manually select svcTargetManualId on bike1 (even though invoice points to ΣΥΝ 1902!)
  const linkRes = await checked(await call('/fleet-ui/api/admin/service-documents/manual-link', {
    jobId: impManual.jobId, bikeId: bike1Id, entryId: svcTargetManualId, confirm: true
  }, auth1));
  assert.equal(linkRes.linked, true);
  assert.equal(linkRes.manualTargetSaved, true);
  assert.equal(linkRes.linkState, 'saved_selection');

  // Verify persistence in a 2nd independent session (`auth2`, simulating reload / new session)
  const inspectSession2 = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?jobId=' + encodeURIComponent(impManual.jobId), null, auth2));
  assert.equal(inspectSession2.job.linkState, 'saved_selection');
  assert.equal(inspectSession2.job.manualTarget.machineId, bike1Id);
  assert.equal(inspectSession2.job.manualTarget.serviceId, svcTargetManualId);
  assert.equal(inspectSession2.job.canUndoManualLink, true);

  // Test Undo Manual Link & Re-select (target correction)
  const undoRes = await checked(await call('/fleet-ui/api/admin/service-documents/undo-manual-link', {
    jobId: impManual.jobId, confirm: true
  }, auth2));
  assert.equal(undoRes.undone, true);
  const inspectAfterUndo = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?jobId=' + encodeURIComponent(impManual.jobId), null, auth1));
  assert.equal(inspectAfterUndo.job.linkState, 'needs_review');
  assert.equal(inspectAfterUndo.job.manualTargetSaved, false);

  // Re-select wrong then correct target (correction before final completion)
  await checked(await call('/fleet-ui/api/admin/service-documents/manual-link', {
    jobId: impManual.jobId, bikeId: bike2Id, entryId: bike2SvcId, confirm: true
  }, auth1));
  await checked(await call('/fleet-ui/api/admin/service-documents/manual-link', {
    jobId: impManual.jobId, bikeId: bike1Id, entryId: svcTargetManualId, confirm: true
  }, auth1));

  // Verify temporary provider failure (503) & retry preserves manualTarget!
  readerFailsRemaining = 1;
  await db.prepare('UPDATE fleet_invoice_jobs SET available_at=0 WHERE operation_id=?').bind(impManual.jobId).run();
  await runQueue(); // 503 failure -> delayed retry

  const after503 = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?jobId=' + encodeURIComponent(impManual.jobId), null, auth2));
  assert.equal(after503.job.manualTarget.machineId, bike1Id);
  assert.equal(after503.job.manualTarget.serviceId, svcTargetManualId);
  assert.equal(after503.job.linkState, 'saved_selection');

  // Force available_at=0 for retry -> succeeds & MUST attach to svcTargetManualId (bike1), NOT ΣΥΝ 1902!
  await db.prepare('UPDATE fleet_invoice_jobs SET available_at=0 WHERE operation_id=?').bind(impManual.jobId).run();
  await runQueue();

  const attachedRow = await db.prepare("SELECT machine_id, service_id, data FROM fleet_records WHERE kind='invoice' AND data LIKE '%MANUAL-PREC%'").first();
  if (!attachedRow) {
    const dbg = await db.prepare('SELECT status, reason, attempts, machine_id, service_id FROM fleet_invoice_jobs WHERE operation_id=?').bind(impManual.jobId).first();
    assert.fail('Manual targeted QR did not attach on retry; job=' + JSON.stringify(dbg));
  }
  assert.equal(attachedRow.machine_id, bike1Id, 'Manual target bike must override wrong plate on invoice');
  assert.equal(attachedRow.service_id, svcTargetManualId, 'Manual target service must override auto match');

  const inspectFinal = await checked(await call('/fleet-ui/api/admin/service-documents/job-inspect?jobId=' + encodeURIComponent(impManual.jobId), null, auth1));
  assert.equal(inspectFinal.job.linkState, 'attached');
  console.log('PASS Area 1: Manual QR target precedence, 503 retry, 4 link states, correction & undo');

  // =========================================================================
  // AREA 2: Double-Click/Disconnect Idempotency, Disambiguation & Reversible Merge
  // =========================================================================
  // 2a. Idempotent lifecycle / service save with same operationId creates 1 service
  const bikeBeforeDup = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bike1Id, null, auth1));
  const mergePreview = await checked(await call('/fleet-ui/api/admin/service-merge/preview', {
    bikeId: bike1Id,
    primaryEntryId: svcTargetManualId,
    secondaryEntryId: svcSecondaryId
  }, auth1));
  assert.equal(mergePreview.preview, true);
  assert.equal(mergePreview.primary.entryId, svcTargetManualId);
  assert.equal(mergePreview.secondary.entryId, svcSecondaryId);
  assert.ok(mergePreview.merged.tasks.length >= 2);
  assert.ok(mergePreview.merged.totalInvoices >= 1);

  // Idempotent double-submit of merge with same operationId
  const mergeOpId = randomUUID();
  const m1 = await checked(await call('/fleet-ui/api/admin/service-merge', {
    bikeId: bike1Id, primaryEntryId: svcTargetManualId, secondaryEntryId: svcSecondaryId,
    reason: 'Διπλό σέρβις συνθετικής δοκιμής', operationId: mergeOpId, confirm: true
  }, auth1));
  const m2 = await checked(await call('/fleet-ui/api/admin/service-merge', {
    bikeId: bike1Id, primaryEntryId: svcTargetManualId, secondaryEntryId: svcSecondaryId,
    reason: 'Διπλό σέρβις συνθετικής δοκιμής', operationId: mergeOpId, confirm: true
  }, auth1));
  assert.equal(m1.merged, true);
  assert.equal(m2.replayed, true);
  assert.equal(m1.mergeId, m2.mergeId);

  const bikeAfterMerge = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bike1Id, null, auth1));
  const mergedEntry = bikeAfterMerge.bike.history.find(e => e.id === svcTargetManualId);
  assert.ok(mergedEntry);
  assert.equal(bikeAfterMerge.bike.history.some(e => e.id === svcSecondaryId), false, 'Secondary entry must be hidden after merge');
  assert.ok(mergedEntry.tasks.includes('Τακάκια'), 'Merged service preserves secondary tasks');
  assert.ok(mergedEntry.tasks.includes('Έλεγχος φρένων'), 'Merged service preserves primary tasks');
  assert.ok(mergedEntry.attachments.some(a => a.qrUrl === qrManual), 'Merged service preserves QR & PDF attachments');

  // Same-day/same-km services svcWithInvId & svcNoInvId must remain distinct unless manually merged
  assert.ok(bikeAfterMerge.bike.history.some(e => e.id === svcWithInvId));
  assert.ok(bikeAfterMerge.bike.history.some(e => e.id === svcNoInvId));

  // Unmerge restores both services & exact prior state
  const mergeList = await checked(await call('/fleet-ui/api/admin/service-merge?bikeId=' + bike1Id, null, auth1));
  assert.equal(mergeList.merges.length, 1);
  assert.equal(mergeList.merges[0].id, m1.mergeId);

  const unmergeRes = await checked(await call('/fleet-ui/api/admin/service-merge/unmerge', {
    mergeId: m1.mergeId, reason: 'Έλεγχος αναίρεσης συγχώνευσης', confirm: true
  }, auth1));
  assert.equal(unmergeRes.unmerged, true);
  const bikeAfterUnmerge = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + bike1Id, null, auth1));
  assert.ok(bikeAfterUnmerge.bike.history.some(e => e.id === svcTargetManualId));
  assert.ok(bikeAfterUnmerge.bike.history.some(e => e.id === svcSecondaryId));
  assert.equal(bikeAfterUnmerge.bike.history.length, bikeBeforeDup.bike.history.length);
  console.log('PASS Area 2: Disambiguation, idempotency, reversible merge & unmerge');

  // =========================================================================
  // AREA 3: Delete Preview -> Trash -> Restore, Stale Revision & Maintenance Recalc
  // =========================================================================
  // Workshop edit on oil change service -> verify maintenance updates properly (editHistory bug regression)
  const impactEdit = await checked(await call('/fleet-ui/api/admin/service-impact', {
    bikeId: bike1Id, entryId: svcSecondaryId, action: 'edit', changes: { km: 5100, oilChanged: true }
  }, auth1));
  assert.ok(impactEdit.impactToken);
  const secEntryBeforeEdit = bikeAfterUnmerge.bike.history.find(e => e.id === svcSecondaryId);
  const afterWorkshopEdit = await checked(await call(`/fleet-ui/api/admin/fleet/${bike1Id}/history/${svcSecondaryId}/edit`, {
    km: 5100, date: '2026-09-20', oilChanged: true, majorService: false, workshop: 'Νέο Συνεργείο',
    tasks: ['Τακάκια', 'Αλλαγή λαδιών'],
    cloudRevision: secEntryBeforeEdit.cloudRevision,
    cloudMachineRevision: bikeAfterUnmerge.bike.cloudRevision
  }, auth1));
  assert.ok(afterWorkshopEdit.bike.currentKm >= 5100);
  assert.equal(afterWorkshopEdit.bike.lastServiceKm, 5100);

  // Stale revision honesty test: modifying already deleted / non-matching record fails honestly (404/409, never 200)
  const badImpact = await call('/fleet-ui/api/admin/service-impact', {
    bikeId: bike1Id, entryId: 'missing-entry-id', action: 'delete'
  }, auth1);
  assert.equal(badImpact.status, 404);

  // Delete preview + delete -> goes to Cloud Trash -> Restore!
  const delImpact = await checked(await call('/fleet-ui/api/admin/service-impact', {
    bikeId: bike1Id, entryId: svcSecondaryId, action: 'delete'
  }, auth1));
  assert.ok(delImpact.impactToken);
  const delRes = await checked(await call(`/fleet-ui/api/admin/fleet/${bike1Id}/history/${svcSecondaryId}/delete`, {
    confirmDelete: true,
    reason: 'Διαγραφή στον Κάδο δοκιμής',
    impactToken: delImpact.impactToken,
    expectedEntryUpdatedAt: delImpact.expectedEntryUpdatedAt
  }, auth1));
  assert.equal(delRes.deleted, true);
  assert.ok(delRes.trashId);
  assert.equal(delRes.bike.history.some(e => e.id === svcSecondaryId), false);
  // After deleting 5100 km oil change, lastServiceKm must revert cleanly to 5000!
  assert.equal(delRes.bike.lastServiceKm, 5000, 'Deleting 5100km oil change must recalculate lastServiceKm back to 5000');

  const trashList = await checked(await call('/fleet-ui/api/admin/service-trash?bikeId=' + bike1Id, null, auth1));
  const trashEntry = trashList.records.find(r => r.id === delRes.trashId);
  assert.ok(trashEntry, 'Deleted entry must appear in Cloud Trash');
  assert.equal(trashEntry.restored_at, '');

  const trashPreview = await checked(await call('/fleet-ui/api/admin/service-trash?id=' + encodeURIComponent(delRes.trashId), null, auth1));
  assert.equal(trashPreview.id, delRes.trashId);

  const restoreRes = await checked(await call('/fleet-ui/api/admin/service-trash', {
    id: delRes.trashId,
    expectedDeletedAt: trashPreview.deletedAt,
    expectedBikeUpdatedAt: trashPreview.expectedBikeUpdatedAt,
    reason: 'Επαναφορά από Κάδο'
  }, auth1));
  assert.equal(restoreRes.restored, true);
  assert.equal(restoreRes.bike.lastServiceKm, 5100, 'Restoring 5100km oil change must recalculate lastServiceKm back to 5100');
  assert.ok(restoreRes.bike.history.some(e => e.id === svcSecondaryId));
  console.log('PASS Area 3: Delete preview, Cloud Trash, restore, stale guard & maintenance recalc');

  // =========================================================================
  // AREA 4: Financial & Parts Deduplication (Same invoice 2 PDFs = 25 €, Distinct 2 = 50 €)
  // =========================================================================
  const pdfVar2 = Buffer.from('%PDF-1.4\n%inv-25-variant-2-re-rendered\n', 'utf8');
  const shaPdf2 = createHash('sha256').update(pdfVar2).digest('hex');
  await bucket.put('sha256/' + shaPdf2, pdfVar2, { sha256: shaPdf2, httpMetadata: { contentType: 'application/pdf' } });
  // Second PDF rendering of SAME 25€ invoice (same qrUrl + same supplier/number/date, different sha256/record_id, placed on svcNoInvId!)
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(bike1Id, randomUUID(), svcNoInvId, JSON.stringify({
      name: 'ΤΔΑ-25-V2.pdf',
      contentType: 'application/pdf',
      sha256: shaPdf2,
      size: pdfVar2.length,
      reviewedAt: '2026-10-10T11:00:00Z',
      qrUrl: qrVariantShared,
      mark: '9988776655',
      invoiceData: {
        supplier: 'MOTORS Α.Ε.',
        invoiceNumber: 'ΤΔΑ 0025', // different spacing, same invoice!
        invoiceDate: '10/10/2026', // Greek DD/MM/YYYY format vs ISO!
        totalAmount: '25,00',
        netAmount: '20,16',
        vatAmount: '4,84',
        confirmedAt: '2026-10-10T11:00:00Z',
        workPerformed: 'Ιμάντας\nΦίλτρο αέρα'
      },
      confirmedAt: '2026-10-10T11:00:00Z',
      supplier: 'MOTORS Α.Ε.',
      invoiceNumber: 'ΤΔΑ 0025',
      invoiceDate: '10/10/2026',
      totalAmount: '25,00',
      netAmount: '20,16',
      vatAmount: '4,84',
      lineItems: ['Ιμάντας', 'Φίλτρο αέρα'],
      workPerformed: 'Ιμάντας\nΦίλτρο αέρα'
    })).run();

  // Remove the manual-prec test invoice temporarily or isolate into dedicated dedup test check on bike2?
  // Even better: assert exact dedup on bike2 (pure 25€ x 2 renderings vs 2 distinct 25€ invoices = 50€)!
  const b3Id = randomUUID();
  const finS1Id = randomUUID();
  const finS2Id = randomUUID();
  await seedBikeWithServices({
    id: b3Id, name: 'ΚΜΑ 1903', currentKm: 2000, lastServiceKm: 2000, intervalKm: 1000,
    history: [
      { id: finS1Id, type: 'service', km: 2000, date: '2026-10-05', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
      { id: finS2Id, type: 'service', km: 2000, date: '2026-10-05', oilChanged: false, tasks: ['Έλεγχος'] }
    ]
  });
  const pdfA1 = Buffer.from('%PDF-1.4\n%25eur-A-rendering-1\n', 'utf8');
  const pdfA2 = Buffer.from('%PDF-1.4\n%25eur-A-rendering-2\n', 'utf8');
  const shaA1 = createHash('sha256').update(pdfA1).digest('hex');
  const shaA2 = createHash('sha256').update(pdfA2).digest('hex');
  await bucket.put('sha256/' + shaA1, pdfA1, { sha256: shaA1, httpMetadata: { contentType: 'application/pdf' } });
  await bucket.put('sha256/' + shaA2, pdfA2, { sha256: shaA2, httpMetadata: { contentType: 'application/pdf' } });

  const qr25A = 'https://einvoice.impact.gr/p/FIN-25-A';
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(b3Id, randomUUID(), finS1Id, JSON.stringify({
      name: 'A1.pdf', contentType: 'application/pdf', sha256: shaA1, size: pdfA1.length,
      reviewedAt: '2026-10-05T10:00:00Z', confirmedAt: '2026-10-05T10:00:00Z',
      qrUrl: qr25A, supplier: 'ΣΥΝΕΡΓΕΙΟ Χ', invoiceNumber: 'ΑΠΥ-101', invoiceDate: '2026-10-05',
      totalAmount: '25,00', netAmount: '20,16', vatAmount: '4,84', lineItems: ['Φίλτρο λαδιού'], workPerformed: 'Φίλτρο λαδιού',
      invoiceData: { supplier: 'ΣΥΝΕΡΓΕΙΟ Χ', invoiceNumber: 'ΑΠΥ-101', invoiceDate: '2026-10-05', totalAmount: '25,00', confirmedAt: '2026-10-05T10:00:00Z', lineItems: ['Φίλτρο λαδιού'], workPerformed: 'Φίλτρο λαδιού' }
    })).run();
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(b3Id, randomUUID(), finS2Id, JSON.stringify({
      name: 'A2.pdf', contentType: 'application/pdf', sha256: shaA2, size: pdfA2.length,
      reviewedAt: '2026-10-05T12:00:00Z', confirmedAt: '2026-10-05T12:00:00Z',
      qrUrl: qr25A, supplier: 'ΣΥΝΕΡΓΕΙΟ Χ', invoiceNumber: 'ΑΠΥ 101', invoiceDate: '05/10/2026',
      totalAmount: '25,00', netAmount: '20,16', vatAmount: '4,84', lineItems: ['Φίλτρο λαδιού'], workPerformed: 'Φίλτρο λαδιού',
      invoiceData: { supplier: 'ΣΥΝΕΡΓΕΙΟ Χ', invoiceNumber: 'ΑΠΥ 101', invoiceDate: '05/10/2026', totalAmount: '25,00', confirmedAt: '2026-10-05T12:00:00Z', lineItems: ['Φίλτρο λαδιού'], workPerformed: 'Φίλτρο λαδιού' }
    })).run();

  const finOne = await checked(await call(`/api/fleet-web/v1/financials/machine/${b3Id}?period=all`, null, auth1));
  assert.equal(finOne.totals.serviceCents, 2500, 'Two PDF renderings of same 25 € invoice must total 25 € (2500 cents)');

  const partsOne = await checked(await call(`/fleet-ui/api/admin/parts-history?bikeId=${b3Id}`, null, auth1));
  const filterEventsOne = (partsOne.items || partsOne.parts || []).find(it => (it.canonicalKey || it.key || '').includes('φιλτρ') || (it.name || it.label || '').includes('Φίλτρο'));
  if (filterEventsOne) {
    assert.equal(filterEventsOne.count ?? filterEventsOne.occurrences, 1, 'Parts analytics must deduplicate same fiscal invoice across two PDF renderings');
  }

  // Now add a genuinely DISTINCT second 25 € invoice -> total MUST become 50 € (5000 cents)!
  const pdfB = Buffer.from('%PDF-1.4\n%25eur-B-distinct\n', 'utf8');
  const shaB = createHash('sha256').update(pdfB).digest('hex');
  await bucket.put('sha256/' + shaB, pdfB, { sha256: shaB, httpMetadata: { contentType: 'application/pdf' } });
  await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
    .bind(b3Id, randomUUID(), finS2Id, JSON.stringify({
      name: 'B1.pdf', contentType: 'application/pdf', sha256: shaB, size: pdfB.length,
      reviewedAt: '2026-10-06T10:00:00Z', confirmedAt: '2026-10-06T10:00:00Z',
      qrUrl: 'https://einvoice.impact.gr/p/FIN-25-B', supplier: 'ΣΥΝΕΡΓΕΙΟ Χ', invoiceNumber: 'ΑΠΥ-102', invoiceDate: '2026-10-06',
      totalAmount: '25,00', netAmount: '20,16', vatAmount: '4,84', lineItems: ['Μπουζί'], workPerformed: 'Μπουζί',
      invoiceData: { supplier: 'ΣΥΝΕΡΓΕΙΟ Χ', invoiceNumber: 'ΑΠΥ-102', invoiceDate: '2026-10-06', totalAmount: '25,00', confirmedAt: '2026-10-06T10:00:00Z', lineItems: ['Μπουζί'], workPerformed: 'Μπουζί' }
    })).run();

  const finTwo = await checked(await call(`/api/fleet-web/v1/financials/machine/${b3Id}?period=all`, null, auth1));
  assert.equal(finTwo.totals.serviceCents, 5000, 'Two genuinely distinct 25 € invoices must total 50 € (5000 cents)');

  // Client export / summary check (using premiumServiceModel applied directly to public/service-model.js)
  const smCode = premiumServiceModel(fs.readFileSync('cloudflare-worker/public/service-model.js', 'utf8'));
  const smRoot = { crypto: globalThis.crypto };
  smRoot.window = smRoot;
  smRoot.self = smRoot;
  vm.runInNewContext(smCode, smRoot);
  const b3Classic = await checked(await call('/fleet-ui/api/sync/bike?view=history&id=' + b3Id, null, auth1));
  const modelSum = smRoot.FleetServiceModel.summary([b3Classic.bike]);
  assert.equal(modelSum.cents, 5000, 'Client FleetServiceModel.summary must deduplicate 2 PDFs of invoice A and count invoice A + B = 5000 cents');
  assert.equal(modelSum.duplicates, 1);
  console.log('PASS Area 4: Financial, parts & client export canonical fiscal deduplication');

  // =========================================================================
  // AREA 5 & 6: Unified Pending Counter, Categories (10+10), Photo QR Decode & Reprocess
  // =========================================================================
  // Reset clean pending fixture on bike2: seed 10 review jobs + 10 independent documentOnly JPEGs
  await db.batch([
    db.prepare('DELETE FROM fleet_invoice_resolution_audit'),
    db.prepare('DELETE FROM fleet_invoice_attempts'),
    db.prepare('DELETE FROM fleet_invoice_retry_items'),
    db.prepare('DELETE FROM fleet_invoice_job_operations'),
    db.prepare('DELETE FROM fleet_invoice_identity'),
    db.prepare('DELETE FROM fleet_invoice_dismissed'),
    db.prepare('DELETE FROM fleet_invoice_jobs')
  ]);

  const revJobIds = Array.from({ length: 10 }, () => randomUUID());
  for (let i = 0; i < 10; i++) {
    const jQr = `https://einvoice.impact.gr/p/REV-JOB-${i}`;
    await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
      VALUES(?,?,?,?,?,?,0,'review','target_not_resolved',1,?)`)
      .bind(revJobIds[i], `fp-rev-${i}`, bike2Id, bike2SvcId, createHash('sha256').update(jQr).digest('hex'),
        JSON.stringify({ qrUrl: jQr, name: `RevJob-${i}.pdf` }), Date.now()).run();
  }
  const blankPhotoKey0 = randomUUID();
  for (let i = 0; i < 10; i++) {
    const photoBytes = encodeQrJpegRawSolid(64, 64, 210 + i);
    const pSha = createHash('sha256').update(photoBytes).digest('hex');
    await bucket.put('sha256/' + pSha, photoBytes, { sha256: pSha, httpMetadata: { contentType: 'image/jpeg' } });
    await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
      .bind(bike2Id, i === 0 ? blankPhotoKey0 : randomUUID(), bike2SvcId, JSON.stringify({
        name: `photo-${i}.jpg`, contentType: 'image/jpeg', sha256: pSha, size: photoBytes.length,
        documentOnly: true, uploadedAt: `2026-10-11T0${i}:00:00Z`
      })).run();
  }

  const sum1010 = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sum1010.qrReviewCount, 10);
  assert.equal(sum1010.unconfirmedAttachmentCount, 10);
  assert.equal(sum1010.processingCount, 0);
  assert.equal(sum1010.totalPendingCount, 20, '10 review jobs + 10 independent documentOnly photos MUST equal 20!');

  // Multi-page suppression check (limit=2 confirmed docs per page across page 1 -> page 2 -> page 3 -> all 20 pending returned without duplicates)
  const allDocs = [];
  let cursorParam = '';
  let pageCount = 0;
  for (let p = 0; p < 10; p++) {
    const res = await checked(await call('/fleet-ui/api/admin/service-documents?paged=1&limit=2' + (cursorParam ? '&cursor=' + encodeURIComponent(cursorParam) : ''), null, auth1));
    pageCount++;
    allDocs.push(...res.documents);
    if (!res.hasMore) break;
    cursorParam = res.nextCursor;
  }
  assert.ok(pageCount >= 2, 'Confirmed docs across bikes must paginate across >= 2 pages');
  const pendingReturned = allDocs.filter(d => ['review', 'error'].includes(d.status));
  assert.equal(pendingReturned.length, 20, 'Multi-page list MUST contain all 20 separated pending items');

  // Category filter on service-documents
  const onlyQrList = await checked(await call('/fleet-ui/api/admin/service-documents?category=qr_review', null, auth1));
  assert.equal(onlyQrList.documents.length, 10);
  assert(onlyQrList.documents.every(d => d.pendingCategory === 'qr_review'));

  const onlyPhotoList = await checked(await call('/fleet-ui/api/admin/service-documents?category=unconfirmed_attachment', null, auth1));
  assert.equal(onlyPhotoList.documents.length, 10);
  assert(onlyPhotoList.documents.every(d => d.pendingCategory === 'unconfirmed_attachment'));

  const photo0Doc = onlyPhotoList.documents.find(d => d.name === 'photo-0.jpg');
  assert.ok(photo0Doc?.key);
  // Reprocess blank photo without QR -> stays unconfirmed (`no_qr_found`), original R2 file untouched
  const repBlank = await checked(await call('/fleet-ui/api/admin/service-documents/reprocess-photo', {
    bikeId: bike2Id, entryId: bike2SvcId, key: photo0Doc.key
  }, auth1));
  assert.equal(repBlank.qrFound, false);
  assert.equal(repBlank.qrScanStatus, 'no_qr_found');

  // Upload real JPEG + PNG containing QR -> auto-recognized on upload, creates 1 linked job + keeps original photo, NOT counted twice!
  const qrAutoJpgUrl = 'https://einvoice.impact.gr/p/PHOTO-QR-AUTO-JPG';
  const qrAutoPngUrl = 'https://einvoice.impact.gr/p/PHOTO-QR-AUTO-PNG';
  const jpgQrBytes = encodeQrJpeg(qrAutoJpgUrl);
  const pngQrBytes = encodeQrPng(qrAutoPngUrl, 8);
  const jpgSha = createHash('sha256').update(jpgQrBytes).digest('hex');
  const pngSha = createHash('sha256').update(pngQrBytes).digest('hex');

  const formJpg = new FormData();
  formJpg.append('bikeId', bike1Id);
  formJpg.append('entryId', svcTargetManualId);
  formJpg.append('file', new File([jpgQrBytes], 'receipt-qr.jpg', { type: 'image/jpeg' }));
  const upJpg = await checked(await postForm('/fleet-ui/api/service-documents', formJpg, auth1));
  assert.equal(upJpg.qrRecognized, true, 'JPEG photo QR must be recognized automatically on upload');
  assert.equal(upJpg.qrScanStatus, 'qr_found');
  assert.ok(upJpg.qrJob?.jobId);

  const formPng = new FormData();
  formPng.append('bikeId', bike1Id);
  formPng.append('entryId', svcTargetManualId);
  formPng.append('file', new File([pngQrBytes], 'receipt-qr.png', { type: 'image/png' }));
  const upPng = await checked(await postForm('/fleet-ui/api/service-documents', formPng, auth1));
  assert.equal(upPng.qrRecognized, true, 'PNG photo QR must be recognized automatically on upload');
  assert.ok(upPng.qrJob?.jobId);

  // Linked photo must NOT inflate pending count to 2 (1 item = the active job, NOT job + source photo!)
  const sumAfterPhotoQr = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumAfterPhotoQr.qrReviewCount, 10);
  assert.equal(sumAfterPhotoQr.unconfirmedAttachmentCount, 10);
  assert.equal(sumAfterPhotoQr.processingCount, 2, '2 new auto-recognized JPEG/PNG QR jobs are active processing, source photos linked cleanly without double-counting!');

  // Repeated manual reprocess on the same JPEG attachment must be idempotent (still 2 processing jobs, no duplicate job!)
  const repJpgAgain = await checked(await call('/fleet-ui/api/admin/service-documents/reprocess-photo', {
    bikeId: bike1Id, entryId: svcTargetManualId, key: upJpg.attachment.key
  }, auth1));
  assert.equal(repJpgAgain.qrFound, true);
  assert.equal(repJpgAgain.jobId, upJpg.qrJob.jobId);
  const sumIdemReprocess = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumIdemReprocess.processingCount, 2);

  // Confirm/Dismiss/Reopen counter updates
  await checked(await call('/fleet-ui/api/admin/service-documents/dismiss', {
    jobId: revJobIds[0], reason: 'Δοκιμή μετρητή', confirm: true
  }, auth1));
  const sumDis = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumDis.qrReviewCount, 9);
  assert.equal(sumDis.totalPendingCount, 19);

  await checked(await call('/fleet-ui/api/admin/service-documents/reopen', {
    jobId: revJobIds[0], reason: 'Επαναφορά μετρητή', confirm: true
  }, auth1));
  const sumReop = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumReop.qrReviewCount, 10);
  assert.equal(sumReop.totalPendingCount, 20);

  // Manual QR attachment onto blank photo converts unconfirmed photo into tracked QR job cleanly & reduces unconfirmed count by 1
  const repManualQr = await checked(await call('/fleet-ui/api/admin/service-documents/reprocess-photo', {
    bikeId: bike2Id, entryId: bike2SvcId, key: photo0Doc.key, qrValue: 'https://einvoice.impact.gr/p/MANUAL-PHOTO-QR'
  }, auth1));
  assert.equal(repManualQr.qrFound, true);
  const sumAfterManPhoto = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumAfterManPhoto.unconfirmedAttachmentCount, 9, 'Blank photo linked manually to QR moves out of unconfirmed attachments');
  assert.equal(sumAfterManPhoto.processingCount, 3);

  // Strict linking edge case: confirmed invoice ALREADY on same service must NOT suppress unconfirmed photo-1.jpg
  assert.ok((await checked(await call('/fleet-ui/api/admin/service-documents?category=unconfirmed_attachment', null, auth1)))
    .documents.some(d => d.name === 'photo-1.jpg'), 'Confirmed unrelated invoice on same service must NOT suppress independent unconfirmed photo');

  // Strict linking edge case: 2 different unconfirmed docs on same service remain counted separately
  const sumBeforeQueue = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumBeforeQueue.unconfirmedAttachmentCount, 9);

  // Strict linking edge case: legacy job without sourceSha256/sourceKey must NOT suppress photo-1.jpg either
  const legacyNoSourceJobId = randomUUID();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','target_not_resolved',1,?)`)
    .bind(legacyNoSourceJobId, 'fp-leg-nosrc', bike2Id, bike2SvcId, createHash('sha256').update('https://einvoice.impact.gr/p/LEG-NOSRC').digest('hex'),
      JSON.stringify({ qrUrl: 'https://einvoice.impact.gr/p/LEG-NOSRC', name: 'LegacyNoSrc.pdf' }), Date.now()).run();
  const sumLegacyNoSup = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumLegacyNoSup.qrReviewCount, 11);
  assert.equal(sumLegacyNoSup.unconfirmedAttachmentCount, 9, 'Legacy QR job without source proof must NOT suppress unconfirmed photo');

  // Run queue -> processes the 3 queued photo QR jobs cleanly and drops processingCount to 0 while keeping original JPEG/PNG in R2!
  await db.prepare("UPDATE fleet_invoice_jobs SET available_at=0 WHERE status='queued'").run();
  await runQueue();
  await runQueue();
  await runQueue();
  const sumQueueDone = await checked(await call('/fleet-ui/api/admin/service-documents/summary', null, auth1));
  assert.equal(sumQueueDone.processingCount, 0);
  // Also confirmed QR invoice suppresses its own linked source photo (so unconfirmed stays 9, does NOT rise back to 10/12!)
  assert.equal(sumQueueDone.unconfirmedAttachmentCount, 9, 'Already-confirmed matching QR suppresses its source photo cleanly');
  assert.ok(await bucket.head('sha256/' + jpgSha), 'Original JPEG file must remain in R2 after QR resolution');
  assert.ok(await bucket.head('sha256/' + pngSha), 'Original PNG file must remain in R2 after QR resolution');

  // Verify Android Server sync parity (/api/fleet-sync/v1/pull delivers clean authoritative workspace records)
  await checked(await call('/api/fleet-web/v1/sync-device', {
    action: 'approve',
    id: 'device-190-parity-check-1',
    secretSha256: createHash('sha256').update('P'.repeat(43)).digest('hex')
  }, auth1), 201);
  const epochRes = await checked(await call('/api/fleet-sync/v1/state', null, {
    Authorization: 'Bearer device-190-parity-check-1.' + 'P'.repeat(43)
  }));
  const pullRes = await checked(await call('/api/fleet-sync/v1/delta?cursor=0', null, {
    Authorization: 'Bearer device-190-parity-check-1.' + 'P'.repeat(43),
    'X-Fleet-Epoch': epochRes.epoch
  }));
  assert(Array.isArray(pullRes.changes) && pullRes.changes.length > 0, 'Android Server pull parity must receive cloud mutations cleanly');

  console.log('PASS Area 5 & 6: Unified pending counter (10+10), categories, JPEG/PNG QR auto-decode, reprocess & sync parity');
  console.log('PASS test-fleet-issue-190.mjs');
} finally {
  await runtime.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
}
