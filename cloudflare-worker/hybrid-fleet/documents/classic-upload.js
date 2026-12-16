import { documentWritesEnabled, invoiceProcessingEnabled } from '../shared/features.js';
import { ensureSchema0024 } from '../database/schema-0024.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { MAX_WORKSPACE_DOCUMENT_BYTES, workspaceDocumentSignature,
  workspaceDocumentKey, workspaceDocumentType } from '../../src/fleet-workspace-document.js';
import { initialTransferLimits } from '../sync/initial-transfer.js';
import { fleetError, requireClassicId, sha256, validFleetRecordId } from '../shared/protocol.js';
import { currentEpoch } from '../sync/ledger.js';
import { stageInvoiceJobs } from '../invoices/invoice-jobs.js';
import { invoiceSummary } from '../invoices/invoice-resolution.js';
import { decodeQrFromImageBytes } from './image-qr-decode.js';
import { invoiceFile } from './classic-files.js';
import { findServiceDocument, serviceDocumentTargetExists, storeClassicServiceDocument } from './service-document-storage.js';

export { classicSourcePhoto } from './service-document-storage.js';

const requestLimit = MAX_WORKSPACE_DOCUMENT_BYTES + 16 * 1024;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
async function uploadForm(request) {
  const type=request.headers.get('Content-Type') || '';
  if (!/^multipart\/form-data;\s*boundary=/i.test(type) || !request.body) throw fleetError(415,'fleet_upload_type');
  if (Number(request.headers.get('Content-Length') || 0)>requestLimit) throw fleetError(413,'fleet_upload_size');
  const reader=request.body.getReader(), chunks=[];
  let length=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      length+=value.byteLength;
      if (length>requestLimit) throw fleetError(413,'fleet_upload_size');
      chunks.push(value);
    }
    return await new Response(new Blob(chunks),{headers:{'Content-Type':type}}).formData();
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw error.status ? error : fleetError(400,'fleet_upload_form');
  }
}

function safePhotoQr(value, hosts) {
  try {
    const url = new URL(String(value || '').trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host) || /\.(?:local|internal|localhost|onion)$/.test(host)) {
      return { qrUrl: '', verifiedHost: false };
    }
    url.hash = '';
    return { qrUrl: url.href, verifiedHost: hosts.includes(host) };
  } catch {
    return { qrUrl: '', verifiedHost: false };
  }
}

async function deterministicPhotoJobId(machine, service, sha, qrUrl) {
  const hash = await sha256(stableReviewJson(['photo-qr', machine, service, sha, qrUrl]));
  return hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-4' + hash.slice(13, 16) +
    '-a' + hash.slice(17, 20) + '-' + hash.slice(20, 32);
}

async function updateDocumentQrMeta(db, _auth, machine, service, row, meta) {
  if (!row) return;
  await ensureSchema0024(db);
  const current = JSON.parse(row.data || '{}');
  const sha = String(current.sha256 || '');
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO fleet_photo_qr_scans(machine_id, service_id, record_id, sha256, qr_scan_status, qr_value, linked_job_id, scanned_at)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(machine_id, service_id, record_id) DO UPDATE SET
       sha256=excluded.sha256,
       qr_scan_status=excluded.qr_scan_status,
       qr_value=excluded.qr_value,
       linked_job_id=excluded.linked_job_id,
       scanned_at=excluded.scanned_at`
  ).bind(
    machine,
    service,
    row.record_id,
    sha,
    String(meta.qrScanStatus || ''),
    String(meta.qrValue || ''),
    String(meta.linkedJobId || ''),
    now
  ).run();
}

async function processPhotoQrForAttachment(env, auth, { machine, service, bytes, type, row, explicitQr = '' }) {
  const db = env.FLEET_DB;
  const hosts = (env.FLEET_INVOICE_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
  let rawQr = String(explicitQr || '').trim();
  if (!rawQr) {
    const decoded = await decodeQrFromImageBytes(bytes, type);
    if (decoded.ok) rawQr = decoded.qrValue;
  }
  if (!rawQr) {
    await updateDocumentQrMeta(db, auth, machine, service, row, { qrScanStatus: 'no_qr_found' });
    return {
      qrScanStatus: 'no_qr_found',
      qrValue: '',
      jobId: '',
      jobStatus: '',
      message: 'Δεν αναγνωρίστηκε QR στη φωτογραφία. Η αρχική φωτογραφία διατηρείται και μπορείς να κάνεις επανεπεξεργασία ή χειροκίνητη σύνδεση.'
    };
  }
  const { qrUrl, verifiedHost } = safePhotoQr(rawQr, hosts);
  if (!qrUrl || !verifiedHost) {
    await updateDocumentQrMeta(db, auth, machine, service, row, { qrScanStatus: 'qr_provider_not_verified', qrValue: rawQr.slice(0, 500) });
    return {
      qrScanStatus: 'qr_provider_not_verified',
      qrValue: rawQr,
      jobId: '',
      jobStatus: '',
      message: 'Βρέθηκε QR στη φωτογραφία, αλλά ο πάροχος δεν επιβεβαιώθηκε. Χρησιμοποίησε χειροκίνητη σύνδεση.'
    };
  }
  const parsedRow = JSON.parse(row.data || '{}');
  const sha = parsedRow.sha256;
  const sourceKey = workspaceDocumentKey(sha, type);
  const jobId = await deterministicPhotoJobId(machine, service, sha, qrUrl);
  const epoch = await currentEpoch(db);
  let receipt = null;
  try {
    const staged = await stageInvoiceJobs(env, { ...auth, scope: 'fleet-web' }, epoch, {
      jobs: [{
        operationId: jobId,
        explicitId: jobId,
        sourceId: jobId,
        source: 'targeted-scan',
        machineId: machine,
        serviceId: service,
        qrValue: qrUrl,
        sourceKey,
        sourceSha256: sha
      }]
    });
    receipt = staged.jobs?.[0] || null;
  } catch (err) {
    if (err?.code === 'invoice_attached_elsewhere') {
      await updateDocumentQrMeta(db, auth, machine, service, row, { qrScanStatus: 'qr_attached_elsewhere', qrValue: qrUrl });
      return {
        qrScanStatus: 'qr_attached_elsewhere',
        qrValue: qrUrl,
        jobId: '',
        jobStatus: 'review',
        message: 'Το QR της φωτογραφίας είναι ήδη συνδεδεμένο με άλλο service. Χρειάζεται έλεγχος.'
      };
    }
    throw err;
  }
  await updateDocumentQrMeta(db, auth, machine, service, row, {
    qrScanStatus: 'qr_found',
    qrValue: qrUrl,
    linkedJobId: receipt?.operationId || jobId
  });
  return {
    qrScanStatus: 'qr_found',
    qrValue: qrUrl,
    jobId: receipt?.operationId || jobId,
    jobStatus: receipt?.status || 'queued',
    replayed: Boolean(receipt?.replayed),
    message: receipt?.status === 'already_confirmed'
      ? 'Το QR της φωτογραφίας επιβεβαιώθηκε ήδη για το επιλεγμένο service.'
      : receipt?.status === 'review'
        ? 'Το QR αναγνωρίστηκε και καταχωρίστηκε για έλεγχο.'
        : 'Το QR αναγνωρίστηκε αυτόματα και μπήκε στην ουρά ανάγνωσης.'
  };
}

export async function uploadClassicDocument(request,env,auth) {
  const maxBytes=initialTransferLimits(env).media;
  if (!documentWritesEnabled(env) || !env.FLEET_DOCUMENTS || !maxBytes) {
    throw fleetError(409,'fleet_document_sync_unavailable');
  }
  const form=await uploadForm(request);
  const machine=form.get('bikeId'),service=form.get('entryId'),file=form.get('file'),uploadId=form.get('uploadId') || '',explicitQr=form.get('qrValue') || '';
  if (!validFleetRecordId(machine) || !validFleetRecordId(service) || form.getAll('file').length!==1 ||
      typeof uploadId!=='string' || uploadId&&!uuid.test(uploadId) || typeof explicitQr!=='string' || explicitQr.length>4096 ||
      !file || typeof file==='string' || !workspaceDocumentType(file.type)) throw fleetError(400,'fleet_upload_form');
  if (!file.size || file.size>MAX_WORKSPACE_DOCUMENT_BYTES) throw fleetError(413,'fleet_upload_size');
  const db=env.FLEET_DB;
  if (!await serviceDocumentTargetExists(db, machine, service)) {
    throw fleetError(404,'invoice_target_missing');
  }
  const bytes=new Uint8Array(await file.arrayBuffer());
  if (!workspaceDocumentSignature(bytes,file.type)) throw fleetError(415,'fleet_upload_type');
  const name=file.name.normalize('NFC').replace(/[\/\\\u0000-\u001f\u007f]/g,'_').trim().slice(0,200);
  if (!name) throw fleetError(400,'fleet_upload_form');
  const saved = await storeClassicServiceDocument(env, auth, {machine,service,bytes,name,type:file.type,uploadId,maxBytes});
  if ((file.type==='image/jpeg'||file.type==='image/png') && invoiceProcessingEnabled(env) && env.FLEET_INVOICE_READER) {
    const row = await findServiceDocument(db, machine, service, saved.attachment.id);
    const qrResult = await processPhotoQrForAttachment(env, auth, { machine, service, bytes, type: file.type, row, explicitQr });
    const latestRow = await findServiceDocument(db, machine, service, saved.attachment.id);
    return {
      ...saved,
      attachment: latestRow ? invoiceFile(machine, latestRow, true) : saved.attachment,
      qrRecognition: qrResult,
      qrRecognized: qrResult?.qrScanStatus === 'qr_found',
      qrScanStatus: qrResult?.qrScanStatus || '',
      qrJob: qrResult?.jobId ? {
        queued: true,
        jobId: qrResult.jobId,
        qrUrl: qrResult.qrValue,
        status: qrResult.jobStatus
      } : null
    };
  }
  return saved;
}

export async function reprocessClassicPhotoQr(env, auth, input) {
  const db = env.FLEET_DB;
  const bikeId = requireClassicId(input?.bikeId);
  const entryId = requireClassicId(input?.entryId);
  const key = typeof input?.key === 'string' ? input.key : '';
  const explicitQr = typeof input?.qrValue === 'string' ? input.qrValue.trim() : '';
  if (explicitQr.length > 4096) throw fleetError(400, 'invalid_invoice_job');
  const prefix = 'service-documents/fleet-ui/' + [bikeId, entryId, 'invoice'].map(encodeURIComponent).join('/') + '/';
  if (!key.startsWith(prefix)) throw fleetError(400, 'invalid_fleet_target');
  let recordId = '';
  try { recordId = decodeURIComponent(key.slice(prefix.length)); } catch { throw fleetError(400, 'invalid_fleet_target'); }
  if (!validFleetRecordId(recordId)) throw fleetError(400, 'invalid_fleet_target');
  const row = await findServiceDocument(db, bikeId, entryId, recordId);
  if (!row) throw fleetError(404, 'fleet_document_missing');
  const parsed = JSON.parse(row.data || '{}');
  const sha = String(parsed.sha256 || '');
  if (!parsed.documentOnly || !String(parsed.contentType || '').startsWith('image/') || !/^[a-f0-9]{64}$/.test(sha)) {
    throw fleetError(409, 'invoice_source_photo_unverified');
  }
  const object = await env.FLEET_DOCUMENTS?.get('sha256/' + sha);
  if (!object) throw fleetError(404, 'invoice_source_missing');
  const bytes = new Uint8Array(await object.arrayBuffer());
  const qrRecognition = await processPhotoQrForAttachment(env, auth, {
    machine: bikeId,
    service: entryId,
    bytes,
    type: parsed.contentType,
    row,
    explicitQr
  });
  const latestRow = await findServiceDocument(db, bikeId, entryId, recordId);
  const summary = await invoiceSummary(db);
  return {
    ok: true,
    attachment: latestRow ? invoiceFile(bikeId, latestRow, true) : null,
    qrFound: qrRecognition.qrScanStatus === 'qr_found',
    qrScanStatus: qrRecognition.qrScanStatus || '',
    jobId: qrRecognition.jobId || '',
    qrValue: qrRecognition.qrValue || '',
    message: qrRecognition.message || '',
    qrRecognition,
    summary
  };
}
