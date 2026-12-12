import { preserveServiceCorrections, serviceLifecycleMetrics } from '../maintenance/service-lifecycle.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { applyFleetWorkspacePlan, fleetWorkspaceEvent } from './workspace-write.js';
import { projectMachineData } from '../machines/projection.js';
import { fleetHistoryMetrics } from '../mileage/history-metrics.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';

export const workspaceEditId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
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
  if (!workspaceEditId.test(operationId||'')||!Object.hasOwn(fields,kind)||!validFleetRecordId(machineId)||!validFleetRecordId(recordId)||
      !integer(revision,0,Number.MAX_SAFE_INTEGER-1)||(kind==='machine'&&recordId!==machineId)||
      (revision===0&&!workspaceEditId.test(recordId))||!data||Array.isArray(data)||typeof data!=='object'||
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
  const proposed={...before,id:recordId,type:kind==='mileage'?'check':'service',...data};
  const changedFields=Object.keys(data).filter(field=>stableReviewJson(before?.[field])!==stableReviewJson(data[field]));
  const saved=kind==='service'?preserveServiceCorrections(before,proposed,changedFields):proposed;
  if (stableReviewJson(saved)===current?.data) return [];
  if (!before) saved.createdAt=now;
  saved.updatedAt=now;
  const metrics=saved.serviceLifecycle?serviceLifecycleMetrics:fleetHistoryMetrics;
  const updated={...metrics(rowData(machine),before,saved,other.results)};
  updated.updatedAt=now;
  return [fleetWorkspaceEvent(op,current,saved),fleetWorkspaceEvent({kind:'machine',machineId,recordId:machineId},machine,updated)];
}

export async function applyFleetEdit(db,auth,input,expectedMachineRevision) {
  const op=fleetEditCommand(input);
  const command=expectedMachineRevision===undefined?op:{...op,expectedMachineRevision};
  return applyFleetWorkspacePlan(db,auth,command,at=>prepare(db,op,at,expectedMachineRevision));
}
