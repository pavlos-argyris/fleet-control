import { invoiceFile } from '../documents/classic-files.js';
import { confirmedInvoiceForServiceQr, documentQr } from '../invoices/invoice-identity.js';
import { hasManualTarget, invoiceJobProgress, invoiceReason, reconcileInvoiceReasons } from '../invoices/invoice-retry.js';
import { fleetError, requireClassicId } from '../shared/protocol.js';

async function verifiedAttachment(bucket, machineId, invoice) {
  if (!bucket || !invoice) return null;
  const {sha256,size,reviewedAt,documentOnly}=JSON.parse(invoice.data);
  if (documentOnly || !reviewedAt || !/^[a-f0-9]{64}$/.test(sha256||'') || !Number.isSafeInteger(size) || size<=0) return null;
  const object=await bucket.head('sha256/'+sha256);
  if (object?.size!==size || object?.checksums?.toJSON()?.sha256!==sha256) return null;
  return {...invoiceFile(machineId,invoice,false),invoiceId:invoice.record_id,documentId:sha256};
}

export async function classicInvoiceJobState(db, id, withHistory=false, bucket) {
  const requested = requireClassicId(id);
  const job = await db.prepare(`SELECT j.operation_id,j.status,j.reason,j.available_at,j.attempts,j.machine_id,j.service_id,j.invoice_id,j.input,i.data
    FROM fleet_invoice_jobs j LEFT JOIN fleet_records i ON i.kind='invoice' AND i.machine_id=j.machine_id
      AND i.service_id=j.service_id AND i.record_id=j.invoice_id AND i.deleted=0
    WHERE j.operation_id=? OR j.operation_id=(SELECT job_id FROM fleet_invoice_job_operations WHERE operation_id=?)
    LIMIT 1`).bind(requested,requested).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  const parsedInput = JSON.parse(job.input || '{}');
  const manualTargetSaved = hasManualTarget(parsedInput);
  const invoice = job.data && {
    record_id: job.invoice_id, service_id: job.service_id, data: job.data
  };
  const recorded=job.status==='already_confirmed'||job.status==='completed';
  const stale=job.status==='review'&&reconcileInvoiceReasons.includes(job.reason);
  const receipt=((recorded&&!invoice)||stale)?await confirmedInvoiceForServiceQr(db,bucket,
    job.machine_id,job.service_id,documentQr(parsedInput.qrValue)):null;
  const attachment=receipt ? {...invoiceFile(job.machine_id,receipt,false),invoiceId:receipt.record_id,
    documentId:JSON.parse(receipt.data).sha256}:recorded?await verifiedAttachment(bucket,job.machine_id,invoice):null;
  const {results}=withHistory?await db.prepare(`SELECT generation,started_at AS startedAt,finished_at AS finishedAt,status,reason
    FROM fleet_invoice_attempts WHERE operation_id=? ORDER BY generation DESC,started_at DESC LIMIT 20`).bind(job.operation_id).all():{results:[]};
  const reason=attachment?'':recorded?'invoice_document_not_durable':job.reason;
  const progress=invoiceJobProgress(receipt?'already_confirmed':recorded&&!attachment?'review':job.status,reason,job.available_at,{manualTargetSaved});
  const state={jobId:job.operation_id,bikeId:job.machine_id,entryId:job.service_id,...progress,sourceQueueStatus:job.status,reason,attempts:job.attempts,
    manualTarget:parsedInput.manualTarget||null,canUndoManualLink:manualTargetSaved&&['queued','review'].includes(job.status)&&!attachment,
    ...(withHistory?{history:results.map(attempt=>({...attempt,message:invoiceReason(attempt.reason)}))}:{})};
  if (attachment) return {...state,status:'completed',progress:100,attachment,invoiceId:attachment.invoiceId,documentId:attachment.documentId};
  if (['review','already_confirmed','completed'].includes(job.status)) {
    return {...state,status:'error',error:progress.message};
  }
  return {...state,status:'processing',progress:0,stage:progress.message};
}
