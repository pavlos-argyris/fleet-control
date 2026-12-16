import '../../public/service-model.js';
import '../../public/fleet-operations-model.js';
import { ensureSchema0024 } from '../database/schema-0024.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetHistoryMetrics } from '../mileage/history-metrics.js';
import { serviceLifecycleMetrics } from '../maintenance/service-lifecycle.js';
import { readIndexedBaselineRow, verifiedFleetArchiveReader } from '../sync/baseline-projection.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { fleetClassicBike } from './classic-data.js';
import { fleetError, requireClassicId, sha256, validFleetRecordId } from '../shared/protocol.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';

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
  await ensureSchema0024(db);
  const after = Number(params.get('offset') || 0), machineId = params.get('bikeId') || '';
  if (!Number.isSafeInteger(after) || after<0 || (machineId && !validFleetRecordId(machineId))) throw fleetError(400,'invalid_fleet_target');
  const showRestored = params.get('restored') === '1';
  const limit = 32;
  const records = [];

  const cloudRes = await db.prepare(`SELECT t.id,t.machine_id,t.record_id,t.kind,t.label,t.entry_json,t.invoices_json,
    t.reason,t.deleted_at,t.restored_at,json_extract(b.data,'$.name') AS bike_name
    FROM fleet_service_trash t
    LEFT JOIN fleet_records b ON b.machine_id=t.machine_id AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
    WHERE (?='' OR t.machine_id=?) AND (?=1 OR t.restored_at IS NULL)
    ORDER BY t.deleted_at DESC, t.id DESC LIMIT 200`).bind(machineId, machineId, showRestored ? 1 : 0).all();

  for (const row of cloudRes.results) {
    const entry = JSON.parse(row.entry_json || '{}');
    const invoices = JSON.parse(row.invoices_json || '[]');
    records.push({
      id: row.id,
      bike_id: row.machine_id,
      bike_name: row.bike_name || '',
      label: row.label,
      deleted_at: row.deleted_at,
      restored_at: row.restored_at || '',
      reason: row.reason,
      type: row.kind === 'mileage' ? 'check' : 'service',
      date: entry.date || '',
      km: entry.km ?? null,
      files: invoices.length || entry.attachments?.length || 0
    });
  }

  let baselineHasMore = false;
  let nextOffset = after;
  const hasBaselineArchive = await db.prepare(`SELECT 1 AS ok FROM fleet_baseline_rows WHERE kind='history-trash' LIMIT 1`).first().catch(() => null);
  if (hasBaselineArchive) {
    const read = await verifiedFleetArchiveReader(db);
    const { results } = await db.prepare(`SELECT t.ordinal,t.machine_id,t.record_id,t.start_byte,t.end_byte,t.digest,
      json_extract(b.data,'$.name') AS bike_name
      FROM fleet_baseline_rows t LEFT JOIN fleet_records b ON b.machine_id=t.machine_id AND b.kind='machine'
        AND b.record_id=b.machine_id AND b.deleted=0
      WHERE t.kind='history-trash' AND t.ordinal>? AND (?='' OR t.machine_id=?) ORDER BY t.ordinal LIMIT ?`)
      .bind(after, machineId, machineId, limit + 1).all();
    baselineHasMore = results.length > limit;
    nextOffset = results.slice(0, limit).at(-1)?.ordinal ?? after;
    const seenIds = new Set(records.map(r => r.id));
    for (const row of results.slice(0, limit)) {
      if (seenIds.has(row.record_id)) continue;
      const saved = await readIndexedBaselineRow(read, row);
      if (!saved.restoredAt || showRestored) records.push({
        id: row.record_id, bike_id: row.machine_id, bike_name: row.bike_name || '', label: saved.label,
        deleted_at: saved.deletedAt, restored_at: saved.restoredAt || '', reason: saved.reason,
        type: saved.entry.type, date: saved.entry.date, km: saved.entry.km, files: saved.entry.attachments?.length || 0
      });
    }
  }

  return {
    records: records.sort((left, right) => String(right.deleted_at).localeCompare(String(left.deleted_at))),
    hasMore: baselineHasMore,
    nextOffset,
    retention: 'manual'
  };
}

export async function fleetTrashPreview(db,bucket,id) {
  await ensureSchema0024(db);
  if (!validFleetRecordId(id)) throw fleetError(400,'invalid_fleet_target');
  const cloudRow = await db.prepare(`SELECT t.*, m.record_id AS active_id
    FROM fleet_service_trash t
    LEFT JOIN fleet_records m ON m.kind='machine' AND m.record_id=t.machine_id AND m.machine_id=t.machine_id AND m.deleted=0
    WHERE t.id=?`).bind(id).first();
  if (cloudRow) {
    if (!cloudRow.active_id) throw fleetError(409, 'fleet_trash_machine_archived');
    const entry = JSON.parse(cloudRow.entry_json || '{}');
    const invoices = JSON.parse(cloudRow.invoices_json || '[]');
    const { bike } = await fleetClassicBike(db, cloudRow.machine_id, true);
    const files = await Promise.all(invoices.map(async inv => {
      const data = JSON.parse(inv.data || '{}');
      const obj = data.sha256 && bucket ? await bucket.head('sha256/' + data.sha256) : null;
      const available = Boolean(obj && obj.size === data.size && obj.checksums?.toJSON()?.sha256 === data.sha256);
      return { name: data.name || 'Παραστατικό', available };
    }));
    const previewEntry = { ...entry, attachments: files.map((f, idx) => ({ key: 'trash:' + idx, name: f.name })) };
    const impact = globalThis.FleetOperationsModel.impact(bike, 'restore', previewEntry);
    return {
      id,
      bikeId: cloudRow.machine_id,
      bikeName: bike.name,
      deletedAt: cloudRow.deleted_at,
      restoredAt: cloudRow.restored_at || '',
      expectedBikeUpdatedAt: bike.updatedAt,
      impact,
      files
    };
  }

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

export async function previewClassicServiceImpact(db, input) {
  await ensureSchema0024(db);
  const bikeId = requireClassicId(input?.bikeId);
  const entryId = requireClassicId(input?.entryId);
  const action = input?.action === 'delete' ? 'delete' : 'edit';
  const { bike } = await fleetClassicBike(db, bikeId, true);
  const entry = (bike.history || []).find(item => String(item.id) === String(entryId));
  if (!entry) throw fleetError(404, 'fleet_service_missing');
  const candidate = action === 'delete' ? entry : { ...entry, ...(input?.changes && typeof input.changes === 'object' ? input.changes : {}) };
  const impact = globalThis.FleetOperationsModel.impact(bike, action, candidate);
  const expectedEntryUpdatedAt = String(entry.updatedAt || '');
  const impactToken = await sha256(stableReviewJson({ bikeId, entryId, action, expectedEntryUpdatedAt, km: candidate.km, date: candidate.date }));
  return { impact, expectedEntryUpdatedAt, impactToken };
}

export async function deleteClassicHistoryEntry(db, auth, bikeIdInput, entryIdInput, input) {
  await ensureSchema0024(db);
  const bikeId = requireClassicId(bikeIdInput);
  const entryId = requireClassicId(entryIdInput);
  if (input?.confirmDelete !== true) throw fleetError(400, 'invalid_fleet_delete');
  const reason = typeof input?.reason === 'string' ? input.reason.trim().slice(0, 500) : '';

  const [machineRow, entryRow, otherHistoryRes, linkedInvoicesRes, linkedJobsRes] = await Promise.all([
    db.prepare(`SELECT revision,data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, bikeId).first(),
    db.prepare(`SELECT kind,revision,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, entryId).first(),
    db.prepare(`SELECT record_id,kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id<>? LIMIT 501`).bind(bikeId, entryId).all(),
    db.prepare(`SELECT record_id,revision,data FROM fleet_records WHERE kind='invoice' AND machine_id=? AND service_id=? AND deleted=0`).bind(bikeId, entryId).all(),
    db.prepare(`SELECT operation_id,status,reason,input FROM fleet_invoice_jobs WHERE machine_id=? AND service_id=?`).bind(bikeId, entryId).all()
  ]);

  if (!machineRow) throw fleetError(404, 'fleet_machine_missing');
  if (!entryRow) throw fleetError(404, 'fleet_service_missing');

  const beforeMachine = JSON.parse(machineRow.data);
  const beforeEntry = JSON.parse(entryRow.data);
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const trashId = 'trash-' + crypto.randomUUID();
  const opBase = 'history-delete:' + entryId + ':' + entryRow.revision;

  const nextMachine = beforeEntry.serviceLifecycle
    ? serviceLifecycleMetrics(beforeMachine, beforeEntry, { ...beforeEntry, serviceLifecycle: { ...beforeEntry.serviceLifecycle, phase: 'cancelled' } }, otherHistoryRes.results)
    : fleetHistoryMetrics(beforeMachine, beforeEntry, null, otherHistoryRes.results);
  nextMachine.updatedAt = now;
  const machineSerialized = stableReviewJson(nextMachine);
  const [fpDel, fpMac] = await Promise.all([
    sha256(stableReviewJson({ kind: entryRow.kind, bikeId, entryId, revision: entryRow.revision })),
    sha256(machineSerialized)
  ]);

  const invStmts = [];
  for (let i = 0; i < linkedInvoicesRes.results.length; i++) {
    const inv = linkedInvoicesRes.results[i];
    const invOp = `${opBase}:inv:${inv.record_id}:${inv.revision}`;
    const invFp = await sha256(stableReviewJson({ kind: 'invoice', bikeId, entryId, recordId: inv.record_id, revision: inv.revision }));
    invStmts.push(
      db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
        SELECT ?,?,'invoice',?,?,?,?,1,NULL,?
        WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
          AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(invOp, invFp, bikeId, inv.record_id, entryId, inv.revision + 1, now, opBase, bikeId, inv.record_id, inv.revision)
    );
  }

  const label = `${beforeMachine.name || bikeId} · ${beforeEntry.date || ''} · ${beforeEntry.km ?? 0} χλμ.`;
  const [mutDel, mutMac] = await db.batch([
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,?,?,?,?,?,1,NULL,?
      WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind=? AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opBase, fpDel, entryRow.kind, bikeId, entryId, '', entryRow.revision + 1, now,
        auth.sessionHash, nowMs, entryRow.kind, bikeId, entryId, entryRow.revision, bikeId, bikeId, machineRow.revision),
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'machine',?,?,?,?,0,?,?
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opBase + ':machine', fpMac, bikeId, bikeId, '', machineRow.revision + 1, machineSerialized, now,
        opBase, bikeId, bikeId, machineRow.revision),
    ...invStmts,
    db.prepare(`INSERT INTO fleet_service_trash(
      id, operation_id, machine_id, record_id, kind, label, entry_json, invoices_json, jobs_json, reason, deleted_at, deleted_by)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,'Fleet'
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)`)
      .bind(trashId, opBase, bikeId, entryId, entryRow.kind, label, entryRow.data,
        JSON.stringify(linkedInvoicesRes.results), JSON.stringify(linkedJobsRes.results), reason, now, opBase)
  ]);

  if (!mutDel.meta.changes || !mutMac.meta.changes) {
    throw fleetError(409, 'fleet_record_changed');
  }
  const { bike, version } = await fleetClassicBike(db, bikeId);
  return { ok: true, deleted: true, trashId, bike, version };
}

export async function restoreClassicTrashEntry(db, auth, input) {
  await ensureSchema0024(db);
  const id = requireClassicId(input?.id);
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) throw fleetError(400, 'invalid_restore_reason');

  const cloudRow = await db.prepare(`SELECT * FROM fleet_service_trash WHERE id=?`).bind(id).first();
  if (cloudRow) {
    if (cloudRow.restored_at) throw fleetError(409, 'already_restored');
    const bikeId = cloudRow.machine_id;
    const entryId = cloudRow.record_id;
    const [machineRow, existingEntryRow, otherHistoryRes] = await Promise.all([
      db.prepare(`SELECT revision,data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, bikeId).first(),
      db.prepare(`SELECT revision,deleted FROM fleet_records WHERE kind=? AND machine_id=? AND record_id=?`).bind(cloudRow.kind, bikeId, entryId).first(),
      db.prepare(`SELECT record_id,kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id<>? LIMIT 501`).bind(bikeId, entryId).all()
    ]);
    if (!machineRow) throw fleetError(409, 'fleet_trash_machine_archived');
    if (existingEntryRow && !existingEntryRow.deleted) throw fleetError(409, 'already_restored');

    const now = new Date().toISOString();
    const nowMs = Date.now();
    const restoredEntry = { ...JSON.parse(cloudRow.entry_json), updatedAt: now };
    const entrySerialized = stableReviewJson(restoredEntry);
    const beforeMachine = JSON.parse(machineRow.data);
    const nextMachine = restoredEntry.serviceLifecycle
      ? serviceLifecycleMetrics(beforeMachine, null, restoredEntry, otherHistoryRes.results)
      : fleetHistoryMetrics(beforeMachine, null, restoredEntry, otherHistoryRes.results);
    nextMachine.updatedAt = now;
    const machineSerialized = stableReviewJson(nextMachine);

    const opBase = `trash-restore:${id}:${Date.now()}`;
    const [fpRes, fpMac] = await Promise.all([sha256(entrySerialized), sha256(machineSerialized)]);
    const nextEntryRev = (existingEntryRow?.revision || 0) + 1;

    const savedInvoices = JSON.parse(cloudRow.invoices_json || '[]');
    const invStmts = [];
    for (const inv of savedInvoices) {
      const curInv = await db.prepare(`SELECT revision,deleted FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=?`)
        .bind(bikeId, inv.record_id).first();
      if (curInv && !curInv.deleted) continue;
      const invRev = (curInv?.revision || inv.revision || 0) + 1;
      const invOp = `${opBase}:inv:${inv.record_id}`;
      const invFp = await sha256(inv.data);
      invStmts.push(
        db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
          SELECT ?,?,'invoice',?,?,?,?,0,?,?
          WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
          ON CONFLICT(operation_id) DO NOTHING`)
          .bind(invOp, invFp, bikeId, inv.record_id, entryId, invRev, inv.data, now, opBase)
      );
    }

    const [mutRes, mutMac, trashUpdate] = await db.batch([
      db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
        SELECT ?,?,?,?,?,?,?,0,?,?
        WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
          AND EXISTS(SELECT 1 FROM fleet_service_trash WHERE id=? AND restored_at IS NULL)
          AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(opBase, fpRes, cloudRow.kind, bikeId, entryId, '', nextEntryRev, entrySerialized, now,
          auth.sessionHash, nowMs, id, bikeId, bikeId, machineRow.revision),
      db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
        SELECT ?,?,'machine',?,?,?,?,0,?,?
        WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
          AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(opBase + ':machine', fpMac, bikeId, bikeId, '', machineRow.revision + 1, machineSerialized, now,
          opBase, bikeId, bikeId, machineRow.revision),
      db.prepare(`UPDATE fleet_service_trash SET restored_at=?, restored_by='Fleet', restore_reason=?
        WHERE id=? AND restored_at IS NULL AND EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)`)
        .bind(now, reason, id, opBase),
      ...invStmts
    ]);

    if (!mutRes.meta.changes || !mutMac.meta.changes || !trashUpdate.meta.changes) {
      throw fleetError(409, 'restore_conflict');
    }
    const { bike, version } = await fleetClassicBike(db, bikeId);
    return { restored: true, bikes: [bike], bike, version };
  }

  // Fallback for legacy baseline history-trash entries
  const { results } = await db.prepare(`SELECT t.machine_id,t.start_byte,t.end_byte,t.digest,m.record_id AS active_id,m.revision AS machine_rev,m.data AS machine_data
    FROM fleet_baseline_rows t LEFT JOIN fleet_records m ON m.kind='machine'
    AND m.record_id=t.machine_id AND m.machine_id=t.machine_id AND m.deleted=0
    WHERE t.kind='history-trash' AND t.record_id=? LIMIT 2`).bind(id).all();
  if (results.length !== 1) throw fleetError(404, 'fleet_trash_record_missing');
  const row = results[0];
  if (!row.active_id) throw fleetError(409, 'fleet_trash_machine_archived');
  const saved = await readIndexedBaselineRow(await verifiedFleetArchiveReader(db), row);
  if (saved.restoredAt) throw fleetError(409, 'already_restored');
  const entry = saved.entry;
  const kind = entry.type === 'check' ? 'mileage' : 'service';
  const entryId = String(entry.id);
  const existing = await db.prepare(`SELECT revision,deleted FROM fleet_records WHERE kind=? AND machine_id=? AND record_id=?`)
    .bind(kind, row.machine_id, entryId).first();
  if (existing && !existing.deleted) throw fleetError(409, 'already_restored');
  const otherHistoryRes = await db.prepare(`SELECT record_id,kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id<>? LIMIT 501`)
    .bind(row.machine_id, entryId).all();
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const restoredEntry = { ...entry, updatedAt: now };
  const entrySerialized = stableReviewJson(restoredEntry);
  const nextMachine = fleetHistoryMetrics(JSON.parse(row.machine_data), null, restoredEntry, otherHistoryRes.results);
  nextMachine.updatedAt = now;
  const machineSerialized = stableReviewJson(nextMachine);
  const opBase = `baseline-trash-restore:${id}:${Date.now()}`;
  const [fpRes, fpMac] = await Promise.all([sha256(entrySerialized), sha256(machineSerialized)]);
  const [mutRes, mutMac] = await db.batch([
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,?,?,?,?,?,0,?,?
      WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opBase, fpRes, kind, row.machine_id, entryId, '', (existing?.revision || 0) + 1, entrySerialized, now,
        auth.sessionHash, nowMs, row.machine_id, row.machine_id, row.machine_rev),
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'machine',?,?,?,?,0,?,?
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opBase + ':machine', fpMac, row.machine_id, row.machine_id, '', row.machine_rev + 1, machineSerialized, now,
        opBase, row.machine_id, row.machine_id, row.machine_rev)
  ]);
  if (!mutRes.meta.changes || !mutMac.meta.changes) throw fleetError(409, 'restore_conflict');
  const { bike, version } = await fleetClassicBike(db, row.machine_id);
  return { restored: true, bikes: [bike], bike, version };
}
