// Synthetic regression test for preserving Cloudflare invoice recordId ('pdf:<sha256>')
// across Android restoreFleetCloudInvoice (both fresh QR PDFs and keepPdf original PDFs)
// and subsequent baseline recovery into Cloudflare fleet_records.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { restoreFleetCloudInvoice } from '../server-runtime/fleet-cloud-invoice.js';
import { restoreFleetWorkspaceChange } from '../server-runtime/fleet-cloud-workspace.js';
import { workspaceDocumentKey, workspaceDocumentOperation } from '../cloudflare-worker/src/fleet-workspace-document.js';
import { validFleetRecordId } from '../cloudflare-worker/hybrid-fleet/shared/protocol.js';
import { parseInvoiceText } from '../cloudflare-worker/src/invoice-extraction.js';
import { invoiceText } from './fixtures/invoice-layout.mjs';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const shaText = async value => digest(Buffer.from(value, 'utf8'));

const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  script: 'export default {fetch:()=>new Response(null,{status:404})}',
  d1Databases: { DB: 'invoice-id-parity-fixture' }
}));

try {
  const DB = await runtime.getD1Database('DB');
  const objects = new Map();
  const epoch = 'b'.repeat(32);
  const now = '2026-12-09T10:00:00.000Z';
  const machineId = randomUUID();
  const qrServiceId = randomUUID();
  const keepPdfServiceId = randomUUID();

  await DB.batch([
    DB.prepare('CREATE TABLE fleet_snapshot(id INTEGER PRIMARY KEY,data TEXT,source TEXT,version INTEGER,updated_at TEXT)'),
    DB.prepare("INSERT INTO fleet_snapshot VALUES(1,'{\"bikes\":[]}','android',0,'')"),
    DB.prepare('CREATE TABLE vehicle_archives(bike_id TEXT PRIMARY KEY,active INTEGER,snapshot_json TEXT)'),
    DB.prepare('CREATE TABLE vehicle_registry(bike_id TEXT PRIMARY KEY,name TEXT,odometer INTEGER,status TEXT,version INTEGER,updated_at TEXT)'),
    DB.prepare('CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,user_id TEXT,action TEXT,response TEXT,created_at TEXT)'),
    DB.prepare('CREATE TABLE native_objects(key TEXT PRIMARY KEY,local_name TEXT,name TEXT,content_type TEXT,size INTEGER,sha256 TEXT,updated_at TEXT,deleted_at TEXT)'),
    DB.prepare('CREATE TABLE fleet_operations(id TEXT PRIMARY KEY,type TEXT,payload TEXT,status TEXT,applied_at TEXT,created_at TEXT)'),
    DB.prepare('CREATE TABLE system_alerts(id TEXT PRIMARY KEY,type TEXT,object_id TEXT,resolved INTEGER,resolved_at TEXT)'),
    DB.prepare('CREATE TABLE deleted_records(id TEXT PRIMARY KEY,record_type TEXT,payload TEXT)'),
    DB.prepare('CREATE TABLE audit_log(id TEXT PRIMARY KEY,timestamp TEXT,user_id TEXT,user_name TEXT,role TEXT,action TEXT,object_type TEXT,object_id TEXT,old_value TEXT,new_value TEXT,reason TEXT,ip_address TEXT,device_id TEXT,admin_pin_used INTEGER)')
  ]);

  const env = {
    DB,
    SERVICE_DOCS: {
      put: async (key, file) => {
        const bytes = Buffer.from(await file.slice(0, file.size).arrayBuffer());
        objects.set(key, bytes);
        await DB.prepare('INSERT INTO native_objects VALUES(?,?,?,?,?,?,?,NULL)')
          .bind(key, key.split('/').at(-1), key, file.type, bytes.length, file.sha256, now).run();
      },
      head: async key => {
        const bytes = objects.get(key);
        return bytes ? { size: bytes.length, sha256: digest(bytes) } : null;
      }
    }
  };

  const machine = { id: machineId, name: 'ΖΧΖ 596', currentKm: 9500, intervalKm: 1000, updatedAt: now };
  assert.equal((await restoreFleetWorkspaceChange(env, JSON.stringify({
    epoch,
    change: {
      operationId: 'workspace:' + randomUUID() + ':0',
      cursor: 1, revision: 1, kind: 'machine', machineId, recordId: machineId, serviceId: '', deleted: false,
      before: null, data: machine
    }
  }))).status, 200);

  const qrPdf = Buffer.from('%PDF-1.4\nSynthetic QR PDF round-trip identity\n%%EOF');
  const qrPdfSha = digest(qrPdf);
  const qrRecordId = 'pdf:' + qrPdfSha;
  const qrServiceOp = randomUUID();
  assert.equal((await restoreFleetWorkspaceChange(env, JSON.stringify({
    epoch,
    change: {
      operationId: 'workspace:' + randomUUID() + ':0',
      cursor: 2, revision: 1, kind: 'service', machineId, recordId: qrServiceId, serviceId: '', deleted: false,
      before: null,
      data: {
        id: qrServiceId, type: 'service', date: '2026-12-09', km: 9500,
        createdAt: now, updatedAt: now
      }
    }
  }))).status, 200);

  const qrRawText = invoiceText({ number: 'ΤΔΑ0000401', plate: 'ΖΧΖ 596', km: '9500', date: '09/12/2026' })
    .replace('999999999999999', '100000000000401');
  const qrInvoiceRes = await restoreFleetCloudInvoice(env, JSON.stringify({
    epoch,
    change: {
      cursor: 3, revision: 1, kind: 'invoice', machineId, serviceId: qrServiceId, recordId: qrRecordId, deleted: false,
      operationId: 'invoice:' + await shaText(qrServiceOp),
      data: {
        ...parseInvoiceText(qrRawText).data,
        sha256: qrPdfSha, size: qrPdf.length, contentType: 'application/pdf', name: 'qr.pdf',
        qrValue: 'https://invoice.fixture.invalid/id-parity-qr', qrUrl: 'https://invoice.fixture.invalid/id-parity-qr',
        rawText: qrRawText, legacySource: 'targeted-scan', legacyOperationId: qrServiceOp,
        targetedOperationId: qrServiceOp, reviewedAt: now
      }
    }
  }), {
    __file: true, sha256: qrPdfSha, size: qrPdf.length, type: 'application/pdf',
    slice: (s, e) => new Blob([qrPdf.subarray(s, e)])
  });
  assert.equal(qrInvoiceRes.status, 200, JSON.stringify(await qrInvoiceRes.clone().json()));

  // Second path: keepPdf=true (original uploaded PDF later verified by QR scan)
  const storedPdf = Buffer.from('%PDF-1.4\nSynthetic stored original PDF round-trip identity\n%%EOF');
  const storedSha = digest(storedPdf);
  const storedRecordId = 'pdf:' + storedSha;
  const keepOp = randomUUID();
  assert.equal((await restoreFleetWorkspaceChange(env, JSON.stringify({
    epoch,
    change: {
      operationId: 'workspace:' + randomUUID() + ':0',
      cursor: 4, revision: 1, kind: 'service', machineId, recordId: keepPdfServiceId, serviceId: '', deleted: false,
      before: null,
      data: {
        id: keepPdfServiceId, type: 'service', date: '2026-12-09', km: 9500,
        createdAt: now, updatedAt: now
      }
    }
  }))).status, 200);

  const originalDocRes = await restoreFleetCloudInvoice(env, JSON.stringify({
    epoch,
    change: {
      operationId: await workspaceDocumentOperation(machineId, keepPdfServiceId, storedSha),
      kind: 'invoice', cursor: 5, machineId, serviceId: keepPdfServiceId,
      recordId: 'document:' + storedSha, revision: 1, deleted: false,
      data: {
        documentOnly: true, name: 'stored.pdf', contentType: 'application/pdf',
        size: storedPdf.length, sha256: storedSha, uploadedAt: now, uploadId: randomUUID()
      }
    }
  }), {
    __file: true, sha256: storedSha, size: storedPdf.length, type: 'application/pdf',
    slice: (s, e) => new Blob([storedPdf.subarray(s, e)])
  });
  assert.equal(originalDocRes.status, 200, JSON.stringify(await originalDocRes.clone().json()));

  const storedRawText = invoiceText({ number: 'ΤΔΑ0000402', plate: 'ΖΧΖ 596', km: '9500', date: '09/12/2026' })
    .replace('999999999999999', '100000000000402');
  const keepPdfRes = await restoreFleetCloudInvoice(env, JSON.stringify({
    epoch,
    change: {
      cursor: 6, revision: 1, kind: 'invoice', machineId, serviceId: keepPdfServiceId, recordId: storedRecordId, deleted: false,
      operationId: 'invoice:' + await shaText(keepOp),
      data: {
        ...parseInvoiceText(storedRawText).data,
        sha256: storedSha, size: storedPdf.length, contentType: 'application/pdf', name: 'stored.pdf',
        qrValue: 'https://invoice.fixture.invalid/id-parity-stored', qrUrl: 'https://invoice.fixture.invalid/id-parity-stored',
        rawText: storedRawText, legacySource: 'targeted-scan', legacyOperationId: keepOp,
        targetedOperationId: keepOp, reviewedAt: now,
        sourcePhotoKey: workspaceDocumentKey(storedSha, 'application/pdf'),
        sourceSha256: storedSha
      }
    }
  }), {
    __file: true, sha256: storedSha, size: storedPdf.length, type: 'application/pdf',
    slice: (s, e) => new Blob([storedPdf.subarray(s, e)])
  });
  assert.equal(keepPdfRes.status, 200, JSON.stringify(await keepPdfRes.clone().json()));

  const { bikes: [bike] } = JSON.parse(await DB.prepare('SELECT data FROM fleet_snapshot WHERE id=1').first('data'));
  const qrAtt = bike.history.find(h => h.id === qrServiceId).attachments[0];
  const keepAtt = bike.history.find(h => h.id === keepPdfServiceId).attachments[0];
  assert.equal(qrAtt.id, qrRecordId);
  assert.equal(keepAtt.id, storedRecordId);
  assert.equal(validFleetRecordId(qrAtt.id), true);
  assert.equal(validFleetRecordId(keepAtt.id), true);
  console.log('PASS restoreFleetCloudInvoice preserves canonical pdf:<sha256> attachment.id for QR and keepPdf round-trips.');
} finally {
  await runtime.dispose();
}
