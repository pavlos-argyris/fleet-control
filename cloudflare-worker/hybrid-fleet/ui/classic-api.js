import { classicUiEnabled, fleetWebReadEnabled, serviceLifecycleEnabled } from '../shared/features.js';
import { classicBikeView, fleetClassicBike, fleetClassicInvoiceList, fleetClassicQueue } from './classic-data.js';
import { classicInvoiceJobState } from './classic-invoice-status.js';
import { fleetClassicCards } from '../machines/classic-cards.js';
import { routeFleetWebRead, verifiedFleetWebRead } from './fleet-web-read.js';
import { fleetError, requireClassicId } from '../shared/protocol.js';
import { fleetClassicAppointments, verifiedServiceTarget } from '../maintenance/classic-maintenance.js';
import { fleetInvoiceRetryStatus } from '../invoices/invoice-retry.js';
import { fleetArchivedMachines, fleetHistoryTrash, fleetTrashPreview } from './classic-recycle.js';

const prefix = '/fleet-ui/api/';
const filePrefix = 'service-documents/';
const keyPrefix = filePrefix + 'service-documents/fleet-ui/';

function decode(value) {
  try { return decodeURIComponent(value); }
  catch { throw fleetError(400, 'invalid_fleet_target'); }
}

async function targetProof(db, params) {
  const bikeId = requireClassicId(params.get('bikeId'));
  const entryId = requireClassicId(params.get('entryId'));
  return verifiedServiceTarget(db,bikeId,entryId);
}

function classicDocument(request, env, respond, relativePath) {
  // The original UI encodes each segment again when building the download URL.
  const parts = relativePath.split('/').map(decode).map(decode);
  if (parts.length !== 4) throw fleetError(400, 'invalid_fleet_target');
  const [machineId, serviceId, source, id] = parts;
  const url = new URL('/api/fleet-web/v1/document', request.url);
  url.search = new URLSearchParams({ machineId, serviceId, source, id });
  return routeFleetWebRead(new Request(url, { headers: request.headers }), env, respond);
}

export async function routeFleetClassicRead(request, env, respond) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(prefix) || !classicUiEnabled(env) || !fleetWebReadEnabled(env)) return null;
  if (request.method !== 'GET') return null;
  const path = url.pathname.slice(prefix.length), params = url.searchParams;
  if (path.startsWith(keyPrefix)) {
    return classicDocument(request, env, respond, path.slice(keyPrefix.length));
  }
  const db = env.FLEET_DB;
  if (!['sync', 'sync/bike', 'snapshot', 'service-documents/target', 'admin/service-documents',
      'admin/service-documents/retry-batch','admin/service-appointments','admin/vehicles/archived','admin/service-trash'].includes(path) &&
      !path.startsWith(filePrefix + 'jobs/')) return null;
  await verifiedFleetWebRead(request, env);
  if (path === 'snapshot') return respond(await fleetClassicCards(db, null));
  if (path === 'admin/service-documents/retry-batch') return respond({batch:await fleetInvoiceRetryStatus(db,params.get('id'),env.FLEET_DOCUMENTS)});
  if (path === 'admin/service-appointments') return respond(await fleetClassicAppointments(db));
  if (path === 'admin/vehicles/archived') return respond(await fleetArchivedMachines(db));
  if (path === 'admin/service-trash') {
    if (params.get('id')) return respond(await fleetTrashPreview(db,env.FLEET_DOCUMENTS,params.get('id')));
    return respond(await fleetHistoryTrash(db,params));
  }
  if (path === 'admin/service-documents') return respond(await fleetClassicInvoiceList(db, params.get('cursor')));
  if (path === 'sync') {
    if (params.get('view') === 'qr-attention') {
      const entries = await fleetClassicQueue(db);
      const entryIds = [...new Set(entries.filter(row => row.status === 'review').map(row => row.bikeId + ':' + row.entryId))];
      return respond({ count: entryIds.length, ...(params.get('details') === '1' ? { entryIds } : {}) });
    }
    return respond(await fleetClassicCards(db, params.get('sinceVersion')));
  }
  if (path === 'sync/bike') {
    const view = params.get('view');
    const result=classicBikeView(await fleetClassicBike(db, params.get('id'), view !== 'history'), view);
    return respond({...result,canWriteServiceLifecycle:serviceLifecycleEnabled(env)});
  }
  if (path === 'service-documents/target') return respond(await targetProof(db, params));
  return respond(await classicInvoiceJobState(db, decode(path.slice((filePrefix + 'jobs/').length)),params.get('history')==='1',env.FLEET_DOCUMENTS));
}
