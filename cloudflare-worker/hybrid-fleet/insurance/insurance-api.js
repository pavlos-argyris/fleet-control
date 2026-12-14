import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { insuranceEnabled, insuranceWritesEnabled, notificationsEnabled } from '../shared/features.js';
import { fleetError, readBody } from '../shared/protocol.js';
import { requireFleetWorkspaceWrite, verifiedFleetWebRead } from '../auth/web-access.js';
import { parseMultipartPdfUpload } from '../documents/folder-validation.js';
import { r2KeyForSha256, requireActiveMachine } from '../documents/folder-storage.js';
import { reconcileAndDispatchNotifications } from '../notifications/obligations-engine.js';
import { extractInsuranceFromPdfBytes } from './insurance-extract.js';
import {
  archiveInsurancePolicy,
  createInsurancePolicy,
  getInsuranceFleetSummary,
  getInsurancePolicyDetail,
  listMachineInsurance,
  updateInsurancePolicy
} from './insurance-store.js';

const prefix = '/api/fleet-web/v1/insurance';

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw fleetError(400, 'invalid_fleet_target');
  }
}

export async function routeFleetInsurance(request, env, respond) {
  const url = new URL(request.url);
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return null;
  if (!insuranceEnabled(env)) return respond({ error: 'unavailable' }, 404);

  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);
  const tail = url.pathname === prefix ? '' : url.pathname.slice(prefix.length + 1);
  const parts = tail ? tail.split('/').map(decodeSegment) : [];

  if (request.method === 'GET') {
    await verifiedFleetWebRead(request, env);
    if (parts.length === 1 && parts[0] === 'summary') {
      const statusFilter = url.searchParams.get('status') || '';
      return respond(await getInsuranceFleetSummary(db, { statusFilter }));
    }
    if (parts.length === 0) {
      const machineId = url.searchParams.get('machineId') || '';
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      return respond(await listMachineInsurance(db, machineId, { includeArchived }));
    }
    if (parts.length === 1) {
      return respond(await getInsurancePolicyDetail(db, parts[0]));
    }
    throw fleetError(404, 'unavailable');
  }

  if (request.method === 'POST' || request.method === 'PATCH') {
    if (!insuranceWritesEnabled(env)) return respond({ error: 'unavailable' }, 404);
    const auth = await requireFleetWorkspaceWrite(request, env);
    const notifyHook = notificationsEnabled(env)
      ? (e, mId) => reconcileAndDispatchNotifications(e, { triggerSource: 'write_hook', machineId: mId })
      : null;

    if (request.method === 'POST' && parts.length === 1 && parts[0] === 'extract') {
      const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
      if (contentType.includes('multipart/form-data')) {
        const { bytes, fields } = await parseMultipartPdfUpload(request);
        const machine = await requireActiveMachine(db, fields.machineId || '');
        return respond(await extractInsuranceFromPdfBytes(bytes, machine.data, {
          env,
          ocrText: fields.ocrText || ''
        }));
      }
      const body = await readBody(request);
      const machine = await requireActiveMachine(db, body?.machineId || '');
      const doc = body?.documentId
        ? await db.prepare('SELECT sha256 FROM fleet_documents WHERE id=? AND machine_id=?').bind(body.documentId, machine.machineId).first()
        : null;
      if (!doc) throw fleetError(404, 'document_not_found');
      const r2Obj = await env.FLEET_DOCUMENTS?.get(r2KeyForSha256(doc.sha256));
      if (!r2Obj || r2Obj.checksums?.toJSON()?.sha256 !== doc.sha256) {
        await r2Obj?.body?.cancel?.().catch(() => {});
        throw fleetError(503, 'document_not_verified');
      }
      const bytes = new Uint8Array(await r2Obj.arrayBuffer());
      return respond(await extractInsuranceFromPdfBytes(bytes, machine.data, {
        env,
        sha256: doc.sha256,
        ocrText: body?.ocrText || ''
      }));
    }

    if (request.method === 'POST' && parts.length === 0) {
      const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
      if (contentType.includes('multipart/form-data')) {
        const { bytes, filename, fields } = await parseMultipartPdfUpload(request);
        let manualFields = {};
        if (fields.manualFields) {
          try { manualFields = JSON.parse(fields.manualFields); } catch { throw fleetError(400, 'invalid_manual_fields'); }
        }
        const costCents = fields.costCents !== undefined && fields.costCents !== '' ? Number(fields.costCents) : null;
        const result = await createInsurancePolicy(env, auth, {
          operationId: fields.operationId,
          policyId: fields.policyId,
          machineId: fields.machineId,
          insurer: fields.insurer || '',
          policyNumber: fields.policyNumber || '',
          plateOnPolicy: fields.plateOnPolicy || '',
          startDate: fields.startDate,
          startTime: fields.startTime || '',
          endDate: fields.endDate,
          endTime: fields.endTime || '',
          costCents,
          notes: fields.notes || '',
          extractionStatus: fields.extractionStatus || 'manual',
          manualFields,
          expectedSha256: fields.sha256 || '',
          originalFilename: fields.originalFilename || filename,
          documentTitle: fields.documentTitle || '',
          bytes
        }, notifyHook);
        return respond(result, result.replayed ? 200 : 201);
      }
      const body = await readBody(request);
      const result = await createInsurancePolicy(env, auth, { ...(body ?? {}), bytes: undefined }, notifyHook);
      return respond(result, result.replayed ? 200 : 201);
    }

    if (request.method === 'PATCH' && parts.length === 1) {
      const body = await readBody(request);
      return respond(await updateInsurancePolicy(env, auth, parts[0], body, notifyHook));
    }

    if (request.method === 'POST' && parts.length === 2 && parts[1] === 'archive') {
      const body = await readBody(request);
      return respond(await archiveInsurancePolicy(env, auth, parts[0], body, notifyHook));
    }

    throw fleetError(404, 'unavailable');
  }

  throw fleetError(405, 'method_not_allowed');
}
