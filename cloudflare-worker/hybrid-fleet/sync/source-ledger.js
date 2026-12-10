import { stableReviewJson } from '../../src/invoice-review-store.js';
import { projectHistoryData } from './baseline-ledger.js';
import { projectMachineData } from '../machines/projection.js';
import { baselineReader } from './baseline-projection.js';
import { fleetError, sha256 } from '../shared/protocol.js';
import { sourceReader, sourceRecord } from './source-projection.js';
import { verifiedInvoiceEcho } from './source-invoice-echo.js';

const PAGE_ROWS=6;
const PAGE_BYTES=192*1024;
const encoder=new TextEncoder();
const checkpoint=`cursor=? AND state='planning' AND next_row=?
  AND EXISTS(SELECT 1 FROM fleet_source_deltas d JOIN fleet_rehearsal_state e
    ON e.id=1 AND e.epoch=d.epoch WHERE d.cursor=fleet_source_ledger.cursor)`;
const position=state=>[state.cursor,state.next_row];
const blocked=(code='source_ledger_unsupported_change')=>fleetError(409,code);
const same=(first,second)=>stableReviewJson(first)===stableReviewJson(second);

function mergeAndroidMileage(before,current,updated) {
  const values={...current};
  for (const key of new Set([...Object.keys(before),...Object.keys(updated)])) {
    if (same(before[key],updated[key])||same(current[key],updated[key])) continue;
    if (key==='currentKm'&&Number.isSafeInteger(updated[key])&&Number.isSafeInteger(current[key])) {
      values[key]=Math.max(current[key],updated[key]);
    } else if (['updatedAt','lastCheckedAt'].includes(key)&&typeof updated[key]==='string') {
      values[key]=[current[key]||'',updated[key]].sort().at(-1);
    } else if (!same(current[key],before[key])) throw blocked('source_ledger_revision_conflict');
    else if (updated[key]===undefined) delete values[key];
    else values[key]=updated[key];
  }
  return values;
}

export async function sourceLedgerCaughtUp(db) {
  const ready=await db.prepare(`SELECT 1 FROM fleet_baseline b JOIN fleet_rehearsal_state e ON e.id=b.id AND e.epoch=b.epoch
    WHERE b.id=1 AND b.verified_at IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM fleet_source_deltas d LEFT JOIN fleet_source_ledger l ON l.cursor=d.cursor
      WHERE d.epoch=b.epoch AND (d.verified_at IS NULL OR l.state IS NOT 'applied'))`).first();
  return Boolean(ready);
}

async function planRow(db,state,row,read,readBaseline) {
  if (!['snapshot','machine-registry','machine','history','document','invoice-job'].includes(row.kind)) throw blocked();
  // The snapshot and registry are retained in the verified archive. The Fleet
  // ledger has neither a business snapshot nor live vehicle allocation records.
  if (row.kind==='snapshot'||row.kind==='machine-registry') {
    if (!row.sha256) throw blocked();
    return null;
  }

  const change=await read(row.start_byte);
  const {record,beforeSha256}=change.record;
  if (change.next!==row.end_byte||(row.sha256?(typeof record!=='string'||await sha256(record)!==row.sha256):record!==null)) {
    throw blocked('source_ledger_archive_mismatch');
  }
  const data=record===null?null:JSON.parse(record).data;
  const prior=await sourceRecord(db,state.epoch,state.previous,row.kind,row.machine_id,row.record_id,readBaseline);
  if ((prior?.sha256??null)!==beforeSha256) throw blocked('source_ledger_archive_mismatch');

  const service=row.kind==='history'&&data?.type==='service';
  if (row.kind==='document'||row.kind==='invoice-job'||service) {
    if (state.invoiceEcho&&await verifiedInvoiceEcho(db,row,prior?.data,data,state.workspace)) return null;
    if (!service||!state.workspace||!same(prior?.data?.attachments??[],data.attachments??[])||
        !same(prior?.data?.invoiceData??null,data.invoiceData??null)) throw blocked();
  }
  if (!data) throw blocked();

  const machine=row.kind==='machine';
  const kind=machine?'machine':service?'service':'mileage';
  const recordId=machine?row.machine_id:row.record_id;
  const {results}=await db.prepare(`SELECT kind,record_id,service_id,revision,deleted,data FROM fleet_records
    WHERE machine_id=? AND ((kind='machine' AND record_id=?) OR (kind=? AND record_id=?))`)
    .bind(row.machine_id,row.machine_id,kind,recordId).all();
  const owner=results.find(value=>value.kind==='machine');
  if (!owner||owner.deleted) throw blocked();
  const ownerData=JSON.parse(owner.data);
  const project=machine?projectMachineData:projectHistoryData;
  const current=results.find(value=>value.kind===kind&&value.record_id===recordId);
  let payload=stableReviewJson(project(data));
  if (state.workspace&&current?.data===payload) {
    const echo=await db.prepare(`SELECT 1 FROM fleet_mutations m JOIN fleet_workspace_journal j ON j.operation_id=m.operation_id
      WHERE m.kind=? AND m.machine_id=? AND m.record_id=? AND m.revision=? LIMIT 1`)
      .bind(kind,row.machine_id,recordId,current.revision).first();
    if (echo) return null;
  }
  if (service) throw blocked();
  if (machine) {
    // Archive and trash changes affect other ledger rows and need a separate
    // reconciliation. This stage can apply changes on visible existing bikes.
    if (!prior||stableReviewJson(prior.data.historyDeletedIds??[])!==stableReviewJson(data.historyDeletedIds??[])) throw blocked();
  } else {
    if (data.type!=='check'||data.attachments?.length||prior&&(prior.data.type!=='check'||prior.data.attachments?.length)||
        (ownerData.historyDeletedIds??[]).some(id=>String(id)===recordId)) throw blocked();
  }
  let previous=prior?stableReviewJson(project(prior.data)):null;
  if (state.workspace&&machine&&previous!==null&&current?.data&&(current.data!==previous)) {
    payload=stableReviewJson(mergeAndroidMileage(JSON.parse(previous),JSON.parse(current.data),project(data)));
    previous=current.data;
  }
  if ((current?.data??null)!==previous||(current&&(current.deleted||current.service_id!==''))) {
    throw blocked('source_ledger_revision_conflict');
  }
  if (payload===previous) return null;
  const address=stableReviewJson([state.epoch,state.cursor,kind,row.machine_id,recordId]);
  return {ordinal:row.ordinal,kind,machineId:row.machine_id,recordId,previousRevision:current?.revision??null,
    previous,payload,operationId:'source:'+await sha256(address),fingerprint:await sha256(address+'\n'+payload),
    committedAt:data.updatedAt||data.createdAt||state.verified_at};
}

async function planPage(db,state) {
  const {results}=await db.prepare(`SELECT ordinal,kind,machine_id,record_id,sha256,start_byte,end_byte
    FROM fleet_source_projection_rows WHERE cursor=? AND ordinal>=? ORDER BY ordinal LIMIT ?`)
    .bind(state.cursor,state.next_row,PAGE_ROWS).all();
  const read=sourceReader(db,state.cursor,state.data_bytes),readBaseline=baselineReader(db,state.baseline_bytes);
  const rows=[];
  let next=state.next_row,bytes=0;
  for (const row of results) {
    if (row.ordinal!==next) throw blocked('source_ledger_cursor_gap');
    const planned=await planRow(db,state,row,read,readBaseline);
    const size=planned?encoder.encode(JSON.stringify(planned)).length:0;
    if (next!==state.next_row&&bytes+size>PAGE_BYTES) break;
    if (size>PAGE_BYTES) throw blocked('source_ledger_record_too_large');
    if (planned) rows.push(planned);
    bytes+=size;
    next++;
  }
  if (next===state.next_row) throw blocked('source_ledger_cursor_gap');
  const guard=`EXISTS(SELECT 1 FROM fleet_source_ledger WHERE ${checkpoint})`;
  await db.batch([
    db.prepare(`INSERT INTO fleet_source_ledger_plan(cursor,ordinal,kind,machine_id,record_id,previous_revision,
      previous_data,data,operation_id,fingerprint,committed_at)
      SELECT ?,json_extract(value,'$.ordinal'),json_extract(value,'$.kind'),json_extract(value,'$.machineId'),
        json_extract(value,'$.recordId'),json_extract(value,'$.previousRevision'),json_extract(value,'$.previous'),
        json_extract(value,'$.payload'),json_extract(value,'$.operationId'),json_extract(value,'$.fingerprint'),
        json_extract(value,'$.committedAt') FROM json_each(?) WHERE ${guard}`)
      .bind(state.cursor,JSON.stringify(rows),...position(state)),
    db.prepare(`UPDATE fleet_source_ledger SET next_row=? WHERE ${checkpoint}`).bind(next,...position(state))
  ]);
}

async function commitPlan(db,state) {
  const guard=`EXISTS(SELECT 1 FROM fleet_source_ledger WHERE ${checkpoint})`;
  const noConflict=`NOT EXISTS(SELECT 1 FROM fleet_source_ledger_plan p LEFT JOIN fleet_records r
    ON r.kind=p.kind AND r.machine_id=p.machine_id AND r.record_id=p.record_id WHERE p.cursor=?
    AND (p.previous_revision IS NOT r.revision OR p.previous_data IS NOT r.data OR
      (r.kind IS NOT NULL AND (r.deleted<>0 OR r.service_id<>''))))`;
  await db.batch([
    db.prepare(`WITH eligible AS MATERIALIZED(SELECT 1 WHERE ${guard} AND ${noConflict})
      INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,
      revision,deleted,data,committed_at)
      SELECT operation_id,fingerprint,kind,machine_id,record_id,'',COALESCE(previous_revision,0)+1,0,data,committed_at
      FROM fleet_source_ledger_plan CROSS JOIN eligible WHERE cursor=? ORDER BY ordinal`)
      .bind(...position(state),state.cursor,state.cursor),
    db.prepare(`UPDATE fleet_source_ledger SET state='applied' WHERE ${checkpoint}
      AND NOT EXISTS(SELECT 1 FROM fleet_source_ledger_plan p LEFT JOIN fleet_mutations m
        ON m.operation_id=p.operation_id AND m.fingerprint=p.fingerprint WHERE p.cursor=? AND m.cursor IS NULL)`)
      .bind(...position(state),state.cursor),
    db.prepare(`UPDATE fleet_source_ledger SET state='blocked',reason='source_ledger_revision_conflict' WHERE ${checkpoint}`)
      .bind(...position(state))
  ]);
}

export async function advanceSourceLedger(db,invoiceHandoffSchema=false,workspaceSchema=false) {
  await db.prepare(`INSERT INTO fleet_source_ledger(cursor,state)
    SELECT d.cursor,'planning' FROM fleet_source_deltas d
    JOIN fleet_source_projection p ON p.cursor=d.cursor AND p.state='indexed'
    JOIN fleet_baseline_ledger b ON b.id=1 AND b.epoch=d.epoch AND b.state='ready'
    JOIN fleet_rehearsal_state e ON e.id=1 AND e.epoch=d.epoch
    WHERE d.verified_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM fleet_source_ledger l WHERE l.cursor=d.cursor)
    AND (NOT EXISTS(SELECT 1 FROM fleet_source_deltas q WHERE q.cursor=d.previous)
      OR EXISTS(SELECT 1 FROM fleet_source_ledger l WHERE l.cursor=d.previous AND l.state='applied'))
    ORDER BY d.cursor LIMIT 1 ON CONFLICT DO NOTHING`).run();
  const state=await db.prepare(`SELECT l.*,d.epoch,d.previous,p.next_row AS total,
    datetime(d.verified_at/1000,'unixepoch') AS verified_at,
    json_extract(d.manifest,'$.dataBytes') AS data_bytes,json_extract(b.manifest,'$.dataBytes') AS baseline_bytes
    FROM fleet_source_ledger l JOIN fleet_source_deltas d ON d.cursor=l.cursor
    JOIN fleet_source_projection p ON p.cursor=l.cursor AND p.state='indexed'
    JOIN fleet_baseline b ON b.id=1 AND b.epoch=d.epoch AND b.verified_at IS NOT NULL
    JOIN fleet_rehearsal_state e ON e.id=1 AND e.epoch=d.epoch
    WHERE l.state='planning' ORDER BY l.cursor LIMIT 1`).first();
  if (!state) return false;
  if (invoiceHandoffSchema) state.invoiceEcho=Boolean(await db.prepare(`SELECT 1 FROM fleet_invoice_handoff
    WHERE id=1 AND epoch=? AND completed_at IS NOT NULL AND source_cursor<?`).bind(state.epoch,state.cursor).first());
  if (workspaceSchema) state.workspace=Boolean(await db.prepare(`SELECT 1 FROM fleet_workspace_authority
    WHERE id=1 AND epoch=? AND source_cursor<?`).bind(state.epoch,state.cursor).first());
  try {
    if (state.next_row===state.total) await commitPlan(db,state);
    else await planPage(db,state);
  } catch (error) {
    if (error.status!==409) throw error;
    await db.prepare(`UPDATE fleet_source_ledger SET state='blocked',reason=? WHERE ${checkpoint}`)
      .bind(error.code,...position(state)).run();
  }
  return true;
}
