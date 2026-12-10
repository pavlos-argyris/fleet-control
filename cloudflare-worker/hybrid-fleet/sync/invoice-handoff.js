import { invoiceProcessingEnabled } from '../shared/features.js';
import { transferGrant, transferGrantArgs } from './baseline.js';
import { fleetError } from '../shared/protocol.js';

export const INVOICE_HANDOFF_PATH='/api/fleet-sync/v1/invoice-handoff';
const digest=/^[a-f0-9]{64}$/;
const validPosition=value=>Number.isSafeInteger(value)&&value>=0;
const available=env=>env.FLEET_PRODUCTION_INVOICE_HANDOFF==='1'&&invoiceProcessingEnabled(env)&&
  env.FLEET_INITIAL_INVOICE_STAGE==='1'&&env.FLEET_SOURCE_LEDGER_APPLY==='1'&&env.FLEET_INVOICE_HOSTS?.trim()&&
  env.FLEET_DOCUMENTS&&env.FLEET_INVOICE_READER;

const sourceCursor=`COALESCE((SELECT max(d.cursor) FROM fleet_source_deltas d WHERE d.epoch=b.epoch),
  json_extract(b.manifest,'$.sourceCursor'))`;
const sealedSource=`FROM fleet_baseline b JOIN fleet_rehearsal_state e ON e.id=b.id AND e.epoch=b.epoch
  JOIN fleet_baseline_projection p ON p.id=b.id AND p.epoch=b.epoch AND p.state='verified'
  JOIN fleet_baseline_ledger l ON l.id=b.id AND l.epoch=b.epoch AND l.state='ready'
  JOIN fleet_invoice_stage s ON s.id=b.id
  JOIN fleet_baseline_invoice_import i ON i.id=b.id AND i.epoch=b.epoch AND i.state='ready' AND i.job_count=s.job_count
  WHERE b.id=1 AND b.epoch=? AND b.verified_at IS NOT NULL AND ${sourceCursor} IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM fleet_source_deltas d LEFT JOIN fleet_source_ledger a ON a.cursor=d.cursor
    WHERE d.epoch=b.epoch AND (d.verified_at IS NULL OR a.state IS NOT 'applied'))`;

async function loadHandoff(db,epoch) {
  return db.prepare('SELECT * FROM fleet_invoice_handoff WHERE id=1 AND epoch=?').bind(epoch).first();
}

async function deliveryStatus(db) {
  return db.prepare(`SELECT (SELECT count(*) FROM fleet_invoice_jobs WHERE initial_import=1 AND status IN ('queued','running')) AS pending,
    (SELECT count(*) FROM fleet_invoice_jobs WHERE initial_import=1 AND status='completed') AS completed,
    COALESCE((SELECT max(cursor) FROM fleet_mutations WHERE operation_id GLOB 'invoice:*'),0) AS delivery_cursor`).first();
}

function manifest(row) {
  return {version:1,sourceCursor:row.source_cursor,manifestHash:row.manifest_hash};
}

export async function invoiceHandoffState(env,credential,epoch) {
  if (credential.scope!=='sync-read-write'||env.FLEET_INVOICE_HANDOFF_SCHEMA!=='1') return null;
  const db=env.FLEET_DB,held=await loadHandoff(db,epoch);
  if (held) {
    if (held.credential_id!==credential.id) return null;
    const state=manifest(held);
    if (held.completed_at) return {...state,phase:'finished',cursor:held.replica_cursor,applied:held.applied_count};
    const delivery=await deliveryStatus(db);
    return {...state,phase:delivery.pending?'processing':'delivering',remaining:delivery.pending,
      completed:delivery.completed,cursor:delivery.delivery_cursor};
  }
  if (!available(env)) return null;
  const offer=await db.prepare(`SELECT s.manifest_hash,${sourceCursor} AS source_cursor ${sealedSource}
    AND NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE status='running' OR attempts<>0 OR initial_import<>1)`)
    .bind(epoch).first();
  return offer?{...manifest(offer),phase:'offer'}:null;
}

export async function acceptInvoiceHandoff(env,credential,epoch,input) {
  if (env.FLEET_INVOICE_HANDOFF_SCHEMA!=='1') throw fleetError(404,'invoice_handoff_unavailable');
  if (credential.scope!=='sync-read-write') throw fleetError(403,'sync_write_scope_required');
  if (input?.version!==1||!digest.test(input?.manifestHash||'')||!validPosition(input?.sourceCursor)||
      !['hold','finish'].includes(input.action)) throw fleetError(400,'invoice_handoff_input');
  const db=env.FLEET_DB,now=Date.now();
  let held=await loadHandoff(db,epoch);
  if (input.action==='hold'&&!held&&available(env)) {
    await db.prepare(`INSERT INTO fleet_invoice_handoff(id,epoch,manifest_hash,source_cursor,credential_id,started_at)
      SELECT 1,b.epoch,s.manifest_hash,${sourceCursor},?,? ${sealedSource}
      AND s.manifest_hash=? AND ${sourceCursor}=? AND ${transferGrant}
      AND NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE status='running' OR attempts<>0 OR initial_import<>1)
      ON CONFLICT(id) DO NOTHING`).bind(credential.id,now,epoch,input.manifestHash,input.sourceCursor,
        ...transferGrantArgs(credential,epoch)).run();
    held=await loadHandoff(db,epoch);
  }
  if (!held||held.credential_id!==credential.id||held.manifest_hash!==input.manifestHash||held.source_cursor!==input.sourceCursor) {
    throw fleetError(409,'invoice_handoff_not_verified');
  }
  if (input.action==='finish'&&!held.completed_at) {
    if (!validPosition(input.cursor)||!validPosition(input.applied)) throw fleetError(400,'invoice_delivery_input');
    await db.prepare(`UPDATE fleet_invoice_handoff SET completed_at=?,replica_cursor=?,applied_count=?
      WHERE id=1 AND epoch=? AND manifest_hash=? AND source_cursor=? AND credential_id=? AND completed_at IS NULL
      AND ${transferGrant}
      AND NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE initial_import=1 AND status IN ('queued','running'))
      AND (SELECT count(*) FROM fleet_invoice_jobs WHERE initial_import=1 AND status='completed')=?
      AND COALESCE((SELECT max(cursor) FROM fleet_mutations WHERE operation_id GLOB 'invoice:*'),0)<=?
      AND ?<=COALESCE((SELECT max(cursor) FROM fleet_mutations),0)`)
      .bind(now,input.cursor,input.applied,epoch,input.manifestHash,input.sourceCursor,credential.id,
        ...transferGrantArgs(credential,epoch),input.applied,input.cursor,input.cursor).run();
    if (!(await loadHandoff(db,epoch))?.completed_at) throw fleetError(409,'invoice_delivery_not_verified');
  }
  return invoiceHandoffState(env,credential,epoch);
}

export async function invoiceHandoffHeld(env,epoch) {
  if (env.FLEET_INVOICE_HANDOFF_SCHEMA!=='1') return false;
  const held=await loadHandoff(env.FLEET_DB,epoch);
  return Boolean(held&&!held.completed_at);
}

export async function permittedInvoiceHandoff(env,epoch) {
  if (env.FLEET_INVOICE_HANDOFF_SCHEMA!=='1'||!available(env)) return false;
  const db=env.FLEET_DB;
  return Boolean(await db.prepare(`SELECT 1 ${sealedSource} AND EXISTS(
    SELECT 1 FROM fleet_invoice_handoff h JOIN fleet_sync_credentials c ON c.id=h.credential_id
    WHERE h.id=1 AND h.epoch=b.epoch AND h.completed_at IS NULL AND h.manifest_hash=s.manifest_hash
    AND h.source_cursor=${sourceCursor} AND c.scope='sync-read-write' AND c.revoked_at IS NULL AND c.expires_at>?)`)
    .bind(epoch,Date.now()).first());
}
