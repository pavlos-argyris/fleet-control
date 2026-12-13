import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { complianceSyncEnabled } from '../shared/features.js';
import { fleetError, MAX_BYTES, readBody } from '../shared/protocol.js';
import { readVerifiedFolderPdf } from '../documents/folder-storage.js';
import { SHA256_PATTERN } from '../documents/folder-validation.js';

const encoder = new TextEncoder();
const PAGE_SIZE = 24;
const PREFIX = '/api/fleet-sync/v1/compliance-';

export const COMPLIANCE_SYNC_ROUTES = new Map([
  [PREFIX + 'state', 'GET'],
  [PREFIX + 'delta', 'GET'],
  [PREFIX + 'document', 'GET'],
  [PREFIX + 'ack', 'POST']
]);

export function isComplianceSyncRoute(pathname) {
  return COMPLIANCE_SYNC_ROUTES.has(pathname);
}

export async function routeComplianceSync(request, env, credential, epoch, respond) {
  const url = new URL(request.url);
  const method = COMPLIANCE_SYNC_ROUTES.get(url.pathname);
  if (!method) return null;
  if (!complianceSyncEnabled(env)) return respond({ error: 'unavailable' }, 404);
  if (request.method !== method) throw fleetError(405, 'method_not_allowed');

  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);
  if (url.pathname === PREFIX + 'state') {
    const [headRow, ackRow, countRow] = await db.batch([
      db.prepare('SELECT COALESCE(MAX(cursor), 0) AS headCursor FROM fleet_compliance_journal'),
      db.prepare('SELECT acked_cursor AS ackedCursor, acked_at AS ackedAt, credential_id AS credentialId FROM fleet_compliance_sync_ack WHERE id=1 AND epoch=?').bind(epoch),
      db.prepare('SELECT count(*) AS total FROM fleet_compliance_journal')
    ]);
    return respond({
      epoch,
      schemaVersion: 1,
      headCursor: headRow.results[0]?.headCursor ?? 0,
      ackedCursor: ackRow.results[0]?.ackedCursor ?? 0,
      ackedAt: ackRow.results[0]?.ackedAt ?? null,
      credentialId: ackRow.results[0]?.credentialId ?? null,
      totalJournalEntries: countRow.results[0]?.total ?? 0
    });
  }

  if (url.pathname === PREFIX + 'delta') {
    const value = url.searchParams.get('cursor') ?? '0';
    const cursor = Number(value);
    if (!/^\d{1,16}$/.test(value) || !Number.isSafeInteger(cursor) || cursor < 0) {
      throw fleetError(400, 'invalid_cursor');
    }
    const [head, page] = await db.batch([
      db.prepare('SELECT COALESCE(MAX(cursor), 0) AS value FROM fleet_compliance_journal'),
      db.prepare(
        `SELECT cursor, operation_id AS operationId, fingerprint, domain, entity_type AS entityType,
                machine_id AS machineId, record_id AS recordId, revision, archived,
                before_data AS beforeData, data, sha256, committed_at AS committedAt
         FROM fleet_compliance_journal WHERE cursor > ? ORDER BY cursor LIMIT ?`
      ).bind(cursor, PAGE_SIZE)
    ]);
    const end = head.results[0]?.value ?? 0;
    if (cursor > end) throw fleetError(409, 'cursor_ahead');
    const changes = [];
    let size = 0;
    for (const row of page.results) {
      size += encoder.encode(row.data || '').byteLength + encoder.encode(row.beforeData || '').byteLength + 1024;
      if (changes.length && size > MAX_BYTES) break;
      changes.push({
        cursor: row.cursor,
        operationId: row.operationId,
        fingerprint: row.fingerprint,
        domain: row.domain,
        entityType: row.entityType,
        machineId: row.machineId,
        recordId: row.recordId,
        revision: row.revision,
        archived: Boolean(row.archived),
        before: row.beforeData === null ? null : JSON.parse(row.beforeData),
        data: JSON.parse(row.data),
        sha256: row.sha256 || null,
        committedAt: row.committedAt
      });
    }
    const nextCursor = changes.at(-1)?.cursor ?? cursor;
    return respond({ epoch, changes, nextCursor, hasMore: nextCursor < end });
  }

  if (url.pathname === PREFIX + 'document') {
    const sha256 = (url.searchParams.get('sha256') || '').trim().toLowerCase();
    if (!SHA256_PATTERN.test(sha256)) throw fleetError(400, 'invalid_document_sha256');
    const referenced = await db.prepare(
      `SELECT d.size_bytes AS sizeBytes, d.original_filename AS filename
       FROM fleet_documents d WHERE d.sha256=?
       UNION ALL
       SELECT b.size_bytes AS sizeBytes, 'compliance-document.pdf' AS filename
       FROM fleet_compliance_journal j
       JOIN fleet_document_blobs b ON b.sha256=j.sha256
       WHERE j.sha256=?
       LIMIT 1`
    ).bind(sha256, sha256).first();
    if (!referenced) throw fleetError(404, 'compliance_document_unreferenced');
    return readVerifiedFolderPdf(env, sha256, referenced.sizeBytes, {
      disposition: 'attachment',
      filename: referenced.filename || 'document.pdf'
    });
  }

  if (url.pathname === PREFIX + 'ack') {
    if (credential.scope !== 'sync-read-write') throw fleetError(403, 'sync_write_scope_required');
    const body = await readBody(request);
    const ackCursor = body?.cursor;
    if (!Number.isSafeInteger(ackCursor) || ackCursor < 0) throw fleetError(400, 'invalid_cursor');
    const head = await db.prepare('SELECT COALESCE(MAX(cursor), 0) AS value FROM fleet_compliance_journal').first();
    const headCursor = head?.value ?? 0;
    if (ackCursor > headCursor) throw fleetError(409, 'cursor_ahead');
    const now = Date.now();
    await db.prepare(
      `INSERT INTO fleet_compliance_sync_ack(id, epoch, credential_id, acked_cursor, acked_at)
       VALUES(1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         epoch = excluded.epoch,
         credential_id = excluded.credential_id,
         acked_cursor = CASE
           WHEN fleet_compliance_sync_ack.epoch = excluded.epoch
           THEN MAX(fleet_compliance_sync_ack.acked_cursor, excluded.acked_cursor)
           ELSE excluded.acked_cursor
         END,
         acked_at = excluded.acked_at`
    ).bind(epoch, credential.id, ackCursor, now).run();
    const saved = await db.prepare('SELECT epoch, acked_cursor AS ackedCursor, acked_at AS ackedAt FROM fleet_compliance_sync_ack WHERE id=1').first();
    return respond({ acked: true, ...saved });
  }

  return null;
}
