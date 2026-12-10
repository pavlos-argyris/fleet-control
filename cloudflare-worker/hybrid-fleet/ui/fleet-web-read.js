import { fleetWebReadEnabled } from '../shared/features.js';
import { baselineReadyForQueue } from '../sync/baseline.js';
import { visibleReconciledInvoice } from '../invoices/invoice-identity.js';
import { readVerifiedFleetFile } from '../documents/invoice-files.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';
import { fleetWebSession } from '../auth/pin.js';
import { sourceLedgerCaughtUp } from '../sync/source-ledger.js';
import { cloudOwnsWorkspace } from '../sync/workspace-authority.js';

const api='/api/fleet-web/v1';
const PAGE=32;
const routes=new Set(['status','machines','machine','history','invoices','invoice-queue','documents','document']);

function requiredId(value) {
  if (!validFleetRecordId(value)) throw fleetError(400,'invalid_fleet_target');
  return value;
}

const page=(rows,serialize,cursor=row=>row.record_id)=>({
  rows:rows.slice(0,PAGE).map(serialize),
  after:rows.length>PAGE?cursor(rows[PAGE-1]):null
});
const record=row=>({id:row.record_id,revision:row.revision,data:JSON.parse(row.data)});
const card=row=>{
  const {id,revision,data:{name,brand,model,currentKm,intervalKm,nextServiceKm,lastServiceKm,availability,lastCheckedAt}}=record(row);
  return {id,revision,data:{name,brand,model,currentKm,intervalKm,nextServiceKm,lastServiceKm,availability,lastCheckedAt}};
};
const serviceFiles=`FROM fleet_baseline_document_links l
  JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
  WHERE l.machine_id=? AND l.service_id=?`;
const currentService=`SELECT 1 FROM fleet_records s JOIN fleet_records b ON b.kind='machine'
  AND b.machine_id=s.machine_id AND b.record_id=s.machine_id AND b.deleted=0
  WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0`;

export async function verifiedFleetWebRead(request,env) {
  await fleetWebSession(request,env);
  const db=env.FLEET_DB;
  const active=await cloudOwnsWorkspace(env);
  if (!await baselineReadyForQueue(env)||!active&&!await sourceLedgerCaughtUp(db)) {
    throw fleetError(409,'fleet_data_unverified');
  }
  return active;
}

export async function routeFleetWebRead(request,env,respond) {
  const {pathname,searchParams:p}=new URL(request.url);
  if (!pathname.startsWith(api+'/')||!routes.has(pathname.slice(api.length+1))) return null;
  if (!fleetWebReadEnabled(env)) return respond({error:'unavailable'},404);
  if (request.method!=='GET') throw fleetError(405,'method_not_allowed');
  const db=env.FLEET_DB,resource=pathname.slice(api.length+1),after=p.get('after')??'';
  const active=await verifiedFleetWebRead(request,env);
  if (resource==='status') return respond({canEdit:active});
  if (resource==='machines') {
    if (after) requiredId(after);
    const {results}=await db.prepare(`SELECT record_id,revision,data FROM fleet_records
      WHERE kind='machine' AND machine_id>? AND machine_id=record_id AND deleted=0
      ORDER BY machine_id LIMIT ?`).bind(after,PAGE+1).all();
    return respond(page(results,card));
  }
  const machine=requiredId(p.get('machineId'));
  if (resource==='machine') {
    const row=await db.prepare(`SELECT record_id,revision,data FROM fleet_records WHERE kind='machine'
      AND machine_id=? AND record_id=? AND deleted=0`).bind(machine,machine).first();
    if (!row) throw fleetError(404,'fleet_machine_missing');
    return respond(record(row));
  }
  if (resource==='history') {
    const kind=p.get('kind');
    if (kind!=='service'&&kind!=='mileage') throw fleetError(400,'invalid_fleet_history');
    let start=['',''];
    if (after) {
      try {start=JSON.parse(after);} catch {throw fleetError(400,'invalid_fleet_target');}
      if (!Array.isArray(start)||start.length!==2||typeof start[0]!=='string'||start[0].length>40)
        throw fleetError(400,'invalid_fleet_target');
      requiredId(start[1]);
    }
    const {results}=await db.prepare(`SELECT record_id,revision,data,COALESCE(json_extract(data,'$.date'),'') AS day FROM fleet_records
      WHERE kind=? AND machine_id=? AND (?='' OR (COALESCE(json_extract(data,'$.date'),''),record_id)<(?,?)) AND deleted=0 AND EXISTS(
        SELECT 1 FROM fleet_records b WHERE b.kind='machine' AND b.machine_id=? AND b.record_id=? AND b.deleted=0)
      ORDER BY day DESC,record_id DESC LIMIT ?`).bind(kind,machine,after,...start,machine,machine,PAGE+1).all();
    return respond(page(results,record,row=>JSON.stringify([row.day,row.record_id])));
  }
  const service=requiredId(p.get('serviceId'));
  if (!await db.prepare(currentService).bind(machine,service).first()) throw fleetError(404,'fleet_service_missing');
  if (resource==='invoice-queue') {
    const {results}=await db.prepare("SELECT status,reason,count(*) AS count FROM fleet_invoice_jobs "+
      "WHERE machine_id=? AND service_id=? AND status IN ('queued','running','review') GROUP BY status,reason")
      .bind(machine,service).all();
    return respond({counts:results});
  }
  if (resource==='invoices') {
    if (after) requiredId(after);
    const {results}=await db.prepare(`SELECT record_id,revision,data FROM fleet_records i
      WHERE kind='invoice' AND machine_id=? AND service_id=? AND record_id>? AND deleted=0 AND ${visibleReconciledInvoice}
      ORDER BY record_id LIMIT ?`).bind(machine,service,after,PAGE+1).all();
    return respond(page(results,row=>{
      const {id,revision,data}=record(row);
      const {portalTables,rawText,qrUrl,qrValue,sourcePhotoKey,attachmentKey,...invoice}=data;
      return {id,revision,data:invoice};
    }));
  }
  if (resource==='documents') {
    if (after.length>500) throw fleetError(400,'invalid_fleet_target');
    const {results}=await db.prepare(`SELECT d.record_id,d.details ${serviceFiles} AND l.file_key>?
      AND NOT EXISTS(SELECT 1 FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
        AND i.machine_id=l.machine_id AND i.service_id=l.service_id
        AND (json_extract(i.data,'$.attachmentKey')=l.file_key OR json_extract(i.data,'$.sourcePhotoKey')=l.file_key))
      ORDER BY l.file_key LIMIT ?`).bind(machine,service,after,PAGE+1).all();
    return respond(page(results,row=>({id:row.record_id,...JSON.parse(row.details)})));
  }
  const ref=p.get('id')??'',origin=p.get('source');
  let document;
  if (origin==='original'&&ref.length<=500) {
    document=(await db.prepare(`SELECT d.details AS data ${serviceFiles} AND l.file_key=?`)
      .bind(machine,service,ref).first())?.data;
  } else if (origin==='invoice'||origin==='photo') {
    document=(await db.prepare(`SELECT data FROM fleet_records WHERE kind='invoice'
      AND machine_id=? AND service_id=? AND record_id=? AND deleted=0`).bind(machine,service,requiredId(ref)).first())?.data;
  }
  const data=document?JSON.parse(document):null;
  const hash=origin==='photo'?data?.sourceSha256:data?.sha256;
  if (!hash) throw fleetError(404,'fleet_document_missing');
  return readVerifiedFleetFile(env.FLEET_DOCUMENTS,hash,origin==='photo'?null:data.size);
}
