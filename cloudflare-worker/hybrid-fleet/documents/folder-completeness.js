import { analyzeMachineInsurance, serializeInsurancePolicyRow } from '../insurance/insurance-status.js';
import { analyzeMachineKteo, serializeKteoRecordRow, serializeKteoSettingRow } from '../kteo/kteo-status.js';

/**
 * Authoritative Digital Folder completeness projection across active machines.
 * Counts ONLY real, non-archived, blob-verified PDFs stored in R2/D1.
 * Keeps digitization completeness strictly distinct from coverage validity, and excludes
 * ONLY explicitly declared `not_required` machines from the KTEO denominator.
 */
export async function getFleetFolderCompleteness(db, { filter = 'all', now = new Date() } = {}) {
  const [machinesRes, docsRes, policiesRes, kteoSettingsRes, kteoRecordsRes] = await db.batch([
    db.prepare(
      `SELECT record_id AS machineId, data
       FROM fleet_records
       WHERE kind='machine' AND machine_id=record_id AND deleted=0
       ORDER BY machine_id`
    ),
    db.prepare(
      `SELECT d.id, d.machine_id AS machineId, d.category, d.title, d.document_date AS documentDate,
              d.sha256, d.size_bytes AS sizeBytes, d.source_record_id AS sourceRecordId, d.updated_at AS updatedAt
       FROM fleet_documents d
       JOIN fleet_document_blobs b ON b.sha256 = d.sha256
       WHERE d.archived = 0 AND b.size_bytes > 0
       ORDER BY d.document_date DESC, d.updated_at DESC, d.id DESC`
    ),
    db.prepare(
      `SELECT * FROM fleet_insurance_policies WHERE archived=0 ORDER BY start_date ASC, end_date ASC, id ASC`
    ),
    db.prepare(
      `SELECT * FROM fleet_kteo_machine_settings`
    ),
    db.prepare(
      `SELECT * FROM fleet_kteo_records WHERE archived=0 ORDER BY inspection_date DESC, id DESC`
    )
  ]);

  const docsByMachine = new Map();
  for (const d of docsRes.results) {
    if (!docsByMachine.has(d.machineId)) docsByMachine.set(d.machineId, []);
    docsByMachine.get(d.machineId).push(d);
  }

  const policiesByMachine = new Map();
  for (const p of policiesRes.results) {
    if (!policiesByMachine.has(p.machine_id)) policiesByMachine.set(p.machine_id, []);
    policiesByMachine.get(p.machine_id).push(serializeInsurancePolicyRow(p));
  }

  const kteoSettingsByMachine = new Map();
  for (const s of kteoSettingsRes.results) {
    kteoSettingsByMachine.set(s.machine_id, serializeKteoSettingRow(s, s.machine_id));
  }

  const kteoRecordsByMachine = new Map();
  for (const r of kteoRecordsRes.results) {
    if (!kteoRecordsByMachine.has(r.machine_id)) kteoRecordsByMachine.set(r.machine_id, []);
    kteoRecordsByMachine.get(r.machine_id).push(serializeKteoRecordRow(r));
  }

  const machineRows = machinesRes.results.map(m => {
    const data = JSON.parse(m.data);
    const docs = docsByMachine.get(m.machineId) || [];
    const regDocs = docs.filter(d => d.category === 'registration');
    const insDocs = docs.filter(d => d.category === 'insurance');
    const kteoDocs = docs.filter(d => d.category === 'kteo');
    const purchaseDocs = docs.filter(d => d.category === 'purchase');
    const otherDocs = docs.filter(d => d.category === 'other');

    const insAnalysis = analyzeMachineInsurance(policiesByMachine.get(m.machineId) || [], now);
    const kteoAnalysis = analyzeMachineKteo(
      kteoSettingsByMachine.get(m.machineId) || null,
      kteoRecordsByMachine.get(m.machineId) || [],
      now
    );

    const hasRegistrationPdf = regDocs.length > 0;
    const hasInsurancePdf = insDocs.length > 0;
    const hasActiveInsurancePdf = Boolean(
      insAnalysis.activePolicy?.pdfSha256 ||
      insAnalysis.upcomingPolicies.some(p => Boolean(p.pdfSha256))
    );
    const insuranceExpiredOnlyPdf = hasInsurancePdf && insAnalysis.machineStatus !== 'active' && insAnalysis.machineStatus !== 'future_only';

    const kteoReq = kteoAnalysis.requirementStatus; // 'required' | 'not_required' | 'unknown'
    const hasKteoPdf = kteoDocs.length > 0;
    const kteoStatus = kteoReq === 'not_required'
      ? 'not_required'
      : (hasKteoPdf ? 'complete' : (kteoReq === 'unknown' ? 'unknown' : 'missing'));

    const missingAny = !hasRegistrationPdf || !hasInsurancePdf || (kteoReq === 'required' && !hasKteoPdf);

    return {
      machineId: m.machineId,
      machineName: data.name || m.machineId,
      brand: data.brand || '',
      model: data.model || '',
      registration: {
        status: hasRegistrationPdf ? 'complete' : 'missing',
        hasPdf: hasRegistrationPdf,
        count: regDocs.length,
        latestDocumentId: regDocs[0]?.id || null,
        deepLink: `/fleet-ui/#/machines/${encodeURIComponent(m.machineId)}/folder`
      },
      insurance: {
        status: hasInsurancePdf ? 'complete' : 'missing',
        hasPdf: hasInsurancePdf,
        hasCurrentPdf: hasActiveInsurancePdf,
        expiredOnlyPdf: insuranceExpiredOnlyPdf,
        validityStatus: insAnalysis.machineStatus,
        hasCoverageGap: insAnalysis.hasCoverageGap,
        count: insDocs.length,
        latestDocumentId: insDocs[0]?.id || null,
        deepLink: `/fleet-ui/#/machines/${encodeURIComponent(m.machineId)}/insurance`
      },
      kteo: {
        status: kteoStatus,
        requirementStatus: kteoReq,
        hasPdf: hasKteoPdf,
        validityStatus: kteoAnalysis.machineStatus,
        count: kteoDocs.length,
        latestDocumentId: kteoDocs[0]?.id || null,
        deepLink: `/fleet-ui/#/machines/${encodeURIComponent(m.machineId)}/kteo`
      },
      purchaseCount: purchaseDocs.length,
      otherCount: otherDocs.length,
      totalPdfCount: docs.length,
      missingAny
    };
  });

  machineRows.sort((a, b) =>
    String(a.machineName).localeCompare(String(b.machineName), 'el', { numeric: true }) ||
    a.machineId.localeCompare(b.machineId)
  );

  const totalMachines = machineRows.length;
  const regComplete = machineRows.filter(m => m.registration.hasPdf).length;
  const insComplete = machineRows.filter(m => m.insurance.hasPdf).length;
  const insActiveValidity = machineRows.filter(m => m.insurance.validityStatus === 'active').length;
  const insExpiredOnlyPdf = machineRows.filter(m => m.insurance.expiredOnlyPdf).length;

  const kteoRequiredRows = machineRows.filter(m => m.kteo.requirementStatus === 'required');
  const kteoNotRequiredCount = machineRows.filter(m => m.kteo.requirementStatus === 'not_required').length;
  const kteoUnknownCount = machineRows.filter(m => m.kteo.requirementStatus === 'unknown').length;
  const kteoRequiredComplete = kteoRequiredRows.filter(m => m.kteo.hasPdf).length;
  const kteoUnknownWithPdf = machineRows.filter(m => m.kteo.requirementStatus === 'unknown' && m.kteo.hasPdf).length;

  const filteredMachines = machineRows.filter(m => {
    if (filter === 'registration_missing') return !m.registration.hasPdf;
    if (filter === 'insurance_missing') return !m.insurance.hasPdf;
    if (filter === 'kteo_missing') return m.kteo.requirementStatus === 'required' && !m.kteo.hasPdf;
    if (filter === 'kteo_unknown') return m.kteo.requirementStatus === 'unknown';
    if (filter === 'pending') return m.missingAny || m.kteo.requirementStatus === 'unknown' || m.insurance.expiredOnlyPdf;
    return true;
  });

  return {
    totalMachines,
    summary: {
      registration: {
        completeCount: regComplete,
        totalCount: totalMachines,
        missingCount: totalMachines - regComplete
      },
      insurance: {
        completeCount: insComplete,
        totalCount: totalMachines,
        missingCount: totalMachines - insComplete,
        activeCoverageCount: insActiveValidity,
        expiredOnlyPdfCount: insExpiredOnlyPdf
      },
      kteo: {
        completeCount: kteoRequiredComplete + kteoUnknownWithPdf,
        requiredCompleteCount: kteoRequiredComplete,
        requiredCount: kteoRequiredRows.length,
        missingCount: kteoRequiredRows.length - kteoRequiredComplete,
        notRequiredCount: kteoNotRequiredCount,
        unknownRequirementCount: kteoUnknownCount
      }
    },
    machines: filteredMachines
  };
}
