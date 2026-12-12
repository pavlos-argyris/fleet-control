import '../../public/service-model.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { applyFleetWorkspacePlan, fleetWorkspaceEvent } from '../database/workspace-write.js';
import { visibleReconciledInvoice } from '../invoices/invoice-identity.js';
import { fleetHistoryMetrics } from '../mileage/history-metrics.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';
import { confirmedServiceWork, distinctServiceInvoices, serviceInvoiceFacts, withConfirmedMaintenance } from './service-work.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const same = (a,b) => stableReviewJson(a) === stableReviewJson(b);
const invalid = () => fleetError(400,'invalid_service_lifecycle');
const changed = () => fleetError(409,'service_lifecycle_changed');
const text = (value, limit) => typeof value === 'string' && value.length <= limit;
const date = value => typeof value === 'string' && globalThis.FleetServiceModel.date(value) === value && Boolean(value);
const km = value => Number.isSafeInteger(value) && value >= 0 && value <= 2_000_000_000;
const oneLine = line => text(line,200) && !/[\r\n]/.test(line) && Boolean(line.trim());
const lines = value => Array.isArray(value) && value.length <= 80 && value.every(oneLine);
const fieldChecks = {date, km, requestedWork:lines, tasks:lines, notes:value=>text(value,6000),
  workshop:value=>text(value,128), oilChanged:value=>typeof value==='boolean', majorService:value=>typeof value==='boolean',
  cost:value=>typeof value==='string' && /^(?:\d{1,7}(?:[.,]\d{1,2})?)?$/.test(value)};
const actions = {
  plan:['date','requestedWork','notes','workshop'],
  send:['date','km','requestedWork','notes','workshop'],
  receive:['date','km','notes'],
  complete:['tasks','notes','cost','oilChanged','majorService'],
  edit:['date','km','requestedWork','tasks','notes','workshop','cost','oilChanged','majorService','workCorrections']
};
const correctionId = /^.{1,160}:line:[0-9]{1,3}$/u;
function validCorrections(value) {
  return value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length<=80 &&
    Object.entries(value).every(([id, correction])=>correctionId.test(id) && (correction===null ||
      correction && Object.keys(correction).length===1 && (correction.exclude===true ||
        oneLine(correction.label))));
}

function validate(command) {
  const {operationId,bikeId,entryId,revision,action,data} = command || {};
  if (!uuid.test(operationId||'') || !validFleetRecordId(bikeId) || !validFleetRecordId(entryId) ||
      !Number.isSafeInteger(revision) || revision<0 || (!revision&&!uuid.test(entryId)) ||
      !Object.hasOwn(actions,action) || Object.keys(command).some(key=>!['operationId','bikeId','entryId','revision','action','data'].includes(key)) ||
      !data || typeof data!=='object' || Array.isArray(data) ||
      Object.keys(data).some(key=>!actions[action].includes(key) || !(key==='workCorrections'?validCorrections:fieldChecks[key])(data[key]))) throw invalid();
  if (['plan','send','receive'].includes(action) && !date(data.date) || action==='send' && !km(data.km) ||
      action==='edit' && !Object.keys(data).length) throw invalid();
  return command;
}

export function newServiceLifecycleEntry(entryId, {date, km, requestedWork=[], notes='', workshop=''}, at) {
  return {id:entryId,type:'service',date,km:km??null,notes,workshop,cost:'',tasks:[],
    oilChanged:false,majorService:false,createdAt:at,updatedAt:at,
    serviceLifecycle:{phase:km===undefined?'planned':'in_workshop',sentOn:km===undefined?'':date,
      receivedOn:'',requestedWork:requestedWork.map(line=>line.trim()),manualFields:km===undefined?{}:{km:true}}};
}

export function preserveServiceCorrections(before, after, fields) {
  if (!before?.serviceLifecycle) return after;
  if (before.serviceLifecycle.phase==='planned' && fields.some(field=>['km','tasks','oilChanged','majorService'].includes(field))) throw changed();
  const manualFields = {...before.serviceLifecycle.manualFields};
  for (const field of fields) manualFields[field]=true;
  const meta={...before.serviceLifecycle,manualFields};
  if (fields.includes('date') && meta.sentOn) {
    if (meta.receivedOn && after.date>meta.receivedOn) throw invalid();
    meta.sentOn=after.date;
  }
  return {...after, serviceLifecycle:meta};
}

export async function linkedServiceInvoices(db,bikeId,entryId) {
  const {results} = await db.prepare(`SELECT i.record_id,i.data FROM fleet_records i
    WHERE i.kind='invoice' AND i.machine_id=? AND i.service_id=? AND i.deleted=0
    AND ${visibleReconciledInvoice} AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
    ORDER BY i.record_id`).bind(bikeId,entryId).all();
  return distinctServiceInvoices(results);
}

export function serviceLifecycleView(entry, invoices) {
  const meta=entry.serviceLifecycle;
  const {documents,invoiceTotalCents,invoiceTotalsComplete}=serviceInvoiceFacts(invoices);
  const verifiedDocuments=documents.filter(invoice=>!invoice.reviewRequired);
  const invoiceRecordedAt=verifiedDocuments.map(invoice=>invoice.recordedAt).sort()[0] || '';
  const saved=meta?.completion;
  const verifiedCompletion=saved?.source==='manual' || saved?.source==='invoice' && verifiedDocuments.some(invoice=>
    invoice.invoiceId===saved.invoiceId || invoice.relatedInvoiceIds?.includes(saved.invoiceId));
  const completion=verifiedCompletion ? saved : (invoiceRecordedAt?{source:'invoice',at:invoiceRecordedAt}:null);
  return {lifecycle:completion ? 'completed' : meta?.phase || null,
    workshopPhase:meta?.phase || '', sentOn:meta?.sentOn || '', receivedOn:meta?.receivedOn || '', invoiceRecordedAt,
    ...(completion?{completion}:{}), requestedWork:meta?.requestedWork || [],
    confirmedWork:confirmedServiceWork(entry,invoices), manualFields:meta?.manualFields || {},
    invoices:documents, invoiceTotalCents, invoiceTotalsComplete};
}

function validTransition(entry, action) {
  if (!entry) return action==='plan' || action==='send';
  if (action==='edit') return true;
  const meta=entry.serviceLifecycle;
  if (!meta) return false;
  if (action==='send') return meta.phase==='planned';
  if (action==='receive') return meta.phase==='in_workshop';
  return action==='complete' && meta.phase==='received' && !meta.completion;
}

function updateServiceLifecycle(entry, command, invoices, at) {
  const {action,data} = command;
  if (!validTransition(entry,action)) throw changed();
  if (!entry) return newServiceLifecycleEntry(command.entryId,data,at);
  const meta = {...(entry.serviceLifecycle || {phase:'',requestedWork:[],manualFields:{}})};
  if (meta.phase==='planned' && action==='edit' &&
      ['km','tasks','oilChanged','majorService','workCorrections'].some(field=>Object.hasOwn(data,field))) throw changed();
  const saved = {...entry, serviceLifecycle:meta};
  if (action==='send') {
    Object.assign(meta,{phase:'in_workshop',sentOn:data.date});
    Object.assign(saved,{date:data.date,km:data.km});
  } else if (action==='receive') {
    if (data.date<meta.sentOn) throw invalid();
    Object.assign(meta,{phase:'received',receivedOn:data.date});
  } else if (action==='complete') {
    meta.completion={source:'manual',at};
  }
  if (data.requestedWork) meta.requestedWork=data.requestedWork.map(line=>line.trim());
  for (const field of ['date','km','tasks','notes','workshop','cost','oilChanged','majorService']) {
    if (!Object.hasOwn(data,field) || (field==='date' && action!=='edit')) continue;
    if (field==='date' && meta.receivedOn && data.date>meta.receivedOn) throw invalid();
    saved[field]=data[field];
    if (field==='date' && meta.sentOn) meta.sentOn=data.date;
    if (action==='edit' || action==='complete' || field==='km') meta.manualFields={...meta.manualFields,[field]:true};
  }
  if (data.workCorrections) {
    const allowed=new Set(invoices.flatMap(({id,invoice})=>invoice.lineItems.map((_,index)=>id+':line:'+index)));
    const corrections={...meta.workCorrections};
    for (const [id, correction] of Object.entries(data.workCorrections)) {
      if (!allowed.has(id) && !Object.hasOwn(corrections,id)) throw invalid();
      if (correction) corrections[id]=correction;
      else delete corrections[id];
    }
    if (Object.keys(corrections).length>80) throw invalid();
    meta.workCorrections=corrections;
  }
  return withConfirmedMaintenance(saved,invoices);
}

export async function recordServiceLifecycle(db, auth, input) {
  const command = validate(input);
  const {bikeId,entryId,revision,action}=command;
  return applyFleetWorkspacePlan(db, auth, command, async at => {
    const [machineRows, serviceRows, others] = await db.batch([
      db.prepare("SELECT data,revision FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0").bind(bikeId,bikeId),
      db.prepare("SELECT data,revision,deleted FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=?").bind(bikeId,entryId),
      db.prepare("SELECT data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id<>? LIMIT 501").bind(bikeId,entryId)
    ]);
    const machine=machineRows.results[0], row=serviceRows.results[0];
    if (!machine) throw fleetError(404,'fleet_machine_missing');
    if (row?.deleted || (row?.revision || 0)!==revision) throw changed();
    if (others.results.length>500 || !row && others.results.length>=500) throw fleetError(409,'fleet_history_edit_limit');
    const previous=row && JSON.parse(row.data), bike=JSON.parse(machine.data);
    const invoices=previous ? await linkedServiceInvoices(db,bikeId,entryId) : [];
    // A successful invoice already completed this record. Its source remains visible.
    if (action==='complete' && invoices.length) throw changed();
    const saved=updateServiceLifecycle(previous,command,invoices,at);
    if (same(saved,previous)) return [];
    saved.updatedAt=at;
    const nextBike=serviceLifecycleMetrics(bike,previous,saved,others.results);
    const events=[fleetWorkspaceEvent({kind:'service',machineId:bikeId,recordId:entryId},row,saved)];
    if (!same(bike,nextBike)) events.push(fleetWorkspaceEvent({kind:'machine',machineId:bikeId,recordId:bikeId},machine,
      {...nextBike,updatedAt:at}));
    return events;
  });
}

export async function invoiceLifecycleChanges(db, target, invoiceId, invoice, at) {
  const {machine_id:bikeId,service_id:entryId,service:data,revision,machine:machineData,machine_revision:machineRevision}=target;
  const previous=JSON.parse(data), meta=previous.serviceLifecycle;
  if (!meta) return [];
  const invoices=await linkedServiceInvoices(db,bikeId,entryId);
  const entry=withConfirmedMaintenance({...previous,serviceLifecycle:{...meta,
    completion:meta.completion || {source:'invoice',at,invoiceId}}},[...invoices,{id:invoiceId,invoice}]);
  entry.updatedAt=at;
  const changes=[fleetWorkspaceEvent({kind:'service',machineId:bikeId,recordId:entryId},{data,revision},entry)];
  if (entry.oilChanged===previous.oilChanged && entry.majorService===previous.majorService) return changes;
  const {results}=await db.prepare("SELECT data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id<>? LIMIT 501")
    .bind(bikeId,entryId).all();
  if (results.length>500) throw fleetError(409,'fleet_history_edit_limit');
  const bike=JSON.parse(machineData), nextBike=serviceLifecycleMetrics(bike,previous,entry,results);
  if (!same(bike,nextBike)) changes.push(fleetWorkspaceEvent({kind:'machine',machineId:bikeId,recordId:bikeId},
    {data:machineData,revision:machineRevision},{...nextBike,updatedAt:at}));
  return changes;
}

export function serviceLifecycleMetrics(bike, previous, entry, history) {
  if (entry.km===(previous?.km ?? null) && entry.oilChanged===(previous?.oilChanged ?? false) &&
      entry.majorService===(previous?.majorService ?? false)) return bike;
  const result=fleetHistoryMetrics(bike,previous,entry,history);
  // Legacy imports may include an established milestone without its original entry.
  // Preserve it unless the owner corrected the entry that established it.
  if (bike.hasMajorService && result.lastMajorServiceKm < bike.lastMajorServiceKm &&
      !(previous?.majorService && previous.km===bike.lastMajorServiceKm)) {
    for (const field of ['hasMajorService','lastMajorServiceKm','lastMajorServiceMilestoneKm',
      'pendingMajorServiceKm','nextMajorServiceKm','majorServiceTargetKm']) result[field]=bike[field];
  }
  return result;
}
