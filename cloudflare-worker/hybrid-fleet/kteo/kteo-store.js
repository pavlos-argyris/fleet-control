import { stableReviewJson } from '../../src/invoice-review-store.js';
import { invoicePlate } from '../../src/invoice-extraction.js';
import { fleetError, sha256, validFleetRecordId, validOperationId } from '../shared/protocol.js';
import {
  buildComplianceRequestAndJournalStmts,
  readComplianceReceipt,
  requireActiveMachine,
  resolveBlobForCreate
} from '../documents/folder-storage.js';
import { isValidIsoDate, normalizeBoundedText } from '../documents/folder-validation.js';
import {
  analyzeMachineKteo,
  exportKteoObligations,
  KTEO_REQUIREMENT_STATUSES,
  KTEO_RESULT_STATUSES,
  serializeKteoRecordRow,
  serializeKteoSettingRow
} from './kteo-status.js';

const EXTRACTION_STATUSES = new Set(['manual', 'extracted_confirmed', 'extracted_edited', 'needs_review']);

function validateKteoDates(inspectionDate, nextDueDate) {
  if (!isValidIsoDate(inspectionDate)) throw fleetError(400, 'invalid_kteo_inspection_date');
  if (nextDueDate !== null && nextDueDate !== undefined && nextDueDate !== '') {
    if (!isValidIsoDate(nextDueDate)) throw fleetError(400, 'invalid_kteo_next_due_date');
    if (nextDueDate < inspectionDate) throw fleetError(400, 'invalid_kteo_date_range');
    return nextDueDate;
  }
  return null;
}

function validateCostCents(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 1000000000) {
    throw fleetError(400, 'invalid_kteo_cost');
  }
  return value;
}

function buildPlateWarnings(machineData, plateOnDocument) {
  const warnings = [];
  const machinePlateKey = invoicePlate(machineData.plateKey || machineData.name || '');
  const docPlateKey = invoicePlate(plateOnDocument || '');
  if (machinePlateKey && docPlateKey && machinePlateKey !== docPlateKey) {
    warnings.push({
      code: 'plate_mismatch',
      extractedPlate: plateOnDocument,
      machinePlate: machineData.name || machinePlateKey
    });
  }
  return warnings;
}

export async function setKteoRequirement(env, auth, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  const { operationId, machineId, requirementStatus, reason: rawReason = '', expectedRevision = 0 } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!KTEO_REQUIREMENT_STATUSES.has(requirementStatus)) throw fleetError(400, 'invalid_kteo_requirement');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw fleetError(400, 'invalid_expected_revision');
  await requireActiveMachine(db, machineId);
  const reason = normalizeBoundedText(rawReason, 500, 'invalid_kteo_reason');

  const existing = await db.prepare('SELECT * FROM fleet_kteo_machine_settings WHERE machine_id=?').bind(machineId).first();
  const currentRev = existing?.revision ?? 0;

  const requestOpId = 'kteo:' + operationId;
  const fingerprint = await sha256(stableReviewJson({
    action: 'requirement',
    machineId,
    requirementStatus,
    reason,
    expectedRevision
  }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }
  if (currentRev !== expectedRevision) throw fleetError(409, 'fleet_record_changed');

  const nowIso = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const beforeSerialized = existing ? serializeKteoSettingRow(existing, machineId) : null;
  const afterSerialized = {
    machineId,
    requirementStatus,
    reason,
    revision: nextRevision,
    updatedAt: nowIso
  };
  const responsePayload = { saved: true, replayed: false, setting: afterSerialized };

  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'kteo',
      entityType: 'kteo_setting',
      machineId,
      recordId: machineId,
      revision: nextRevision,
      archived: 0,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: '',
      fingerprint,
      responsePayload,
      nowIso,
      nowMs: Date.now()
    }),
    expectedRevision === 0
      ? db.prepare(
          `INSERT INTO fleet_kteo_machine_settings(machine_id, requirement_status, reason, revision, updated_at)
           SELECT ?, ?, ?, 1, ?
           WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
             AND EXISTS (SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0)
           ON CONFLICT(machine_id) DO NOTHING`
        ).bind(machineId, requirementStatus, reason, nowIso, requestOpId, fingerprint, machineId, machineId)
      : db.prepare(
          `UPDATE fleet_kteo_machine_settings
           SET requirement_status=?, reason=?, revision=?, updated_at=?
           WHERE machine_id=? AND revision=?
             AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
        ).bind(requirementStatus, reason, nextRevision, nowIso, machineId, expectedRevision, requestOpId, fingerprint)
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, machineId);
  }
  const overview = await listMachineKteo(db, machineId, { includeArchived: false });
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes, status: overview };
}

export async function createKteoRecord(env, auth, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  const {
    operationId,
    recordId: requestedRecordId,
    machineId,
    inspectionDate,
    nextDueDate: rawNextDueDate = null,
    resultStatus = 'passed',
    stationName: rawStation = '',
    certificateNumber: rawCert = '',
    plateOnDocument: rawPlate = '',
    costCents: rawCostCents = null,
    notes: rawNotes = '',
    extractionStatus = 'manual',
    manualFields = {},
    bytes,
    expectedSha256,
    existingDocumentId,
    existingSha256,
    originalFilename,
    documentTitle
  } = input ?? {};

  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  const machine = await requireActiveMachine(db, machineId);
  const nextDueDate = validateKteoDates(inspectionDate, rawNextDueDate);
  if (!KTEO_RESULT_STATUSES.has(resultStatus)) throw fleetError(400, 'invalid_kteo_result_status');
  const stationName = normalizeBoundedText(rawStation, 160, 'invalid_kteo_station');
  const certificateNumber = normalizeBoundedText(rawCert, 120, 'invalid_kteo_certificate');
  const plateOnDocument = normalizeBoundedText(rawPlate, 40, 'invalid_kteo_plate');
  const notes = normalizeBoundedText(rawNotes, 4000, 'invalid_kteo_notes');
  const costCents = validateCostCents(rawCostCents);
  if (!EXTRACTION_STATUSES.has(extractionStatus)) throw fleetError(400, 'invalid_extraction_status');
  if (!manualFields || typeof manualFields !== 'object' || Array.isArray(manualFields)) {
    throw fleetError(400, 'invalid_manual_fields');
  }

  const recordId = requestedRecordId && validFleetRecordId(requestedRecordId) ? requestedRecordId : crypto.randomUUID();
  const requestOpId = 'kteo:' + operationId;
  if (requestedRecordId) {
    if (!validFleetRecordId(requestedRecordId)) throw fleetError(400, 'invalid_fleet_target');
    const priorRec = await db.prepare('SELECT id FROM fleet_kteo_records WHERE id=?').bind(recordId).first();
    if (priorRec && !(await readComplianceReceipt(db, requestOpId))) {
      throw fleetError(409, 'fleet_record_changed');
    }
  }

  const hasPdfInput = Boolean(bytes instanceof Uint8Array || existingDocumentId || existingSha256);
  let blobMeta = null;
  let linkedDocumentId = null;
  if (hasPdfInput) {
    blobMeta = await resolveBlobForCreate(env, machineId, {
      bytes,
      expectedSha256,
      existingDocumentId,
      existingSha256,
      originalFilename: originalFilename || `kteo-${inspectionDate}.pdf`
    });
    linkedDocumentId = existingDocumentId || crypto.randomUUID();
  }

  const mismatchWarnings = buildPlateWarnings(machine.data, plateOnDocument);
  const fingerprint = await sha256(stableReviewJson({
    action: 'create',
    machineId,
    inspectionDate,
    nextDueDate,
    resultStatus,
    stationName,
    certificateNumber,
    plateOnDocument,
    costCents,
    notes,
    extractionStatus,
    manualFields,
    pdfSha256: blobMeta?.sha256 || null
  }));

  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }

  const nowIso = new Date().toISOString();
  const serializedRecord = serializeKteoRecordRow({
    id: recordId,
    machine_id: machineId,
    document_id: linkedDocumentId,
    pdf_sha256: blobMeta?.sha256 || null,
    inspection_date: inspectionDate,
    next_due_date: nextDueDate,
    result_status: resultStatus,
    station_name: stationName,
    certificate_number: certificateNumber,
    plate_on_document: plateOnDocument,
    cost_cents: costCents,
    currency: 'EUR',
    notes,
    extraction_status: extractionStatus,
    manual_fields_json: stableReviewJson(manualFields),
    mismatch_warnings_json: stableReviewJson(mismatchWarnings),
    revision: 1,
    archived: 0,
    archived_at: null,
    archived_reason: '',
    created_at: nowIso,
    updated_at: nowIso
  });

  const responsePayload = {
    saved: true,
    replayed: false,
    deduplicatedBytes: Boolean(blobMeta?.reusedExisting),
    record: serializedRecord
  };

  const stmts = [
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'kteo',
      entityType: 'kteo_record',
      machineId,
      recordId,
      revision: 1,
      archived: 0,
      beforeData: null,
      data: serializedRecord,
      docSha256: blobMeta?.sha256 || '',
      fingerprint,
      responsePayload,
      nowIso,
      nowMs: Date.now()
    })
  ];

  if (blobMeta && !existingDocumentId) {
    const docTitle = normalizeBoundedText(
      documentTitle || `Δελτίο ΚΤΕΟ (${inspectionDate})`,
      200,
      'invalid_document_title'
    );
    const docPayload = {
      id: linkedDocumentId,
      machineId,
      category: 'kteo',
      title: docTitle,
      documentDate: inspectionDate,
      notes,
      originalFilename: blobMeta.originalFilename,
      sha256: blobMeta.sha256,
      sizeBytes: blobMeta.sizeBytes,
      contentType: 'application/pdf',
      sourceModule: 'kteo',
      sourceRecordId: recordId,
      revision: 1,
      archived: false,
      archivedAt: null,
      archivedReason: '',
      createdAt: nowIso,
      updatedAt: nowIso
    };
    stmts.push(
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
         SELECT ?, ?, 'kteo', ?, ?, ?, ?, ?, ?, 'application/pdf', 'kteo', ?, 1, 0, NULL, '', ?, ?
         WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         ON CONFLICT(id) DO NOTHING`
      ).bind(
        linkedDocumentId, machineId, docTitle, inspectionDate, notes, blobMeta.originalFilename,
        blobMeta.sha256, blobMeta.sizeBytes, recordId, nowIso, nowIso, requestOpId, fingerprint
      ),
      db.prepare(
        `INSERT INTO fleet_document_history(
           document_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
         )
         SELECT ?, ?, 1, ?, ?, NULL, ?, ?
         WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
           AND EXISTS (SELECT 1 FROM fleet_documents WHERE id=? AND revision=1)`
      ).bind(
        linkedDocumentId, machineId, blobMeta.reusedExisting ? 'linked' : 'created', operationId,
        stableReviewJson(docPayload), nowIso, requestOpId, fingerprint, linkedDocumentId
      ),
      db.prepare(
        `INSERT INTO fleet_compliance_journal(
           operation_id, fingerprint, domain, entity_type, machine_id, record_id,
           revision, archived, before_data, data, sha256, committed_at
         )
         SELECT ?, ?, 'document', 'document', ?, ?, 1, 0, NULL, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
           AND EXISTS (SELECT 1 FROM fleet_documents WHERE id=? AND revision=1)
         ON CONFLICT(operation_id) DO NOTHING`
      ).bind(
        'journal:doc-link:' + requestOpId, fingerprint, machineId, linkedDocumentId,
        stableReviewJson(docPayload), blobMeta.sha256, nowIso,
        requestOpId, fingerprint, linkedDocumentId
      )
    );
  }

  stmts.push(
    db.prepare(
      `INSERT INTO fleet_kteo_records(
         id, machine_id, document_id, pdf_sha256, inspection_date, next_due_date, result_status,
         station_name, certificate_number, plate_on_document, cost_cents, currency, notes,
         extraction_status, manual_fields_json, mismatch_warnings_json,
         revision, archived, archived_at, archived_reason, created_at, updated_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?, ?, 1, 0, NULL, '', ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0)
       ON CONFLICT(id) DO NOTHING`
    ).bind(
      recordId, machineId, linkedDocumentId, blobMeta?.sha256 || null, inspectionDate, nextDueDate, resultStatus,
      stationName, certificateNumber, plateOnDocument, costCents, notes, extractionStatus,
      stableReviewJson(manualFields), stableReviewJson(mismatchWarnings), nowIso, nowIso,
      requestOpId, fingerprint, machineId, machineId
    ),
    db.prepare(
      `INSERT INTO fleet_kteo_history(
         record_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, 1, 'created', ?, NULL, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_kteo_records WHERE id=? AND revision=1)`
    ).bind(recordId, machineId, operationId, stableReviewJson(serializedRecord), nowIso, requestOpId, fingerprint, recordId)
  );

  const [reqInsert] = await db.batch(stmts);
  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_ownership_not_verified');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, machineId);
  }
  const overview = await listMachineKteo(db, machineId, { includeArchived: false });
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes, status: overview };
}

export async function updateKteoRecord(env, auth, recordId, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  if (!validFleetRecordId(recordId)) throw fleetError(400, 'invalid_fleet_target');
  const {
    operationId,
    expectedRevision,
    inspectionDate,
    nextDueDate,
    resultStatus,
    stationName,
    certificateNumber,
    plateOnDocument,
    costCents,
    notes,
    manualFields
  } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fleetError(400, 'invalid_expected_revision');

  const existing = await db.prepare('SELECT * FROM fleet_kteo_records WHERE id=?').bind(recordId).first();
  if (!existing) throw fleetError(404, 'kteo_record_not_found');
  const machine = await requireActiveMachine(db, existing.machine_id);

  const nextInspection = inspectionDate !== undefined ? String(inspectionDate).trim() : existing.inspection_date;
  const nextDue = nextDueDate !== undefined ? (nextDueDate ? String(nextDueDate).trim() : null) : existing.next_due_date;
  const validatedNextDue = validateKteoDates(nextInspection, nextDue);
  const nextResult = resultStatus !== undefined ? resultStatus : existing.result_status;
  if (!KTEO_RESULT_STATUSES.has(nextResult)) throw fleetError(400, 'invalid_kteo_result_status');
  const nextStation = stationName !== undefined ? normalizeBoundedText(stationName, 160, 'invalid_kteo_station') : existing.station_name;
  const nextCert = certificateNumber !== undefined ? normalizeBoundedText(certificateNumber, 120, 'invalid_kteo_certificate') : existing.certificate_number;
  const nextPlate = plateOnDocument !== undefined ? normalizeBoundedText(plateOnDocument, 40, 'invalid_kteo_plate') : existing.plate_on_document;
  const nextCost = costCents !== undefined ? validateCostCents(costCents) : existing.cost_cents;
  const nextNotes = notes !== undefined ? normalizeBoundedText(notes, 4000, 'invalid_kteo_notes') : existing.notes;

  const prevManual = JSON.parse(existing.manual_fields_json || '{}');
  const addedManual = {};
  if (inspectionDate !== undefined) addedManual.inspectionDate = true;
  if (nextDueDate !== undefined) addedManual.nextDueDate = true;
  if (resultStatus !== undefined) addedManual.resultStatus = true;
  if (stationName !== undefined) addedManual.stationName = true;
  if (certificateNumber !== undefined) addedManual.certificateNumber = true;
  if (plateOnDocument !== undefined) addedManual.plateOnDocument = true;
  if (costCents !== undefined) addedManual.costCents = true;
  if (notes !== undefined) addedManual.notes = true;
  const nextManual = {
    ...prevManual,
    ...addedManual,
    ...(manualFields && typeof manualFields === 'object' && !Array.isArray(manualFields) ? manualFields : {})
  };
  const nextExtractionStatus = existing.extraction_status === 'extracted_confirmed' ? 'extracted_edited' : existing.extraction_status;
  const nextWarnings = buildPlateWarnings(machine.data, nextPlate);

  const requestOpId = 'kteo:' + operationId;
  const fingerprint = await sha256(stableReviewJson({
    action: 'update',
    recordId,
    expectedRevision,
    inspectionDate: nextInspection,
    nextDueDate: validatedNextDue,
    resultStatus: nextResult,
    stationName: nextStation,
    certificateNumber: nextCert,
    plateOnDocument: nextPlate,
    costCents: nextCost,
    notes: nextNotes,
    manualFields: nextManual
  }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }
  if (existing.revision !== expectedRevision) throw fleetError(409, 'fleet_record_changed');

  const nowIso = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const beforeSerialized = serializeKteoRecordRow(existing);
  const afterSerialized = serializeKteoRecordRow({
    ...existing,
    inspection_date: nextInspection,
    next_due_date: validatedNextDue,
    result_status: nextResult,
    station_name: nextStation,
    certificate_number: nextCert,
    plate_on_document: nextPlate,
    cost_cents: nextCost,
    notes: nextNotes,
    extraction_status: nextExtractionStatus,
    manual_fields_json: stableReviewJson(nextManual),
    mismatch_warnings_json: stableReviewJson(nextWarnings),
    revision: nextRevision,
    updated_at: nowIso
  });
  const responsePayload = { saved: true, replayed: false, record: afterSerialized };

  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'kteo',
      entityType: 'kteo_record',
      machineId: existing.machine_id,
      recordId,
      revision: nextRevision,
      archived: existing.archived,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: existing.pdf_sha256 || '',
      fingerprint,
      responsePayload,
      nowIso,
      nowMs: Date.now()
    }),
    db.prepare(
      `UPDATE fleet_kteo_records
       SET inspection_date=?, next_due_date=?, result_status=?, station_name=?, certificate_number=?,
           plate_on_document=?, cost_cents=?, notes=?, extraction_status=?, manual_fields_json=?,
           mismatch_warnings_json=?, revision=?, updated_at=?
       WHERE id=? AND revision=?
         AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
    ).bind(
      nextInspection, validatedNextDue, nextResult, nextStation, nextCert,
      nextPlate, nextCost, nextNotes, nextExtractionStatus, stableReviewJson(nextManual),
      stableReviewJson(nextWarnings), nextRevision, nowIso,
      recordId, expectedRevision, requestOpId, fingerprint
    ),
    db.prepare(
      `INSERT INTO fleet_kteo_history(
         record_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, ?, 'updated', ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_kteo_records WHERE id=? AND revision=?)`
    ).bind(
      recordId, existing.machine_id, nextRevision, operationId,
      stableReviewJson(beforeSerialized), stableReviewJson(afterSerialized), nowIso,
      requestOpId, fingerprint, recordId, nextRevision
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, existing.machine_id);
  }
  const overview = await listMachineKteo(db, existing.machine_id, { includeArchived: false });
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes, status: overview };
}

export async function archiveKteoRecord(env, auth, recordId, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  if (!validFleetRecordId(recordId)) throw fleetError(400, 'invalid_fleet_target');
  const { operationId, expectedRevision, reason = '' } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fleetError(400, 'invalid_expected_revision');
  const safeReason = normalizeBoundedText(reason, 500, 'invalid_kteo_reason');

  const existing = await db.prepare('SELECT * FROM fleet_kteo_records WHERE id=?').bind(recordId).first();
  if (!existing) throw fleetError(404, 'kteo_record_not_found');

  const requestOpId = 'kteo:' + operationId;
  const fingerprint = await sha256(stableReviewJson({ action: 'archive', recordId, expectedRevision, reason: safeReason }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }
  if (existing.revision !== expectedRevision) throw fleetError(409, 'fleet_record_changed');
  if (existing.archived) throw fleetError(409, 'kteo_already_archived');

  const nowIso = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const beforeSerialized = serializeKteoRecordRow(existing);
  const afterSerialized = serializeKteoRecordRow({
    ...existing,
    archived: 1,
    archived_at: nowIso,
    archived_reason: safeReason,
    revision: nextRevision,
    updated_at: nowIso
  });
  const responsePayload = { saved: true, replayed: false, record: afterSerialized };

  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'kteo',
      entityType: 'kteo_record',
      machineId: existing.machine_id,
      recordId,
      revision: nextRevision,
      archived: 1,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: existing.pdf_sha256 || '',
      fingerprint,
      responsePayload,
      nowIso,
      nowMs: Date.now()
    }),
    db.prepare(
      `UPDATE fleet_kteo_records
       SET archived=1, archived_at=?, archived_reason=?, revision=?, updated_at=?
       WHERE id=? AND revision=?
         AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
    ).bind(nowIso, safeReason, nextRevision, nowIso, recordId, expectedRevision, requestOpId, fingerprint),
    db.prepare(
      `INSERT INTO fleet_kteo_history(
         record_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, ?, 'archived', ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_kteo_records WHERE id=? AND revision=?)`
    ).bind(
      recordId, existing.machine_id, nextRevision, operationId,
      stableReviewJson(beforeSerialized), stableReviewJson(afterSerialized), nowIso,
      requestOpId, fingerprint, recordId, nextRevision
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, existing.machine_id);
  }
  const overview = await listMachineKteo(db, existing.machine_id, { includeArchived: false });
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes, status: overview };
}

export async function listMachineKteo(db, machineId, { includeArchived = false } = {}) {
  const machine = await requireActiveMachine(db, machineId);
  const [settingRow, recordsRes] = await db.batch([
    db.prepare('SELECT * FROM fleet_kteo_machine_settings WHERE machine_id=?').bind(machineId),
    db.prepare(
      `SELECT * FROM fleet_kteo_records WHERE machine_id=? ${includeArchived ? '' : 'AND archived=0'}
       ORDER BY inspection_date DESC, id DESC`
    ).bind(machineId)
  ]);
  const setting = serializeKteoSettingRow(settingRow.results[0] || null, machineId);
  const records = recordsRes.results.map(serializeKteoRecordRow);
  const analysis = analyzeMachineKteo(setting, records);
  return {
    machineId,
    machineName: machine.data.name || machineId,
    ...analysis
  };
}

export async function getKteoRecordDetail(db, recordId) {
  if (!validFleetRecordId(recordId)) throw fleetError(400, 'invalid_fleet_target');
  const row = await db.prepare('SELECT * FROM fleet_kteo_records WHERE id=?').bind(recordId).first();
  if (!row) throw fleetError(404, 'kteo_record_not_found');
  await requireActiveMachine(db, row.machine_id);
  const { results } = await db.prepare(
    `SELECT id, revision, action, operation_id AS operationId, before_json AS beforeJson, after_json AS afterJson, changed_at AS changedAt
     FROM fleet_kteo_history WHERE record_id=? ORDER BY revision DESC, id DESC LIMIT 100`
  ).bind(recordId).all();
  return {
    record: serializeKteoRecordRow(row),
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

export async function getKteoFleetSummary(db, { statusFilter = '' } = {}) {
  const machines = await exportKteoObligations(db);
  const counters = {
    totalMachines: machines.length,
    valid: 0,
    dueSoon: 0,
    overdue: 0,
    notRequired: 0,
    unknown: 0,
    missingRecord: 0,
    nextDueUnknown: 0
  };
  for (const m of machines) {
    if (m.machineStatus === 'valid') counters.valid++;
    else if (m.machineStatus === 'due_soon') counters.dueSoon++;
    else if (m.machineStatus === 'overdue') counters.overdue++;
    else if (m.machineStatus === 'not_required') counters.notRequired++;
    else if (m.machineStatus === 'missing_record') counters.missingRecord++;
    else if (m.machineStatus === 'next_due_unknown') counters.nextDueUnknown++;
    else counters.unknown++;
  }
  const filtered = statusFilter ? machines.filter(m => m.machineStatus === statusFilter) : machines;
  return {
    legalDeadlineEstimated: false,
    timezone: 'Europe/Athens',
    counters,
    machines: filtered.map(m => ({
      machineId: m.machineId,
      machineName: m.machineName,
      requirementStatus: m.requirementStatus,
      effectiveRequirement: m.effectiveRequirement,
      machineStatus: m.machineStatus,
      compliant: m.compliant,
      daysRemaining: m.daysRemaining,
      daysOverdue: m.daysOverdue,
      latestRecord: m.latestRecord
    }))
  };
}
