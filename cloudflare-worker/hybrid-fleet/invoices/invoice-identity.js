import { sha256 } from '../shared/protocol.js';

export function confirmedAttachment(file) {
  return [file?.ocr,file?.invoiceData,file?.qrData].find(data=>data?.confirmedAt);
}

export function documentQr(value) {
  try {
    const url=new URL(value);
    url.hash='';
    return url.href;
  } catch { return ''; }
}

export function invoiceNumberParts(data) {
  return {
    issuer:String(data.supplier||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' '),
    number:String(data.invoiceNumber||'').normalize('NFKC').trim().toUpperCase(),
    mark:String(data.mark||'')
  };
}

export async function fiscalIdentities({issuer,number,mark},pdfHash,qrHash) {
  return [
    ...(pdfHash?['pdf:'+pdfHash]:[]),
    ...(qrHash?['qr:'+qrHash]:[]),
    ...(/^\d{6,24}$/.test(mark)?['mark:'+mark]:[]),
    ...(issuer&&number?['issuer:'+await sha256(issuer+'\0'+number)]:[])
  ];
}

export async function baselineInvoiceLinks(db,keys) {
  if (!keys.length) return [];
  const rows=await db.prepare(`SELECT DISTINCT machine_id,service_id FROM fleet_baseline_invoice_identity
    WHERE identity IN (SELECT value FROM json_each(?)) ORDER BY machine_id,service_id LIMIT 2`)
    .bind(JSON.stringify(keys)).all();
  return rows.results;
}

// A revision change or a reversal makes the original visible again. Its
// record, fiscal evidence and downloadable original survive reconciliation.
export const visibleReconciledInvoice = `NOT EXISTS (
  SELECT 1 FROM fleet_invoice_duplicate_audit a JOIN fleet_records c ON c.kind='invoice'
    AND c.machine_id=a.machine_id AND c.record_id=a.canonical_id AND c.service_id=a.service_id
    AND c.revision=a.canonical_revision AND c.deleted=0
  WHERE a.machine_id=i.machine_id AND a.service_id=i.service_id AND a.duplicate_id=i.record_id
    AND a.duplicate_revision=i.revision AND a.reversed_at IS NULL
)`;

export async function confirmedInvoiceForServiceQr(db,bucket,machineId,serviceId,qrUrl) {
  if (!bucket || !qrUrl || !machineId || !serviceId) return null;
  const {results}=await db.prepare(`SELECT i.record_id,i.service_id,i.data FROM fleet_records i
    WHERE i.kind='invoice' AND i.machine_id=? AND i.service_id=? AND i.deleted=0 AND ${visibleReconciledInvoice}
    AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
    AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>'' AND json_extract(i.data,'$.qrUrl')=?
    AND NOT EXISTS(SELECT 1 FROM fleet_records other WHERE other.kind='invoice' AND other.deleted=0
      AND (other.machine_id<>i.machine_id OR other.service_id<>i.service_id)
      AND COALESCE(json_extract(other.data,'$.reviewedAt'),'')<>''
      AND json_extract(other.data,'$.qrUrl')=json_extract(i.data,'$.qrUrl'))
    LIMIT 2`).bind(machineId,serviceId,qrUrl).all();
  if (results.length!==1) return null;
  const {sha256,size}=JSON.parse(results[0].data);
  if (!/^[a-f0-9]{64}$/.test(sha256||'') || !Number.isSafeInteger(size) || size<=0) return null;
  const object=await bucket.head('sha256/'+sha256);
  return object?.size===size && object?.checksums?.toJSON()?.sha256===sha256 ? results[0] : null;
}
