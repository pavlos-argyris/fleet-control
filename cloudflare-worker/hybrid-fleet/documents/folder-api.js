import { digitalFolderEnabled, digitalFolderWritesEnabled } from '../shared/features.js';
import { fleetError, readBody } from '../shared/protocol.js';
import { requireFleetWorkspaceWrite, verifiedFleetWebRead } from '../auth/web-access.js';
import { parseMultipartPdfUpload } from './folder-validation.js';
import {
  archiveFolderDocument,
  createFolderDocument,
  getDocumentWithHistory,
  listMachineDocuments,
  readVerifiedFolderPdf,
  requireActiveMachine,
  restoreFolderDocument,
  updateFolderDocument
} from './folder-storage.js';

const prefix = '/api/fleet-web/v1/folder/documents';

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw fleetError(400, 'invalid_fleet_target');
  }
}

export async function routeFleetDocuments(request, env, respond) {
  const url = new URL(request.url);
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return null;
  if (!digitalFolderEnabled(env)) return respond({ error: 'unavailable' }, 404);

  const db = env.FLEET_DB;
  const tail = url.pathname === prefix ? '' : url.pathname.slice(prefix.length + 1);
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
