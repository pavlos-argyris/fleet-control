import { preserveServiceCorrections, recordServiceLifecycle, serviceLifecycleMetrics } from '../maintenance/service-lifecycle.js';
import { classicUiEnabled, fleetWebReadEnabled, maintenanceWritesEnabled, serviceLifecycleEnabled, invoiceProcessingEnabled, workspaceEnabled } from '../shared/features.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { fleetCard } from '../../src/snapshot-store.js';
import { projectMachineData } from '../machines/projection.js';
import { fleetClassicBike } from './classic-data.js';
import { nextServiceNoteChange, recordServiceAppointment,
  serviceAppointmentCommand } from '../maintenance/classic-maintenance.js';
import { applyFleetEdit, fleetEditCommand } from '../database/workspace-edit.js';
import { applyFleetWorkspacePlan, fleetWorkspaceEvent } from '../database/workspace-write.js';
import { fleetHistoryMetrics } from '../mileage/history-metrics.js';
import { requireFleetWorkspaceWrite, routeFleetWebWrite } from './fleet-web-write.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetError, readBody, requireClassicId, sha256 } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { classicInvoiceJobState } from './classic-invoice-status.js';
import { saveBikeMaintenanceOverride, saveCentralSettings } from '../maintenance/maintenance-settings.js';
import { backfillInvoiceSuppliers, checkExistingInvoiceForJob, dismissInvoiceJob, manualLinkInvoiceJob, reopenInvoiceJob, undoManualLinkInvoiceJob } from '../invoices/invoice-resolution.js';
import { invoiceReason, queueUploadedInvoicePdf, submitFleetInvoiceRetry } from '../invoices/invoice-retry.js';
import { restartFleetInvoiceJob } from '../invoices/invoice-jobs.js';
import { classicSourcePhoto, reprocessClassicPhotoQr, uploadClassicDocument } from '../documents/classic-upload.js';
import { deleteClassicHistoryEntry, previewClassicServiceImpact, restoreClassicTrashEntry } from './classic-recycle.js';
import { executeServiceMerge, previewServiceMerge, unmergeServiceMerge } from '../maintenance/service-merge.js';

const prefix = '/fleet-ui/api/';
const invoicePaths = new Set(['service-documents/import-targeted-qr', 'service-documents/import-qr']);
const appointmentPath = 'admin/service-appointments';
const lifecyclePath = 'admin/service-lifecycle';
const centralMaintenancePath = 'admin/maintenance-settings';
const bikeMaintenancePath = 'admin/maintenance-settings/bike';
const checkExistingInvoicePath = 'admin/service-documents/check-existing';
const manualLinkInvoicePath = 'admin/service-documents/manual-link';
const undoManualLinkInvoicePath = 'admin/service-documents/undo-manual-link';
const reprocessPhotoPath = 'admin/service-documents/reprocess-photo';
const dismissInvoicePath = 'admin/service-documents/dismiss';
const reopenInvoicePath = 'admin/service-documents/reopen';
const backfillSupplierPath = 'admin/suppliers/backfill';
const serviceImpactPath = 'admin/service-impact';
const serviceTrashPath = 'admin/service-trash';
const serviceMergePreviewPath = 'admin/service-merge/preview';
const serviceMergePath = 'admin/service-merge';
const serviceUnmergePath = 'admin/service-merge/unmerge';
const restartInvoicePath = 'admin/service-documents/restart';
const batchInvoicePath = 'admin/service-documents/retry-batch';
const same = (value, other) => stableReviewJson(value) === stableReviewJson(other);
const conflict = () => fleetError(409, 'fleet_record_changed');
const invalid = () => fleetError(400, 'invalid_fleet_edit');

async function operationId(value) {
  const hash = await sha256(stableReviewJson(value));
  // A retry of the same sanitized command has exactly the same identity.
  return hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-4' + hash.slice(13, 16) +
    '-a' + hash.slice(17, 20) + '-' + hash.slice(20, 32);
}

function historyFields(entry, kind) {
  const common = { date: entry.date, km: entry.km, notes: entry.notes || '' };
  if (kind === 'mileage') return common;
  return { ...common, tasks: entry.tasks || [], workshop: entry.workshop || '', cost: entry.cost || '',
    oilChanged: entry.oilChanged === true, majorService: entry.majorService === true };
}

function historyKind(entry) {
  if (entry?.type === 'service') return 'service';
  if (entry?.type === 'check') return 'mileage';
  throw invalid();
}

async function bikePlan(db, op, candidate, at) {
  const id = op.machineId;
  const [bikeRows, historyRows] = await db.batch([
    db.prepare("SELECT revision,data,deleted FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=?").bind(id,id),
    db.prepare("SELECT record_id,revision,kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 LIMIT 501").bind(id)
  ]);
  const machine = bikeRows.results[0] || null;
  if (machine?.deleted || (machine?.revision ?? 0) !== op.revision) throw conflict();
  if (historyRows.results.length > 500) throw fleetError(409, 'fleet_history_edit_limit');
  const before = machine ? JSON.parse(machine.data) : {};
  const supplied = new Map(candidate.history.map(entry => [requireClassicId(entry.id), entry]));
  if (supplied.size !== candidate.history.length) throw conflict();
  const previous = new Map(historyRows.results.map(row => [row.record_id, row]));
  const historyChanges = [];
  for (const [recordId, entry] of supplied) {
    const row = previous.get(recordId) || null, kind = historyKind(entry);
    if ((row?.revision || 0) !== entry.cloudRevision || row && row.kind !== kind) throw conflict();
    const data = historyFields(entry, kind);
    if (row && same(data, historyFields(JSON.parse(row.data), kind))) continue;
    const change = fleetEditCommand({
      operationId: op.operationId, kind, machineId: id, recordId, revision: row?.revision || 0, data
    });
    const old = row && JSON.parse(row.data);
    const proposed = { ...old, ...change.data, id: recordId, type: entry.type, updatedAt: at };
    const changedFields=Object.keys(change.data).filter(field=>!same(historyFields(old||{},kind)[field],change.data[field]));
    const after=kind==='service'?preserveServiceCorrections(old,proposed,changedFields):proposed;
    if (!old) after.createdAt = at;
    historyChanges.push({ event: fleetWorkspaceEvent(change, row, after), old, after });
  }
  if (historyChanges.length > 1 || !machine && historyChanges.length !== 1) {
    throw fleetError(409, 'fleet_classic_compound_edit');
  }
  const change = historyChanges[0];
  const metricsBase = projectMachineData({ ...before, ...op.data, id, lastServiceKm: candidate.lastServiceKm,
    currentKm: Math.max(before.currentKm || 0, candidate.lastServiceKm) });
  const metrics=change?.after.serviceLifecycle?serviceLifecycleMetrics:fleetHistoryMetrics;
  const after = change
    ? metrics(metricsBase, change.old, change.after,
      historyRows.results.filter(row => row.record_id !== change.after.id))
    : { ...metricsBase, nextServiceKm: candidate.lastServiceKm + op.data.intervalKm };
  if (candidate.nextServiceNotes !== undefined) {
    const service = !change?.old && change?.after.type === 'service' ? change.after : null;
    after.nextServiceNotes = nextServiceNoteChange(before.nextServiceNotes, candidate.nextServiceNotes, service);
  }
  if (!machine) Object.assign(after, { createdAt: at, lastCheckedAt: '' });
  if (!change && same(after, before)) return [];
  after.updatedAt = at;
  const parent = fleetWorkspaceEvent(op,machine,after);
  if (!change) return [parent];
  // The Android replayer must see a new machine before its first service.
  return machine ? [change.event,parent] : [parent,change.event];
}

async function saveBike(db,auth,bike,maintenance) {
  if (!bike || !Array.isArray(bike.history) || bike.history.length>500 || !Number.isSafeInteger(bike.lastServiceKm) ||
      bike.lastServiceKm<0 || bike.lastServiceKm>2_000_000_000) throw invalid();
  if (bike.nextServiceNotes !== undefined && !maintenance) throw fleetError(409,'fleet_maintenance_sync_unavailable');
  const id = requireClassicId(bike.id);
  const candidate = {
    lastServiceKm: bike.lastServiceKm,
    history: bike.history.map(entry => ({ id: requireClassicId(entry.id), type: entry.type, cloudRevision: entry.cloudRevision ?? 0,
      ...historyFields(entry, historyKind(entry)) })),
    ...(bike.nextServiceNotes !== undefined ? { nextServiceNotes: bike.nextServiceNotes } : {})
  };
  const intent = { kind: 'machine', machineId: id, recordId: id, revision: bike.cloudRevision ?? 0,
    data: { name: bike.name, intervalKm: bike.intervalKm } };
  const key = await operationId({ intent, candidate });
  const op = fleetEditCommand({ ...intent, operationId: key });
  await applyFleetWorkspacePlan(db,auth,{ ...op, candidate },at=>bikePlan(db,op,candidate,at));
  const result = await fleetClassicBike(db,id);
  return { saved: true, bike: result.bike, version: result.version };
}

async function saveMileage(db,auth,mileage) {
  const id = requireClassicId(mileage.bikeId);
  await applyFleetEdit(db,auth,{
    operationId: mileage.id, kind: 'mileage', machineId: id, recordId: mileage.id, revision: 0,
    data: { km: mileage.km, date: mileage.date }
  });
  const result = await fleetClassicBike(db,id,true);
  return { saved: true, card: { ...fleetCard(result.bike), cloudRevision: result.revision,
    maintenanceOverride: result.maintenanceOverride, maintenanceSummary: result.maintenanceSummary,
    workshopPhase: result.maintenanceSummary?.workshopPhase || '' },
    entry: result.bike.history.find(entry=>entry.id===mileage.id), version: result.version };
}

async function editHistory(db, auth, match, input, lifecycleActive = false) {
  const id = requireClassicId(decodeURIComponent(match[1])), recordId = requireClassicId(decodeURIComponent(match[2]));
  if (!Number.isSafeInteger(input?.cloudMachineRevision)||input.cloudMachineRevision<1) throw invalid();
  const row = await db.prepare("SELECT kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND record_id=? AND deleted=0")
    .bind(id,recordId).first();
  if (!row) throw fleetError(404,'fleet_service_missing');
  const {kind} = row;
  if (kind==='service'&&(!Array.isArray(input.tasks)||!input.tasks.length||input.tasks.length>80)) throw invalid();
  const previous = JSON.parse(row.data);
  const notes=kind==='service'&&!previous.serviceLifecycle?input.tasks.join('\n'):previous.notes;
  const data = historyFields({ ...input, notes },kind);
  const intent = { kind, machineId: id, recordId, revision: input.cloudRevision, data };
  const key = await operationId({...intent,machineRevision:input.cloudMachineRevision});
  const workshopChanged = kind === 'service' && lifecycleActive && !previous.serviceLifecycle &&
    String(previous.workshop || '').trim() !== String(data.workshop || '').trim() && Boolean(String(data.workshop || '').trim());
  if (workshopChanged) {
    const command = { ...intent, operationId: key, expectedMachineRevision: input.cloudMachineRevision, manualWorkshop: true };
    await applyFleetWorkspacePlan(db, auth, command, async at => {
      const [svcRow, bikeRows, otherRows] = await db.batch([
        db.prepare("SELECT revision,data,deleted FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=?").bind(id, recordId),
        db.prepare("SELECT revision,data,deleted FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=?").bind(id, id),
        db.prepare("SELECT data FROM fleet_records WHERE machine_id=? AND kind IN ('mileage','service') AND deleted=0 AND (kind<>'service' OR record_id<>?) LIMIT 1001").bind(id, recordId)
      ]);
      const cur = svcRow.results[0], mac = bikeRows.results[0];
      if (!cur || cur.deleted || cur.revision !== input.cloudRevision) throw conflict();
      if (!mac || mac.deleted || mac.revision !== input.cloudMachineRevision) throw conflict();
      const beforeSvc = JSON.parse(cur.data);
      const saved = {
        ...beforeSvc, ...data, id: recordId, type: 'service', updatedAt: at,
        serviceLifecycle: { phase: 'completed', sentOn: data.date, completion: { source: 'manual', at }, manualFields: { workshop: true } }
      };
      const metrics = serviceLifecycleMetrics(JSON.parse(mac.data), beforeSvc, saved, otherRows.results);
      metrics.updatedAt = at;
      return [
        fleetWorkspaceEvent({ kind: 'service', machineId: id, recordId }, cur, saved),
        fleetWorkspaceEvent({ kind: 'machine', machineId: id, recordId: id }, mac, metrics)
      ];
    });
  } else {
    await applyFleetEdit(db, auth, { ...intent, operationId: key }, input.cloudMachineRevision);
  }
  const result = await fleetClassicBike(db,id);
  return { ok: true, bike: result.bike, version: result.version };
}

async function saveAppointment(db,auth,input) {
  const command = serviceAppointmentCommand(input);
  const { bikeId, id } = command;
  const key = await operationId(command);
  await recordServiceAppointment(db,auth,command,key);
  const { bike, version } = await fleetClassicBike(db,bikeId);
  const appointment = bike.serviceAppointments.find(row => row.id === id);
  return { bike, version, appointment, entryId:appointment?.completedEntryId || '' };
}

async function scanInvoice(request,env,respond,input) {
  const automatic = !input.bikeId && !input.entryId && !input.sourcePhotoKey &&
    new URL(request.url).pathname.endsWith('/import-qr');
  const scan = { machineId: automatic?'':requireClassicId(input.bikeId),
    serviceId: automatic?'':requireClassicId(input.entryId), qrValue: input.value };
  const source = input.sourcePhotoKey ? await classicSourcePhoto(env.FLEET_DB,scan.machineId,scan.serviceId,input.sourcePhotoKey) : null;
  const op = { ...scan, operationId: input.targetedOperationId || await operationId(scan) };
  const url = new URL('/api/fleet-web/v1/scan', request.url);
  const result = await routeFleetWebWrite(new Request(url, { method: 'POST', headers: request.headers, body: JSON.stringify(op) }),env,respond,source);
  if (!result.ok) return result;
  const { jobs } = await result.json();
  if (!jobs?.[0]?.operationId) throw fleetError(503, 'invoice_queue_receipt_missing');
  if (['already_confirmed','completed'].includes(jobs[0].status)) {
    const status = await classicInvoiceJobState(env.FLEET_DB,jobs[0].operationId,false,env.FLEET_DOCUMENTS);
    if (status.attachment) return respond({ ok:true,...status });
    return respond({...status,code:status.reason},409);
  }
  if (jobs[0].status==='review') return respond({error:invoiceReason(jobs[0].reason),code:jobs[0].reason},409);
  return respond({ ok: true, queued: true, jobId: jobs[0].operationId });
}

async function deleteClassicInvoiceDocument(db, auth, input) {
  const bikeId = requireClassicId(input?.bikeId);
  const entryId = requireClassicId(input?.entryId);
  const key = typeof input?.key === 'string' ? input.key : '';
  const keyPrefix = 'service-documents/fleet-ui/';
  if (!key.startsWith(keyPrefix)) throw invalid();
  const parts = key.slice(keyPrefix.length).split('/').map(decodeURIComponent);
  if (parts.length !== 4 || parts[0] !== bikeId || parts[1] !== entryId || parts[2] !== 'invoice') {
    throw invalid();
  }
  const recordId = requireClassicId(parts[3]);
  const existing = await db.prepare(
    "SELECT revision, data FROM fleet_records WHERE kind='invoice' AND machine_id=? AND service_id=? AND record_id=? AND deleted=0"
  ).bind(bikeId, entryId, recordId).first();
  if (!existing) throw fleetError(404, 'fleet_document_missing');
  const opId = 'invoice-delete:' + await operationId({ bikeId, entryId, recordId, revision: existing.revision });
  const fp = await sha256(stableReviewJson({ kind: 'invoice', bikeId, entryId, recordId, revision: existing.revision }));
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const deleted = await db.prepare(
    `INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
     SELECT ?,?,'invoice',?,?,?,?,1,NULL,?
     WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
       AND COALESCE((SELECT revision FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=? AND deleted=0),0)=?
     ON CONFLICT(operation_id) DO NOTHING`
  ).bind(opId, fp, bikeId, recordId, entryId, existing.revision + 1, now, auth.sessionHash, nowMs, bikeId, recordId, existing.revision).run();
  if (!deleted.meta.changes) throw conflict();
  const { bike, version } = await fleetClassicBike(db, bikeId);
  return { ok: true, bike, version };
}

export async function routeFleetClassicWrite(request,env,respond) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(prefix) || !classicUiEnabled(env) || !fleetWebReadEnabled(env)) return null;
  if (!workspaceEnabled(env)) return null;
  const path = url.pathname.slice(prefix.length);
  if (request.method === 'DELETE' && path === 'service-documents') {
    const auth = await requireFleetWorkspaceWrite(request, env);
    const input = await readBody(request);
    return respond(await deleteClassicInvoiceDocument(env.FLEET_DB, auth, input));
  }
  if (request.method !== 'POST') return null;
  const edit = /^admin\/fleet\/([^/]+)\/history\/([^/]+)\/edit$/.exec(path);
  const del = /^admin\/fleet\/([^/]+)\/history\/([^/]+)\/delete$/.exec(path);
  if (path === 'service-documents') {
    const auth = await requireFleetWorkspaceWrite(request,env);
    const saved=await uploadClassicDocument(request,env,auth);
    if (saved.attachment.contentType==='application/pdf' && invoiceProcessingEnabled(env) && env.FLEET_INVOICE_READER) {
      await queueUploadedInvoicePdf(env.FLEET_DB,auth,saved.attachment.key);
    }
    return respond(saved);
  }
  if (invoicePaths.has(path)) {
    await requireFleetWorkspaceWrite(request,env);
    return scanInvoice(request,env,respond,await readBody(request));
  }
  const maintenanceWritePaths = new Set([
    centralMaintenancePath, bikeMaintenancePath, checkExistingInvoicePath,
    manualLinkInvoicePath, undoManualLinkInvoicePath, reprocessPhotoPath,
    dismissInvoicePath, reopenInvoicePath, backfillSupplierPath,
    serviceImpactPath, serviceTrashPath, serviceMergePreviewPath, serviceMergePath, serviceUnmergePath
  ]);
  if (path !== 'sync/bike' && path !== appointmentPath && path !== lifecyclePath &&
      path !== restartInvoicePath && path !== batchInvoicePath &&
      !maintenanceWritePaths.has(path) && !edit && !del) return null;
  const auth = await requireFleetWorkspaceWrite(request,env), input = await readBody(request), db = env.FLEET_DB;
  if (path === centralMaintenancePath) return respond(await saveCentralSettings(db, auth, input));
  if (path === bikeMaintenancePath) return respond(await saveBikeMaintenanceOverride(db, auth, input));
  if (path === checkExistingInvoicePath) return respond(await checkExistingInvoiceForJob(env, auth, input));
  if (path === manualLinkInvoicePath) return respond(await manualLinkInvoiceJob(env, auth, input));
  if (path === undoManualLinkInvoicePath) return respond(await undoManualLinkInvoiceJob(env, auth, input));
  if (path === reprocessPhotoPath) return respond(await reprocessClassicPhotoQr(env, auth, input));
  if (path === dismissInvoicePath) return respond(await dismissInvoiceJob(env, auth, input));
  if (path === reopenInvoicePath) return respond(await reopenInvoiceJob(env, auth, input));
  if (path === backfillSupplierPath) return respond(await backfillInvoiceSuppliers(env, auth, input));
  if (path === serviceImpactPath) return respond(await previewClassicServiceImpact(db, input));
  if (path === serviceTrashPath) return respond(await restoreClassicTrashEntry(db, auth, input));
  if (path === serviceMergePreviewPath) return respond(await previewServiceMerge(db, input));
  if (path === serviceMergePath) return respond(await executeServiceMerge(db, auth, input));
  if (path === serviceUnmergePath) return respond(await unmergeServiceMerge(db, auth, input));
  if (del) return respond(await deleteClassicHistoryEntry(db, auth, decodeURIComponent(del[1]), decodeURIComponent(del[2]), input));
  if (path === restartInvoicePath || path === batchInvoicePath) {
    if (!invoiceProcessingEnabled(env) || !env.FLEET_INVOICE_READER || !env.FLEET_DOCUMENTS) {
      throw fleetError(503,'invoice_reader_unavailable');
    }
    if (path === batchInvoicePath) return respond({batch:await submitFleetInvoiceRetry(env,auth,input)});
    if (!input || Object.keys(input).some(field=>!['jobId','bikeId','entryId','qrUrl'].includes(field))) throw invalid();
    const jobId = await restartFleetInvoiceJob(env,auth,{ operationId:input.jobId || '', machineId:input.bikeId,
      serviceId:input.entryId,qrValue:input.qrUrl });
    const status = await classicInvoiceJobState(db,jobId,false,env.FLEET_DOCUMENTS);
    return respond({ ok:true,...status,queued:status.status==='processing' });
  }
  if (path === lifecyclePath) {
    if (!serviceLifecycleEnabled(env)) throw fleetError(409,'service_lifecycle_unavailable');
    const result=await recordServiceLifecycle(db,auth,input);
    const {bike,version}=await fleetClassicBike(db,input.bikeId);
    return respond({...result,entry:bike.history.find(entry=>entry.id===input.entryId),version});
  }
  const maintenance = maintenanceWritesEnabled(env);
  if (path === appointmentPath) {
    if (!maintenance) throw fleetError(409,'fleet_maintenance_sync_unavailable');
    if (input?.action==='send' && !serviceLifecycleEnabled(env)) throw fleetError(409,'service_lifecycle_unavailable');
    return respond(await saveAppointment(db,auth,input));
  }
  if (edit) return respond(await editHistory(db,auth,edit,input,serviceLifecycleEnabled(env)));
  if (input.mileage) return respond(await saveMileage(db,auth,input.mileage));
  return respond(await saveBike(db,auth,input.bike,maintenance));
}
