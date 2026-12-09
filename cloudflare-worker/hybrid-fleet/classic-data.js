import { fleetCard } from '../src/snapshot-store.js';
import { readIndexedBaselineRow, verifiedFleetArchiveReader } from './baseline-projection.js';
import { visibleReconciledInvoice } from './invoice-identity.js';
import { invoiceReason, retryableInvoiceReasons } from './invoice-retry.js';
import { fleetError, validFleetRecordId } from './ledger.js';

const machineWhere = "kind='machine' AND machine_id=record_id AND deleted=0";
const head = 'SELECT COALESCE(MAX(cursor),0) AS version FROM fleet_mutations';
const visibleHistory = "kind IN ('service','mileage') AND deleted=0";
export const classicVisibleInvoice = `(${visibleReconciledInvoice}) AND (NOT COALESCE(json_extract(i.data,'$.documentOnly'),0) OR NOT EXISTS(
  SELECT 1 FROM fleet_records c WHERE c.kind='invoice' AND c.machine_id=i.machine_id AND c.deleted=0
    AND c.service_id=i.service_id AND json_extract(c.data,'$.sourceSha256')=json_extract(i.data,'$.sha256')
))`;
const byMachine = (db, sql, id) => db.prepare(sql).bind(id);

export function requireClassicId(value) {
  if (!validFleetRecordId(value)) throw fleetError(400, 'invalid_fleet_target');
  return value;
}

export async function fleetClassicCards(db, sinceVersion) {
  const [stamp, collection] = await db.batch([
    db.prepare(head),
    db.prepare(`SELECT record_id,revision,data FROM fleet_records WHERE ${machineWhere}
      AND (? IS NULL OR CAST((${head}) AS TEXT)<>?) ORDER BY machine_id LIMIT 41`).bind(sinceVersion,sinceVersion)
  ]);
  const { version } = stamp.results[0];
  if (String(version) === sinceVersion) return { unchanged: true, version };
  if (collection.results.length > 40) throw fleetError(409, 'fleet_machine_limit');
  const bikes = collection.results.map(row => ({
    ...fleetCard(JSON.parse(row.data)), id: row.record_id, cloudRevision: row.revision
  }));
  return { view: 'cards', version, bikes };
}

function documentKey(machineId, serviceId, source, id) {
  return 'service-documents/fleet-ui/' + [machineId, serviceId, source, id].map(encodeURIComponent).join('/');
}

export function invoiceFile(machineId, row, preview) {
  const invoice = JSON.parse(row.data);
  const key = documentKey(machineId, row.service_id, 'invoice', row.record_id);
  if (invoice.documentOnly) return {id:row.record_id,key,name:invoice.name,originalName:invoice.name,
    size:invoice.size,contentType:invoice.contentType,uploadedAt:invoice.uploadedAt,uploadId:invoice.uploadId,
    ...(invoice.contentType==='application/pdf'?{cloudPdfRetry:true}:{})};
  const { portalTables, sourcePhotoKey, attachmentKey, sourceSha256, ...ocr } = invoice;
  if (preview && ocr.rawText) {
    delete ocr.rawText;
    ocr.hasRawText = true;
  }
  ocr.confirmedAt = invoice.reviewedAt;
  ocr.reviewStatus = 'confirmed';
  ocr.reviewDocumentKey = key;
  return {
    id: row.record_id,
    key,
    name: invoice.name || 'τιμολόγιο',
    contentType: invoice.contentType || 'application/pdf',
    size: invoice.size,
    uploadedAt: invoice.reviewedAt,
    qrUrl: invoice.qrUrl,
    qrValue: invoice.qrValue,
    ocr,
    ...(sourceSha256 && sourcePhotoKey ? {
      sourcePhoto: {
        key: documentKey(machineId, row.service_id, 'photo', row.record_id),
        name: 'Πρωτότυπο',
        contentType: invoice.matchAuthority==='original-service-pdf'?'application/pdf':'image/jpeg'
      }
    } : {})
  };
}

function queueInvoiceData(job) {
  if (!job) return null;
  const incoming = JSON.parse(job.input);
  return {
    qrJobId: job.operation_id, source: 'qr', qrUrl: incoming.qrUrl || incoming.qrValue,
    qrProcessingStatus: job.status === 'review' ? 'error' : 'processing',
    qrProcessingError: job.status==='review'?invoiceReason(job.reason||'unverified'):'',
    qrProcessingStage: invoiceReason(job.reason)||(job.status==='running'?'Ανάγνωση τιμολογίου':'Στην ουρά'),
    qrProcessingProgress:'0'
  };
}

export async function fleetClassicBike(db, id, preview = false) {
  requireClassicId(id);
  const [stamp, machine, history, invoices, documents, jobs] = await db.batch([
    db.prepare(head),
    byMachine(db, `SELECT record_id,revision,data FROM fleet_records WHERE ${machineWhere} AND machine_id=?`, id),
    byMachine(db, `SELECT record_id,revision,kind,data FROM fleet_records WHERE ${visibleHistory}
      AND machine_id=? ORDER BY json_extract(data,'$.date') DESC,record_id DESC LIMIT 501`, id),
    byMachine(db, `SELECT i.record_id,i.service_id,i.data FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
      AND i.machine_id=? AND ${classicVisibleInvoice} LIMIT 5001`, id),
    byMachine(db, `SELECT d.record_id,d.start_byte,d.end_byte,d.digest,l.service_id FROM fleet_baseline_document_links l
      JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
      JOIN fleet_records s ON s.kind='service' AND s.machine_id=l.machine_id AND s.record_id=l.service_id AND s.deleted=0
      WHERE l.machine_id=? AND NOT EXISTS(SELECT 1 FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
         AND i.machine_id=l.machine_id AND i.service_id=l.service_id
         AND (json_extract(i.data,'$.attachmentKey')=l.file_key OR json_extract(i.data,'$.sourcePhotoKey')=l.file_key))
      ORDER BY d.start_byte LIMIT 5001`, id),
    byMachine(db, `SELECT operation_id,service_id,status,reason,input FROM fleet_invoice_jobs
      WHERE machine_id=? AND status IN ('queued','running','review')
      ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, available_at DESC LIMIT 501`, id)
  ]);
  const row = machine.results[0];
  if (!row) throw fleetError(404, 'fleet_machine_missing');
  if (history.results.length > 500 || invoices.results.length > 5000 || documents.results.length > 5000 || jobs.results.length > 500) {
    throw fleetError(409, 'fleet_history_edit_limit');
  }
  const attachments = new Map(), pending = new Map(), historyRevisions = Object.create(null);
  function attach(id, file) {
    const files = attachments.get(id) || [];
    files.push(file);
    attachments.set(id, files);
  }
  for (const invoice of invoices.results) attach(invoice.service_id, invoiceFile(id, invoice, preview));
  if (documents.results.length) {
    const read = await verifiedFleetArchiveReader(db);
    for (const doc of documents.results) {
      const { name, contentType, size } = await readIndexedBaselineRow(read,doc);
      attach(doc.service_id,{ name,contentType,size,id:doc.record_id,key:documentKey(id,doc.service_id,'original',doc.record_id),
        ...(contentType==='application/pdf'?{cloudPdfRetry:true}:{}) });
    }
  }
  for (const job of jobs.results) if (!pending.has(job.service_id)) pending.set(job.service_id, queueInvoiceData(job));
  const entries = history.results.map(entry => {
    historyRevisions[entry.record_id] = entry.revision;
    const data = JSON.parse(entry.data);
    const files = attachments.get(entry.record_id) || [];
    return {
      ...data,
      id: entry.record_id,
      cloudRevision: entry.revision,
      type: entry.kind === 'service' ? 'service' : 'check',
      attachments: files,
      invoiceData: pending.get(entry.record_id) || files.find(file => file.ocr)?.ocr || null
    };
  });
  return { version: stamp.results[0].version,
    bike: { ...JSON.parse(row.data), id, cloudRevision: row.revision, history: entries },
    revision: row.revision, historyRevisions };
}

export function classicBikeView(result, view) {
  const { bike, version } = result;
  if (view === 'history' || view === 'history-preview') return result;
  if (view === 'summary') {
    const last = bike.history.find(entry => entry.type === 'service' && !/^Αρχικ[ήη]/iu.test(entry.notes || ''));
    return { bike: { ...fleetCard(bike), nextServiceNotes: bike.nextServiceNotes },
      lastService: last ? { date: last.date, km: last.km, tasks: last.tasks || [] } : null, version };
  }
  if (view === 'files') return { version, files: bike.history.flatMap(service => service.attachments.map(file => ({
    key: file.key, name: file.name, serviceDate: service.date, invoiceDate: file.ocr?.invoiceDate || service.date
  }))) };
  throw fleetError(400, 'invalid_fleet_history');
}

export async function fleetClassicQueue(db) {
  const { results } = await db.prepare(`SELECT j.machine_id,j.service_id,j.status,j.reason,j.operation_id,j.input
    FROM fleet_invoice_jobs j WHERE j.status IN ('queued','running','review')
    AND EXISTS(SELECT 1 FROM fleet_records s WHERE s.kind='service' AND s.machine_id=j.machine_id
      AND s.record_id=j.service_id AND s.deleted=0)
    LIMIT 501`).all();
  if (results.length > 500) throw fleetError(409, 'fleet_history_edit_limit');
  return results.map(job => ({ bikeId: job.machine_id, entryId: job.service_id,
    status: job.status, invoiceData: queueInvoiceData(job) }));
}

export async function fleetClassicInvoiceList(db, cursor) {
  if (cursor && !/^\d{1,16}:\d{1,5}$/.test(cursor)) throw fleetError(400, 'invalid_fleet_target');
  const [basis, offset = 0] = (cursor || '').split(':').map(Number);
  const [stamp, invoiceRows, jobs, files] = await db.batch([
    db.prepare(head),
    db.prepare(`SELECT i.record_id,i.machine_id,i.service_id,
      json_remove(i.data,'$.rawText','$.portalTables') AS data,
      json_extract(b.data,'$.name') AS bike_name,
      json_extract(s.data,'$.date') AS service_date,json_extract(s.data,'$.km') AS service_km
      FROM fleet_records i JOIN fleet_records b ON b.machine_id=i.machine_id AND b.kind='machine'
        AND b.record_id=b.machine_id AND b.deleted=0
      JOIN fleet_records s ON s.machine_id=i.machine_id AND s.kind='service' AND s.record_id=i.service_id AND s.deleted=0
      WHERE i.kind='invoice' AND i.deleted=0 AND ${classicVisibleInvoice}
      ORDER BY i.machine_id,i.record_id LIMIT 33 OFFSET ?`).bind(offset),
    db.prepare(`SELECT j.operation_id,j.machine_id,j.service_id,j.status,j.reason,j.input,
      json_extract(b.data,'$.name') AS bike_name,json_extract(s.data,'$.date') AS service_date,
      json_extract(s.data,'$.km') AS service_km FROM fleet_invoice_jobs j
      LEFT JOIN fleet_records b ON b.machine_id=j.machine_id AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
      LEFT JOIN fleet_records s ON s.machine_id=j.machine_id AND s.kind='service' AND s.record_id=j.service_id AND s.deleted=0
      WHERE ?=0 AND j.status IN ('queued','running','review')
      ORDER BY j.available_at,j.operation_id LIMIT 501`).bind(offset),
    db.prepare(`SELECT l.file_key,l.machine_id,l.service_id,d.details,
      json_extract(b.data,'$.name') AS bike_name,json_extract(s.data,'$.date') AS service_date
      FROM fleet_baseline_document_links l JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
      JOIN fleet_records b ON b.kind='machine' AND b.machine_id=l.machine_id AND b.record_id=b.machine_id AND b.deleted=0
      JOIN fleet_records s ON s.kind='service' AND s.machine_id=l.machine_id AND s.record_id=l.service_id AND s.deleted=0
      WHERE ?=0 AND (json_extract(d.details,'$.contentType')='application/pdf'
        OR (json_extract(d.details,'$.contentType') IS NULL AND lower(l.file_key) LIKE '%.pdf'))
      AND NOT EXISTS(SELECT 1 FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
        AND i.machine_id=l.machine_id AND (json_extract(i.data,'$.attachmentKey')=l.file_key
          OR json_extract(i.data,'$.sourcePhotoKey')=l.file_key)) LIMIT 501`).bind(offset)
  ]);
  const version = stamp.results[0].version;
  if (cursor && basis !== version) throw fleetError(409, 'invoice_list_changed');
  if (jobs.results.length > 500) throw fleetError(409, 'fleet_history_edit_limit');
  const documents = invoiceRows.results.slice(0,32).map(row => {
    const file = invoiceFile(row.machine_id,row,true);
    return { ...file, id:file.key, bikeId:row.machine_id, bikeName:row.bike_name, entryId:row.service_id,
      serviceDate:row.service_date, serviceKm:row.service_km, status:file.ocr?'confirmed':'review', invoiceData:file.ocr,
      invoiceDate:file.ocr?.invoiceDate };
  });
  const retrySourceKeys=new Set();
  for (const job of jobs.results) {
    const source=JSON.parse(job.input);
    const key=source.source==='stored-pdf'?documentKey(job.machine_id,job.service_id,source.sourceRevision?'invoice':'original',source.sourceId):'';
    if (key) retrySourceKeys.add(key);
    documents.push({ id:job.operation_id, jobId:job.operation_id, bikeId:job.machine_id, bikeName:job.bike_name,
      entryId:job.service_id, serviceDate:job.service_date, serviceKm:job.service_km,
      name:source.name||'Τιμολόγιο QR', key, queueStatus:job.status,
      status:job.status==='review'?'error':'processing', invoiceData:queueInvoiceData(job),
      canRestart:job.status==='review'&&retryableInvoiceReasons.includes(job.reason),
      ...(job.status==='review'?{error:invoiceReason(job.reason||'unverified')}:{}) });
  }
  if (files.results.length>500) throw fleetError(409,'fleet_history_edit_limit');
  for (const row of files.results) {
    const data=JSON.parse(row.details);
    const key=documentKey(row.machine_id,row.service_id,'original',row.file_key);
    documents.push({id:key,key,name:data.name||row.file_key.split('/').at(-1),contentType:'application/pdf',size:data.size,
      bikeId:row.machine_id,bikeName:row.bike_name,entryId:row.service_id,serviceDate:row.service_date,status:'review',cloudPdfRetry:true});
  }
  const hasMore=invoiceRows.results.length>32;
  return { documents:documents.filter(item=>item.jobId||!retrySourceKeys.has(item.key)), serverVersion:version, hasMore, nextCursor:hasMore?version+':'+(offset+32):'' };
}
