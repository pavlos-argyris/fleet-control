import { stableReviewJson } from '../../src/invoice-review-store.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetError, sha256, validFleetRecordId, validOperationId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import {
  contentDispositionHeader,
  isValidIsoDate,
  MAX_DOCUMENT_BYTES,
  normalizeBoundedText,
  requireCategory,
  sanitizeFilename,
  SHA256_PATTERN,
  SOURCE_MODULES,
  validatePdfBytes,
  verifyPdfDigest
} from './folder-validation.js';

const PAGE_LIMIT = 50;

export function r2KeyForSha256(hash) {
  return 'sha256/' + hash;
}

export async function requireActiveMachine(db, machineId) {
  if (!validFleetRecordId(machineId)) throw fleetError(400, 'invalid_fleet_target');
  const row = await db.prepare(
    `SELECT record_id, data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0`
  ).bind(machineId, machineId).first();
  if (!row) throw fleetError(404, 'fleet_machine_missing');
  return { machineId: row.record_id, data: JSON.parse(row.data) };
}

export async function storeVerifiedPdfBlob(env, bytes, { expectedSha256 } = {}) {
  validatePdfBytes(bytes);
  const hash = await verifyPdfDigest(bytes, expectedSha256);
  if (!env.FLEET_DOCUMENTS) throw fleetError(503, 'private_documents_unavailable');
  const r2Key = r2KeyForSha256(hash);
  const stored = await env.FLEET_DOCUMENTS.put(r2Key, bytes, {
    sha256: hash,
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'application/pdf' }
  });
  const object = stored || await env.FLEET_DOCUMENTS.head(r2Key);
  if (!object || object.size !== bytes.byteLength || object.checksums?.toJSON()?.sha256 !== hash) {
    throw fleetError(503, 'document_not_durable');
  }
  return {
    sha256: hash,
    r2Key,
    sizeBytes: bytes.byteLength,
    contentType: 'application/pdf',
    deduplicated: !stored
  };
}

export async function readVerifiedFolderPdf(env, hash, expectedSize = null, { disposition = 'attachment', filename = 'document.pdf' } = {}) {
  if (!SHA256_PATTERN.test(hash || '')) throw fleetError(400, 'invalid_document_sha256');
  if (!env.FLEET_DOCUMENTS) throw fleetError(503, 'private_documents_unavailable');
  const object = await env.FLEET_DOCUMENTS.get(r2KeyForSha256(hash));
  if (!object || object.size <= 0 || object.size > MAX_DOCUMENT_BYTES ||
      object.checksums?.toJSON()?.sha256 !== hash ||
      (expectedSize !== null && object.size !== expectedSize)) {
    await object?.body?.cancel?.().catch(() => {});
    throw fleetError(503, 'document_not_verified');
  }
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': contentDispositionHeader(disposition, filename),
      'X-Fleet-Size': String(object.size),
      'X-Fleet-Sha256': hash,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': disposition === 'inline'
        ? "default-src 'none'; frame-ancestors 'self'"
        : "default-src 'none'; frame-ancestors 'none'"
    }
  });
}

export function serializeDocumentRow(row) {
  return {
    id: row.id,
    machineId: row.machine_id,
    category: row.category,
    title: row.title,
    documentDate: row.document_date || null,
    notes: row.notes || '',
    originalFilename: row.original_filename,
    sha256: row.sha256,
    sizeBytes: row.size_bytes,
    contentType: row.content_type,
    sourceModule: row.source_module,
    sourceRecordId: row.source_record_id || null,
    revision: row.revision,
    archived: Boolean(row.archived),
    archivedAt: row.archived_at || null,
    archivedReason: row.archived_reason || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    viewUrl: `/api/fleet-web/v1/folder/documents/${encodeURIComponent(row.id)}/view`,
    downloadUrl: `/api/fleet-web/v1/folder/documents/${encodeURIComponent(row.id)}/download`
  };
}

export async function readComplianceReceipt(db, opId) {
  return db.prepare('SELECT domain, fingerprint, response_json FROM fleet_compliance_requests WHERE operation_id=?')
    .bind(opId).first();
}

export function buildComplianceRequestAndJournalStmts(db, auth, {
  requestOpId,
  journalOpId,
  domain,
  entityType,
  machineId,
  recordId,
  revision,
  archived = 0,
  beforeData = null,
  data,
  docSha256 = '',
  fingerprint,
  responsePayload,
  nowIso,
  nowMs = Date.now()
}) {
  const responseJson = stableReviewJson(responsePayload);
  const dataJson = stableReviewJson(data);
  const beforeJson = beforeData === null ? null : stableReviewJson(beforeData);
  const gateParams = [auth.sessionHash, nowMs];
  return [
    db.prepare(
      `INSERT INTO fleet_compliance_requests(operation_id, domain, fingerprint, response_json, committed_at)
       SELECT ?, ?, ?, ?, ?
       WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
       ON CONFLICT(operation_id) DO NOTHING`
    ).bind(requestOpId, domain, fingerprint, responseJson, nowIso, ...gateParams),
    db.prepare(
      `INSERT INTO fleet_compliance_journal(
         operation_id, fingerprint, domain, entity_type, machine_id, record_id,
         revision, archived, before_data, data, sha256, committed_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM fleet_compliance_requests r
         WHERE r.operation_id=? AND r.fingerprint=?
       )
       ON CONFLICT(operation_id) DO NOTHING`
    ).bind(
      journalOpId, fingerprint, domain, entityType, machineId, recordId,
      revision, archived ? 1 : 0, beforeJson, dataJson, docSha256, nowIso,
      requestOpId, fingerprint
    )
  ];
}

export async function resolveBlobForCreate(env, machineId, { bytes, expectedSha256, existingDocumentId, existingSha256, originalFilename }) {
  const db = env.FLEET_DB;
  if (bytes instanceof Uint8Array) {
    const stored = await storeVerifiedPdfBlob(env, bytes, { expectedSha256 });
    return {
      ...stored,
      originalFilename: sanitizeFilename(originalFilename || 'document.pdf'),
      reusedExisting: stored.deduplicated
    };
  }
  if (existingDocumentId) {
    if (!validFleetRecordId(existingDocumentId)) throw fleetError(400, 'invalid_fleet_target');
    const existing = await db.prepare(
      `SELECT id, machine_id, original_filename, sha256, size_bytes, content_type
       FROM fleet_documents WHERE id=?`
    ).bind(existingDocumentId).first();
    if (!existing) throw fleetError(404, 'document_not_found');
    if (existing.machine_id !== machineId) throw fleetError(409, 'document_machine_mismatch');
    const blob = await db.prepare('SELECT sha256, r2_key, size_bytes, content_type FROM fleet_document_blobs WHERE sha256=?')
      .bind(existing.sha256).first();
    if (!blob) throw fleetError(409, 'document_blob_missing');
    return {
      sha256: blob.sha256,
      r2Key: blob.r2_key,
      sizeBytes: blob.size_bytes,
      contentType: blob.content_type,
      originalFilename: sanitizeFilename(originalFilename || existing.original_filename),
      reusedExisting: true
    };
  }
  if (existingSha256) {
    const normalized = String(existingSha256).trim().toLowerCase();
    if (!SHA256_PATTERN.test(normalized)) throw fleetError(400, 'invalid_document_sha256');
    const blob = await db.prepare('SELECT sha256, r2_key, size_bytes, content_type FROM fleet_document_blobs WHERE sha256=?')
      .bind(normalized).first();
    if (!blob) throw fleetError(404, 'document_blob_missing');
    return {
      sha256: blob.sha256,
      r2Key: blob.r2_key,
      sizeBytes: blob.size_bytes,
      contentType: blob.content_type,
      originalFilename: sanitizeFilename(originalFilename || 'document.pdf'),
      reusedExisting: true
    };
  }
  throw fleetError(400, 'missing_pdf_file');
}

export async function createFolderDocument(env, auth, input) {
  const db = env.FLEET_DB;
  const {
    operationId,
    documentId: requestedDocId,
    machineId,
    category,
    title: rawTitle,
    documentDate: rawDate = '',
    notes: rawNotes = '',
    originalFilename,
    bytes,
    expectedSha256,
    existingDocumentId,
    existingSha256,
    sourceModule = 'folder',
    sourceRecordId = ''
  } = input ?? {};

  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!SOURCE_MODULES.has(sourceModule)) throw fleetError(400, 'invalid_document_source');
  requireCategory(category);
  const title = normalizeBoundedText(rawTitle, 200, 'invalid_document_title');
  if (!title) throw fleetError(400, 'missing_document_title');
  const documentDate = rawDate ? String(rawDate).trim() : '';
  if (documentDate && !isValidIsoDate(documentDate)) throw fleetError(400, 'invalid_document_date');
  const notes = normalizeBoundedText(rawNotes, 4000, 'invalid_document_notes');
  if (sourceRecordId && !validFleetRecordId(sourceRecordId)) throw fleetError(400, 'invalid_fleet_target');
  await requireActiveMachine(db, machineId);

  const docId = requestedDocId && validFleetRecordId(requestedDocId) ? requestedDocId : crypto.randomUUID();
  const requestOpId = 'doc:' + operationId;
  if (requestedDocId) {
    if (!validFleetRecordId(requestedDocId)) throw fleetError(400, 'invalid_fleet_target');
    const priorDoc = await db.prepare('SELECT id FROM fleet_documents WHERE id=?').bind(docId).first();
    if (priorDoc && !(await readComplianceReceipt(db, requestOpId))) {
      throw fleetError(409, 'fleet_record_changed');
    }
  }
  const blobMeta = await resolveBlobForCreate(env, machineId, {
    bytes, expectedSha256, existingDocumentId, existingSha256, originalFilename
  });

  const fingerprint = await sha256(stableReviewJson({
    action: 'create',
    machineId,
    category,
    title,
    documentDate,
    notes,
    originalFilename: blobMeta.originalFilename,
    sha256: blobMeta.sha256,
    sizeBytes: blobMeta.sizeBytes,
    sourceModule,
    sourceRecordId
  }));

  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }

  const nowIso = new Date().toISOString();
  const docPayload = {
    id: docId,
    machineId,
    category,
    title,
    documentDate,
    notes,
    originalFilename: blobMeta.originalFilename,
    sha256: blobMeta.sha256,
    sizeBytes: blobMeta.sizeBytes,
    contentType: 'application/pdf',
    sourceModule,
    sourceRecordId,
    revision: 1,
    archived: false,
    archivedAt: null,
    archivedReason: '',
    createdAt: nowIso,
    updatedAt: nowIso
  };
  const responsePayload = {
    saved: true,
    replayed: false,
    deduplicatedBytes: blobMeta.reusedExisting,
    document: serializeDocumentRow({
      id: docId,
      machine_id: machineId,
      category,
      title,
      document_date: documentDate,
      notes,
      original_filename: blobMeta.originalFilename,
      sha256: blobMeta.sha256,
      size_bytes: blobMeta.sizeBytes,
      content_type: 'application/pdf',
      source_module: sourceModule,
      source_record_id: sourceRecordId,
      revision: 1,
      archived: 0,
      archived_at: null,
      archived_reason: '',
      created_at: nowIso,
      updated_at: nowIso
    })
  };

  const nowMs = Date.now();
  const gateParams = [auth.sessionHash, nowMs];
  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'document',
      entityType: 'document',
      machineId,
      recordId: docId,
      revision: 1,
      archived: 0,
      beforeData: null,
      data: docPayload,
      docSha256: blobMeta.sha256,
      fingerprint,
      responsePayload,
      nowIso,
      nowMs
    }),
    db.prepare(
      `INSERT INTO fleet_document_blobs(sha256, r2_key, size_bytes, content_type, created_at)
       SELECT ?, ?, ?, 'application/pdf', ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
       ON CONFLICT(sha256) DO NOTHING`
    ).bind(blobMeta.sha256, blobMeta.r2Key, blobMeta.sizeBytes, nowIso, requestOpId, fingerprint),
    db.prepare(
      `INSERT INTO fleet_documents(
         id, machine_id, category, title, document_date, notes, original_filename,
         sha256, size_bytes, content_type, source_module, source_record_id,
         revision, archived, archived_at, archived_reason, created_at, updated_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'application/pdf', ?, ?, 1, 0, NULL, '', ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0)
       ON CONFLICT(id) DO NOTHING`
    ).bind(
      docId, machineId, category, title, documentDate, notes, blobMeta.originalFilename,
      blobMeta.sha256, blobMeta.sizeBytes, sourceModule, sourceRecordId, nowIso, nowIso,
      requestOpId, fingerprint, machineId, machineId
    ),
    db.prepare(
      `INSERT INTO fleet_document_history(
         document_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, 1, ?, ?, NULL, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_documents WHERE id=? AND revision=1)`
    ).bind(
      docId, machineId, blobMeta.reusedExisting ? 'linked' : 'created', operationId,
      stableReviewJson(docPayload), nowIso, requestOpId, fingerprint, docId
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_ownership_not_verified');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes };
}

export async function updateFolderDocument(env, auth, documentId, input) {
  const db = env.FLEET_DB;
  if (!validFleetRecordId(documentId)) throw fleetError(400, 'invalid_fleet_target');
  const { operationId, expectedRevision, category, title, documentDate, notes } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fleetError(400, 'invalid_expected_revision');

  const existing = await db.prepare('SELECT * FROM fleet_documents WHERE id=?').bind(documentId).first();
  if (!existing) throw fleetError(404, 'document_not_found');

  const nextCategory = category !== undefined ? requireCategory(category) : existing.category;
  const nextTitle = title !== undefined ? normalizeBoundedText(title, 200, 'invalid_document_title') : existing.title;
  if (!nextTitle) throw fleetError(400, 'missing_document_title');
  let nextDate = existing.document_date;
  if (documentDate !== undefined) {
    nextDate = documentDate ? String(documentDate).trim() : '';
    if (nextDate && !isValidIsoDate(nextDate)) throw fleetError(400, 'invalid_document_date');
  }
  const nextNotes = notes !== undefined ? normalizeBoundedText(notes, 4000, 'invalid_document_notes') : existing.notes;

  const requestOpId = 'doc:' + operationId;
  const fingerprint = await sha256(stableReviewJson({
    action: 'update',
    documentId,
    expectedRevision,
    category: nextCategory,
    title: nextTitle,
    documentDate: nextDate,
    notes: nextNotes
  }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }
  if (existing.revision !== expectedRevision) throw fleetError(409, 'fleet_record_changed');

  const nowIso = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const beforeSerialized = serializeDocumentRow(existing);
  const updatedRow = {
    ...existing,
    category: nextCategory,
    title: nextTitle,
    document_date: nextDate,
    notes: nextNotes,
    revision: nextRevision,
    updated_at: nowIso
  };
  const afterSerialized = serializeDocumentRow(updatedRow);
  const responsePayload = { saved: true, replayed: false, document: afterSerialized };

  const nowMs = Date.now();
  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'document',
      entityType: 'document',
      machineId: existing.machine_id,
      recordId: documentId,
      revision: nextRevision,
      archived: existing.archived,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: existing.sha256,
      fingerprint,
      responsePayload,
      nowIso,
      nowMs
    }),
    db.prepare(
      `UPDATE fleet_documents
       SET category=?, title=?, document_date=?, notes=?, revision=?, updated_at=?
       WHERE id=? AND revision=?
         AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
    ).bind(nextCategory, nextTitle, nextDate, nextNotes, nextRevision, nowIso, documentId, expectedRevision, requestOpId, fingerprint),
    db.prepare(
      `INSERT INTO fleet_document_history(
         document_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, ?, 'updated', ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_documents WHERE id=? AND revision=?)`
    ).bind(
      documentId, existing.machine_id, nextRevision, operationId,
      stableReviewJson(beforeSerialized), stableReviewJson(afterSerialized), nowIso,
      requestOpId, fingerprint, documentId, nextRevision
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes };
}

async function setArchiveState(env, auth, documentId, input, targetArchived) {
  const db = env.FLEET_DB;
  if (!validFleetRecordId(documentId)) throw fleetError(400, 'invalid_fleet_target');
  const { operationId, expectedRevision, reason = '' } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fleetError(400, 'invalid_expected_revision');
  const safeReason = normalizeBoundedText(reason, 500, 'invalid_document_reason');

  const existing = await db.prepare('SELECT * FROM fleet_documents WHERE id=?').bind(documentId).first();
  if (!existing) throw fleetError(404, 'document_not_found');

  const action = targetArchived ? 'archived' : 'restored';
  const requestOpId = 'doc:' + operationId;
  const fingerprint = await sha256(stableReviewJson({
    action,
    documentId,
    expectedRevision,
    reason: safeReason
  }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }
  if (existing.revision !== expectedRevision) throw fleetError(409, 'fleet_record_changed');
  if (Boolean(existing.archived) === Boolean(targetArchived)) {
    throw fleetError(409, targetArchived ? 'document_already_archived' : 'document_not_archived');
  }

  const nowIso = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const beforeSerialized = serializeDocumentRow(existing);
  const updatedRow = {
    ...existing,
    archived: targetArchived ? 1 : 0,
    archived_at: targetArchived ? nowIso : null,
    archived_reason: targetArchived ? safeReason : '',
    revision: nextRevision,
    updated_at: nowIso
  };
  const afterSerialized = serializeDocumentRow(updatedRow);
  const responsePayload = { saved: true, replayed: false, document: afterSerialized };

  const nowMs = Date.now();
  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'document',
      entityType: 'document',
      machineId: existing.machine_id,
      recordId: documentId,
      revision: nextRevision,
      archived: targetArchived ? 1 : 0,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: existing.sha256,
      fingerprint,
      responsePayload,
      nowIso,
      nowMs
    }),
    db.prepare(
      `UPDATE fleet_documents
       SET archived=?, archived_at=?, archived_reason=?, revision=?, updated_at=?
       WHERE id=? AND revision=?
         AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
    ).bind(
      targetArchived ? 1 : 0, targetArchived ? nowIso : null, targetArchived ? safeReason : '',
      nextRevision, nowIso, documentId, expectedRevision, requestOpId, fingerprint
    ),
    db.prepare(
      `INSERT INTO fleet_document_history(
         document_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_documents WHERE id=? AND revision=?)`
    ).bind(
      documentId, existing.machine_id, nextRevision, action, operationId,
      stableReviewJson(beforeSerialized), stableReviewJson(afterSerialized), nowIso,
      requestOpId, fingerprint, documentId, nextRevision
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes };
}

export const archiveFolderDocument = (env, auth, documentId, input) => setArchiveState(env, auth, documentId, input, true);
export const restoreFolderDocument = (env, auth, documentId, input) => setArchiveState(env, auth, documentId, input, false);

export async function listMachineDocuments(db, machineId, { category = '', includeArchived = false, limit = 32, offset = 0 } = {}) {
  await requireActiveMachine(db, machineId);
  if (category) requireCategory(category);
  const boundedLimit = Math.min(Math.max(Number(limit) || 32, 1), PAGE_LIMIT);
  const boundedOffset = Math.max(Number(offset) || 0, 0);

  const clauses = ['machine_id=?'];
  const binds = [machineId];
  if (!includeArchived) clauses.push('archived=0');
  if (category) {
    clauses.push('category=?');
    binds.push(category);
  }
  const where = clauses.join(' AND ');
  const { results } = await db.prepare(
    `SELECT * FROM fleet_documents WHERE ${where}
     ORDER BY document_date DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`
  ).bind(...binds, boundedLimit + 1, boundedOffset).all();

  const summaryRows = await db.prepare(
    `SELECT category, archived, count(*) AS count, COALESCE(sum(size_bytes), 0) AS total_bytes
     FROM fleet_documents WHERE machine_id=? GROUP BY category, archived`
  ).bind(machineId).all();

  const byCategory = { registration: 0, insurance: 0, kteo: 0, purchase: 0, other: 0 };
  let activeCount = 0;
  let archivedCount = 0;
  for (const r of summaryRows.results) {
    if (r.archived === 0) {
      byCategory[r.category] = r.count;
      activeCount += r.count;
    } else {
      archivedCount += r.count;
    }
  }

  return {
    machineId,
    rows: results.slice(0, boundedLimit).map(serializeDocumentRow),
    nextOffset: results.length > boundedLimit ? boundedOffset + boundedLimit : null,
    summary: { activeCount, archivedCount, byCategory }
  };
}

export async function getDocumentWithHistory(db, documentId) {
  if (!validFleetRecordId(documentId)) throw fleetError(400, 'invalid_fleet_target');
  const row = await db.prepare('SELECT * FROM fleet_documents WHERE id=?').bind(documentId).first();
  if (!row) throw fleetError(404, 'document_not_found');
  await requireActiveMachine(db, row.machine_id);
  const { results } = await db.prepare(
    `SELECT id, revision, action, operation_id AS operationId, before_json AS beforeJson, after_json AS afterJson, changed_at AS changedAt
     FROM fleet_document_history WHERE document_id=? ORDER BY revision DESC, id DESC LIMIT 100`
  ).bind(documentId).all();
  return {
    document: serializeDocumentRow(row),
    history: results.map(h => ({
      id: h.id,
      revision: h.revision,
      action: h.action,
      operationId: h.operationId,
      before: h.beforeJson ? JSON.parse(h.beforeJson) : null,
      after: JSON.parse(h.afterJson),
      changedAt: h.changedAt
    }))
  };
}
