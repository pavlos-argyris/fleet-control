import { ensureSchema0024 } from '../database/schema-0024.js';
import '../maintenance/maintenance-engine.js';
import { readBikeOverride, readCentralSettings } from '../maintenance/maintenance-settings.js';
import { serviceLifecycleView } from '../maintenance/service-lifecycle.js';
import { distinctServiceInvoices } from '../maintenance/service-work.js';
import { confirmedServiceItems } from '../maintenance/service-items.js';
import { buildPartsCatalog, partsHistoryQueryParams } from '../maintenance/parts-analytics.js';
import { resolveInvoiceSupplier } from '../invoices/supplier-normalization.js';
import { fleetCard } from '../../src/snapshot-store.js';
import { readIndexedBaselineRow, verifiedFleetArchiveReader } from '../sync/baseline-projection.js';
import { classicVisibleInvoice, documentKey, invoiceFile } from '../documents/classic-files.js';
import { activeMachineWhere, fleetVersionQuery } from '../machines/classic-cards.js';
import { documentQr } from '../invoices/invoice-identity.js';
import { invoiceJobProgress, invoiceReason, manuallyRetryableInvoiceReasons, visibleInvoiceJob } from '../invoices/invoice-retry.js';
import { fleetError, requireClassicId } from '../shared/protocol.js';

const engine = globalThis.FleetMaintenanceEngine;
const visibleHistory = "kind IN ('service','mileage') AND deleted=0";
const byMachine = (db, sql, id) => db.prepare(sql).bind(id);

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
  await ensureSchema0024(db);
  const [stamp, machine, history, invoices, documents, jobs, dismissedRes, central, bikeOverride] = await Promise.all([
    db.prepare(fleetVersionQuery).first(),
    byMachine(db, `SELECT record_id,revision,data FROM fleet_records WHERE ${activeMachineWhere} AND machine_id=?`, id).first(),
    byMachine(db, `SELECT record_id,revision,kind,data FROM fleet_records WHERE ${visibleHistory}
      AND machine_id=? ORDER BY json_extract(data,'$.date') DESC,record_id DESC LIMIT 501`, id).all(),
    byMachine(db, `SELECT i.record_id,i.service_id,i.data FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
      AND i.machine_id=? AND ${classicVisibleInvoice} LIMIT 5001`, id).all(),
    byMachine(db, `SELECT d.record_id,d.start_byte,d.end_byte,d.digest,l.service_id FROM fleet_baseline_document_links l
      JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
      JOIN fleet_records s ON s.kind='service' AND s.machine_id=l.machine_id AND s.record_id=l.service_id AND s.deleted=0
      WHERE l.machine_id=? AND NOT EXISTS(SELECT 1 FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
         AND i.machine_id=l.machine_id AND i.service_id=l.service_id
         AND (json_extract(i.data,'$.attachmentKey')=l.file_key OR json_extract(i.data,'$.sourcePhotoKey')=l.file_key))
      ORDER BY d.start_byte LIMIT 5001`, id).all(),
    byMachine(db, `SELECT operation_id,service_id,status,reason,input,available_at FROM fleet_invoice_jobs j
      WHERE machine_id=? AND status IN ('queued','running','review') AND ${visibleInvoiceJob}
      ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, available_at DESC LIMIT 501`, id).all(),
    byMachine(db, 'SELECT job_id FROM fleet_invoice_dismissed WHERE machine_id=? AND reopened_at IS NULL', id).all().catch(() => ({ results: [] })),
    readCentralSettings(db),
    readBikeOverride(db, id)
  ]);
  const dismissedJobIds = new Set((dismissedRes?.results || []).map(r => String(r.job_id)));
  const row = machine;
  if (!row) throw fleetError(404, 'fleet_machine_missing');
  if (history.results.length > 500 || invoices.results.length > 5000 || documents.results.length > 5000 || jobs.results.length > 500) {
    throw fleetError(409, 'fleet_history_edit_limit');
  }
  const attachments = new Map(), pending = new Map(), historyRevisions = Object.create(null);
  const invoiceRows = new Map(), invoiceJobs = new Map();
  function append(group,sid,value) {
    const rows=group.get(sid) || [];
    rows.push(value);
    group.set(sid,rows);
  }
  function attach(sid, file) {
    append(attachments,sid,file);
  }
  const historyDataById = new Map();
  for (const entry of history.results) {
    historyDataById.set(entry.record_id, JSON.parse(entry.data));
  }
  for (const invoice of invoices.results) {
    const svc = historyDataById.get(invoice.service_id);
    const manualWorkshop = Boolean(svc?.serviceLifecycle?.manualFields?.workshop && svc?.workshop);
    attach(invoice.service_id, invoiceFile(id, invoice, preview, { workshop: svc?.workshop || '', manualWorkshop }));
    append(invoiceRows, invoice.service_id, invoice);
  }
  if (documents.results.length) {
    const read = await verifiedFleetArchiveReader(db);
    for (const doc of documents.results) {
      const { name, contentType, size } = await readIndexedBaselineRow(read,doc);
      attach(doc.service_id,{ name,contentType,size,id:doc.record_id,key:documentKey(id,doc.service_id,'original',doc.record_id),
        ...(contentType==='application/pdf'?{cloudPdfRetry:true}:{}) });
    }
  }
  for (const job of jobs.results) {
    if (!pending.has(job.service_id)) pending.set(job.service_id,queueInvoiceData(job));
    append(invoiceJobs,job.service_id,{jobId:job.operation_id,reason:job.reason,
      ...invoiceJobProgress(job.status,job.reason,job.available_at)});
  }
  const entries = history.results.map(entry => {
    historyRevisions[entry.record_id] = entry.revision;
    const data = historyDataById.get(entry.record_id) || JSON.parse(entry.data);
    const files = attachments.get(entry.record_id) || [];
    const rawHistoryInvoiceData = data.invoiceData?.qrJobId && dismissedJobIds.has(String(data.invoiceData.qrJobId))
      ? null
      : data.invoiceData;
    const manualWorkshop = Boolean(data.serviceLifecycle?.manualFields?.workshop && data.workshop);
    let activeHistoryInvoiceData = rawHistoryInvoiceData;
    if (activeHistoryInvoiceData && typeof activeHistoryInvoiceData === 'object') {
      const sup = resolveInvoiceSupplier({
        supplier: activeHistoryInvoiceData.supplier,
        rawText: activeHistoryInvoiceData.rawText,
        portalTables: activeHistoryInvoiceData.portalTables,
        workshop: data.workshop || '',
        manualWorkshop
      });
      activeHistoryInvoiceData = {
        ...activeHistoryInvoiceData,
        ...(sup.supplier ? { supplier: sup.supplier } : {})
      };
      if (sup.replacedRecipient && !sup.supplier) delete activeHistoryInvoiceData.supplier;
    }
    const distinctInvoices = entry.kind === 'service' ? distinctServiceInvoices(invoiceRows.get(entry.record_id) || []) : [];
    const lifecycleFields = entry.kind === 'service'
      ? {
          ...serviceLifecycleView(data, distinctInvoices),
          confirmedItems: confirmedServiceItems(data, distinctInvoices, files),
          invoiceJobs: invoiceJobs.get(entry.record_id) || []
        }
      : {};
    const mergedInvoiceData = pending.get(entry.record_id) || activeHistoryInvoiceData || files.find(file => file.ocr)?.ocr || null;
    const fallbackSup = resolveInvoiceSupplier({
      supplier: data.workshop || '',
      rawText: mergedInvoiceData?.rawText || '',
      workshop: data.workshop || '',
      manualWorkshop
    });
    const displaySupplier = mergedInvoiceData?.supplier || (manualWorkshop ? data.workshop : fallbackSup.supplier) || data.workshop || '';
    return {
      ...data,
      id: entry.record_id,
      cloudRevision: entry.revision,
      ...(displaySupplier ? { resolvedSupplier: displaySupplier } : {}),
      ...lifecycleFields,
      type: entry.kind === 'service' ? 'service' : 'check',
      attachments: files,
      invoiceData: mergedInvoiceData
    };
  });
  const machineData = { ...JSON.parse(row.data), id, cloudRevision: row.revision, history: entries };
  const maintenanceSummary = engine.evaluateBikeSummary(machineData, central.config, bikeOverride, engine.athensToday());
  return {
    version: stamp.version,
    centralSettings: central.config,
    centralSettingsRevision: central.revision,
    maintenanceOverride: bikeOverride,
    maintenanceItems: maintenanceSummary.items,
    maintenanceSummary,
    bike: { ...machineData, maintenanceOverride: bikeOverride, maintenanceSummary },
    revision: row.revision,
    historyRevisions
  };
}

export function classicBikeView(result, view) {
  const { bike, version, centralSettings, centralSettingsRevision, maintenanceOverride, maintenanceItems, maintenanceSummary } = result;
  if (view === 'history' || view === 'history-preview') return result;
  if (view === 'summary') {
    const last = bike.history.find(entry => entry.type === 'service' && (entry.lifecycle===null || entry.lifecycle==='completed') && !/^Αρχικ[ήη]/iu.test(entry.notes || ''));
    return {
      bike: {
        ...fleetCard(bike),
        nextServiceNotes: bike.nextServiceNotes,
        maintenancePlans: bike.maintenancePlans,
        maintenanceOverride,
        maintenanceSummary
      },
      lastService: last ? { date: last.date, km: last.km, tasks: last.tasks || [] } : null,
      version,
      centralSettings,
      centralSettingsRevision,
      maintenanceItems
    };
  }
  if (view === 'files') return { version, files: bike.history.flatMap(service => service.attachments.map(file => ({
    key: file.key, name: file.name, serviceDate: service.date, invoiceDate: file.ocr?.invoiceDate || service.date
  }))) };
  throw fleetError(400, 'invalid_fleet_history');
}

export async function fleetClassicQueue(db) {
  await ensureSchema0024(db);
  const { results } = await db.prepare(`SELECT j.machine_id,j.service_id,j.status,j.reason,j.operation_id,j.input
    FROM fleet_invoice_jobs j WHERE j.status IN ('queued','running','review')
    AND ${visibleInvoiceJob}
    AND EXISTS(SELECT 1 FROM fleet_records s WHERE s.kind='service' AND s.machine_id=j.machine_id
      AND s.record_id=j.service_id AND s.deleted=0)
    LIMIT 501`).all();
  if (results.length > 500) throw fleetError(409, 'fleet_history_edit_limit');
  return results.map(job => ({ bikeId: job.machine_id, entryId: job.service_id,
    status: job.status, invoiceData: queueInvoiceData(job) }));
}

export async function fleetClassicInvoiceList(db, cursor) {
  if (cursor && !/^\d{1,16}:\d{1,5}$/.test(cursor)) throw fleetError(400, 'invalid_fleet_target');
  await ensureSchema0024(db);
  const [basis, offset = 0] = (cursor || '').split(':').map(Number);
  const [stamp, invoiceRows, jobs, files] = await db.batch([
    db.prepare(fleetVersionQuery),
    db.prepare(`SELECT i.record_id,i.machine_id,i.service_id,
      json_remove(i.data,'$.rawText','$.portalTables') AS data,
      json_extract(b.data,'$.name') AS bike_name,
      json_extract(s.data,'$.date') AS service_date,json_extract(s.data,'$.km') AS service_km
      FROM fleet_records i JOIN fleet_records b ON b.machine_id=i.machine_id AND b.kind='machine'
        AND b.record_id=b.machine_id AND b.deleted=0
      JOIN fleet_records s ON s.machine_id=i.machine_id AND s.kind='service' AND s.record_id=i.service_id AND s.deleted=0
      WHERE i.kind='invoice' AND i.deleted=0 AND ${classicVisibleInvoice}
      ORDER BY i.machine_id,i.record_id LIMIT 33 OFFSET ?`).bind(offset),
    db.prepare(`SELECT j.operation_id,j.machine_id,j.service_id,j.status,j.reason,j.input,raw.record_id AS original_pdf,
      json_extract(b.data,'$.name') AS bike_name,json_extract(s.data,'$.date') AS service_date,
      json_extract(s.data,'$.km') AS service_km FROM fleet_invoice_jobs j
      LEFT JOIN fleet_records b ON b.machine_id=j.machine_id AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
      LEFT JOIN fleet_records s ON s.machine_id=j.machine_id AND s.kind='service' AND s.record_id=j.service_id AND s.deleted=0
      LEFT JOIN fleet_records raw ON raw.kind='invoice' AND raw.machine_id=j.machine_id AND raw.service_id=j.service_id
        AND raw.record_id=j.invoice_id AND raw.deleted=0 AND json_extract(raw.data,'$.documentOnly')=1
      WHERE ?=0 AND j.status IN ('queued','running','review') AND ${visibleInvoiceJob}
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
    const key=job.original_pdf?documentKey(job.machine_id,job.service_id,'invoice',job.original_pdf):
      source.source==='stored-pdf'?documentKey(job.machine_id,job.service_id,source.sourceRevision?'invoice':'original',source.sourceId):'';
    if (key) retrySourceKeys.add(key);
    documents.push({ id:job.operation_id, jobId:job.operation_id, bikeId:job.machine_id, bikeName:job.bike_name,
      entryId:job.service_id, serviceDate:job.service_date, serviceKm:job.service_km,
      name:source.name||'Τιμολόγιο QR', key, queueStatus:job.status,
      qrUrl:documentQr(source.qrValue || source.qrUrl || ''),
      jobReason:job.reason,
      canResolve:job.status==='review',
      status:job.status==='review'?'error':'processing', invoiceData:queueInvoiceData(job),
      canRestart:job.status==='review'&&manuallyRetryableInvoiceReasons.includes(job.reason),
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

/**
 * Bounded read-only parts & service-items catalog (1 bike or full fleet)
 * reading only active indexed D1 records without downloading PDFs or running OCR.
 */
export async function fleetClassicPartsHistory(db, searchParams) {
  const params = partsHistoryQueryParams(searchParams);
  if (params.bikeId) {
    const res = await fleetClassicBike(db, params.bikeId, false);
    return {
      version: res.version,
      ...buildPartsCatalog([res.bike], params)
    };
  }
  const [stampRes, machinesRes, servicesRes, invoicesRes] = await db.batch([
    db.prepare(fleetVersionQuery),
    db.prepare(`SELECT machine_id, revision, data FROM fleet_records WHERE ${activeMachineWhere} ORDER BY machine_id LIMIT 200`),
    db.prepare(`SELECT machine_id, record_id, revision, data FROM fleet_records
      WHERE kind='service' AND deleted=0 ORDER BY machine_id, json_extract(data,'$.date') DESC, record_id DESC LIMIT 5000`),
    db.prepare(`SELECT i.machine_id, i.service_id, i.record_id, i.data FROM fleet_records i
      WHERE i.kind='invoice' AND i.deleted=0 AND ${classicVisibleInvoice}
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
        AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
      LIMIT 5000`)
  ]);
  const version = stampRes.results[0]?.version ?? 0;
  const invByService = new Map();
  for (const inv of invoicesRes.results) {
    const key = inv.machine_id + ':' + inv.service_id;
    const list = invByService.get(key) || [];
    list.push(inv);
    invByService.set(key, list);
  }
  const servicesByBike = new Map();
  for (const svc of servicesRes.results) {
    const data = JSON.parse(svc.data);
    const invRows = invByService.get(svc.machine_id + ':' + svc.record_id) || [];
    const distinctInvoices = distinctServiceInvoices(invRows);
    const manualWorkshop = Boolean(data.serviceLifecycle?.manualFields?.workshop && data.workshop);
    const firstInvData = distinctInvoices.find(d => !d.conflict)?.invoice || data.invoiceData || null;
    const resolvedSup = firstInvData ? resolveInvoiceSupplier({
      supplier: firstInvData.supplier || data.workshop || '',
      rawText: firstInvData.rawText || '',
      portalTables: firstInvData.portalTables,
      workshop: data.workshop || '',
      manualWorkshop
    }) : { supplier: resolveInvoiceSupplier({ supplier: data.workshop || '', workshop: data.workshop || '', manualWorkshop }).supplier };
    const enriched = {
      ...data,
      id: svc.record_id,
      type: 'service',
      workshop: resolvedSup.supplier || data.workshop || '',
      ...(firstInvData ? { invoiceData: { ...firstInvData, supplier: resolvedSup.supplier || firstInvData.supplier || '' } } : {}),
      confirmedItems: confirmedServiceItems(data, distinctInvoices)
    };
    const list = servicesByBike.get(svc.machine_id) || [];
    list.push(enriched);
    servicesByBike.set(svc.machine_id, list);
  }
  const bikes = machinesRes.results.map(m => ({
    ...JSON.parse(m.data),
    id: m.machine_id,
    cloudRevision: m.revision,
    history: servicesByBike.get(m.machine_id) || []
  }));
  return {
    version,
    ...buildPartsCatalog(bikes, params)
  };
}
