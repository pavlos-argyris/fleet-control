import { classicUiEnabled, fleetWebReadEnabled, serviceLifecycleEnabled } from '../shared/features.js';
import { classicBikeView, fleetClassicBike, fleetClassicInvoiceList, fleetClassicPartsHistory } from './classic-data.js';
import { classicInvoiceJobState } from './classic-invoice-status.js';
import { fleetClassicCards } from '../machines/classic-cards.js';
import { routeFleetWebRead, verifiedFleetWebRead } from './fleet-web-read.js';
import { fleetError, requireClassicId } from '../shared/protocol.js';
import { fleetClassicAppointments, verifiedServiceTarget } from '../maintenance/classic-maintenance.js';
import { readAllBikeOverrides, readCentralSettings, readCentralSettingsAudit } from '../maintenance/maintenance-settings.js';
import { inspectInvoiceJob, invoiceSummary, listDismissedInvoiceJobs, listJobTargets } from '../invoices/invoice-resolution.js';
import { fleetInvoiceRetryStatus } from '../invoices/invoice-retry.js';
import { fleetArchivedMachines, fleetHistoryTrash, fleetTrashPreview } from './classic-recycle.js';
import { listServiceMerges } from '../maintenance/service-merge.js';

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
      'admin/service-documents/summary', 'admin/service-documents/job-inspect',
      'admin/service-documents/retry-batch', 'admin/service-appointments', 'admin/maintenance-settings',
      'admin/parts-history', 'admin/vehicles/archived', 'admin/service-trash', 'admin/service-merge'].includes(path) &&
      !path.startsWith(filePrefix + 'jobs/')) return null;
  await verifiedFleetWebRead(request, env);
  if (path === 'snapshot') return respond(await fleetClassicCards(db, null));
  if (path === 'admin/maintenance-settings') {
    const [central, bikeOverrides, audit] = await Promise.all([
      readCentralSettings(db),
      readAllBikeOverrides(db),
      params.get('audit') === '1' ? readCentralSettingsAudit(db) : Promise.resolve([])
    ]);
    return respond({ settings: central.config, revision: central.revision, updatedAt: central.updatedAt, bikeOverrides, audit });
  }
  if (path === 'admin/parts-history') {
    return respond(await fleetClassicPartsHistory(db, params));
  }
  if (path === 'admin/service-documents/summary') {
    return respond(await invoiceSummary(db, {
      bikeId: params.get('bikeId') || '',
      from: params.get('from') || '',
      to: params.get('to') || ''
    }));
  }
  if (path === 'admin/service-documents/job-inspect') {
    if (params.get('dismissed') === '1') return respond({ dismissed: await listDismissedInvoiceJobs(db) });
    if (params.get('targets') === '1') return respond({ targets: await listJobTargets(db) });
    return respond(await inspectInvoiceJob(db, env.FLEET_DOCUMENTS, params.get('jobId')));
  }
  if (path === 'admin/service-documents/retry-batch') return respond({batch:await fleetInvoiceRetryStatus(db,params.get('id'),env.FLEET_DOCUMENTS)});
  if (path === 'admin/service-appointments') return respond(await fleetClassicAppointments(db));
  if (path === 'admin/vehicles/archived') return respond(await fleetArchivedMachines(db));
  if (path === 'admin/service-trash') {
    if (params.get('id')) return respond(await fleetTrashPreview(db,env.FLEET_DOCUMENTS,params.get('id')));
    return respond(await fleetHistoryTrash(db,params));
  }
  if (path === 'admin/service-merge') {
    return respond({ merges: await listServiceMerges(db, params.get('bikeId') || '') });
  }
  if (path === 'admin/service-documents') {
    return respond(await fleetClassicInvoiceList(db, params.get('cursor'), {
      bikeId: params.get('bikeId') || '',
      from: params.get('from') || '',
      to: params.get('to') || '',
      category: params.get('category') || '',
      limit: params.get('limit') || ''
    }));
  }
  if (path === 'sync') {
    if (params.get('view') === 'qr-attention') {
      const summary = await invoiceSummary(db, {
        bikeId: params.get('bikeId') || '',
        from: params.get('from') || '',
        to: params.get('to') || ''
      });
      return respond({
        count: summary.reviewCount,
        qrReviewCount: summary.qrReviewCount,
        unconfirmedAttachmentCount: summary.unconfirmedAttachmentCount,
        processingCount: summary.processingCount,
        pendingCount: summary.pendingCount,
        totalPendingCount: summary.totalPendingCount,
        dismissedCount: summary.dismissedCount,
        ...(params.get('details') === '1' ? { entryIds: summary.reviewEntryIds } : {})
      });
    }
    return respond(await fleetClassicCards(db, params.get('sinceVersion'), params.get('sinceConfig')));
  }
  if (path === 'sync/bike') {
    const view = params.get('view');
    const result=classicBikeView(await fleetClassicBike(db, params.get('id'), view !== 'history'), view);
    return respond({...result,canWriteServiceLifecycle:serviceLifecycleEnabled(env)});
  }
  if (path === 'service-documents/target') return respond(await targetProof(db, params));
  return respond(await classicInvoiceJobState(db, decode(path.slice((filePrefix + 'jobs/').length)),params.get('history')==='1',env.FLEET_DOCUMENTS));
}
