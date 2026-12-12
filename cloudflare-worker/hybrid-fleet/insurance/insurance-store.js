import { stableReviewJson } from '../../src/invoice-review-store.js';
import { invoicePlate } from '../../src/invoice-extraction.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetError, sha256, validFleetRecordId, validOperationId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import {
  buildComplianceRequestAndJournalStmts,
  readComplianceReceipt,
  requireActiveMachine,
  resolveBlobForCreate
} from '../documents/folder-storage.js';
import { isValidIsoDate, normalizeBoundedText } from '../documents/folder-validation.js';
import { analyzeMachineInsurance, exportInsuranceObligations, serializeInsurancePolicyRow } from './insurance-status.js';

const VALID_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const EXTRACTION_STATUSES = new Set(['manual', 'extracted_confirmed', 'extracted_edited', 'needs_review']);

function validateDatesAndTimes(startDate, startTime, endDate, endTime) {
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    throw fleetError(400, 'invalid_insurance_dates');
  }
  if (startTime && !VALID_TIME.test(startTime)) throw fleetError(400, 'invalid_insurance_time');
  if (endTime && !VALID_TIME.test(endTime)) throw fleetError(400, 'invalid_insurance_time');
  if (endDate < startDate) throw fleetError(400, 'invalid_insurance_date_range');
  if (endDate === startDate && startTime && endTime && endTime <= startTime) {
    throw fleetError(400, 'invalid_insurance_date_range');
  }
}

function validateCostCents(value) {
  if (value === undefined || value === null || value === '') return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 1000000000) {
    throw fleetError(400, 'invalid_insurance_cost');
  }
  return value;
}

function buildPlateWarnings(machineData, plateOnPolicy) {
  const warnings = [];
  const machinePlateKey = invoicePlate(machineData.plateKey || machineData.name || '');
  const policyPlateKey = invoicePlate(plateOnPolicy || '');
  if (machinePlateKey && policyPlateKey && machinePlateKey !== policyPlateKey) {
    warnings.push({
      code: 'plate_mismatch',
      extractedPlate: plateOnPolicy,
      machinePlate: machineData.name || machinePlateKey
    });
  }
  return warnings;
}

export async function createInsurancePolicy(env, auth, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  const {
    operationId,
    policyId: requestedPolicyId,
    machineId,
    insurer: rawInsurer = '',
    policyNumber: rawPolicyNumber = '',
    plateOnPolicy: rawPlate = '',
    startDate,
    startTime: rawStartTime = '',
    endDate,
    endTime: rawEndTime = '',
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

  const startTime = rawStartTime ? String(rawStartTime).trim() : '';
  const endTime = rawEndTime ? String(rawEndTime).trim() : '';
  validateDatesAndTimes(startDate, startTime, endDate, endTime);

  const insurer = normalizeBoundedText(rawInsurer, 160, 'invalid_insurance_insurer');
  const policyNumber = normalizeBoundedText(rawPolicyNumber, 120, 'invalid_insurance_policy_number');
  const plateOnPolicy = normalizeBoundedText(rawPlate, 40, 'invalid_insurance_plate');
  const notes = normalizeBoundedText(rawNotes, 4000, 'invalid_insurance_notes');
  const costCents = validateCostCents(rawCostCents);
  if (!EXTRACTION_STATUSES.has(extractionStatus)) throw fleetError(400, 'invalid_extraction_status');
  if (!manualFields || typeof manualFields !== 'object' || Array.isArray(manualFields)) {
    throw fleetError(400, 'invalid_manual_fields');
  }

  const policyId = requestedPolicyId && validFleetRecordId(requestedPolicyId) ? requestedPolicyId : crypto.randomUUID();
  const requestOpId = 'ins:' + operationId;
  if (requestedPolicyId) {
    if (!validFleetRecordId(requestedPolicyId)) throw fleetError(400, 'invalid_fleet_target');
    const priorPolicy = await db.prepare('SELECT id FROM fleet_insurance_policies WHERE id=?').bind(policyId).first();
    if (priorPolicy && !(await readComplianceReceipt(db, requestOpId))) {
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
      originalFilename: originalFilename || `insurance-${startDate}.pdf`
    });
    linkedDocumentId = existingDocumentId || crypto.randomUUID();
  }

  const mismatchWarnings = buildPlateWarnings(machine.data, plateOnPolicy);
  const fingerprint = await sha256(stableReviewJson({
    action: 'create',
    machineId,
    insurer,
    policyNumber,
    plateOnPolicy,
    startDate,
    startTime,
    endDate,
    endTime,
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
  const nowMs = Date.now();
  const serializedPolicy = serializeInsurancePolicyRow({
    id: policyId,
    machine_id: machineId,
    document_id: linkedDocumentId,
    pdf_sha256: blobMeta?.sha256 || null,
    insurer,
    policy_number: policyNumber,
    plate_on_policy: plateOnPolicy,
    start_date: startDate,
    start_time: startTime,
    end_date: endDate,
    end_time: endTime,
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
    policy: serializedPolicy
  };

  const stmts = [
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'insurance',
      entityType: 'insurance_policy',
      machineId,
      recordId: policyId,
      revision: 1,
      archived: 0,
      beforeData: null,
      data: serializedPolicy,
      docSha256: blobMeta?.sha256 || '',
      fingerprint,
      responsePayload,
      nowIso,
      nowMs
    })
  ];

  // If a new PDF upload (or SHA reference without an existing doc row) is supplied, register it in #151 Digital Folder
  if (blobMeta && !existingDocumentId) {
    const docTitle = normalizeBoundedText(
      documentTitle || `Ασφαλιστήριο ${insurer || ''} (${startDate} – ${endDate})`.trim(),
      200,
      'invalid_document_title'
    );
    const docPayload = {
      id: linkedDocumentId,
      machineId,
      category: 'insurance',
      title: docTitle,
      documentDate: startDate,
      notes,
      originalFilename: blobMeta.originalFilename,
      sha256: blobMeta.sha256,
      sizeBytes: blobMeta.sizeBytes,
      contentType: 'application/pdf',
      sourceModule: 'insurance',
      sourceRecordId: policyId,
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
         SELECT ?, ?, 'insurance', ?, ?, ?, ?, ?, ?, 'application/pdf', 'insurance', ?, 1, 0, NULL, '', ?, ?
         WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         ON CONFLICT(id) DO NOTHING`
      ).bind(
        linkedDocumentId, machineId, docTitle, startDate, notes, blobMeta.originalFilename,
        blobMeta.sha256, blobMeta.sizeBytes, policyId, nowIso, nowIso, requestOpId, fingerprint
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
      `INSERT INTO fleet_insurance_policies(
         id, machine_id, document_id, pdf_sha256, insurer, policy_number, plate_on_policy,
         start_date, start_time, end_date, end_time, cost_cents, currency, notes,
         extraction_status, manual_fields_json, mismatch_warnings_json,
         revision, archived, archived_at, archived_reason, created_at, updated_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?, ?, 1, 0, NULL, '', ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0)
       ON CONFLICT(id) DO NOTHING`
    ).bind(
      policyId, machineId, linkedDocumentId, blobMeta?.sha256 || null, insurer, policyNumber, plateOnPolicy,
      startDate, startTime, endDate, endTime, costCents, notes, extractionStatus,
      stableReviewJson(manualFields), stableReviewJson(mismatchWarnings), nowIso, nowIso,
      requestOpId, fingerprint, machineId, machineId
    ),
    db.prepare(
      `INSERT INTO fleet_insurance_history(
         policy_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, 1, 'created', ?, NULL, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_insurance_policies WHERE id=? AND revision=1)`
    ).bind(policyId, machineId, operationId, stableReviewJson(serializedPolicy), nowIso, requestOpId, fingerprint, policyId)
  );

  const [reqInsert] = await db.batch(stmts);
  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_ownership_not_verified');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, machineId);
  }
  const overview = await listMachineInsurance(db, machineId, { includeArchived: false });
  return {
    ...JSON.parse(committed.response_json),
    replayed: !reqInsert.meta.changes,
    coverage: overview
  };
}

export async function updateInsurancePolicy(env, auth, policyId, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  if (!validFleetRecordId(policyId)) throw fleetError(400, 'invalid_fleet_target');
  const {
    operationId,
    expectedRevision,
    insurer,
    policyNumber,
    plateOnPolicy,
    startDate,
    startTime,
    endDate,
    endTime,
    costCents,
    notes,
    manualFields
  } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fleetError(400, 'invalid_expected_revision');

  const existing = await db.prepare('SELECT * FROM fleet_insurance_policies WHERE id=?').bind(policyId).first();
  if (!existing) throw fleetError(404, 'insurance_policy_not_found');
  const machine = await requireActiveMachine(db, existing.machine_id);

  const nextInsurer = insurer !== undefined ? normalizeBoundedText(insurer, 160, 'invalid_insurance_insurer') : existing.insurer;
  const nextPolicyNumber = policyNumber !== undefined ? normalizeBoundedText(policyNumber, 120, 'invalid_insurance_policy_number') : existing.policy_number;
  const nextPlate = plateOnPolicy !== undefined ? normalizeBoundedText(plateOnPolicy, 40, 'invalid_insurance_plate') : existing.plate_on_policy;
  const nextStartDate = startDate !== undefined ? String(startDate).trim() : existing.start_date;
  const nextStartTime = startTime !== undefined ? String(startTime || '').trim() : existing.start_time;
  const nextEndDate = endDate !== undefined ? String(endDate).trim() : existing.end_date;
  const nextEndTime = endTime !== undefined ? String(endTime || '').trim() : existing.end_time;
  validateDatesAndTimes(nextStartDate, nextStartTime, nextEndDate, nextEndTime);
  const nextCost = costCents !== undefined ? validateCostCents(costCents) : existing.cost_cents;
  const nextNotes = notes !== undefined ? normalizeBoundedText(notes, 4000, 'invalid_insurance_notes') : existing.notes;

  const prevManual = JSON.parse(existing.manual_fields_json || '{}');
  const addedManual = {};
  if (insurer !== undefined) addedManual.insurer = true;
  if (policyNumber !== undefined) addedManual.policyNumber = true;
  if (plateOnPolicy !== undefined) addedManual.plateOnPolicy = true;
  if (startDate !== undefined || startTime !== undefined) addedManual.startDate = true;
  if (endDate !== undefined || endTime !== undefined) addedManual.endDate = true;
  if (costCents !== undefined) addedManual.costCents = true;
  if (notes !== undefined) addedManual.notes = true;
  const nextManual = {
    ...prevManual,
    ...addedManual,
    ...(manualFields && typeof manualFields === 'object' && !Array.isArray(manualFields) ? manualFields : {})
  };
  const nextExtractionStatus = existing.extraction_status === 'extracted_confirmed' ? 'extracted_edited' : existing.extraction_status;
  const nextWarnings = buildPlateWarnings(machine.data, nextPlate);

  const requestOpId = 'ins:' + operationId;
  const fingerprint = await sha256(stableReviewJson({
    action: 'update',
    policyId,
    expectedRevision,
    insurer: nextInsurer,
    policyNumber: nextPolicyNumber,
    plateOnPolicy: nextPlate,
    startDate: nextStartDate,
    startTime: nextStartTime,
    endDate: nextEndDate,
    endTime: nextEndTime,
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
  const beforeSerialized = serializeInsurancePolicyRow(existing);
  const afterSerialized = serializeInsurancePolicyRow({
    ...existing,
    insurer: nextInsurer,
    policy_number: nextPolicyNumber,
    plate_on_policy: nextPlate,
    start_date: nextStartDate,
    start_time: nextStartTime,
    end_date: nextEndDate,
    end_time: nextEndTime,
    cost_cents: nextCost,
    notes: nextNotes,
    extraction_status: nextExtractionStatus,
    manual_fields_json: stableReviewJson(nextManual),
    mismatch_warnings_json: stableReviewJson(nextWarnings),
    revision: nextRevision,
    updated_at: nowIso
  });
  const responsePayload = { saved: true, replayed: false, policy: afterSerialized };

  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'insurance',
      entityType: 'insurance_policy',
      machineId: existing.machine_id,
      recordId: policyId,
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
      `UPDATE fleet_insurance_policies
       SET insurer=?, policy_number=?, plate_on_policy=?, start_date=?, start_time=?,
           end_date=?, end_time=?, cost_cents=?, notes=?, extraction_status=?,
           manual_fields_json=?, mismatch_warnings_json=?, revision=?, updated_at=?
       WHERE id=? AND revision=?
         AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
    ).bind(
      nextInsurer, nextPolicyNumber, nextPlate, nextStartDate, nextStartTime,
      nextEndDate, nextEndTime, nextCost, nextNotes, nextExtractionStatus,
      stableReviewJson(nextManual), stableReviewJson(nextWarnings), nextRevision, nowIso,
      policyId, expectedRevision, requestOpId, fingerprint
    ),
    db.prepare(
      `INSERT INTO fleet_insurance_history(
         policy_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, ?, 'updated', ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_insurance_policies WHERE id=? AND revision=?)`
    ).bind(
      policyId, existing.machine_id, nextRevision, operationId,
      stableReviewJson(beforeSerialized), stableReviewJson(afterSerialized), nowIso,
      requestOpId, fingerprint, policyId, nextRevision
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, existing.machine_id);
  }
  const overview = await listMachineInsurance(db, existing.machine_id, { includeArchived: false });
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes, coverage: overview };
}

export async function archiveInsurancePolicy(env, auth, policyId, input, hookAfterCommit = null) {
  const db = env.FLEET_DB;
  if (!validFleetRecordId(policyId)) throw fleetError(400, 'invalid_fleet_target');
  const { operationId, expectedRevision, reason = '' } = input ?? {};
  if (!validOperationId(operationId)) throw fleetError(400, 'invalid_operation_id');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw fleetError(400, 'invalid_expected_revision');
  const safeReason = normalizeBoundedText(reason, 500, 'invalid_insurance_reason');

  const existing = await db.prepare('SELECT * FROM fleet_insurance_policies WHERE id=?').bind(policyId).first();
  if (!existing) throw fleetError(404, 'insurance_policy_not_found');

  const requestOpId = 'ins:' + operationId;
  const fingerprint = await sha256(stableReviewJson({ action: 'archive', policyId, expectedRevision, reason: safeReason }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }
  if (existing.revision !== expectedRevision) throw fleetError(409, 'fleet_record_changed');
  if (existing.archived) throw fleetError(409, 'insurance_already_archived');

  const nowIso = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const beforeSerialized = serializeInsurancePolicyRow(existing);
  const afterSerialized = serializeInsurancePolicyRow({
    ...existing,
    archived: 1,
    archived_at: nowIso,
    archived_reason: safeReason,
    revision: nextRevision,
    updated_at: nowIso
  });
  const responsePayload = { saved: true, replayed: false, policy: afterSerialized };

  const [reqInsert] = await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'insurance',
      entityType: 'insurance_policy',
      machineId: existing.machine_id,
      recordId: policyId,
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
      `UPDATE fleet_insurance_policies
       SET archived=1, archived_at=?, archived_reason=?, revision=?, updated_at=?
       WHERE id=? AND revision=?
         AND EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)`
    ).bind(nowIso, safeReason, nextRevision, nowIso, policyId, expectedRevision, requestOpId, fingerprint),
    db.prepare(
      `INSERT INTO fleet_insurance_history(
         policy_id, machine_id, revision, action, operation_id, before_json, after_json, changed_at
       )
       SELECT ?, ?, ?, 'archived', ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_compliance_requests WHERE operation_id=? AND fingerprint=?)
         AND EXISTS (SELECT 1 FROM fleet_insurance_policies WHERE id=? AND revision=?)`
    ).bind(
      policyId, existing.machine_id, nextRevision, operationId,
      stableReviewJson(beforeSerialized), stableReviewJson(afterSerialized), nowIso,
      requestOpId, fingerprint, policyId, nextRevision
    )
  ]);

  const committed = await readComplianceReceipt(db, requestOpId);
  if (!committed) throw fleetError(409, 'fleet_record_changed');
  if (committed.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
  if (reqInsert.meta.changes && hookAfterCommit) {
    await hookAfterCommit(env, existing.machine_id);
  }
  const overview = await listMachineInsurance(db, existing.machine_id, { includeArchived: false });
  return { ...JSON.parse(committed.response_json), replayed: !reqInsert.meta.changes, coverage: overview };
}

export async function listMachineInsurance(db, machineId, { includeArchived = false } = {}) {
  const machine = await requireActiveMachine(db, machineId);
  const { results } = await db.prepare(
    `SELECT * FROM fleet_insurance_policies
     WHERE machine_id=? ${includeArchived ? '' : 'AND archived=0'}
     ORDER BY start_date DESC, end_date DESC, id DESC`
  ).bind(machineId).all();
  const policies = results.map(serializeInsurancePolicyRow);
  const analysis = analyzeMachineInsurance(policies);
  return {
    machineId,
    machineName: machine.data.name || machineId,
    ...analysis
  };
}

export async function getInsurancePolicyDetail(db, policyId) {
  if (!validFleetRecordId(policyId)) throw fleetError(400, 'invalid_fleet_target');
  const row = await db.prepare('SELECT * FROM fleet_insurance_policies WHERE id=?').bind(policyId).first();
  if (!row) throw fleetError(404, 'insurance_policy_not_found');
  await requireActiveMachine(db, row.machine_id);
  const { results } = await db.prepare(
    `SELECT id, revision, action, operation_id AS operationId, before_json AS beforeJson, after_json AS afterJson, changed_at AS changedAt
     FROM fleet_insurance_history WHERE policy_id=? ORDER BY revision DESC, id DESC LIMIT 100`
  ).bind(policyId).all();
  return {
    policy: serializeInsurancePolicyRow(row),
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

export async function getInsuranceFleetSummary(db, { statusFilter = '' } = {}) {
  const machines = await exportInsuranceObligations(db);
  const counters = {
    totalMachines: machines.length,
    active: 0,
    expiringSoon: 0,
    expired: 0,
    upcomingOnly: 0,
    unknown: 0,
    withGaps: 0,
    withOverlaps: 0
  };
  for (const m of machines) {
    if (m.machineStatus === 'active') counters.active++;
    else if (m.machineStatus === 'expiring_soon') counters.expiringSoon++;
    else if (m.machineStatus === 'expired') counters.expired++;
    else if (m.machineStatus === 'upcoming_only') counters.upcomingOnly++;
    else counters.unknown++;
    if (m.hasCoverageGap) counters.withGaps++;
    if (m.hasOverlap) counters.withOverlaps++;
  }
  const filtered = statusFilter
    ? machines.filter(m => {
        if (statusFilter === 'expiring_30d') return m.machineStatus === 'expiring_soon';
        return m.machineStatus === statusFilter;
      })
    : machines;
  return {
    basedOnRecordedDataOnly: true,
    timezone: 'Europe/Athens',
    counters,
    machines: filtered.map(m => ({
      machineId: m.machineId,
      machineName: m.machineName,
      machineStatus: m.machineStatus,
      daysRemaining: m.daysRemaining,
      daysOverdue: m.daysOverdue,
      renewedAhead: m.renewedAhead,
      continuousUntilDate: m.continuousUntilDate,
      hasCoverageGap: m.hasCoverageGap,
      hasOverlap: m.hasOverlap,
      activePolicy: m.activePolicy,
      upcomingCount: m.upcomingPolicies.length,
      latestExpiredPolicy: m.latestExpiredPolicy
    }))
  };
}
