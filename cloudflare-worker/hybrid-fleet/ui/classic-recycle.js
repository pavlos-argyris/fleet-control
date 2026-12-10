import '../../public/service-model.js';
import '../../public/fleet-operations-model.js';
import { readIndexedBaselineRow, verifiedFleetArchiveReader } from '../sync/baseline-projection.js';
import { fleetClassicBike } from './classic-data.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';

export async function fleetArchivedMachines(db) {
  const read = await verifiedFleetArchiveReader(db);
  const { results } = await db.prepare(`SELECT machine_id,start_byte,end_byte,digest FROM fleet_baseline_rows
    WHERE kind='machine-archive' AND record_id='' AND json_extract(details,'$.archived')=1
    ORDER BY ordinal LIMIT 101`).all();
  if (results.length>100) throw fleetError(409,'fleet_archive_limit');
  const vehicles = [];
  for (const row of results) {
    const saved = await readIndexedBaselineRow(read,row);
    if (saved.active !== true || String(saved.machine?.id) !== row.machine_id) throw fleetError(409,'baseline_record_proof_mismatch');
    vehicles.push({ id:row.machine_id,name:saved.name || saved.machine.name,odometer:saved.odometer,
      originalStatus:saved.status,archivedAt:saved.archivedAt,reason:saved.reason });
  }
  return { vehicles:vehicles.sort((left,right) => String(right.archivedAt).localeCompare(String(left.archivedAt))) };
}

export async function fleetHistoryTrash(db, params) {
  const after = Number(params.get('offset') || 0), machineId = params.get('bikeId') || '';
  if (!Number.isSafeInteger(after) || after<0 || (machineId && !validFleetRecordId(machineId))) throw fleetError(400,'invalid_fleet_target');
  const read = await verifiedFleetArchiveReader(db);
  const limit = 32;
  const {results} = await db.prepare(`SELECT t.ordinal,t.machine_id,t.record_id,t.start_byte,t.end_byte,t.digest,
    json_extract(b.data,'$.name') AS bike_name
    FROM fleet_baseline_rows t LEFT JOIN fleet_records b ON b.machine_id=t.machine_id AND b.kind='machine'
      AND b.record_id=b.machine_id AND b.deleted=0
    WHERE t.kind='history-trash' AND t.ordinal>? AND (?='' OR t.machine_id=?) ORDER BY t.ordinal LIMIT ?`)
    .bind(after,machineId,machineId,limit+1).all();
  const records = [];
  for (const row of results.slice(0,limit)) {
    const saved = await readIndexedBaselineRow(read,row);
    if (!saved.restoredAt || params.get('restored')==='1') records.push({
      id:row.record_id,bike_id:row.machine_id,bike_name:row.bike_name || '',label:saved.label,
      deleted_at:saved.deletedAt,restored_at:saved.restoredAt || '',reason:saved.reason,
      type:saved.entry.type,date:saved.entry.date,km:saved.entry.km,files:saved.entry.attachments?.length || 0
    });
  }
  return { records:records.sort((left,right) => String(right.deleted_at).localeCompare(String(left.deleted_at))),
    hasMore:results.length>limit,nextOffset:results.slice(0,limit).at(-1)?.ordinal ?? after,retention:'manual' };
}

export async function fleetTrashPreview(db,bucket,id) {
  if (!validFleetRecordId(id)) throw fleetError(400,'invalid_fleet_target');
  const {results}=await db.prepare(`SELECT t.machine_id,t.start_byte,t.end_byte,t.digest,m.record_id AS active_id
    FROM fleet_baseline_rows t LEFT JOIN fleet_records m ON m.kind='machine'
    AND m.record_id=t.machine_id AND m.machine_id=t.machine_id AND m.deleted=0
    WHERE t.kind='history-trash' AND t.record_id=? LIMIT 2`).bind(id).all();
  if (results.length !== 1) throw fleetError(404,'fleet_trash_record_missing');
  const [row]=results;
  if (!row.active_id) throw fleetError(409,'fleet_trash_machine_archived');
  const saved=await readIndexedBaselineRow(await verifiedFleetArchiveReader(db),row);
  const {bike}=await fleetClassicBike(db,row.machine_id,true);
  const attachments=saved.entry.attachments || [];
  const keys=attachments.map(file=>file.key);
  if (keys.length>10) throw fleetError(409,'fleet_trash_file_limit');
  const documentProofs=keys.length ? (await db.prepare(`SELECT d.record_id,d.details FROM fleet_baseline_document_links l
    JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
    WHERE l.machine_id=? AND l.service_id=? AND l.file_key IN (SELECT value FROM json_each(?))`)
    .bind(row.machine_id,String(saved.entry.id),JSON.stringify(keys)).all()).results : [];
  const byKey=new Map(documentProofs.map(doc=>[doc.record_id,JSON.parse(doc.details)]));
  const files=await Promise.all(attachments.map(async file=>{
    const doc=byKey.get(file.key);
    const object=doc && await bucket?.head('sha256/'+doc.sha256);
    return {name:file.name,available:!!(object && object.size===doc.size && object.checksums?.toJSON()?.sha256===doc.sha256)};
  }));
  const impact=globalThis.FleetOperationsModel.impact(bike,'restore',saved.entry);
  return {id,bikeId:row.machine_id,bikeName:bike.name,deletedAt:saved.deletedAt,restoredAt:saved.restoredAt||'',
    expectedBikeUpdatedAt:bike.updatedAt,impact,files};
}
