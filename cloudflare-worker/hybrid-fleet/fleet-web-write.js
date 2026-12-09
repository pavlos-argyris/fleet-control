import { majorTracking } from '../src/fleet-major-tracking.js';
import { stableReviewJson } from '../src/invoice-review-store.js';
import { projectMachineData } from './baseline-ledger.js';
import { currentEpoch, fleetError, readBody, sha256, validFleetRecordId } from './ledger.js';
import { fleetWebWriteGrant, fleetWebWriteSession } from './pin.js';
import { workspaceAuthoritySql, workspaceEnabled } from './workspace-authority.js';
import { stageInvoiceJobs } from './invoice-jobs.js';

const route='/api/fleet-web/v1/changes';
const scanRoute='/api/fleet-web/v1/scan';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fields={
  machine:['name','brand','model','notes','intervalKm'],
  service:['date','km','notes','tasks','workshop','cost','oilChanged','majorService'],
  mileage:['date','km','notes']
};
const blocked=(code='fleet_record_changed')=>fleetError(409,code);
const invalid=()=>fleetError(400,'invalid_fleet_edit');
const integer=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const rowData=row=>row?JSON.parse(row.data):null;
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;

export function fleetEditCommand(input) {
  const {operationId,kind,machineId,recordId,revision,data}=input??{};
  if (!uuid.test(operationId||'')||!Object.hasOwn(fields,kind)||!validFleetRecordId(machineId)||!validFleetRecordId(recordId)||
      !integer(revision,0,Number.MAX_SAFE_INTEGER-1)||(kind==='machine'&&recordId!==machineId)||
      (revision===0&&!uuid.test(recordId))||!data||Array.isArray(data)||typeof data!=='object'||
      Object.keys(input).some(k=>!['operationId','kind','machineId','recordId','revision','data'].includes(k))||
      !Object.keys(data).length||Object.keys(data).some(k=>!fields[kind].includes(k))) throw invalid();
  for (const [field,value] of Object.entries(data)) {
    let valid;
    if (field==='km'||field==='intervalKm') valid=integer(value,field==='km'?0:1,field==='km'?2_000_000_000:1_000_000);
    else if (field==='date') valid=validDate(value);
    else if (field==='cost') valid=typeof value==='string'&&/^(?:\d{1,7}(?:[.,]\d{1,2})?)?$/.test(value);
    else if (field==='tasks') valid=Array.isArray(value)&&value.length<=80&&value.every(x=>typeof x==='string'&&x.length<=200);
    else if (field==='oilChanged'||field==='majorService') valid=typeof value==='boolean';
    else valid=typeof value==='string'&&value.length<=(field==='notes'?6000:128)&&(field!=='name'||Boolean(value.trim()));
    if (!valid) throw invalid();
  }
  if (revision===0&&(kind==='machine'?!data.name:!validDate(data.date)||!integer(data.km,0,2_000_000_000))) throw invalid();
  return input;
}

export function fleetWorkspaceEvent(op,row,data) {
  return {kind:op.kind,machineId:op.machineId,recordId:op.recordId,expected:row?.revision??0,
    previous:row?.data??null,payload:stableReviewJson(data)};
}

export function fleetHistoryMetrics(machine,old,entry,history) {
  const remaining=history.map(rowData);
  const max=values=>values.reduce((greatest,value)=>Number.isSafeInteger(value)&&value>greatest?value:greatest,0);
  const checks=remaining.filter(row=>row.type==='check'),service=remaining.filter(row=>row.type==='service');
  if (entry.type==='check') checks.push(entry);
  else service.push(entry);
  const baseCurrent=old?.km===machine.currentKm?0:machine.currentKm;
  const baseService=old?.oilChanged&&old.km===machine.lastServiceKm?0:machine.lastServiceKm;
  const lastServiceKm=max([baseService,...service.filter(row=>row.oilChanged).map(row=>row.km)]);
  const currentKm=max([baseCurrent,machine.odometerFloorKm,lastServiceKm,...checks.map(row=>row.km),...service.map(row=>row.km)]);
  const lastCheckedAt=[old?.type==='check'&&old.date===machine.lastCheckedAt?'':(machine.lastCheckedAt||''),
    ...checks.map(row=>row.date||'')].sort().at(-1);
  return {...machine,...majorTracking(service),currentKm,lastServiceKm,
    nextServiceKm:lastServiceKm+(machine.intervalKm||1000),lastCheckedAt};
}

async function prepare(db,op,now,expectedMachineRevision) {
  const {kind,machineId,recordId,revision,data}=op;
  const find=db.prepare('SELECT revision,data,deleted FROM fleet_records WHERE kind=? AND machine_id=? AND record_id=?').bind(kind,machineId,recordId);
  const current=await find.first();
  if (current?.deleted||(current?.revision??0)!==revision) throw blocked();
  const before=rowData(current);
  if (kind==='machine') {
    const saved=projectMachineData({...before,id:machineId,...data});
    if (!before) Object.assign(saved,{currentKm:0,lastServiceKm:0,intervalKm:data.intervalKm||1000,
      nextServiceKm:data.intervalKm||1000,createdAt:now,lastCheckedAt:''});
    else if (data.intervalKm!==undefined) saved.nextServiceKm=(before.lastServiceKm||0)+data.intervalKm;
    if (stableReviewJson(saved)===current?.data) return [];
    saved.updatedAt=now;
    return [fleetWorkspaceEvent(op,current,saved)];
  }
  const [owner,other]=await db.batch([
    db.prepare("SELECT revision,data,deleted FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=?").bind(machineId,machineId),
    db.prepare("SELECT data FROM fleet_records WHERE machine_id=? AND kind IN ('mileage','service') AND deleted=0 AND (kind<>? OR record_id<>?) LIMIT 1001").bind(machineId,kind,recordId)
  ]);
  const machine=owner.results[0];
  if (!machine||machine.deleted) throw fleetError(404,'fleet_machine_missing');
  if (expectedMachineRevision!==undefined&&machine.revision!==expectedMachineRevision) throw blocked();
  if (other.results.length>1000||!before&&other.results.length>=500) throw blocked('fleet_history_edit_limit');
  const saved={...before,id:recordId,type:kind==='mileage'?'check':'service',...data};
  if (stableReviewJson(saved)===current?.data) return [];
  if (!before) saved.createdAt=now;
  saved.updatedAt=now;
  const updated=fleetHistoryMetrics(rowData(machine),before,saved,other.results);
  updated.updatedAt=now;
  return [fleetWorkspaceEvent(op,current,saved),fleetWorkspaceEvent({kind:'machine',machineId,recordId:machineId},machine,updated)];
}

const readyRecord="NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN fleet_records r "+
  "ON r.kind=json_extract(j.value,'$.kind') AND r.machine_id=json_extract(j.value,'$.machineId') "+
  "AND r.record_id=json_extract(j.value,'$.recordId') WHERE COALESCE(r.revision,0)<>json_extract(j.value,'$.expected') "+
  "OR r.data IS NOT json_extract(j.value,'$.previous') OR COALESCE(r.deleted,0)<>0)";
const priorReceipt=(db,id)=>db.prepare('SELECT fingerprint,proof FROM fleet_workspace_requests WHERE operation_id=?').bind(id).first();

function receipt(id,value,replayed) {
  return {operationId:id,saved:true,replayed,records:JSON.parse(value.proof).map(row=>({
    kind:row.kind,machineId:row.machineId,recordId:row.recordId,revision:row.expected+1
  }))};
}

export async function applyFleetWorkspacePlan(db,auth,op,plan) {
  const signature=await sha256(stableReviewJson(op)),id='workspace:'+op.operationId;
  const prior=await priorReceipt(db,id);
  if (prior) {
    if (prior.fingerprint!==signature) throw blocked('fleet_operation_conflict');
    return receipt(op.operationId,prior,true);
  }
  const at=new Date().toISOString();
  let changes;
  try {changes=await plan(at);}
  catch (error) {
    if (error.status!==409) throw error;
    const retried=await priorReceipt(db,id);
    if (!retried) throw error;
    if (retried.fingerprint!==signature) throw blocked('fleet_operation_conflict');
    return receipt(op.operationId,retried,true);
  }
  if (!changes.length) return {operationId:op.operationId,saved:true,unchanged:true,records:[]};
  if (changes.length>2) throw blocked('fleet_workspace_plan_too_large');
  const proof=JSON.stringify(changes),now=Date.now();
  const createsMachine=changes.some(change=>change.kind==='machine'&&change.expected===0);
  const [saved]=await db.batch([
    db.prepare("INSERT INTO fleet_workspace_requests(operation_id,fingerprint,proof,committed_at) SELECT ?,?,?,? WHERE "+
      workspaceAuthoritySql+" AND "+fleetWebWriteGrant+" AND "+readyRecord+
      " AND (?=0 OR (SELECT count(*) FROM fleet_records WHERE kind='machine' AND deleted=0)<40) "+
      "ON CONFLICT(operation_id) DO NOTHING").bind(id,signature,proof,at,auth.sessionHash,now,proof,Number(createsMachine)),
    db.prepare("INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at) "+
      "SELECT w.operation_id||':'||j.key,w.fingerprint,json_extract(j.value,'$.kind'),json_extract(j.value,'$.machineId'),"+
      "json_extract(j.value,'$.recordId'),'',json_extract(j.value,'$.expected')+1,0,json_extract(j.value,'$.payload'),w.committed_at "+
      "FROM fleet_workspace_requests w,json_each(w.proof) j WHERE w.operation_id=? AND w.fingerprint=? "+
      "ORDER BY j.key ON CONFLICT(operation_id) DO NOTHING").bind(id,signature),
    db.prepare("INSERT INTO fleet_workspace_journal(operation_id,before_data) SELECT w.operation_id||':'||j.key,json_extract(j.value,'$.previous') "+
      "FROM fleet_workspace_requests w,json_each(w.proof) j WHERE w.operation_id=? AND w.fingerprint=? "+
      "ON CONFLICT(operation_id) DO NOTHING").bind(id,signature)
  ]);
  const committed=await priorReceipt(db,id);
  if (!committed) throw blocked();
  if (committed.fingerprint!==signature) throw blocked('fleet_operation_conflict');
  return receipt(op.operationId,committed,!saved.meta.changes);
}

export async function applyFleetEdit(db,auth,input,expectedMachineRevision) {
  const op=fleetEditCommand(input);
  const command=expectedMachineRevision===undefined?op:{...op,expectedMachineRevision};
  return applyFleetWorkspacePlan(db,auth,command,at=>prepare(db,op,at,expectedMachineRevision));
}

export async function requireFleetWorkspaceWrite(request,env) {
  const auth=await fleetWebWriteSession(request,env);
  if (!await env.FLEET_DB.prepare('SELECT '+workspaceAuthoritySql+' AS owned').first('owned'))
    throw blocked('fleet_ownership_not_verified');
  return auth;
}

export async function routeFleetWebWrite(request,env,respond,source) {
  const path=new URL(request.url).pathname;
  if (path!==route&&path!==scanRoute) return null;
  if (env.FLEET_WEB_READ_ENABLED!=='1'||!workspaceEnabled(env)) return respond({error:'unavailable'},404);
  if (request.method!=='POST') throw fleetError(405,'method_not_allowed');
  const auth=await requireFleetWorkspaceWrite(request,env);
  const input=await readBody(request);
  if (path===route) return respond(await applyFleetEdit(env.FLEET_DB,auth,input));
  if (env.FLEET_INVOICE_PROCESSING!=='1'||!env.FLEET_INVOICE_READER||!env.FLEET_DOCUMENTS)
    throw fleetError(503,'invoice_reader_unavailable');
  const {operationId,machineId,serviceId,qrValue}=input??{};
  const automatic=machineId===''&&serviceId===''&&!source;
  if (!uuid.test(operationId||'')||(!automatic&&(!validFleetRecordId(machineId)||!validFleetRecordId(serviceId)))||
      typeof qrValue!=='string'||qrValue.length>4096||Object.keys(input).some(k=>!['operationId','machineId','serviceId','qrValue'].includes(k)))
    throw invalid();
  const epoch=await currentEpoch(env.FLEET_DB);
  return respond(await stageInvoiceJobs(env,{...auth,scope:'fleet-web'},epoch,{jobs:[{
    operationId,machineId,serviceId,qrValue:qrValue.trim(),sourceKey:source?.key || '',sourceSha256:source?.sha256 || '',
    explicitId:automatic?'':operationId,source:automatic?'automatic-scan':'targeted-scan',sourceId:operationId
  }]}));
}
