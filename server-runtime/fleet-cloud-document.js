import { fleetRecordId, readServiceEntry } from '../cloudflare-worker/src/snapshot-store.js';
import { commitInvoiceReview, readReviewReceipt, stableReviewJson } from '../cloudflare-worker/src/invoice-review-store.js';
import { MAX_WORKSPACE_DOCUMENT_BYTES, workspaceDocumentKey, workspaceDocumentOperation,
  workspaceDocumentSignature, workspaceDocumentType } from '../cloudflare-worker/src/fleet-workspace-document.js';
import { publishChanges } from '../cloudflare-worker/src/change-events.js';

const actor = {id:'fleet-cloud-document',username:'Fleet Cloudflare',role:'system'};
const hashPattern = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const review = reason => Response.json({status:'review',reason},{status:409});

export async function restoreFleetCloudDocument(env,epoch,change,file) {
  const {sha256,contentType,size,name,uploadedAt,uploadId}=change.data;
  const {machineId,serviceId}=change;
  if (!/^[a-f0-9]{32}$/.test(epoch || '') || change.kind!=='invoice' || change.revision!==1 || change.deleted!==false ||
      !Number.isSafeInteger(change.cursor) || change.cursor<=0 || !hashPattern.test(sha256 || '') ||
      !fleetRecordId(machineId) || !fleetRecordId(serviceId) || change.recordId!=='document:'+sha256 ||
      !workspaceDocumentType(contentType) || typeof name!=='string' || !name || name.length>200 ||
      /[\/\\\u0000-\u001f\u007f]/.test(name) || !Number.isFinite(Date.parse(uploadedAt)) ||
      typeof uploadId!=='string' || uploadId&&!uuid.test(uploadId) ||
      !Number.isSafeInteger(size) || size<=0 || size>MAX_WORKSPACE_DOCUMENT_BYTES ||
      !file?.__file || file.sha256!==sha256 || file.size!==size || file.type!==contentType ||
      change.operationId!==await workspaceDocumentOperation(machineId,serviceId,sha256)) {
    return review('invoice_document_unverified');
  }
  const signature=new Uint8Array(await file.slice(0,12).arrayBuffer());
  if (!workspaceDocumentSignature(signature,contentType)) return review('invoice_document_unverified');
  const requestId=epoch+':'+change.operationId;
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(stableReviewJson(change))));
  const hash=Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('');
  const prior=await readReviewReceipt(env,actor,requestId,hash);
  if (prior) return prior.conflict ? review('invoice_operation_conflict') : Response.json(prior);
  const location=await readServiceEntry(env,machineId,serviceId);
  if (!location || location.entry.type==='check') return review('invoice_target_missing');
  const attachments=location.entry.attachments || [], key=workspaceDocumentKey(sha256,contentType);
  if (attachments.length>=10) return review('invoice_attachment_limit');
  if (await env.DB.prepare('SELECT 1 AS found FROM native_objects WHERE key=?').bind(key).first()) {
    return review('invoice_document_key_conflict');
  }
  const attachment={id:change.recordId,name,originalName:name,key,contentType,size,uploadedAt,uploadId};
  const entry={...location.entry,attachments:[...attachments,attachment]};
  await env.SERVICE_DOCS.put(key,file,{httpMetadata:{contentType},
    customMetadata:{bikeId:machineId,entryId:serviceId,displayName:name}});
  const saved=await commitInvoiceReview(env,{
    actor,requestId,hash,now:new Date().toISOString(),source:'fleet-cloud-document',changed:true,syncBike:false,
    updates:[{located:location,entry}],result:{status:'applied',document:{key,bikeId:machineId,entryId:serviceId}},
    audit:{action:'fleet_cloud_document_restored',before:{},after:{epoch,cursor:change.cursor,operationId:change.operationId,
      machineId,serviceId},reason:'Παραλαβή του αρχικού συνημμένου Cloudflare.'}
  });
  if (!saved || saved.conflict) throw new Error('Fleet document receipt was not committed');
  await publishChanges(env,['fleet','invoices']);
  return Response.json(saved);
}
