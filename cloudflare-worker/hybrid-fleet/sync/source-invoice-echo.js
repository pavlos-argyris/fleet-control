import { stableReviewJson } from '../../src/invoice-review-store.js';
import { projectHistoryData } from './baseline-ledger.js';
import { documentQr } from '../invoices/invoice-identity.js';

const same=(a,b)=>stableReviewJson(a)===stableReviewJson(b);
const invoicePrefix='service-documents/fleet-cloud/';
const receiptFields=['supplier','invoiceNumber','invoiceDate','mark','netAmount','vatAmount','totalAmount'];
const recovered=`FROM fleet_invoice_jobs j JOIN fleet_records i ON i.kind='invoice' AND i.deleted=0
  AND i.machine_id=j.machine_id AND i.service_id=j.service_id AND i.record_id=j.invoice_id
  WHERE j.status='completed' AND (j.initial_import=1 OR (? AND json_extract(j.input,'$.source')='targeted-scan'))`;

function verifiedMetadata(data,invoice) {
  return data?.source==='fleet-cloud'&&Boolean(data.confirmedAt)&&documentQr(data.qrUrl)===invoice.qrUrl&&
    receiptFields.every(key=>String(data[key]??'')===String(invoice[key]??''));
}

async function echoService(db,row,before,after,workspace) {
  if (after?.type!=='service') return false;
  const updated=projectHistoryData(after);
  if (before?.type!=='service'||!same(projectHistoryData(before),updated)) {
    if (!workspace||!await db.prepare(`SELECT 1 FROM fleet_records r JOIN fleet_mutations m USING(kind,machine_id,record_id,revision)
      JOIN fleet_workspace_journal j ON j.operation_id=m.operation_id
      WHERE r.kind='service' AND r.machine_id=? AND r.record_id=? AND r.deleted=0 AND r.data=? LIMIT 1`)
      .bind(row.machine_id,row.record_id,stableReviewJson(updated)).first()) return false;
  }
  const {results}=await db.prepare(`SELECT i.data ${recovered} AND i.machine_id=? AND i.service_id=?`)
    .bind(workspace?1:0,row.machine_id,row.record_id).all();
  const invoices=results.map(value=>JSON.parse(value.data));
  const original=new Map((before?.attachments??[]).map(file=>[file.key,file]));
  const receipts=new Map(),seen=new Set();
  for (const file of after.attachments??[]) {
    if (seen.has(file.key)) return false;
    seen.add(file.key);
    if (same(file,original.get(file.key))) {
      original.delete(file.key);
      continue;
    }
    const invoice=invoices.find(value=>file.size===value.size&&file.contentType==='application/pdf'&&
      documentQr(file.qrUrl)===value.qrUrl&&verifiedMetadata(file.ocr,value)&&
      (file.key===invoicePrefix+value.sha256+'.pdf'||file.key===value.sourcePhotoKey));
    if (!invoice||receipts.has(invoice.sha256)) return false;
    if (invoice.sourcePhotoKey) {
      const source=original.get(invoice.sourcePhotoKey);
      if (!source||source.ocr?.confirmedAt||source.invoiceData?.confirmedAt||source.qrData?.confirmedAt||
          (file.key!==invoice.sourcePhotoKey&&file.sourcePhoto?.key!==invoice.sourcePhotoKey)) return false;
      original.delete(invoice.sourcePhotoKey);
    }
    receipts.set(invoice.sha256,{invoice,key:file.key});
  }
  if (original.size||!receipts.size) return false;
  if (same(before?.invoiceData,after.invoiceData)) return true;
  if (before?.invoiceData?.confirmedAt||after.invoiceData?.qrProcessingStatus!=='completed') return false;
  return [...receipts.values()].some(({invoice,key})=>after.invoiceData.reviewDocumentKey===key&&verifiedMetadata(after.invoiceData,invoice));
}

export async function verifiedInvoiceEcho(db,row,before,after,workspace=false) {
  if (row.kind==='document'&&!before&&after&&row.record_id===invoicePrefix+after.sha256+'.pdf'&&after.contentType==='application/pdf') {
    return Boolean(await db.prepare(`SELECT 1 ${recovered} AND json_extract(i.data,'$.sha256')=?
      AND json_extract(i.data,'$.size')=? LIMIT 1`).bind(workspace?1:0,after.sha256,after.size).first());
  }
  if (row.kind==='invoice-job'&&before?.type==='service_document_render'&&['pending','error'].includes(before.status)&&!after) {
    return Boolean(await db.prepare(`SELECT 1 ${recovered} AND json_extract(i.data,'$.legacySource')='legacy-operation'
      AND json_extract(i.data,'$.legacyOperationId')=? LIMIT 1`).bind(workspace?1:0,row.record_id).first());
  }
  return row.kind==='history'&&await echoService(db,row,before,after,workspace);
}
