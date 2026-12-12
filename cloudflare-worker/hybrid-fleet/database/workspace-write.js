import { stableReviewJson } from '../../src/invoice-review-store.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetError, sha256 } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';

const blocked=(code='fleet_record_changed')=>fleetError(409,code);

export function fleetWorkspaceEvent(op,row,data) {
  return {kind:op.kind,machineId:op.machineId,recordId:op.recordId,expected:row?.revision??0,
    previous:row?.data??null,payload:stableReviewJson(data)};
}

export const workspaceRecordsUnchanged="NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN fleet_records r "+
  "ON r.kind=json_extract(j.value,'$.kind') AND r.machine_id=json_extract(j.value,'$.machineId') "+
  "AND r.record_id=json_extract(j.value,'$.recordId') WHERE COALESCE(r.revision,0)<>json_extract(j.value,'$.expected') "+
  "OR r.data IS NOT json_extract(j.value,'$.previous') OR COALESCE(r.deleted,0)<>0)";
const priorReceipt=(db,id)=>db.prepare('SELECT fingerprint,proof FROM fleet_workspace_requests WHERE operation_id=?').bind(id).first();

function receipt(id,value,replayed) {
  return {operationId:id,saved:true,replayed,records:JSON.parse(value.proof).map(row=>({
    kind:row.kind,machineId:row.machineId,recordId:row.recordId,revision:row.expected+1
  }))};
}

export function workspacePlanMutations(db,id,signature) {
  return [
    db.prepare("INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at) "+
      "SELECT w.operation_id||':'||j.key,w.fingerprint,json_extract(j.value,'$.kind'),json_extract(j.value,'$.machineId'),"+
      "json_extract(j.value,'$.recordId'),'',json_extract(j.value,'$.expected')+1,0,json_extract(j.value,'$.payload'),w.committed_at "+
      "FROM fleet_workspace_requests w,json_each(w.proof) j WHERE w.operation_id=? AND w.fingerprint=? "+
      "ORDER BY j.key ON CONFLICT(operation_id) DO NOTHING").bind(id,signature),
    db.prepare("INSERT INTO fleet_workspace_journal(operation_id,before_data) SELECT w.operation_id||':'||j.key,json_extract(j.value,'$.previous') "+
      "FROM fleet_workspace_requests w,json_each(w.proof) j WHERE w.operation_id=? AND w.fingerprint=? "+
      "ON CONFLICT(operation_id) DO NOTHING").bind(id,signature)
  ];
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
      workspaceAuthoritySql+" AND "+fleetWebWriteGrant+" AND "+workspaceRecordsUnchanged+
      " AND (?=0 OR (SELECT count(*) FROM fleet_records WHERE kind='machine' AND deleted=0)<40) "+
      "ON CONFLICT(operation_id) DO NOTHING").bind(id,signature,proof,at,auth.sessionHash,now,proof,Number(createsMachine)),
    ...workspacePlanMutations(db,id,signature)
  ]);
  const committed=await priorReceipt(db,id);
  if (!committed) throw blocked();
  if (committed.fingerprint!==signature) throw blocked('fleet_operation_conflict');
  return receipt(op.operationId,committed,!saved.meta.changes);
}
