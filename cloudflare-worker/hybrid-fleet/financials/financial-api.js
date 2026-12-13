import { verifiedFleetWebRead } from '../auth/web-access.js';
import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { financialsEnabled } from '../shared/features.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';
import { getFleetComparisonReport, getFleetFinancialsReport, getMachineFinancialsReport } from './financial-store.js';

const prefix = '/api/fleet-web/v1/financials';

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw fleetError(400, 'invalid_fleet_target');
  }
}

export async function routeFleetFinancials(request, env, respond) {
  const url = new URL(request.url);
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return null;
  if (!financialsEnabled(env)) return respond({ error: 'unavailable' }, 404);
  if (request.method !== 'GET') throw fleetError(405, 'method_not_allowed');

  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);
  await verifiedFleetWebRead(request, env);

  const tail = url.pathname === prefix ? '' : url.pathname.slice(prefix.length + 1);
  const parts = tail ? tail.split('/').map(decodeSegment) : [];
  const params = Object.fromEntries(url.searchParams.entries());

  if (parts.length === 1 && parts[0] === 'fleet') {
    const report = await getFleetFinancialsReport(db, env, params);
    const { machines, ...summary } = report;
    return respond({
      ...summary,
      machineSummaries: machines.map(m => ({
        machineId: m.machineId,
        machineName: m.machineName,
        totals: m.totals,
        distance: m.distance,
        metrics: m.metrics,
        coverage: m.coverage,
        purchaseCostCents: m.purchase.costCents
      }))
    });
  }

  if (parts.length === 1 && parts[0] === 'comparison') {
    return respond(await getFleetComparisonReport(db, env, params));
  }

  if (parts.length === 2 && parts[0] === 'machine') {
    const machineId = parts[1];
    if (!validFleetRecordId(machineId)) throw fleetError(400, 'invalid_fleet_target');
    return respond(await getMachineFinancialsReport(db, env, machineId, params));
  }

  throw fleetError(404, 'unavailable');
}
