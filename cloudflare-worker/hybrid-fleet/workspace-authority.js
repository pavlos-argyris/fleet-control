import { transferGrant, transferGrantArgs } from './baseline.js';
import { fleetError } from './ledger.js';

export const WORKSPACE_OWNERSHIP='/api/fleet-sync/v1/ownership';
export const workspaceSchema=env=>env.FLEET_WORKSPACE_SCHEMA==='1';
export const workspaceEnabled=env=>workspaceSchema(env)&&env.FLEET_WORKSPACE_AUTHORITY==='1';
const validPosition=value=>Number.isSafeInteger(value)&&value>=0;
const sourcePosition=`COALESCE((SELECT max(d.cursor) FROM fleet_source_deltas d WHERE d.epoch=b.epoch),
  json_extract(b.manifest,'$.sourceCursor'))`;
const journalPosition=`COALESCE((SELECT max(cursor) FROM fleet_mutations),0)`;
const verifiedSource=`FROM fleet_baseline b JOIN fleet_rehearsal_state e ON e.id=b.id AND e.epoch=b.epoch
  JOIN fleet_baseline_projection p ON p.id=b.id AND p.epoch=b.epoch AND p.state='verified'
  JOIN fleet_baseline_ledger l ON l.id=b.id AND l.epoch=b.epoch AND l.state='ready'
  JOIN fleet_invoice_handoff h ON h.id=b.id AND h.epoch=b.epoch AND h.completed_at IS NOT NULL
  WHERE b.id=1 AND b.epoch=? AND b.verified_at IS NOT NULL AND ${sourcePosition} IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM fleet_source_deltas d LEFT JOIN fleet_source_ledger a ON a.cursor=d.cursor
    WHERE d.epoch=b.epoch AND (d.verified_at IS NULL OR a.state IS NOT 'applied'))`;

const receipt=(db,epoch)=>db.prepare('SELECT * FROM fleet_workspace_authority WHERE id=1 AND epoch=?').bind(epoch).first();
const proof=(row,phase)=>({version:1,phase,sourceCursor:row.source_cursor,journalCursor:row.journal_cursor,
  ...(phase==='cloud'?{appliedCursor:row.applied_cursor}:{})});

export async function fleetWorkspaceAuthority(env,credential,epoch) {
  if (!workspaceSchema(env)||credential.scope!=='sync-read-write') return null;
  const db=env.FLEET_DB,held=await receipt(db,epoch);
  if (held) return held.credential_id===credential.id?proof(held,'cloud'):null;
  if (!workspaceEnabled(env)) return null;
  const row=await db.prepare(`SELECT ${sourcePosition} AS source_cursor,${journalPosition} AS journal_cursor ${verifiedSource}`).bind(epoch).first();
  return row?proof(row,'offer'):null;
}

export async function acceptFleetWorkspaceAuthority(env,credential,epoch,input) {
  if (!workspaceSchema(env)) throw fleetError(404,'fleet_ownership_unavailable');
  if (credential.scope!=='sync-read-write') throw fleetError(403,'sync_write_scope_required');
  if (input?.version!==1||!['hold','report'].includes(input.action)||!validPosition(input.sourceCursor)||!validPosition(input.journalCursor)||
      (input.action==='report'&&!validPosition(input.appliedCursor)))
    throw fleetError(400,'fleet_ownership_input');
  const db=env.FLEET_DB;
  let held=await receipt(db,epoch);
  if (!held&&input.action==='hold'&&workspaceEnabled(env)) {
    await db.prepare(`INSERT INTO fleet_workspace_authority(id,epoch,credential_id,source_cursor,journal_cursor,applied_cursor,accepted_at)
      SELECT 1,b.epoch,?,${sourcePosition},${journalPosition},${journalPosition},? ${verifiedSource}
      AND ${sourcePosition}=? AND ${journalPosition}=? AND ${transferGrant}
      ON CONFLICT(id) DO NOTHING`).bind(credential.id,Date.now(),epoch,input.sourceCursor,input.journalCursor,
      ...transferGrantArgs(credential,epoch)).run();
    held=await receipt(db,epoch);
  }
  if (!held||held.credential_id!==credential.id||held.source_cursor!==input.sourceCursor||held.journal_cursor!==input.journalCursor)
    throw fleetError(409,'fleet_ownership_not_verified');
  if (input.action==='report'&&input.appliedCursor>held.applied_cursor) {
    const updated=await db.prepare(`UPDATE fleet_workspace_authority SET applied_cursor=?
      WHERE id=1 AND epoch=? AND credential_id=? AND applied_cursor<?
        AND EXISTS(SELECT 1 FROM fleet_mutations WHERE cursor=?) AND ${transferGrant}`)
      .bind(input.appliedCursor,epoch,credential.id,input.appliedCursor,input.appliedCursor,...transferGrantArgs(credential,epoch)).run();
    held=await receipt(db,epoch);
    if (!updated.meta.changes&&held.applied_cursor<input.appliedCursor) throw fleetError(409,'fleet_delivery_not_verified');
  }
  return proof(held,'cloud');
}

export const workspaceAuthoritySql=`EXISTS(SELECT 1 FROM fleet_workspace_authority a
  JOIN fleet_rehearsal_state e ON e.id=a.id AND e.epoch=a.epoch WHERE a.id=1)`;

export async function cloudOwnsWorkspace(env) {
  return workspaceEnabled(env)&&Boolean(await env.FLEET_DB.prepare('SELECT '+workspaceAuthoritySql+' AS owned').first('owned'));
}
