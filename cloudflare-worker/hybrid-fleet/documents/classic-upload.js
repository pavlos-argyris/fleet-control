import { documentWritesEnabled, invoiceProcessingEnabled } from '../shared/features.js';
import { ensureSchema0024 } from '../database/schema-0024.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { MAX_WORKSPACE_DOCUMENT_BYTES, workspaceDocumentOperation, workspaceDocumentSignature,
  workspaceDocumentKey, workspaceDocumentType } from '../../src/fleet-workspace-document.js';
import { initialTransferLimits } from '../sync/initial-transfer.js';
import { fleetError, requireClassicId, sha256, validFleetRecordId } from '../shared/protocol.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { currentEpoch } from '../sync/ledger.js';
import { stageInvoiceJobs } from '../invoices/invoice-jobs.js';
import { invoiceSummary } from '../invoices/invoice-resolution.js';
import { decodeQrFromImageBytes } from './image-qr-decode.js';
import { classicVisibleInvoice, invoiceFile } from './classic-files.js';

const requestLimit = MAX_WORKSPACE_DOCUMENT_BYTES + 16 * 1024;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const target = `EXISTS(SELECT 1 FROM fleet_records s JOIN fleet_records b ON b.machine_id=s.machine_id
  AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
  WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0)`;
const matchingDocument = `SELECT record_id,service_id,revision,data FROM fleet_records
  WHERE kind='invoice' AND machine_id=? AND service_id=? AND record_id=? AND deleted=0`;
const jobGrant = `EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE operation_id=? AND fingerprint=?
  AND machine_id=? AND service_id=? AND status='running' AND lease_token=? AND lease_until>?)`;

export async function classicSourcePhoto(db,machine,service,key) {
  const prefix='service-documents/fleet-ui/'+[machine,service,'invoice'].map(encodeURIComponent).join('/')+'/';
  const invalid=()=>fleetError(409,'invoice_source_photo_unverified');
  if (typeof key!=='string' || !key.startsWith(prefix)) throw invalid();
  const sha=key.slice(prefix.length).match(/^document%3A([a-f0-9]{64})$/)?.[1];
  if (!sha) throw invalid();
  const proof=await db.prepare(matchingDocument).bind(machine,service,'document:'+sha).first();
  const data=proof && JSON.parse(proof.data);
  if (!data?.documentOnly || !workspaceDocumentType(data.contentType) ||
      !data.contentType.startsWith('image/') || data.sha256!==sha) throw invalid();
  return { key:workspaceDocumentKey(sha,data.contentType),sha256:sha };
}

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

async function reserveDocument(db,grant,authority,machine,service,sha,size,limit) {
  const [,receipt]=await db.batch([
    db.prepare(`INSERT INTO fleet_initial_media(sha256,size) SELECT ?,?
      WHERE ${target} AND ${workspaceAuthoritySql} AND ${grant}
      AND (SELECT bytes FROM fleet_initial_media_usage WHERE id=1)<=?-?
      ON CONFLICT(sha256) DO NOTHING`).bind(sha,size,machine,service,...authority,limit,size),
    db.prepare('SELECT size FROM fleet_initial_media WHERE sha256=?').bind(sha)
  ]);
  if (receipt.results[0]?.size!==size) throw fleetError(409,'fleet_upload_capacity');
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
  if (!await db.prepare('SELECT '+target+' AS ready').bind(machine,service).first('ready')) {
    throw fleetError(404,'invoice_target_missing');
  }
  const bytes=new Uint8Array(await file.arrayBuffer());
  if (!workspaceDocumentSignature(bytes,file.type)) throw fleetError(415,'fleet_upload_type');
  const name=file.name.normalize('NFC').replace(/[\/\\\u0000-\u001f\u007f]/g,'_').trim().slice(0,200);
  if (!name) throw fleetError(400,'fleet_upload_form');
  const saved = await persistServiceDocument(env,{machine,service,bytes,name,type:file.type,uploadId,maxBytes},
    fleetWebWriteGrant,()=>[auth.sessionHash,Date.now()]);
  if ((file.type==='image/jpeg'||file.type==='image/png') && invoiceProcessingEnabled(env) && env.FLEET_INVOICE_READER) {
    const row = await db.prepare(matchingDocument).bind(machine, service, saved.attachment.id).first();
    const qrResult = await processPhotoQrForAttachment(env, auth, { machine, service, bytes, type: file.type, row, explicitQr });
    const latestRow = await db.prepare(matchingDocument).bind(machine, service, saved.attachment.id).first();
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
  const row = await db.prepare(matchingDocument).bind(bikeId, entryId, recordId).first();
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
  const latestRow = await db.prepare(matchingDocument).bind(bikeId, entryId, recordId).first();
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

export async function keepTargetedInvoicePdf(env,job,row,bytes) {
  const maxBytes=initialTransferLimits(env).media;
  if (!documentWritesEnabled(env)||!maxBytes||bytes.length>MAX_WORKSPACE_DOCUMENT_BYTES) return;
  return persistServiceDocument(env,{machine:job.machineId,service:job.serviceId,bytes,
    name:'Τιμολόγιο QR.pdf',type:'application/pdf',uploadId:'',maxBytes},jobGrant,
  ()=>[row.operation_id,row.fingerprint,job.machineId,job.serviceId,row.lease_token,Date.now()]);
}

async function persistServiceDocument(env,{machine,service,bytes,name,type,uploadId,maxBytes},grant,authority) {
  const db=env.FLEET_DB,size=bytes.length;
  const sha=await sha256(bytes), id='document:'+sha, key='sha256/'+sha;
  const prior=await db.prepare(matchingDocument).bind(machine,service,id).first();

  await reserveDocument(db,grant,authority(),machine,service,sha,size,maxBytes);
  const stored=(prior && await env.FLEET_DOCUMENTS.head(key)) ||
    await env.FLEET_DOCUMENTS.put(key,bytes,{sha256:sha,onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:type}});
  const verified=stored || await env.FLEET_DOCUMENTS.head(key);
  if (!verified || verified.checksums?.toJSON()?.sha256!==sha || verified.size!==size ||
      verified.httpMetadata?.contentType!==type) throw fleetError(409,'fleet_upload_proof');
  if (prior) return {attachment:invoiceFile(machine,prior,true),replayed:true};

  const operationId=await workspaceDocumentOperation(machine,service,sha),now=new Date().toISOString();
  const data=stableReviewJson({documentOnly:true,name,contentType:type,size,sha256:sha,uploadedAt:now,uploadId});
  const [written,receipt]=await db.batch([
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'invoice',?,?,?,1,0,?,? WHERE ${target} AND ${workspaceAuthoritySql} AND ${grant}
      AND NOT EXISTS(SELECT 1 FROM fleet_records WHERE kind='invoice' AND deleted=0 AND json_extract(data,'$.sha256')=?)
      AND NOT EXISTS(SELECT 1 FROM fleet_baseline_rows WHERE kind='document' AND json_extract(details,'$.sha256')=?)
      AND 10>(SELECT
        (SELECT count(*) FROM fleet_records i WHERE i.kind='invoice' AND i.machine_id=? AND i.service_id=? AND i.deleted=0
          AND ${classicVisibleInvoice})
        +(SELECT count(*) FROM fleet_baseline_document_links l WHERE l.machine_id=? AND l.service_id=?
          AND NOT EXISTS(SELECT 1 FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
            AND i.machine_id=l.machine_id AND i.service_id=l.service_id
            AND (json_extract(i.data,'$.attachmentKey')=l.file_key OR json_extract(i.data,'$.sourcePhotoKey')=l.file_key))))
      ON CONFLICT(operation_id) DO NOTHING`).bind(operationId,sha,machine,id,service,data,now,
        machine,service,...authority(),sha,sha,machine,service,machine,service),
    db.prepare(matchingDocument).bind(machine,service,id)
  ]);
  const row=receipt.results[0];
  if (!row) throw fleetError(409,'fleet_upload_conflict');
  return {attachment:invoiceFile(machine,row,true),replayed:!written.meta.changes};
}
