import { documentWritesEnabled } from '../shared/features.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { MAX_WORKSPACE_DOCUMENT_BYTES, workspaceDocumentOperation, workspaceDocumentSignature,
  workspaceDocumentKey, workspaceDocumentType } from '../../src/fleet-workspace-document.js';
import { initialTransferLimits } from '../sync/initial-transfer.js';
import { fleetError, sha256, validFleetRecordId } from '../shared/protocol.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { classicVisibleInvoice, invoiceFile } from './classic-files.js';

const requestLimit = MAX_WORKSPACE_DOCUMENT_BYTES + 16 * 1024;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const target = `EXISTS(SELECT 1 FROM fleet_records s JOIN fleet_records b ON b.machine_id=s.machine_id
  AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
  WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0)`;
const matchingDocument = `SELECT record_id,service_id,data FROM fleet_records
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

export async function uploadClassicDocument(request,env,auth) {
  const maxBytes=initialTransferLimits(env).media;
  if (!documentWritesEnabled(env) || !env.FLEET_DOCUMENTS || !maxBytes) {
    throw fleetError(409,'fleet_document_sync_unavailable');
  }
  const form=await uploadForm(request);
  const machine=form.get('bikeId'),service=form.get('entryId'),file=form.get('file'),uploadId=form.get('uploadId') || '';
  if (!validFleetRecordId(machine) || !validFleetRecordId(service) || form.getAll('file').length!==1 ||
      typeof uploadId!=='string' || uploadId&&!uuid.test(uploadId) || !file || typeof file==='string' ||
      !workspaceDocumentType(file.type)) throw fleetError(400,'fleet_upload_form');
  if (!file.size || file.size>MAX_WORKSPACE_DOCUMENT_BYTES) throw fleetError(413,'fleet_upload_size');
  const db=env.FLEET_DB;
  if (!await db.prepare('SELECT '+target+' AS ready').bind(machine,service).first('ready')) {
    throw fleetError(404,'invoice_target_missing');
  }
  const bytes=new Uint8Array(await file.arrayBuffer());
  if (!workspaceDocumentSignature(bytes,file.type)) throw fleetError(415,'fleet_upload_type');
  const name=file.name.normalize('NFC').replace(/[\/\\\u0000-\u001f\u007f]/g,'_').trim().slice(0,200);
  if (!name) throw fleetError(400,'fleet_upload_form');
  return persistServiceDocument(env,{machine,service,bytes,name,type:file.type,uploadId,maxBytes},
    fleetWebWriteGrant,()=>[auth.sessionHash,Date.now()]);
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
