import { athensNowParts, calendarDaysDiff } from '../insurance/insurance-status.js';

export const KTEO_REQUIREMENT_STATUSES = new Set(['required', 'not_required', 'unknown']);
export const KTEO_RESULT_STATUSES = new Set(['passed', 'conditional', 'failed', 'unknown']);

export function serializeKteoSettingRow(row, machineId = '') {
  if (!row) {
    return {
      machineId,
      requirementStatus: 'unknown',
      reason: '',
      revision: 0,
      updatedAt: null
    };
  }
  return {
    machineId: row.machine_id,
    requirementStatus: row.requirement_status,
    reason: row.reason || '',
    revision: row.revision,
    updatedAt: row.updated_at
  };
}

export function serializeKteoRecordRow(row) {
  return {
    id: row.id,
    machineId: row.machine_id,
    documentId: row.document_id || null,
    pdfSha256: row.pdf_sha256 || null,
    inspectionDate: row.inspection_date,
    nextDueDate: row.next_due_date || null,
    resultStatus: row.result_status || 'passed',
    stationName: row.station_name || '',
    certificateNumber: row.certificate_number || '',
    plateOnDocument: row.plate_on_document || '',
    costCents: row.cost_cents === null || row.cost_cents === undefined ? null : Number(row.cost_cents),
    currency: row.currency || 'EUR',
    notes: row.notes || '',
    extractionStatus: row.extraction_status,
    manualFields: JSON.parse(row.manual_fields_json || '{}'),
    mismatchWarnings: JSON.parse(row.mismatch_warnings_json || '[]'),
    revision: row.revision,
    archived: Boolean(row.archived),
    archivedAt: row.archived_at || null,
    archivedReason: row.archived_reason || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.document_id ? {
      viewUrl: `/api/fleet-web/v1/folder/documents/${encodeURIComponent(row.document_id)}/view`,
      downloadUrl: `/api/fleet-web/v1/folder/documents/${encodeURIComponent(row.document_id)}/download`
    } : {})
  };
}

function compareKteoChronoDesc(a, b) {
  if (a.inspectionDate !== b.inspectionDate) return a.inspectionDate > b.inspectionDate ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
}

export function analyzeMachineKteo(setting, records, now = new Date()) {
  const athensNow = athensNowParts(now);
  const nonArchived = records.filter(r => !r.archived).sort(compareKteoChronoDesc);
  const latestRecord = nonArchived[0] || null;
  const explicitStatus = setting?.requirementStatus || 'unknown';
  const effectiveRequirement = explicitStatus === 'unknown' && latestRecord ? 'required' : explicitStatus;

  let machineStatus = 'unknown';
  let compliant = false;
  let daysRemaining = null;
  let daysOverdue = null;

  if (effectiveRequirement === 'not_required') {
    machineStatus = 'not_required';
    compliant = true;
  } else if (effectiveRequirement === 'unknown') {
    machineStatus = 'unknown';
    compliant = false;
  } else if (!latestRecord) {
    machineStatus = 'missing_record';
    compliant = false;
  } else if (latestRecord.resultStatus === 'failed') {
    machineStatus = 'overdue';
    compliant = false;
    if (latestRecord.nextDueDate) {
      const diff = calendarDaysDiff(athensNow.date, latestRecord.nextDueDate);
      if (diff < 0) daysOverdue = Math.abs(diff);
      else daysRemaining = diff;
    }
  } else if (!latestRecord.nextDueDate) {
    // Never estimate or guess legal KTEO intervals when nextDueDate is unknown.
    machineStatus = 'next_due_unknown';
    compliant = false;
  } else {
    const diff = calendarDaysDiff(athensNow.date, latestRecord.nextDueDate);
    if (diff < 0) {
      machineStatus = 'overdue';
      compliant = false;
      daysOverdue = Math.abs(diff);
    } else if (diff <= 30) {
      machineStatus = 'due_soon';
      compliant = true;
      daysRemaining = diff;
    } else {
      machineStatus = 'valid';
      compliant = true;
      daysRemaining = diff;
    }
  }

  return {
    evaluatedAtDate: athensNow.date,
    timezone: 'Europe/Athens',
    legalDeadlineEstimated: false,
    requirementStatus: explicitStatus,
    effectiveRequirement,
    requirementReason: setting?.reason || '',
    requirementRevision: setting?.revision || 0,
    machineStatus,
    compliant,
    daysRemaining,
    daysOverdue,
    latestRecord,
    records
  };
}

// Contract for #154 (Notifications & Obligations)
export async function exportKteoObligations(db, now = new Date()) {
  const [machinesRes, settingsRes, recordsRes] = await db.batch([
    db.prepare(`SELECT record_id AS machineId, data FROM fleet_records
                WHERE kind='machine' AND machine_id=record_id AND deleted=0 ORDER BY machine_id`),
    db.prepare('SELECT * FROM fleet_kteo_machine_settings'),
    db.prepare('SELECT * FROM fleet_kteo_records WHERE archived=0 ORDER BY inspection_date DESC, id DESC')
  ]);

  const settingsMap = new Map();
  for (const s of settingsRes.results) {
    settingsMap.set(s.machine_id, serializeKteoSettingRow(s));
  }
  const recordsByMachine = new Map();
  for (const r of recordsRes.results) {
    if (!recordsByMachine.has(r.machine_id)) recordsByMachine.set(r.machine_id, []);
    recordsByMachine.get(r.machine_id).push(serializeKteoRecordRow(r));
  }

  return machinesRes.results.map(m => {
    const machineData = JSON.parse(m.data);
    const analysis = analyzeMachineKteo(
      settingsMap.get(m.machineId) || null,
      recordsByMachine.get(m.machineId) || [],
      now
    );
    return {
      machineId: m.machineId,
      machineName: machineData.name || m.machineId,
      ...analysis
    };
  });
}

// Contract for #155 (Financials) - unknown cost stays null, never 0
export async function exportKteoCosts(db, { machineId = '', fromDate = '', toDate = '' } = {}) {
  const clauses = ['archived=0'];
  const binds = [];
  if (machineId) {
    clauses.push('machine_id=?');
    binds.push(machineId);
  }
  if (fromDate) {
    clauses.push('inspection_date>=?');
    binds.push(fromDate);
  }
  if (toDate) {
    clauses.push('inspection_date<=?');
    binds.push(toDate);
  }
  const { results } = await db.prepare(
    `SELECT * FROM fleet_kteo_records WHERE ${clauses.join(' AND ')} ORDER BY inspection_date DESC, id DESC`
  ).bind(...binds).all();

  return results.map(row => ({
    recordId: row.id,
    machineId: row.machine_id,
    documentId: row.document_id || null,
    inspectionDate: row.inspection_date,
    nextDueDate: row.next_due_date || null,
    stationName: row.station_name || '',
    certificateNumber: row.certificate_number || '',
    costCents: row.cost_cents === null || row.cost_cents === undefined ? null : Number(row.cost_cents),
    currency: row.currency || 'EUR',
    costKnown: row.cost_cents !== null && row.cost_cents !== undefined
  }));
}
