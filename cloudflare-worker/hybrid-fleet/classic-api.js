import { classicBikeView, fleetClassicBike, fleetClassicCards, fleetClassicInvoiceList, fleetClassicQueue,
  invoiceFile, requireClassicId } from './classic-data.js';
import { routeFleetWebRead, verifiedFleetWebRead } from './fleet-web-read.js';
import { fleetError } from './ledger.js';
import { fleetClassicAppointments } from './classic-maintenance.js';
import { fleetInvoiceRetryStatus, invoiceReason } from './invoice-retry.js';
import { documentQr } from './invoice-identity.js';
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
  const row = await db.prepare(`SELECT (SELECT MAX(cursor) FROM fleet_mutations) AS version
    FROM fleet_records s JOIN fleet_records b ON b.machine_id=s.machine_id
    WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0
      AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0`).bind(bikeId, entryId).first();
  if (!row) throw fleetError(404, 'invoice_target_missing');
  return { bikeId, entryId, version: row.version };
}

export async function classicInvoiceJobState(db, id, withHistory=false) {
  const job = await db.prepare(`SELECT j.status,j.reason,j.available_at,j.attempts,j.machine_id,j.service_id,j.invoice_id,j.input,i.data
    FROM fleet_invoice_jobs j LEFT JOIN fleet_records i ON i.kind='invoice' AND i.machine_id=j.machine_id
      AND i.service_id=j.service_id AND i.record_id=j.invoice_id AND i.deleted=0
    WHERE j.operation_id=? LIMIT 1`).bind(requireClassicId(id)).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  let invoice = job.data && {
    record_id: job.invoice_id, service_id: job.service_id, data: job.data
  };
  if (!invoice && job.status === 'already_confirmed') {
    const qr = documentQr(JSON.parse(job.input).qrValue);
    if (qr) {
      const {results}=await db.prepare(`SELECT record_id,service_id,data FROM fleet_records WHERE kind='invoice'
        AND machine_id=? AND service_id=? AND deleted=0 AND json_extract(data,'$.qrUrl')=?
        AND COALESCE(json_extract(data,'$.reviewedAt'),'')<>'' LIMIT 2`).bind(job.machine_id,job.service_id,qr).all();
      if (results.length===1) invoice=results[0];
    }
  }
  const attachment = invoice && invoiceFile(job.machine_id,invoice,false);
  const {results}=withHistory?await db.prepare(`SELECT generation,started_at AS startedAt,finished_at AS finishedAt,status,reason
    FROM fleet_invoice_attempts WHERE operation_id=? ORDER BY generation DESC,started_at DESC LIMIT 20`).bind(id).all():{results:[]};
  const state={jobId:id,queueStatus:job.status,reason:job.reason,attempts:job.attempts,
    ...(withHistory?{history:results.map(attempt=>({...attempt,message:invoiceReason(attempt.reason)}))}:{})};
  if (attachment) return {...state,status:'completed',progress:100,attachment};
  if (['review','already_confirmed','completed'].includes(job.status)) {
    return {...state,status:'error',error:invoiceReason(job.reason||'unverified')};
  }
  return {...state,status:'processing',progress:0,
    stage:invoiceReason(job.reason)||(job.status==='running'?'Ανάγνωση τιμολογίου':'Στην ουρά'),
    ...(job.status==='queued'&&job.reason?{retryAt:job.available_at}:{})};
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
  if (!url.pathname.startsWith(prefix) || env.FLEET_CLASSIC_UI !== '1' || env.FLEET_WEB_READ_ENABLED !== '1') return null;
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
  if (path === 'admin/service-documents/retry-batch') return respond({batch:await fleetInvoiceRetryStatus(db,params.get('id'))});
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
    return respond(classicBikeView(await fleetClassicBike(db, params.get('id'), view !== 'history'), view));
  }
  if (path === 'service-documents/target') return respond(await targetProof(db, params));
  return respond(await classicInvoiceJobState(db, decode(path.slice((filePrefix + 'jobs/').length)),params.get('history')==='1'));
}
