import { fleetError } from '../shared/protocol.js';
import { fleetWebSession, fleetWebWriteSession } from './pin.js';
import { baselineReadyForQueue } from '../sync/baseline.js';
import { sourceLedgerCaughtUp } from '../sync/source-ledger.js';
import { cloudOwnsWorkspace, workspaceAuthoritySql } from '../sync/workspace-authority.js';

export async function verifiedFleetWebRead(request, env) {
  await fleetWebSession(request, env);
  const db = env.FLEET_DB;
  const active = await cloudOwnsWorkspace(env);
  if (!await baselineReadyForQueue(env) || (!active && !await sourceLedgerCaughtUp(db))) {
    throw fleetError(409, 'fleet_data_unverified');
  }
  return active;
}

export async function requireFleetWorkspaceWrite(request, env) {
  const auth = await fleetWebWriteSession(request, env);
  if (!await env.FLEET_DB.prepare('SELECT ' + workspaceAuthoritySql + ' AS owned').first('owned')) {
    throw fleetError(409, 'fleet_ownership_not_verified');
  }
  return auth;
}
