import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { invoiceCents } from '../cloudflare-worker/src/invoice-extraction.js';
import { documentQr, invoiceNumberParts, visibleReconciledInvoice } from '../cloudflare-worker/hybrid-fleet/invoices/invoice-identity.js';

const hash = /^[a-f0-9]{64}$/;
const markPattern = /^\d{6,24}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const manual = d => Boolean(d.correctedByUserAt || d.correctedBy || d.plateResolution || d.mileageResolution ||
  d.targetedOperationId || d.reviewedBy && d.reviewedBy!=='Fleet Cloudflare' || /^manual/.test(d.confirmationMethod||''));
const amountFields = ['netAmount','vatAmount','totalAmount'];
const identityFields = ['supplier','invoiceNumber','invoiceDate','mark','netAmount','vatAmount','totalAmount'];
const protectedFields = ['plate','odometerKm','currency','comments','lineItems','laborAmount','workPerformed','notes',
  'sourcePhotoKey','sourceSha256'];
const hasValue = value => Array.isArray(value)?value.length>0:value!==undefined&&value!==null&&value!=='';
const key = row => [row.machine_id,row.service_id,row.record_id];
const elements = row => [row.rawText,row.portalTables,row.attachmentKey,row.sourcePhotoKey,row.comments,row.lineItems];

export function planInvoiceReconciliation(rows,verifiedFiles) {
  const files=new Map(verifiedFiles.map(file=>[file.sha256,file.size]));
  const groupOf=new Map();
  const invoices=rows.map(row=>({...row,invoice:JSON.parse(row.data)}));
  for (const row of invoices) {
    const d=row.invoice;
    const qr=documentQr(d.qrUrl||d.qrValue);
    const keys=[hash.test(d.sha256||'')?'pdf:'+d.sha256:'',markPattern.test(d.mark||'')?'mark:'+d.mark:'',qr?'qr:'+qr:''].filter(Boolean);
    const groups=new Set(keys.map(id=>groupOf.get(id)).filter(Boolean));
    const group={keys:new Set(keys),rows:new Set([row])};
    for (const previous of groups) {
      for (const id of previous.keys) group.keys.add(id);
      for (const item of previous.rows) group.rows.add(item);
    }
    for (const id of group.keys) groupOf.set(id,group);
  }
  const proposed=[],review=[];
  for (const group of new Set(groupOf.values())) {
    if (group.rows.size<2) continue;
    const entries=[...group.rows];
    const contracts=entries.map(({invoice:d})=>{
      const {issuer,number,mark}=invoiceNumberParts(d);
      const amounts=amountFields.map(field=>invoiceCents(d[field]));
      if (!d.reviewedAt||!issuer||!number||!/^\d{4}-\d{2}-\d{2}$/.test(d.invoiceDate||'')||amounts.some(value=>value===null)||
          amounts[0]<0||amounts[1]<0||amounts[2]<=0||Math.abs(amounts[0]+amounts[1]-amounts[2])>1) return '';
      return JSON.stringify([issuer,number,d.invoiceDate,mark,amounts]);
    });
    const sameTarget=entries.every(row=>row.machine_id===entries[0].machine_id&&row.service_id===entries[0].service_id);
    const sameFiscal=Boolean(contracts[0])&&contracts.every(contract=>contract===contracts[0]);
    const verified=entries.every(({invoice:d})=>hash.test(d.sha256||'')&&Number.isSafeInteger(d.size)&&d.size>0&&files.get(d.sha256)===d.size);
    const manualRows=entries.filter(row=>manual(row.invoice));
    if (!sameTarget||!sameFiscal||!verified||manualRows.length>1) {
      review.push({reason:!sameTarget?'target_conflict':!sameFiscal?'fiscal_conflict':!verified?'file_unverified':'manual_conflict',
        records:entries.map(key)});
      continue;
    }
    const preserving=(manualRows.length?manualRows:entries).filter(candidate=>protectedFields.every(field=>entries.every(row=>
      !hasValue(row.invoice[field])||JSON.stringify(candidate.invoice[field])===JSON.stringify(row.invoice[field]))));
    if (!preserving.length) {
      review.push({reason:'protected_fields_conflict',records:entries.map(key)});
      continue;
    }
    const completeness=row=>elements(row.invoice).filter(value=>value?.length).length;
    const [canonical]=preserving.slice().sort((a,b)=>completeness(b)-completeness(a)||a.record_id.localeCompare(b.record_id));
    for (const duplicate of entries.filter(row=>row!==canonical)) {
      const cents=Object.fromEntries(amountFields.map(field=>[field,invoiceCents(duplicate.invoice[field])]));
      proposed.push({machineId:canonical.machine_id,serviceId:canonical.service_id,
        canonicalId:canonical.record_id,canonicalRevision:canonical.revision,canonicalSha256:canonical.invoice.sha256,
        duplicateId:duplicate.record_id,duplicateRevision:duplicate.revision,duplicateSha256:duplicate.invoice.sha256,
        cents,canonicalManual:manual(canonical.invoice),
        fiscal:Object.fromEntries(identityFields.map(field=>[field,canonical.invoice[field]??'']))});
    }
  }
  return {proposed,review};
}

const sqlText = value => "'"+String(value).replaceAll("'","''")+"'";
export function invoiceReconciliationSql({sourceCursor, backupSha256, planId, proposed}) {
  if (!Number.isSafeInteger(sourceCursor)||sourceCursor<0||!hash.test(backupSha256)||!hash.test(planId)) throw Error('Invalid reconciliation plan');
  if (!proposed.length) return '-- No compatible duplicate invoices were found.\n';
  return `WITH plan AS (SELECT value AS row FROM json_each(${sqlText(JSON.stringify(proposed))})), valid AS (
  SELECT p.row FROM plan p JOIN fleet_records i ON i.kind='invoice' AND i.deleted=0
    AND i.machine_id=json_extract(p.row,'$.machineId') AND i.service_id=json_extract(p.row,'$.serviceId')
    AND i.record_id=json_extract(p.row,'$.duplicateId') AND i.revision=json_extract(p.row,'$.duplicateRevision')
    AND json_extract(i.data,'$.sha256')=json_extract(p.row,'$.duplicateSha256')
  JOIN fleet_records c ON c.kind='invoice' AND c.deleted=0 AND c.machine_id=i.machine_id AND c.service_id=i.service_id
    AND c.record_id=json_extract(p.row,'$.canonicalId') AND c.revision=json_extract(p.row,'$.canonicalRevision')
    AND json_extract(c.data,'$.sha256')=json_extract(p.row,'$.canonicalSha256')
  WHERE ${visibleReconciledInvoice}
)
INSERT INTO fleet_invoice_duplicate_audit(machine_id,service_id,duplicate_id,duplicate_revision,canonical_id,
  canonical_revision,plan_id,source_cursor,backup_sha256,evidence,applied_at)
SELECT json_extract(row,'$.machineId'),json_extract(row,'$.serviceId'),json_extract(row,'$.duplicateId'),
  json_extract(row,'$.duplicateRevision'),json_extract(row,'$.canonicalId'),json_extract(row,'$.canonicalRevision'),
  ${sqlText(planId)},${sourceCursor},${sqlText(backupSha256)},row,strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM valid WHERE (SELECT COALESCE(MAX(cursor),0) FROM fleet_mutations)=${sourceCursor}
  AND (SELECT count(*) FROM valid)=(SELECT count(*) FROM plan)
ON CONFLICT(machine_id,duplicate_id,plan_id) DO NOTHING;\n`;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [backup,inventoryPath,outputPrefix]=process.argv.slice(2);
  if (!backup||!inventoryPath||!outputPrefix||process.argv.length!==5)
    throw Error('Usage: node scripts/hybrid-fleet-invoice-reconcile.mjs <restored-D1.sqlite> <verified-files.json> <private-output-prefix>');
  const inventory=JSON.parse(readFileSync(inventoryPath,'utf8'));
  const backupSha256=digest(readFileSync(backup));
  if (inventory.backupSha256!==backupSha256||!Array.isArray(inventory.files)) throw Error('File inventory does not match the restored D1 backup');
  const db=new DatabaseSync(backup,{readOnly:true});
  const sourceCursor=db.prepare('SELECT COALESCE(MAX(cursor),0) AS cursor FROM fleet_mutations').get().cursor;
  const rows=db.prepare(`SELECT machine_id,service_id,record_id,revision,data FROM fleet_records i
    WHERE kind='invoice' AND deleted=0 AND json_extract(data,'$.documentOnly') IS NOT 1 AND ${visibleReconciledInvoice}
    ORDER BY machine_id,service_id,record_id`).all();
  db.close();
  const {proposed,review}=planInvoiceReconciliation(rows,inventory.files);
  const planId=digest(JSON.stringify([backupSha256,sourceCursor,proposed]));
  const before=Object.fromEntries(amountFields.map(field=>[field,rows.reduce((sum,row)=>sum+(invoiceCents(JSON.parse(row.data)[field])??0),0)]));
  const reductions=Object.fromEntries(amountFields.map(field=>[field,proposed.reduce((sum,item)=>sum+item.cents[field],0)]));
  const after=Object.fromEntries(amountFields.map(field=>[field,before[field]-reductions[field]]));
  const unknown=Object.fromEntries(amountFields.map(field=>[field,rows.filter(row=>invoiceCents(JSON.parse(row.data)[field])===null).length]));
  const plan={planId,sourceCursor,backupSha256,proposed,review,knownCentsBefore:before,knownCentsAfter:after,unknownCounts:unknown};
  const privateFile={mode:0o600,flag:'wx'};
  writeFileSync(outputPrefix+'.json',JSON.stringify(plan,null,2)+'\n',privateFile);
  writeFileSync(outputPrefix+'.sql',invoiceReconciliationSql(plan),privateFile);
  writeFileSync(outputPrefix+'.reverse.sql',`UPDATE fleet_invoice_duplicate_audit
SET reversed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE plan_id=${sqlText(planId)} AND reversed_at IS NULL;\n`,privateFile);
}
