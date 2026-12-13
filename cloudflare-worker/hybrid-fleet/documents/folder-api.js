import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { digitalFolderEnabled, digitalFolderWritesEnabled } from '../shared/features.js';
import { fleetError, readBody } from '../shared/protocol.js';
import { requireFleetWorkspaceWrite, verifiedFleetWebRead } from '../auth/web-access.js';
import { getFleetFolderCompleteness } from './folder-completeness.js';
import { parseMultipartPdfUpload } from './folder-validation.js';
import { extractRegistrationFromPdf } from './registration-extract.js';
import { getVehicleProfile, saveVehicleProfile, saveVehiclePurchase } from './vehicle-profile.js';
import {
  archiveFolderDocument,
  createFolderDocument,
  getDocumentWithHistory,
  listMachineDocuments,
  r2KeyForSha256,
  readVerifiedFolderPdf,
  requireActiveMachine,
  restoreFolderDocument,
  updateFolderDocument
} from './folder-storage.js';

const docsPrefix = '/api/fleet-web/v1/folder/documents';
const completenessRoute = '/api/fleet-web/v1/folder/completeness';
const vehiclesPrefix = '/api/fleet-web/v1/vehicles/';

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw fleetError(400, 'invalid_fleet_target');
  }
}

export async function routeFleetDocuments(request, env, respond) {
  const url = new URL(request.url);
  const isDocs = url.pathname === docsPrefix || url.pathname.startsWith(docsPrefix + '/');
  const isCompleteness = url.pathname === completenessRoute;
  const isVehicles = url.pathname.startsWith(vehiclesPrefix);

  if (!isDocs && !isCompleteness && !isVehicles) return null;
  if (!digitalFolderEnabled(env)) return respond({ error: 'unavailable' }, 404);

  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);

  if (isCompleteness) {
    if (request.method !== 'GET') throw fleetError(405, 'method_not_allowed');
    await verifiedFleetWebRead(request, env);
    const filter = url.searchParams.get('filter') || 'all';
    return respond(await getFleetFolderCompleteness(db, { filter }));
  }

  if (isVehicles) {
    const parts = url.pathname.slice(vehiclesPrefix.length).split('/').map(decodeSegment);
    if (parts.length < 2) return null;
    const machineId = parts[0];
    const sub = parts.slice(1).join('/');
    if (!['profile', 'registration/extract', 'purchase'].includes(sub)) return null;

    if (request.method === 'GET' && sub === 'profile') {
      await verifiedFleetWebRead(request, env);
      return respond(await getVehicleProfile(db, machineId));
    }

    if (['POST', 'PUT'].includes(request.method)) {
      if (!digitalFolderWritesEnabled(env)) return respond({ error: 'unavailable' }, 404);
      const auth = await requireFleetWorkspaceWrite(request, env);

      if (request.method === 'POST' && sub === 'registration/extract') {
        const machine = await requireActiveMachine(db, machineId);
        const current = await getVehicleProfile(db, machineId);
        const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
        if (contentType.includes('multipart/form-data')) {
          const { bytes, fields } = await parseMultipartPdfUpload(request);
          return respond(await extractRegistrationFromPdf(env, bytes, machine.data, current.profile, {
            ocrText: fields.ocrText || ''
          }));
        }
        const body = await readBody(request);
        const docId = body?.documentId || body?.existingDocumentId;
        if (!docId) throw fleetError(400, 'missing_pdf_file');
        const doc = await db.prepare('SELECT sha256 FROM fleet_documents WHERE id=? AND machine_id=?')
          .bind(docId, machine.machineId).first();
        if (!doc) throw fleetError(404, 'document_not_found');
        const r2Obj = await env.FLEET_DOCUMENTS?.get(r2KeyForSha256(doc.sha256));
        if (!r2Obj || r2Obj.checksums?.toJSON()?.sha256 !== doc.sha256) {
          await r2Obj?.body?.cancel?.().catch(() => {});
          throw fleetError(503, 'document_not_verified');
        }
        const bytes = new Uint8Array(await r2Obj.arrayBuffer());
        return respond(await extractRegistrationFromPdf(env, bytes, machine.data, current.profile, {
          sha256: doc.sha256,
          ocrText: body?.ocrText || ''
        }));
      }

      if (request.method === 'POST' && sub === 'profile') {
        const body = await readBody(request);
        return respond(await saveVehicleProfile(env, auth, machineId, body));
      }

      if (request.method === 'PUT' && sub === 'purchase') {
        const body = await readBody(request);
        return respond(await saveVehiclePurchase(env, auth, machineId, body));
      }
    }

    throw fleetError(405, 'method_not_allowed');
  }

  const tail = url.pathname === docsPrefix ? '' : url.pathname.slice(docsPrefix.length + 1);
  const parts = tail ? tail.split('/').map(decodeSegment) : [];

  if (request.method === 'GET') {
    await verifiedFleetWebRead(request, env);
    if (parts.length === 0) {
      const machineId = url.searchParams.get('machineId') || '';
      const category = url.searchParams.get('category') || '';
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      const limit = Number(url.searchParams.get('limit') || 32);
      const offset = Number(url.searchParams.get('offset') || 0);
      return respond(await listMachineDocuments(db, machineId, { category, includeArchived, limit, offset }));
    }
    if (parts.length === 1) {
      return respond(await getDocumentWithHistory(db, parts[0]));
    }
    if (parts.length === 2 && (parts[1] === 'view' || parts[1] === 'download')) {
      const { document } = await getDocumentWithHistory(db, parts[0]);
      await requireActiveMachine(db, document.machineId);
      return readVerifiedFolderPdf(env, document.sha256, document.sizeBytes, {
        disposition: parts[1] === 'view' ? 'inline' : 'attachment',
        filename: document.originalFilename
      });
    }
    throw fleetError(404, 'unavailable');
  }

  if (request.method === 'POST' || request.method === 'PATCH') {
    if (!digitalFolderWritesEnabled(env)) return respond({ error: 'unavailable' }, 404);
    const auth = await requireFleetWorkspaceWrite(request, env);

    if (request.method === 'POST' && parts.length === 0) {
      const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
      if (contentType.includes('multipart/form-data')) {
        const { bytes, filename, fields } = await parseMultipartPdfUpload(request);
        const result = await createFolderDocument(env, auth, {
          operationId: fields.operationId,
          documentId: fields.documentId,
          machineId: fields.machineId,
          category: fields.category,
          title: fields.title,
          documentDate: fields.documentDate || '',
          notes: fields.notes || '',
          originalFilename: fields.originalFilename || filename,
          expectedSha256: fields.sha256 || '',
          bytes,
          sourceModule: 'folder'
        });
        return respond(result, result.replayed ? 200 : 201);
      }
      const body = await readBody(request);
      const result = await createFolderDocument(env, auth, {
        ...(body ?? {}),
        bytes: undefined,
        sourceModule: 'folder'
      });
      return respond(result, result.replayed ? 200 : 201);
    }

    if (request.method === 'PATCH' && parts.length === 1) {
      const body = await readBody(request);
      return respond(await updateFolderDocument(env, auth, parts[0], body));
    }

    if (request.method === 'POST' && parts.length === 2 && parts[1] === 'archive') {
      const body = await readBody(request);
      return respond(await archiveFolderDocument(env, auth, parts[0], body));
    }

    if (request.method === 'POST' && parts.length === 2 && parts[1] === 'restore') {
      const body = await readBody(request);
      return respond(await restoreFolderDocument(env, auth, parts[0], body));
    }
    throw fleetError(404, 'unavailable');
  }

  throw fleetError(405, 'method_not_allowed');
}
