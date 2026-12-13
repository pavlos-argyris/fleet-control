import { stableReviewJson } from '../../src/invoice-review-store.js';
import { invoicePlate } from '../../src/invoice-extraction.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { applyFleetEdit } from '../database/workspace-edit.js';
import { fleetError, sha256, validFleetRecordId, validOperationId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import {
  buildComplianceRequestAndJournalStmts,
  readComplianceReceipt,
  requireActiveMachine
} from './folder-storage.js';
import { isValidIsoDate, normalizeBoundedText } from './folder-validation.js';

const VALID_EXTRACTION = new Set(['manual', 'extracted_confirmed', 'extracted_edited', 'needs_review', 'needs_ocr']);

export function serializeVehicleProfile(row) {
  if (!row) return null;
  return {
    machineId: row.machine_id,
    plateOnLicense: row.plate_on_license || '',
    make: row.make || '',
    model: row.model || '',
    displacementCc: row.displacement_cc === null || row.displacement_cc === undefined ? null : Number(row.displacement_cc),
    vin: row.vin || '',
    firstRegistrationDate: row.first_registration_date || '',
    fuel: row.fuel || '',
    powerKw: row.power_kw || '',
    color: row.color || '',
    seats: row.seats === null || row.seats === undefined ? null : Number(row.seats),
    holderName: row.holder_name || '',
    categoryCode: row.category_code || '',
    extraFields: JSON.parse(row.extra_fields_json || '{}'),
    registrationDocumentId: row.registration_document_id || null,
    registrationPdfSha256: row.registration_pdf_sha256 || null,
    extractionStatus: row.extraction_status || 'manual',
    manualFields: JSON.parse(row.manual_fields_json || '{}'),
    mismatchWarnings: JSON.parse(row.mismatch_warnings_json || '[]'),
    purchaseCostCents: row.purchase_cost_cents === null || row.purchase_cost_cents === undefined ? null : Number(row.purchase_cost_cents),
    purchaseCurrency: row.purchase_currency || 'EUR',
    purchaseDate: row.purchase_date || '',
    purchaseDocumentId: row.purchase_document_id || null,
    purchaseNotes: row.purchase_notes || '',
    revision: Number(row.revision || 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function getVehicleProfile(db, machineId) {
  const machine = await requireActiveMachine(db, machineId);
  const [row, historyRes] = await Promise.all([
    db.prepare('SELECT * FROM fleet_vehicle_profiles WHERE machine_id=?').bind(machineId).first(),
    db.prepare(
      `SELECT id, machine_id AS machineId, document_id AS documentId, revision, action, operation_id AS operationId,
              before_json AS beforeJson, after_json AS afterJson, changed_at AS changedAt
       FROM fleet_vehicle_profile_history WHERE machine_id=? ORDER BY revision DESC, id DESC LIMIT 30`
    ).bind(machineId).all()
  ]);

  return {
    machine: {
      id: machine.machineId,
      name: machine.data.name || '',
      brand: machine.data.brand || '',
      model: machine.data.model || ''
    },
    profile: serializeVehicleProfile(row) || {
      machineId,
      plateOnLicense: '',
      make: machine.data.brand || '',
      model: machine.data.model || '',
      displacementCc: null,
      vin: '',
      firstRegistrationDate: '',
      fuel: '',
      powerKw: '',
      color: '',
      seats: null,
      holderName: '',
      categoryCode: '',
      extraFields: {},
      registrationDocumentId: null,
      registrationPdfSha256: null,
      extractionStatus: 'manual',
      manualFields: {},
      mismatchWarnings: [],
      purchaseCostCents: null,
      purchaseCurrency: 'EUR',
      purchaseDate: '',
      purchaseDocumentId: null,
      purchaseNotes: '',
      revision: 0,
      createdAt: null,
      updatedAt: null
    },
    history: historyRes.results.map(h => ({
      id: h.id,
      machineId: h.machineId,
      documentId: h.documentId || null,
      revision: h.revision,
      action: h.action,
      operationId: h.operationId,
      before: h.beforeJson ? JSON.parse(h.beforeJson) : null,
      after: JSON.parse(h.afterJson),
      changedAt: h.changedAt
    }))
  };
}

function validateOptionalInt(val, min, max, errorCode) {
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  const n = Number(val);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw fleetError(400, errorCode);
  return n;
}

export async function saveVehicleProfile(env, auth, machineId, input) {
  const db = env.FLEET_DB;
  const opId = typeof input?.operationId === 'string' ? input.operationId.trim() : '';
  if (!validOperationId(opId)) throw fleetError(400, 'invalid_operation_id');

  const machine = await requireActiveMachine(db, machineId);
  const existing = await db.prepare('SELECT * FROM fleet_vehicle_profiles WHERE machine_id=?').bind(machineId).first();
  const currentRev = existing ? Number(existing.revision) : 0;
  const expectedRevision = input?.expectedRevision === undefined ? currentRev : input.expectedRevision;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw fleetError(400, 'invalid_expected_revision');

  const clearFields = new Set(Array.isArray(input?.clearFields) ? input.clearFields.map(String) : []);
  const pickText = (key, prevVal, maxLen) => {
    if (clearFields.has(key)) return '';
    if (input?.[key] === undefined || input?.[key] === null) return prevVal || '';
    const v = normalizeBoundedText(String(input[key]), maxLen, `invalid_${key}`);
    // Never overwrite existing non-empty field with blank unless explicitly in clearFields
    if (!v && prevVal) return prevVal;
    return v;
  };
  const pickInt = (key, prevVal, min, max, err) => {
    if (clearFields.has(key)) return null;
    const parsed = validateOptionalInt(input?.[key], min, max, err);
    if (parsed === undefined) return prevVal ?? null;
    if (parsed === null && prevVal !== null && prevVal !== undefined) return prevVal;
    return parsed;
  };

  const plateOnLicense = pickText('plateOnLicense', existing?.plate_on_license || '', 32);
  const make = pickText('make', existing?.make || '', 80);
  const model = pickText('model', existing?.model || '', 100);
  const displacementCc = pickInt('displacementCc', existing?.displacement_cc ?? null, 1, 10000, 'invalid_displacement_cc');
  const vinRaw = pickText('vin', existing?.vin || '', 32).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const firstRegistrationDate = pickText('firstRegistrationDate', existing?.first_registration_date || '', 10);
  if (firstRegistrationDate && !isValidIsoDate(firstRegistrationDate)) {
    throw fleetError(400, 'invalid_first_registration_date');
  }
  const fuel = pickText('fuel', existing?.fuel || '', 48);
  const powerKw = pickText('powerKw', existing?.power_kw || '', 40);
  const color = pickText('color', existing?.color || '', 48);
  const seats = pickInt('seats', existing?.seats ?? null, 1, 20, 'invalid_seats');
  const holderName = pickText('holderName', existing?.holder_name || '', 140);
  const categoryCode = pickText('categoryCode', existing?.category_code || '', 48);

  const extractionStatus = input?.extractionStatus || existing?.extraction_status || 'manual';
  if (!VALID_EXTRACTION.has(extractionStatus)) throw fleetError(400, 'invalid_extraction_status');

  let registrationDocumentId = existing?.registration_document_id || null;
  let registrationPdfSha256 = existing?.registration_pdf_sha256 || null;
  if (input?.registrationDocumentId) {
    if (!validFleetRecordId(input.registrationDocumentId)) throw fleetError(400, 'invalid_fleet_target');
    const docRow = await db.prepare('SELECT id, machine_id, category, sha256 FROM fleet_documents WHERE id=?')
      .bind(input.registrationDocumentId).first();
    if (!docRow) throw fleetError(404, 'document_not_found');
    if (docRow.machine_id !== machineId) throw fleetError(409, 'document_machine_mismatch');
    registrationDocumentId = docRow.id;
    registrationPdfSha256 = docRow.sha256;
  }

  const prevExtra = existing ? JSON.parse(existing.extra_fields_json || '{}') : {};
  let extraFields = prevExtra;
  if (input?.extraFields && typeof input.extraFields === 'object' && !Array.isArray(input.extraFields)) {
    extraFields = { ...prevExtra };
    for (const [k, v] of Object.entries(input.extraFields)) {
      const cleanK = normalizeBoundedText(String(k), 64, 'invalid_extra_field');
      const cleanV = normalizeBoundedText(String(v ?? ''), 120, 'invalid_extra_field');
      if (cleanK && cleanV) extraFields[cleanK] = cleanV;
    }
  }

  const prevManual = existing ? JSON.parse(existing.manual_fields_json || '{}') : {};
  const nextManual = { ...prevManual };
  if (input?.manualFields && typeof input.manualFields === 'object' && !Array.isArray(input.manualFields)) {
    for (const [k, v] of Object.entries(input.manualFields)) {
      if (typeof v === 'boolean') nextManual[k] = v;
    }
  }

  // Plate & VIN safety checks: require explicit confirmation when changing plate or VIN, and block collisions!
  const currentPlateKey = invoicePlate(machine.data.name || '');
  const nextPlateKey = invoicePlate(plateOnLicense || '');
  const plateChanged = Boolean(currentPlateKey && nextPlateKey && currentPlateKey !== nextPlateKey);
  if (plateChanged && input?.confirmPlateChange !== true) {
    throw fleetError(409, 'plate_change_confirmation_required');
  }
  const existingVin = (existing?.vin || '').toUpperCase();
  const vinChanged = Boolean(existingVin && vinRaw && existingVin !== vinRaw);
  if (vinChanged && input?.confirmVinChange !== true) {
    throw fleetError(409, 'vin_change_confirmation_required');
  }

  if (nextPlateKey && (plateChanged || !existing)) {
    const { results: allMachines } = await db.prepare(
      `SELECT record_id, data FROM fleet_records WHERE kind='machine' AND machine_id=record_id AND deleted=0`
    ).all();
    for (const m of allMachines) {
      if (m.record_id === machineId) continue;
      const mData = JSON.parse(m.data);
      if (invoicePlate(mData.name || '') === nextPlateKey) {
        throw fleetError(409, 'plate_collision_active_machine');
      }
    }
  }
  if (vinRaw) {
    const vinOwner = await db.prepare(
      `SELECT p.machine_id FROM fleet_vehicle_profiles p
       JOIN fleet_records r ON r.kind='machine' AND r.machine_id=p.machine_id AND r.record_id=p.machine_id AND r.deleted=0
       WHERE UPPER(p.vin)=? AND p.machine_id<>? LIMIT 1`
    ).bind(vinRaw, machineId).first();
    if (vinOwner) throw fleetError(409, 'vin_collision_active_machine');
  }

  const warnings = Array.isArray(input?.mismatchWarnings) ? input.mismatchWarnings.slice(0, 12) : [];

  const requestOpId = 'profile:' + opId;
  const fingerprint = await sha256(stableReviewJson({
    machineId, expectedRevision, plateOnLicense, make, model, displacementCc, vin: vinRaw,
    firstRegistrationDate, fuel, powerKw, color, seats, holderName, categoryCode,
    extraFields, registrationDocumentId, extractionStatus, nextManual
  }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }

  if (currentRev !== expectedRevision) throw fleetError(409, 'fleet_record_changed');

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const nextRevision = currentRev + 1;
  const beforeSerialized = serializeVehicleProfile(existing);
  const afterSerialized = {
    machineId,
    plateOnLicense,
    make,
    model,
    displacementCc,
    vin: vinRaw,
    firstRegistrationDate,
    fuel,
    powerKw,
    color,
    seats,
    holderName,
    categoryCode,
    extraFields,
    registrationDocumentId,
    registrationPdfSha256,
    extractionStatus,
    manualFields: nextManual,
    mismatchWarnings: warnings,
    purchaseCostCents: existing?.purchase_cost_cents ?? null,
    purchaseCurrency: existing?.purchase_currency || 'EUR',
    purchaseDate: existing?.purchase_date || '',
    purchaseDocumentId: existing?.purchase_document_id || null,
    purchaseNotes: existing?.purchase_notes || '',
    revision: nextRevision,
    createdAt: existing?.created_at || nowIso,
    updatedAt: nowIso
  };
  const responsePayload = { saved: true, replayed: false, profile: afterSerialized };
  const action = registrationDocumentId && input?.fromRegistrationReview ? 'registration_confirmed' : 'profile_updated';

  const stmts = [
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'document',
      entityType: 'vehicle_profile',
      machineId,
      recordId: machineId,
      revision: nextRevision,
      archived: 0,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: registrationPdfSha256 || '',
      fingerprint,
      responsePayload,
      nowIso,
      nowMs
    }),
    db.prepare(
      `INSERT INTO fleet_vehicle_profiles(
         machine_id, plate_on_license, make, model, displacement_cc, vin, first_registration_date,
         fuel, power_kw, color, seats, holder_name, category_code, extra_fields_json,
         registration_document_id, registration_pdf_sha256, extraction_status, manual_fields_json,
         mismatch_warnings_json, revision, created_at, updated_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
         AND COALESCE((SELECT revision FROM fleet_vehicle_profiles WHERE machine_id=?), 0)=?
       ON CONFLICT(machine_id) DO UPDATE SET
         plate_on_license = excluded.plate_on_license,
         make = excluded.make,
         model = excluded.model,
         displacement_cc = excluded.displacement_cc,
         vin = excluded.vin,
         first_registration_date = excluded.first_registration_date,
         fuel = excluded.fuel,
         power_kw = excluded.power_kw,
         color = excluded.color,
         seats = excluded.seats,
         holder_name = excluded.holder_name,
         category_code = excluded.category_code,
         extra_fields_json = excluded.extra_fields_json,
         registration_document_id = excluded.registration_document_id,
         registration_pdf_sha256 = excluded.registration_pdf_sha256,
         extraction_status = excluded.extraction_status,
         manual_fields_json = excluded.manual_fields_json,
         mismatch_warnings_json = excluded.mismatch_warnings_json,
         revision = excluded.revision,
         updated_at = excluded.updated_at`
    ).bind(
      machineId, plateOnLicense, make, model, displacementCc, vinRaw, firstRegistrationDate,
      fuel, powerKw, color, seats, holderName, categoryCode, JSON.stringify(extraFields),
      registrationDocumentId, registrationPdfSha256, extractionStatus, JSON.stringify(nextManual),
      JSON.stringify(warnings), nextRevision, afterSerialized.createdAt, nowIso,
      auth.sessionHash, nowMs, machineId, expectedRevision
    ),
    db.prepare(
      `INSERT INTO fleet_vehicle_profile_history(
         machine_id, document_id, revision, action, operation_id, before_json, after_json, changed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      machineId,
      registrationDocumentId,
      nextRevision,
      action,
      opId,
      beforeSerialized ? stableReviewJson(beforeSerialized) : null,
      stableReviewJson(afterSerialized),
      nowIso
    )
  ];

  await db.batch(stmts);

  // Optionally sync confirmed brand/model (or confirmed plate if confirmPlateChange === true) onto fleet_records via applyFleetEdit
  if (input?.syncToMachineCard === true) {
    const mRow = await db.prepare(
      `SELECT revision, data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0`
    ).bind(machineId, machineId).first();
    if (mRow) {
      const mData = JSON.parse(mRow.data);
      const machinePatch = {};
      if (make && mData.brand !== make) machinePatch.brand = make;
      if (model && mData.model !== model) machinePatch.model = model;
      if (plateChanged && input?.confirmPlateChange === true && plateOnLicense) {
        machinePatch.name = plateOnLicense;
      }
      if (Object.keys(machinePatch).length > 0) {
        const h = await sha256('profile-machine-sync:' + opId + ':' + machineId);
        const editOpId = h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) +
          '-a' + h.slice(17, 20) + '-' + h.slice(20, 32);
        await applyFleetEdit(db, auth, {
          operationId: editOpId,
          kind: 'machine',
          machineId,
          recordId: machineId,
          revision: mRow.revision,
          data: machinePatch
        });
      }
    }
  }

  return responsePayload;
}

export async function saveVehiclePurchase(env, auth, machineId, input) {
  const db = env.FLEET_DB;
  const opId = typeof input?.operationId === 'string' ? input.operationId.trim() : '';
  if (!validOperationId(opId)) throw fleetError(400, 'invalid_operation_id');

  const machine = await requireActiveMachine(db, machineId);
  const existing = await db.prepare('SELECT * FROM fleet_vehicle_profiles WHERE machine_id=?').bind(machineId).first();
  const currentRev = existing ? Number(existing.revision) : 0;
  const expectedRevision = input?.expectedRevision === undefined ? currentRev : input.expectedRevision;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw fleetError(400, 'invalid_expected_revision');

  const purchaseCostCents = validateOptionalInt(
    input?.purchaseCostCents,
    0,
    50000000,
    'invalid_purchase_cost'
  );
  const resolvedCost = purchaseCostCents === undefined ? (existing?.purchase_cost_cents ?? null) : purchaseCostCents;
  const purchaseDate = input?.purchaseDate !== undefined
    ? normalizeBoundedText(String(input.purchaseDate || ''), 10, 'invalid_purchase_date')
    : (existing?.purchase_date || '');
  if (purchaseDate && !isValidIsoDate(purchaseDate)) throw fleetError(400, 'invalid_purchase_date');
  const purchaseNotes = input?.purchaseNotes !== undefined
    ? normalizeBoundedText(String(input.purchaseNotes || ''), 1000, 'invalid_purchase_notes')
    : (existing?.purchase_notes || '');

  let purchaseDocumentId = input?.purchaseDocumentId === undefined
    ? (existing?.purchase_document_id || null)
    : (input.purchaseDocumentId || null);
  let docSha = '';
  if (purchaseDocumentId) {
    if (!validFleetRecordId(purchaseDocumentId)) throw fleetError(400, 'invalid_fleet_target');
    const docRow = await db.prepare('SELECT id, machine_id, sha256 FROM fleet_documents WHERE id=?')
      .bind(purchaseDocumentId).first();
    if (!docRow) throw fleetError(404, 'document_not_found');
    if (docRow.machine_id !== machineId) throw fleetError(409, 'document_machine_mismatch');
    docSha = docRow.sha256;
  }

  const requestOpId = 'purchase:' + opId;
  const fingerprint = await sha256(stableReviewJson({
    machineId, expectedRevision, purchaseCostCents: resolvedCost, purchaseDate, purchaseDocumentId, purchaseNotes
  }));
  const prior = await readComplianceReceipt(db, requestOpId);
  if (prior) {
    if (prior.fingerprint !== fingerprint) throw fleetError(409, 'fleet_operation_conflict');
    return { ...JSON.parse(prior.response_json), replayed: true };
  }

  if (currentRev !== expectedRevision) throw fleetError(409, 'fleet_record_changed');

  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const nextRevision = currentRev + 1;
  const beforeSerialized = serializeVehicleProfile(existing);
  const baseProfile = beforeSerialized || {
    machineId,
    plateOnLicense: '',
    make: machine.data.brand || '',
    model: machine.data.model || '',
    displacementCc: null,
    vin: '',
    firstRegistrationDate: '',
    fuel: '',
    powerKw: '',
    color: '',
    seats: null,
    holderName: '',
    categoryCode: '',
    extraFields: {},
    registrationDocumentId: null,
    registrationPdfSha256: null,
    extractionStatus: 'manual',
    manualFields: {},
    mismatchWarnings: [],
    createdAt: nowIso
  };
  const afterSerialized = {
    ...baseProfile,
    purchaseCostCents: resolvedCost,
    purchaseCurrency: 'EUR',
    purchaseDate,
    purchaseDocumentId,
    purchaseNotes,
    revision: nextRevision,
    updatedAt: nowIso
  };
  const responsePayload = { saved: true, replayed: false, profile: afterSerialized };

  await db.batch([
    ...buildComplianceRequestAndJournalStmts(db, auth, {
      requestOpId,
      journalOpId: 'journal:' + requestOpId,
      domain: 'document',
      entityType: 'vehicle_profile',
      machineId,
      recordId: machineId,
      revision: nextRevision,
      archived: 0,
      beforeData: beforeSerialized,
      data: afterSerialized,
      docSha256: docSha,
      fingerprint,
      responsePayload,
      nowIso,
      nowMs
    }),
    db.prepare(
      `INSERT INTO fleet_vehicle_profiles(
         machine_id, make, model, purchase_cost_cents, purchase_currency, purchase_date,
         purchase_document_id, purchase_notes, revision, created_at, updated_at
       )
       SELECT ?, ?, ?, ?, 'EUR', ?, ?, ?, ?, ?, ?
       WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
         AND COALESCE((SELECT revision FROM fleet_vehicle_profiles WHERE machine_id=?), 0)=?
       ON CONFLICT(machine_id) DO UPDATE SET
         purchase_cost_cents = excluded.purchase_cost_cents,
         purchase_date = excluded.purchase_date,
         purchase_document_id = excluded.purchase_document_id,
         purchase_notes = excluded.purchase_notes,
         revision = excluded.revision,
         updated_at = excluded.updated_at`
    ).bind(
      machineId, baseProfile.make, baseProfile.model, resolvedCost, purchaseDate,
      purchaseDocumentId, purchaseNotes, nextRevision, baseProfile.createdAt, nowIso,
      auth.sessionHash, nowMs, machineId, expectedRevision
    ),
    db.prepare(
      `INSERT INTO fleet_vehicle_profile_history(
         machine_id, document_id, revision, action, operation_id, before_json, after_json, changed_at
       ) VALUES (?, ?, ?, 'purchase_updated', ?, ?, ?, ?)`
    ).bind(
      machineId,
      purchaseDocumentId,
      nextRevision,
      opId,
      beforeSerialized ? stableReviewJson(beforeSerialized) : null,
      stableReviewJson(afterSerialized),
      nowIso
    )
  ]);

  return responsePayload;
}
