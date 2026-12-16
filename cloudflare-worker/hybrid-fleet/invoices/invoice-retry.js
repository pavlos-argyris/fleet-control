import { ensureSchema0024 } from '../database/schema-0024.js';
import { invoiceAutoRecoveryEnabled } from '../shared/features.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { fleetError, sha256, validFleetRecordId } from '../shared/protocol.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';

export const retryableInvoiceReasons = [
  'invoice_reader_needs_review','invoice_attempts_exhausted','invoice_reader_temporarily_unavailable',
  'invoice_provider_unavailable','invoice_browser_unavailable','invoice_source_missing','original_attachment_unverified'
];
export const manuallyRetryableInvoiceReasons = [...retryableInvoiceReasons,
  'invoice_portal_layout_review','invoice_read_incomplete','invoice_pdf_needs_ocr_or_review','invoice_identity_unverified'];
export const reconcileInvoiceReasons = ['possible_duplicate_invoice','invoice_attempts_exhausted',
  'invoice_lease_expired','invoice_reader_needs_review','invoice_reader_temporarily_unavailable','invoice_portal_layout_review'];
export const linkStateLabels = {
  waiting: 'Σε αναμονή',
  saved_selection: 'Αποθηκευμένη επιλογή',
  needs_review: 'Ανάγκη ελέγχου',
  attached: 'Τελική επισύναψη',
  unconfirmed_attachment: 'Μη επιβεβαιωμένο συνημμένο'
};

export function hasManualTarget(jobInput) {
  return Boolean(jobInput?.manualTarget?.machineId && jobInput?.manualTarget?.serviceId);
}

export function invoiceLinkState({ status, confirmed = false, manualTargetSaved = false, unconfirmedAttachment = false } = {}) {
  let linkState = 'waiting';
  if (confirmed || status === 'completed' || status === 'already_confirmed') {
    linkState = 'attached';
  } else if (unconfirmedAttachment) {
    linkState = 'unconfirmed_attachment';
  } else if (status === 'review') {
    linkState = 'needs_review';
  } else if (manualTargetSaved) {
    linkState = 'saved_selection';
  }
  return { linkState, linkStateLabel: linkStateLabels[linkState] || linkStateLabels.waiting };
}
const activeOrder = alias => `CASE ${alias}.status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END`;
export const activeDismissedJob = `NOT EXISTS(SELECT 1 FROM fleet_invoice_dismissed d WHERE d.job_id=j.operation_id AND d.reopened_at IS NULL)`;
export const visibleInvoiceJob = `${activeDismissedJob} AND NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs other
  WHERE j.qr_hash<>'' AND other.qr_hash=j.qr_hash AND other.machine_id=j.machine_id AND other.service_id=j.service_id
  AND other.status IN ('queued','running','review')
  AND NOT EXISTS(SELECT 1 FROM fleet_invoice_dismissed d2 WHERE d2.job_id=other.operation_id AND d2.reopened_at IS NULL)
  AND (${activeOrder('other')},-other.available_at,other.operation_id)
    < (${activeOrder('j')},-j.available_at,j.operation_id))`;
const reasons = {
  invoice_job_missing:'Η παλιά εργασία λείπει. Αν υπάρχει το αρχικό QR στο ίδιο service, μπορεί να υποβληθεί ξανά.',
  invoice_attached_elsewhere:'Το ίδιο τιμολόγιο είναι ήδη συνδεδεμένο με άλλο service.',
  possible_duplicate_invoice:'Βρέθηκε άλλη καταχώριση με την ίδια ταυτότητα τιμολογίου.',
  invoice_service_changed_retry:'Η καταχώριση service ενημερώθηκε κατά την ανάγνωση. Θα γίνει νέα προσπάθεια στην ίδια εγγραφή.',
  invoice_document_not_durable:'Το PDF δεν βρέθηκε ή η ακεραιότητά του δεν επιβεβαιώθηκε.',
  invoice_target_changed_or_duplicate:'Το service ή η εγγραφή του τιμολογίου άλλαξε κατά την ανάγνωση ή βρέθηκε διπλότυπο.',
  original_service_not_verified:'Το αρχικό service δεν βρέθηκε ή δεν έχει επαληθευτεί.',
  original_target_conflict:'Η παλιά εργασία και το ιστορικό διαφωνούν για το QR ή το service.',
  original_attachment_target_conflict:'Το αρχικό αρχείο συνδέεται με άλλο service.',
  original_attachment_unverified:'Το αποθηκευμένο αρχείο δεν έχει επαληθευτεί.',
  original_document_missing:'Δεν υπάρχει διαθέσιμο πρωτότυπο PDF ή QR για ανάγνωση.',
  qr_provider_not_verified:'Ο πάροχος του QR δεν υποστηρίζεται.',
  invoice_reader_needs_review:'Η ανάγνωση δεν έδωσε επαρκή στοιχεία τιμολογίου.',
  invoice_pdf_needs_ocr_or_review:'Το PDF δεν έχει αναγνώσιμο κείμενο. Χρειάζεται χειροκίνητος έλεγχος.',
  invoice_invalid_pdf:'Ο εκδότης δεν επέστρεψε έγκυρο PDF.',
  invalid_invoice_pdf:'Τα bytes που επέστρεψε ο αναγνώστης δεν αποτελούν έγκυρο PDF.',
  invoice_pdf_empty:'Το PDF είναι κενό.',
  invoice_provider_rejected:'Ο εκδότης απέρριψε τον σύνδεσμο του παραστατικού.',
  invoice_provider_content_type:'Ο εκδότης επέστρεψε άγνωστη μορφή αρχείου.',
  invoice_provider_portal_requires_adapter:'Η σελίδα του εκδότη απαιτεί μη διαθέσιμο τρόπο ανάγνωσης.',
  invoice_redirect_not_allowed:'Ο σύνδεσμος του εκδότη οδηγεί σε μη εγκεκριμένη διεύθυνση.',
  invoice_redirect_loop:'Ο σύνδεσμος του εκδότη ανακατευθύνεται επανειλημμένα.',
  invoice_pdf_parse_failed:'Δεν ήταν δυνατή η ανάγνωση του αποθηκευμένου PDF.',
  invoice_source_hash_mismatch:'Το αποθηκευμένο PDF έχει διαφορετικό αποτύπωμα από το πρωτότυπο.',
  invoice_source_missing:'Δεν βρέθηκε το πρωτότυπο PDF στον χώρο αρχείων.',
  invoice_pdf_size:'Το PDF υπερβαίνει το διαθέσιμο όριο μεγέθους.',
  invoice_pdf_page_limit:'Το PDF υπερβαίνει το όριο σελίδων.',
  invoice_pdf_text_limit:'Το κείμενο του PDF υπερβαίνει το όριο ανάγνωσης.',
  invoice_provider_unavailable:'Ο πάροχος του QR δεν αποκρίθηκε.',
  invoice_browser_unavailable:'Η απόδοση της σελίδας του παρόχου είναι προσωρινά μη διαθέσιμη.',
  invoice_browser_quota_deferred:'Εξαντλήθηκε το δωρεάν όριο ανάγνωσης σελίδων. Η εργασία θα συνεχιστεί αυτόματα.',
  invoice_reader_temporarily_unavailable:'Ο αναγνώστης δεν αποκρίθηκε. Θα γίνει νέα προσπάθεια.',
  invoice_attempts_exhausted:'Εξαντλήθηκαν οι αυτόματες προσπάθειες ανάγνωσης.',
  invoice_portal_pdf_disagreement:'Τα ποσά ή οι γραμμές της σελίδας του εκδότη διαφέρουν από το PDF.',
  invoice_portal_layout_review:'Δεν αναγνωρίστηκε η μορφή της σελίδας του εκδότη.',
  invoice_identity_unverified:'Δεν επαληθεύτηκε ο αριθμός ή η φορολογική ταυτότητα του τιμολογίου.',
  invoice_read_incomplete:'Λείπουν ή διαφωνούν στοιχεία όπως η ημερομηνία, οι γραμμές ή τα ποσά.',
  original_match_needs_review:'Η πινακίδα ή τα χιλιόμετρα δεν αρκούν για ασφαλή αντιστοίχιση.',
  invoice_matching_ambiguous:'Δεν βρέθηκε μοναδικό service με την ίδια πινακίδα, χιλιόμετρα και ημερομηνία.',
  invoice_lease_expired:'Η προηγούμενη ανάγνωση διακόπηκε. Ο Worker ανέλαβε ξανά την εργασία.',
  legacy_batch_needs_review:'Η παλιά παρτίδα δεν προσδιορίζει ένα μοναδικό τιμολόγιο.',
  legacy_source_needs_review:'Η αρχική πηγή χρειάζεται έλεγχο.',
  invoice_retry_item_unavailable:'Το παραστατικό δεν είναι πλέον διαθέσιμο για επανάληψη.'
};

export function invoiceReason(reason) {
  if (!reason) return '';
  return Object.hasOwn(reasons,reason)?reasons[reason]:'Το παραστατικό χρειάζεται χειροκίνητο έλεγχο.';
}

export function invoiceJobProgress(status, reason, availableAt, options = {}) {
  const phase=status==='completed'||status==='already_confirmed'?'success':
    status==='review'?'failure':status==='running'?'processing':'pending';
  const queueStatus=status==='queued'&&reason==='invoice_browser_quota_deferred'?'deferred':status;
  const manualTargetSaved=options.manualTargetSaved===true;
  const message=invoiceReason(reason)||(phase==='success'?'Το τιμολόγιο καταχωρίστηκε.':
    phase==='processing'?'Ανάγνωση τιμολογίου':phase==='failure'?invoiceReason('unverified'):
    manualTargetSaved?'Αποθηκευμένη επιλογή service · αναμονή ανάγνωσης':'Σε αναμονή ανάγνωσης');
  const linkInfo=invoiceLinkState({ status, manualTargetSaved });
  return {phase,queueStatus,message,manualTargetSaved,...linkInfo,...(phase==='pending'&&reason?{retryAt:availableAt}:{})};
}

const terminal = new Set(['review','completed','already_confirmed']);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const batchGrant = `EXISTS(SELECT 1 FROM fleet_invoice_retry_batches WHERE id=? AND receipt_token=?)`;
const liveTarget = `EXISTS(SELECT 1 FROM fleet_records s JOIN fleet_records b ON b.machine_id=s.machine_id
  AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
  WHERE s.kind='service' AND s.machine_id=j.machine_id AND s.record_id=j.service_id AND s.deleted=0)`;
const retryable = `j.reason IN (SELECT value FROM json_each(?))
  AND ${activeDismissedJob}
  AND ((j.machine_id='' AND j.service_id='') OR ${liveTarget})
  AND (j.qr_hash='' OR NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs q WHERE q.qr_hash=j.qr_hash
    AND q.status IN ('queued','running','completed','already_confirmed')))
  AND NOT EXISTS(SELECT 1 FROM fleet_invoice_identity WHERE identity='qr:'||j.qr_hash)`;
const retryReasons = JSON.stringify(retryableInvoiceReasons);
const manualRetryReasons = JSON.stringify(manuallyRetryableInvoiceReasons);

function pdfTarget(key) {
  if (typeof key!=='string' || key.length>1700) throw fleetError(400,'invalid_invoice_batch');
  const parts=key.split('/');
  if (parts.length!==6 || parts[0]!=='service-documents' || parts[1]!=='fleet-ui' || !['invoice','original'].includes(parts[4])) {
    throw fleetError(400,'invalid_invoice_batch');
  }
  let machine,service,record;
  try { [machine,service,record]=[parts[2],parts[3],parts[5]].map(decodeURIComponent); }
  catch { throw fleetError(400,'invalid_invoice_batch'); }
  const source=parts[4];
  if (![machine,service].every(validFleetRecordId) || !record || record.length>500 ||
      source==='invoice'&&!validFleetRecordId(record)) throw fleetError(400,'invalid_invoice_batch');
  return {machine,service,record,source};
}

async function retryItems(items) {
  if (!Array.isArray(items) || !items.length || items.length>500) throw fleetError(400,'invalid_invoice_batch');
  const normalized=await Promise.all(items.map(async item=>{
    if (!item || Object.keys(item).length!==1) throw fleetError(400,'invalid_invoice_batch');
    if (validFleetRecordId(item.jobId)) return {id:item.jobId};
    const target=pdfTarget(item.key);
    return {id:'stored-pdf:'+await sha256(stableReviewJson(target)),...target};
  }));
  return Array.from(new Map(normalized.map(item=>[item.id,item])).values()).sort((a,b)=>a.id.localeCompare(b.id));
}

export async function fleetInvoiceRetryStatus(db,id,bucket) {
  if (id!==null && !uuid.test(id)) throw fleetError(400,'invalid_invoice_batch');
  const batch=id ? await db.prepare('SELECT id FROM fleet_invoice_retry_batches WHERE id=?').bind(id).first() :
    await db.prepare('SELECT id FROM fleet_invoice_retry_batches ORDER BY created_at DESC LIMIT 1').first();
  if (!batch) return null;
  const {results}=await db.prepare(`SELECT x.operation_id AS jobId,x.name,x.status,x.reason,
    (SELECT CASE WHEN count(*)=1 THEN min(json_object('sha256',json_extract(i.data,'$.sha256'),
      'size',json_extract(i.data,'$.size'))) END FROM fleet_records i WHERE i.kind='invoice'
      AND i.machine_id=j.machine_id AND i.service_id=j.service_id AND i.deleted=0
      AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
      AND json_extract(i.data,'$.qrUrl')=rtrim(substr(json_extract(j.input,'$.qrValue'),1,
        instr(json_extract(j.input,'$.qrValue')||'#','#')-1))) AS confirmed
    FROM fleet_invoice_retry_items x LEFT JOIN fleet_invoice_jobs j
      ON x.status='already_confirmed' AND j.operation_id=x.operation_id
    WHERE batch_id=? ORDER BY x.operation_id`).bind(batch.id).all();
  const checked=new Map();
  const items=await Promise.all(results.map(async ({confirmed,...item})=>{
    if (item.status!=='already_confirmed') return item;
    const data=confirmed?JSON.parse(confirmed):null;
    if (bucket && /^[a-f0-9]{64}$/.test(data?.sha256||'') && Number.isSafeInteger(data?.size) && data.size>0) {
      if (!checked.has(data.sha256)) checked.set(data.sha256,bucket.head('sha256/'+data.sha256));
      const file=await checked.get(data.sha256);
      if (file?.size===data.size && file?.checksums?.toJSON()?.sha256===data.sha256) return item;
    }
    return {...item,status:'review',reason:'invoice_document_not_durable'};
  }));
  const counts={queued:0,running:0,completed:0,review:0,deferred:0};
  for (const item of items) {
    if (item.status==='already_confirmed') counts.completed++;
    else if (item.status==='queued' && item.reason==='invoice_browser_quota_deferred') counts.deferred++;
    else counts[item.status]++;
  }
  return {id:batch.id,total:items.length,counts,active:items.some(item=>!terminal.has(item.status)),
    failures:items.filter(item=>item.status==='review').map(item=>({...item,error:invoiceReason(item.reason)}))};
}

export async function submitFleetInvoiceRetry(env,auth,input) {
  if (!input || !uuid.test(input.batchId||'') || Object.keys(input).some(key=>key!=='batchId'&&key!=='items')) {
    throw fleetError(400,'invalid_invoice_batch');
  }
  const db=env.FLEET_DB,id=input.batchId,now=Date.now(),token=crypto.randomUUID();
  await ensureSchema0024(db);
  const items=JSON.stringify(await retryItems(input.items)),fingerprint=await sha256(items);
  const existing=await db.prepare('SELECT fingerprint FROM fleet_invoice_retry_batches WHERE id=?').bind(id).first();
  if (existing) {
    if (existing.fingerprint!==fingerprint) throw fleetError(409,'invoice_operation_conflict');
    return {...await fleetInvoiceRetryStatus(db,id,env.FLEET_DOCUMENTS),replayed:true};
  }
  const [created,,,,receipt]=await db.batch([
    db.prepare(`INSERT INTO fleet_invoice_retry_batches(id,receipt_token,fingerprint,created_at)
      SELECT ?,?,?,? WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
      ON CONFLICT(id) DO NOTHING`).bind(id,token,fingerprint,now,auth.sessionHash,now),
    db.prepare(`UPDATE fleet_invoice_jobs AS j SET status='queued',reason='',attempts=0,generation=generation+1,
      recovery_checked=1,available_at=?,lease_token=NULL,lease_until=NULL
      WHERE j.operation_id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
      AND j.status='review' AND ${batchGrant} AND ${retryable}
      AND (j.qr_hash='' OR NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs older WHERE older.qr_hash=j.qr_hash
        AND older.status='review' AND older.operation_id<j.operation_id
        AND older.operation_id IN (SELECT json_extract(value,'$.id') FROM json_each(?))))`)
      .bind(now,items,id,token,manualRetryReasons,items),
    enqueueStoredInvoicePdfs(db,items,now,batchGrant,[id,token]),
    db.prepare(`INSERT INTO fleet_invoice_retry_items(batch_id,operation_id,generation,name,status,reason)
      SELECT ?,json_extract(t.value,'$.id'),COALESCE(j.generation,0),COALESCE(json_extract(j.input,'$.name'),(SELECT json_extract(b.data,'$.name') FROM fleet_records b
          WHERE b.kind='machine' AND b.machine_id=j.machine_id AND b.record_id=b.machine_id),'Τιμολόγιο QR'),
        COALESCE(j.status,'review'),COALESCE(j.reason,'invoice_retry_item_unavailable')
      FROM json_each(?) t LEFT JOIN fleet_invoice_jobs j ON j.operation_id=json_extract(t.value,'$.id')
      WHERE ${batchGrant}`).bind(id,items,id,token),
    db.prepare('SELECT fingerprint FROM fleet_invoice_retry_batches WHERE id=?').bind(id)
  ]);
  if (receipt.results[0]?.fingerprint!==fingerprint) throw fleetError(409,receipt.results.length?'invoice_operation_conflict':'invoice_retry_unavailable');
  return {...await fleetInvoiceRetryStatus(db,id,env.FLEET_DOCUMENTS),replayed:!created.meta.changes};
}

export async function queueUploadedInvoicePdf(db,auth,key) {
  const [item]=await retryItems([{key}]);
  const now=Date.now();
  await enqueueStoredInvoicePdfs(db,JSON.stringify([item]),now,
    `${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`,[auth.sessionHash,now]).run();
}

function enqueueStoredInvoicePdfs(db,items,now,grant,authority) {
  return db.prepare(`WITH wanted AS (
      SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.machine') AS machine_id,
        json_extract(value,'$.service') AS service_id,json_extract(value,'$.record') AS record_id,
        json_extract(value,'$.source') AS source FROM json_each(?)
    ), pdfs AS (
      SELECT w.*,i.revision,json_extract(i.data,'$.name') AS name,json_extract(i.data,'$.sha256') AS sha,
        'service-documents/fleet-cloud/original/'||json_extract(i.data,'$.sha256')||'.pdf' AS file_key
      FROM wanted w JOIN fleet_records i ON w.source='invoice' AND i.kind='invoice' AND i.deleted=0
        AND i.machine_id=w.machine_id AND i.service_id=w.service_id AND i.record_id=w.record_id
      WHERE json_extract(i.data,'$.documentOnly')=1 AND json_extract(i.data,'$.contentType')='application/pdf'
      UNION ALL
      SELECT w.*,0,json_extract(d.details,'$.name'),json_extract(d.details,'$.sha256'),l.file_key
      FROM wanted w JOIN fleet_baseline_document_links l ON w.source='original' AND l.machine_id=w.machine_id
        AND l.service_id=w.service_id AND l.file_key=w.record_id
      JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
      WHERE json_extract(d.details,'$.contentType')='application/pdf'
      OR (json_extract(d.details,'$.contentType') IS NULL AND lower(l.file_key) LIKE '%.pdf')
    )
    INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,
      initial_import,status,reason,available_at,recovery_checked)
    SELECT j.id,j.id,j.machine_id,j.service_id,'',
      json_object('operationId',j.id,'machineId',j.machine_id,'serviceId',j.service_id,
        'qrValue','','source','stored-pdf','sourceId',j.record_id,'sourceRevision',j.revision,
        'sourceKey',j.file_key,'sourceSha256',j.sha,'name',COALESCE(j.name,'Τιμολόγιο PDF'),'explicitId',''),0,'queued','',?,1
    FROM pdfs j WHERE ${grant} AND ${liveTarget} AND length(j.sha)=64 AND j.sha NOT GLOB '*[^a-f0-9]*'
      AND NOT EXISTS(SELECT 1 FROM fleet_invoice_identity WHERE identity='pdf:'||j.sha)
      AND NOT EXISTS(SELECT 1 FROM fleet_records c WHERE c.kind='invoice' AND c.deleted=0
        AND json_extract(c.data,'$.reviewedAt') IS NOT NULL AND json_extract(c.data,'$.sha256')=j.sha)
    ON CONFLICT(operation_id) DO NOTHING`).bind(items,now,...authority);
}

export async function resumeRecoverableInvoiceJobs(env) {
  if (!invoiceAutoRecoveryEnabled(env)) return;
  const db=env.FLEET_DB,now=Date.now();
  await ensureSchema0024(db);
  await db.prepare(`UPDATE fleet_invoice_jobs AS j SET recovery_checked=1,
    status=CASE WHEN ${retryable} THEN 'queued' ELSE status END,
    available_at=?,attempts=0,generation=generation+1
    WHERE operation_id=(SELECT operation_id FROM fleet_invoice_jobs
      WHERE status='review' AND recovery_checked=0 AND reason IN (SELECT value FROM json_each(?)) LIMIT 1)`)
    .bind(retryReasons,now,retryReasons).run();
}
