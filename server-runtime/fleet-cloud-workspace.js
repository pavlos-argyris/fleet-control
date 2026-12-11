import { fleetRecordId, readSnapshotBike, writeSnapshotBike } from '../cloudflare-worker/src/snapshot-store.js';
import { stableReviewJson } from '../cloudflare-worker/src/invoice-review-store.js';
import { publishChanges } from '../cloudflare-worker/src/change-events.js';

const actor='fleet-cloud-workspace';
const machineFields=new Set(['name','brand','model','notes','intervalKm','currentKm','lastServiceKm','nextServiceKm','lastCheckedAt','updatedAt',
  'hasMajorService','lastMajorServiceKm','lastMajorServiceMilestoneKm','pendingMajorServiceKm','nextMajorServiceKm','majorServiceTargetKm',
  'nextServiceNotes','serviceAppointments']);
const historyFields=new Set(['date','km','notes','tasks','workshop','cost','oilChanged','majorService','updatedAt',
  'majorServiceMilestoneKm','appointmentId','serviceLifecycle']);
const checkFields=new Set(['date','km','notes','updatedAt']);
const same=(first,second)=>stableReviewJson(first)===stableReviewJson(second);
const review=reason=>Response.json({status:'review',reason},{status:409});
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const workspaceOperation=/^workspace:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}:[01]$/;

function localPatch(local,before,next,fields,machine) {
  const values={...local};
  for (const field of new Set([...Object.keys(before),...Object.keys(next)])) {
    if (['id','type','plateKey'].includes(field)||same(before[field],next[field])) continue;
    if (!fields.has(field)) return null;
    if (same(local[field],before[field])||same(local[field],next[field])) {
      if (next[field]===undefined) delete values[field];
      else values[field]=next[field];
    } else if (machine&&field==='currentKm'&&Number.isSafeInteger(local[field])&&Number.isSafeInteger(next[field])) {
      values[field]=Math.max(local[field],next[field]);
    } else if ((field==='updatedAt'||machine&&field==='lastCheckedAt')&&typeof next[field]==='string') {
      values[field]=[local[field]||'',next[field]].sort().at(-1);
    } else return null;
  }
  return values;
}

function fresh(next,fields) {
  if (Object.keys(next).some(key=>!fields.has(key)&&!['id','type','plateKey','createdAt'].includes(key))) return null;
  const {plateKey,...local}=next;
  return local;
}

export async function restoreFleetWorkspaceChange(env,serialized) {
  let payload;
  try { payload=JSON.parse(serialized); } catch { return review('fleet_cloud_event_unverified'); }
  const {epoch,change}=payload??{};
  if (!/^[a-f0-9]{32}$/.test(epoch||'')||!record(change)||!workspaceOperation.test(change.operationId||'')||
      !Number.isSafeInteger(change.cursor)||change.cursor<=0||!Number.isSafeInteger(change.revision)||change.revision<=0||
      !['machine','mileage','service'].includes(change.kind)||change.serviceId!==''||change.deleted!==false||
      !fleetRecordId(change.machineId)||!fleetRecordId(change.recordId)||
      !record(change.data)||String(change.data.id)!==change.recordId||
      (change.revision===1?change.before!==null:!record(change.before)||String(change.before.id)!==change.recordId)) {
    return review('fleet_cloud_event_unverified');
  }
  const id=actor+':'+epoch+':'+change.operationId;
  const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(stableReviewJson(change)))),
    byte=>byte.toString(16).padStart(2,'0')).join('');
  const prior=await env.DB.prepare('SELECT response FROM idempotency_keys WHERE id=? AND user_id=? AND action=?').bind(id,actor,actor).first();
  if (prior) return prior.response===fingerprint?Response.json({status:'applied',operationId:change.operationId,reused:true})
    :review('fleet_cloud_receipt_conflict');

  const {machineId,recordId,kind,before,data}=change;
  const location=await readSnapshotBike(env,machineId,{activeOnly:true});
  if (!location&&kind!=='machine') return review('fleet_cloud_machine_missing');
  let bike;
  if (kind==='machine') {
    if (recordId!==machineId||Boolean(location)!==Boolean(before)||!Number.isSafeInteger(data.currentKm)||!data.name)
      return review('fleet_cloud_machine_conflict');
    bike=location?localPatch(location.bike,before,data,machineFields,true):fresh(data,machineFields);
    if (!bike) return review('fleet_cloud_machine_conflict');
    if (!location) bike.history=[];
  } else {
    const expected=kind==='mileage'?'check':'service',history=location.bike.history;
    if (!Array.isArray(history)||data.type!==expected||before&&before.type!==expected||!before&&history.length>=500)
      return review('fleet_cloud_history_conflict');
    const matches=history.filter(entry=>String(entry.id)===recordId);
    if (matches.length!==(before?1:0)||matches.length&&matches[0].type!==expected) return review('fleet_cloud_history_conflict');
    const fields=kind==='mileage'?checkFields:historyFields;
    const entry=before?localPatch(matches[0],before,data,fields,false):fresh(data,fields);
    if (!entry) return review('fleet_cloud_history_conflict');
    bike={...location.bike,history:before?history.map(value=>value===matches[0]?entry:value):[entry,...history]};
  }
  const now=new Date().toISOString();
  if (!await writeSnapshotBike(env,location,bike,actor,now)) return review('fleet_cloud_native_conflict');
  if (kind==='machine') {
    await env.DB.prepare("INSERT INTO vehicle_registry(bike_id,name,odometer,status,version,updated_at) "+
      "VALUES(?,?,?,'available',1,?) ON CONFLICT(bike_id) DO UPDATE SET name=excluded.name,"+
      "odometer=MAX(vehicle_registry.odometer,excluded.odometer),version=vehicle_registry.version+1,updated_at=excluded.updated_at")
      .bind(machineId,bike.name,bike.currentKm,now).run();
  }
  await env.DB.prepare('INSERT INTO idempotency_keys(id,user_id,action,response,created_at) VALUES(?,?,?,?,?)')
    .bind(id,actor,actor,fingerprint,now).run();
  await publishChanges(env,['fleet']);
  return Response.json({status:'applied',operationId:change.operationId});
}
