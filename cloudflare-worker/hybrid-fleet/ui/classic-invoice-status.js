import { invoiceFile } from '../documents/classic-files.js';
import { documentQr } from '../invoices/invoice-identity.js';
import { invoiceJobProgress, invoiceReason } from '../invoices/invoice-retry.js';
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
  const job = await db.prepare(`SELECT j.status,j.reason,j.available_at,j.attempts,j.machine_id,j.service_id,j.invoice_id,j.input,i.data
    FROM fleet_invoice_jobs j LEFT JOIN fleet_records i ON i.kind='invoice' AND i.machine_id=j.machine_id
      AND i.service_id=j.service_id AND i.record_id=j.invoice_id AND i.deleted=0
    WHERE j.operation_id=? LIMIT 1`).bind(requireClassicId(id)).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  let invoice = job.data && {
    record_id: job.invoice_id, service_id: job.service_id, data: job.data
  };
  if (!invoice && job.status === 'already_confirmed') {
    const qr = documentQr(JSON.parse(job.input).qrValue);
    if (qr) {
      const {results}=await db.prepare(`SELECT record_id,service_id,data FROM fleet_records WHERE kind='invoice'
        AND machine_id=? AND service_id=? AND deleted=0 AND json_extract(data,'$.qrUrl')=?
        AND COALESCE(json_extract(data,'$.reviewedAt'),'')<>'' LIMIT 2`).bind(job.machine_id,job.service_id,qr).all();
      if (results.length===1) invoice=results[0];
    }
  }
  const terminal=['already_confirmed','completed'].includes(job.status);
  const attachment=terminal?await verifiedAttachment(bucket,job.machine_id,invoice):null;
  const {results}=withHistory?await db.prepare(`SELECT generation,started_at AS startedAt,finished_at AS finishedAt,status,reason
    FROM fleet_invoice_attempts WHERE operation_id=? ORDER BY generation DESC,started_at DESC LIMIT 20`).bind(id).all():{results:[]};
  const reason=terminal&&!attachment?'invoice_document_not_durable':job.reason;
  const progress=invoiceJobProgress(terminal&&!attachment?'review':job.status,reason,job.available_at);
  const state={jobId:id,...progress,sourceQueueStatus:job.status,reason,attempts:job.attempts,
    ...(withHistory?{history:results.map(attempt=>({...attempt,message:invoiceReason(attempt.reason)}))}:{})};
  if (attachment) return {...state,status:'completed',progress:100,attachment,invoiceId:attachment.invoiceId,documentId:attachment.documentId};
  if (['review','already_confirmed','completed'].includes(job.status)) {
    return {...state,status:'error',error:progress.message};
  }
  return {...state,status:'processing',progress:0,stage:progress.message};
}
