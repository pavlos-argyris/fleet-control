import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { kteoEnabled, kteoWritesEnabled, notificationsEnabled } from '../shared/features.js';
import { fleetError, readBody } from '../shared/protocol.js';
import { requireFleetWorkspaceWrite, verifiedFleetWebRead } from '../auth/web-access.js';
import { parseMultipartPdfUpload } from '../documents/folder-validation.js';
import { r2KeyForSha256, requireActiveMachine } from '../documents/folder-storage.js';
import { reconcileAndDispatchNotifications } from '../notifications/obligations-engine.js';
import { extractKteoFromPdfBytes } from './kteo-extract.js';
import {
  archiveKteoRecord,
  createKteoRecord,
  getKteoFleetSummary,
  getKteoRecordDetail,
  listMachineKteo,
  setKteoRequirement,
  updateKteoRecord
} from './kteo-store.js';

const prefix = '/api/fleet-web/v1/kteo';

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw fleetError(400, 'invalid_fleet_target');
  }
}

export async function routeFleetKteo(request, env, respond) {
  const url = new URL(request.url);
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return null;
  if (!kteoEnabled(env)) return respond({ error: 'unavailable' }, 404);

  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);
  const tail = url.pathname === prefix ? '' : url.pathname.slice(prefix.length + 1);
  const parts = tail ? tail.split('/').map(decodeSegment) : [];

  if (request.method === 'GET') {
    await verifiedFleetWebRead(request, env);
    if (parts.length === 1 && parts[0] === 'summary') {
      const statusFilter = url.searchParams.get('status') || '';
      return respond(await getKteoFleetSummary(db, { statusFilter }));
    }
    if (parts.length === 0) {
      const machineId = url.searchParams.get('machineId') || '';
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      return respond(await listMachineKteo(db, machineId, { includeArchived }));
    }
    if (parts.length === 1) {
      return respond(await getKteoRecordDetail(db, parts[0]));
    }
    throw fleetError(404, 'unavailable');
  }

  if (['POST', 'PATCH', 'PUT'].includes(request.method)) {
    if (!kteoWritesEnabled(env)) return respond({ error: 'unavailable' }, 404);
    const auth = await requireFleetWorkspaceWrite(request, env);
    const notifyHook = notificationsEnabled(env)
      ? (e, mId) => reconcileAndDispatchNotifications(e, { triggerSource: 'write_hook', machineId: mId })
      : null;

    if (request.method === 'PUT' && parts.length === 1 && parts[0] === 'requirement') {
      const body = await readBody(request);
      return respond(await setKteoRequirement(env, auth, body, notifyHook));
    }

    if (request.method === 'POST' && parts.length === 1 && parts[0] === 'extract') {
      const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
      if (contentType.includes('multipart/form-data')) {
        const { bytes, fields } = await parseMultipartPdfUpload(request);
        const machine = await requireActiveMachine(db, fields.machineId || '');
        return respond(await extractKteoFromPdfBytes(bytes, machine.data, {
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
      return respond(await extractKteoFromPdfBytes(bytes, machine.data, {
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
        const result = await createKteoRecord(env, auth, {
          operationId: fields.operationId,
          recordId: fields.recordId,
          machineId: fields.machineId,
          inspectionDate: fields.inspectionDate,
          nextDueDate: fields.nextDueDate || null,
          resultStatus: fields.resultStatus || 'passed',
          stationName: fields.stationName || '',
          certificateNumber: fields.certificateNumber || '',
          plateOnDocument: fields.plateOnDocument || '',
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
      const result = await createKteoRecord(env, auth, { ...(body ?? {}), bytes: undefined }, notifyHook);
      return respond(result, result.replayed ? 200 : 201);
    }

    if (request.method === 'PATCH' && parts.length === 1) {
      const body = await readBody(request);
      return respond(await updateKteoRecord(env, auth, parts[0], body, notifyHook));
    }

    if (request.method === 'POST' && parts.length === 2 && parts[1] === 'archive') {
      const body = await readBody(request);
      return respond(await archiveKteoRecord(env, auth, parts[0], body, notifyHook));
    }

    throw fleetError(404, 'unavailable');
  }

  throw fleetError(405, 'method_not_allowed');
}
