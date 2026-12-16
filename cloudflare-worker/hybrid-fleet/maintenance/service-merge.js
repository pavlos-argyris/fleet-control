import '../../public/service-model.js';
import '../../public/fleet-operations-model.js';
import { ensureSchema0024 } from '../database/schema-0024.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetHistoryMetrics } from '../mileage/history-metrics.js';
import { serviceLifecycleMetrics } from './service-lifecycle.js';
import { distinctServiceInvoices, withConfirmedMaintenance } from './service-work.js';
import { fleetError, requireClassicId, sha256, validOperationId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';

function mergeTaskList(primaryTasks, secondaryTasks) {
  const seen = new Set();
  const out = [];
  for (const list of [primaryTasks, secondaryTasks]) {
    for (const raw of Array.isArray(list) ? list : []) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      const key = clean.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function mergeNotesText(a, b) {
  const parts = [String(a || '').trim(), String(b || '').trim()].filter(Boolean);
  if (parts.length <= 1) return parts[0] || '';
  return parts[0] === parts[1] ? parts[0] : parts.join('\n');
}

function mergeServiceRecords(primary, secondary, movedInvoices, at) {
  const tasks = mergeTaskList(primary.tasks, secondary.tasks);
  const notes = mergeNotesText(primary.notes, secondary.notes);
  const workshop = String(primary.workshop || '').trim() || String(secondary.workshop || '').trim();
  const cost = String(primary.cost || '').trim() || String(secondary.cost || '').trim();
  const oilChanged = primary.oilChanged === true || secondary.oilChanged === true;
  const majorService = primary.majorService === true || secondary.majorService === true;
  const majorServiceMilestoneKm = Math.max(
    Number(primary.majorServiceMilestoneKm || 0),
    Number(secondary.majorServiceMilestoneKm || 0)
  );

  let serviceLifecycle = primary.serviceLifecycle || secondary.serviceLifecycle || undefined;
  if (primary.serviceLifecycle || secondary.serviceLifecycle) {
    const pLc = primary.serviceLifecycle || {};
    const sLc = secondary.serviceLifecycle || {};
    const reqWork = mergeTaskList(pLc.requestedWork, sLc.requestedWork);
    const tNotesMap = new Map();
    for (const item of [...(pLc.transferredNotes || []), ...(sLc.transferredNotes || [])]) {
      if (item && item.id) tNotesMap.set(item.id, item);
    }
    serviceLifecycle = {
      ...sLc,
      ...pLc,
      ...(reqWork.length ? { requestedWork: reqWork } : {}),
      ...(tNotesMap.size ? { transferredNotes: [...tNotesMap.values()] } : {}),
      manualFields: { ...(sLc.manualFields || {}), ...(pLc.manualFields || {}) },
      workCorrections: { ...(sLc.workCorrections || {}), ...(pLc.workCorrections || {}) },
      completion: pLc.completion || sLc.completion
    };
  }

  const merged = {
    ...secondary,
    ...primary,
    id: primary.id,
    type: 'service',
    tasks,
    notes,
    workshop,
    cost,
    oilChanged,
    majorService,
    ...(majorServiceMilestoneKm ? { majorServiceMilestoneKm } : {}),
    ...(serviceLifecycle ? { serviceLifecycle } : {}),
    mergedFrom: [
      ...(Array.isArray(primary.mergedFrom) ? primary.mergedFrom : []),
      { id: secondary.id, date: secondary.date, km: secondary.km, at }
    ],
    updatedAt: at
  };

  if (merged.serviceLifecycle && movedInvoices.length) {
    return withConfirmedMaintenance(merged, distinctServiceInvoices(movedInvoices));
  }
  return merged;
}

async function loadMergeTargets(db, bikeId, primaryEntryId, secondaryEntryId) {
  const [machineRow, primaryRow, secondaryRow, otherHistoryRes, allInvoicesRes, allJobsRes, baselineLinksRes] = await Promise.all([
    db.prepare(`SELECT revision,data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, bikeId).first(),
    db.prepare(`SELECT revision,data FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, primaryEntryId).first(),
    db.prepare(`SELECT revision,data FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, secondaryEntryId).first(),
    db.prepare(`SELECT record_id,kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id NOT IN (?,?) LIMIT 501`)
      .bind(bikeId, primaryEntryId, secondaryEntryId).all(),
    db.prepare(`SELECT record_id,revision,service_id,data FROM fleet_records WHERE kind='invoice' AND machine_id=? AND service_id IN (?,?) AND deleted=0`)
      .bind(bikeId, primaryEntryId, secondaryEntryId).all(),
    db.prepare(`SELECT operation_id,service_id,status,input FROM fleet_invoice_jobs WHERE machine_id=? AND service_id IN (?,?)`)
      .bind(bikeId, primaryEntryId, secondaryEntryId).all(),
    db.prepare(`SELECT file_key,service_id FROM fleet_baseline_document_links WHERE machine_id=? AND service_id=?`)
      .bind(bikeId, secondaryEntryId).all()
  ]);
  if (!machineRow) throw fleetError(404, 'fleet_machine_missing');
  if (!primaryRow || !secondaryRow) throw fleetError(404, 'fleet_service_missing');
  return {
    machineRow,
    primaryRow,
    secondaryRow,
    otherHistory: otherHistoryRes.results,
    primaryInvoices: allInvoicesRes.results.filter(r => r.service_id === primaryEntryId),
    secondaryInvoices: allInvoicesRes.results.filter(r => r.service_id === secondaryEntryId),
    secondaryJobs: allJobsRes.results.filter(j => j.service_id === secondaryEntryId),
    secondaryBaselineLinks: baselineLinksRes.results
  };
}

export async function previewServiceMerge(db, input) {
  await ensureSchema0024(db);
  const bikeId = requireClassicId(input?.bikeId);
  const primaryEntryId = requireClassicId(input?.primaryEntryId);
  const secondaryEntryId = requireClassicId(input?.secondaryEntryId);
  if (primaryEntryId === secondaryEntryId) throw fleetError(400, 'invalid_service_merge_same');

  const ctx = await loadMergeTargets(db, bikeId, primaryEntryId, secondaryEntryId);
  const bike = JSON.parse(ctx.machineRow.data);
  const primary = JSON.parse(ctx.primaryRow.data);
  const secondary = JSON.parse(ctx.secondaryRow.data);
  const allCombinedInvoices = [...ctx.primaryInvoices, ...ctx.secondaryInvoices];
  const merged = mergeServiceRecords(primary, secondary, allCombinedInvoices, new Date().toISOString());

  const beforeHistory = [...ctx.otherHistory.map(r => JSON.parse(r.data)), primary, secondary];
  const afterHistory = [...ctx.otherHistory.map(r => JSON.parse(r.data)), merged];
  const metricsFn = merged.serviceLifecycle ? serviceLifecycleMetrics : fleetHistoryMetrics;
  const beforeBike = globalThis.FleetOperationsModel.metrics(bike, beforeHistory, false);
  const afterBikeRaw = metricsFn(bike, secondary, merged, ctx.otherHistory);
  const afterBike = globalThis.FleetOperationsModel.metrics(afterBikeRaw, afterHistory, false);

  return {
    preview: true,
    bikeId,
    bikeName: bike.name || '',
    primary: {
      entryId: primaryEntryId,
      date: primary.date,
      km: primary.km,
      tasks: primary.tasks || [],
      notes: primary.notes || '',
      invoiceCount: ctx.primaryInvoices.length
    },
    secondary: {
      entryId: secondaryEntryId,
      date: secondary.date,
      km: secondary.km,
      tasks: secondary.tasks || [],
      notes: secondary.notes || '',
      invoiceCount: ctx.secondaryInvoices.length,
      jobCount: ctx.secondaryJobs.length,
      baselineLinkCount: ctx.secondaryBaselineLinks.length
    },
    merged: {
      entryId: primaryEntryId,
      date: merged.date,
      km: merged.km,
      tasks: merged.tasks,
      notes: merged.notes,
      workshop: merged.workshop,
      oilChanged: merged.oilChanged,
      majorService: merged.majorService,
      totalInvoices: allCombinedInvoices.length,
      movedJobs: ctx.secondaryJobs.length,
      movedBaselineLinks: ctx.secondaryBaselineLinks.length
    },
    impact: {
      before: beforeBike,
      after: afterBike
    }
  };
}

export async function executeServiceMerge(db, auth, input) {
  await ensureSchema0024(db);
  const bikeId = requireClassicId(input?.bikeId);
  const primaryEntryId = requireClassicId(input?.primaryEntryId);
  const secondaryEntryId = requireClassicId(input?.secondaryEntryId);
  if (primaryEntryId === secondaryEntryId) throw fleetError(400, 'invalid_service_merge_same');
  if (input?.confirm !== true) throw fleetError(400, 'service_merge_confirmation_required');
  const operationId = validOperationId(input?.operationId || '') ? input.operationId : 'merge:' + crypto.randomUUID();
  const reason = typeof input?.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 400) : 'Χειροκίνητη συγχώνευση service';

  const prior = await db.prepare('SELECT merge_id, primary_entry_id, secondary_entry_id FROM fleet_service_merges WHERE operation_id=?')
    .bind(operationId).first();
  if (prior) {
    return { merged: true, replayed: true, mergeId: prior.merge_id, primaryEntryId: prior.primary_entry_id, secondaryEntryId: prior.secondary_entry_id };
  }

  const ctx = await loadMergeTargets(db, bikeId, primaryEntryId, secondaryEntryId);
  const bike = JSON.parse(ctx.machineRow.data);
  const primary = JSON.parse(ctx.primaryRow.data);
  const secondary = JSON.parse(ctx.secondaryRow.data);
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const mergeId = crypto.randomUUID();

  const allCombinedInvoices = [...ctx.primaryInvoices, ...ctx.secondaryInvoices];
  const merged = mergeServiceRecords(primary, secondary, allCombinedInvoices, now);
  const mergedSerialized = stableReviewJson(merged);
  const metricsFn = merged.serviceLifecycle ? serviceLifecycleMetrics : fleetHistoryMetrics;
  const nextMachine = metricsFn(bike, secondary, merged, [
    ...ctx.otherHistory.map(r => ({ data: r.data }))
  ]);
  nextMachine.updatedAt = now;
  const machineSerialized = stableReviewJson(nextMachine);

  const opPrimary = operationId + ':primary';
  const opSecondary = operationId + ':secondary';
  const opMachine = operationId + ':machine';
  const [fpPrimary, fpSecondary, fpMachine] = await Promise.all([
    sha256(mergedSerialized),
    sha256('delete:' + secondaryEntryId),
    sha256(machineSerialized)
  ]);

  const movedInvoicesMeta = [];
  const invoiceStmts = [];
  for (let i = 0; i < ctx.secondaryInvoices.length; i++) {
    const inv = ctx.secondaryInvoices[i];
    const invOp = `${operationId}:inv:${i}`;
    const invFp = await sha256(inv.data);
    movedInvoicesMeta.push({ recordId: inv.record_id, fromServiceId: secondaryEntryId, toServiceId: primaryEntryId, beforeRevision: inv.revision });
    invoiceStmts.push(
      db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
        SELECT ?,?,'invoice',?,?,?,?,0,?,?
        WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
          AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(invOp, invFp, bikeId, inv.record_id, primaryEntryId, inv.revision + 1, inv.data, now,
          auth.sessionHash, nowMs, bikeId, inv.record_id, inv.revision),
      db.prepare(`UPDATE fleet_records SET service_id=? WHERE kind='invoice' AND machine_id=? AND record_id=? AND service_id=? AND deleted=0
        AND EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)`)
        .bind(primaryEntryId, bikeId, inv.record_id, secondaryEntryId, invOp)
    );
  }

  const movedJobsMeta = [];
  const jobStmts = [];
  for (const job of ctx.secondaryJobs) {
    const parsedInput = JSON.parse(job.input || '{}');
    const updatedInputObj = {
      ...parsedInput,
      serviceId: primaryEntryId,
      ...(parsedInput.manualTarget ? { manualTarget: { ...parsedInput.manualTarget, serviceId: primaryEntryId } } : {})
    };
    movedJobsMeta.push({ jobId: job.operation_id, fromServiceId: secondaryEntryId, beforeInput: job.input });
    jobStmts.push(
      db.prepare(`UPDATE fleet_invoice_jobs SET service_id=?, input=? WHERE operation_id=? AND machine_id=? AND service_id=?
        AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`)
        .bind(primaryEntryId, stableReviewJson(updatedInputObj), job.operation_id, bikeId, secondaryEntryId, auth.sessionHash, nowMs)
    );
  }

  const movedBaselineMeta = ctx.secondaryBaselineLinks.map(l => ({ fileKey: l.file_key, fromServiceId: secondaryEntryId }));
  const baselineStmts = ctx.secondaryBaselineLinks.length ? [
    db.prepare(`UPDATE fleet_baseline_document_links SET service_id=? WHERE machine_id=? AND service_id=?
      AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`)
      .bind(primaryEntryId, bikeId, secondaryEntryId, auth.sessionHash, nowMs)
  ] : [];

  const [mutPrimary, mutSecondary, mutMachine] = await db.batch([
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'service',?,?,?, ?,0,?,?
      WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opPrimary, fpPrimary, bikeId, primaryEntryId, '', ctx.primaryRow.revision + 1, mergedSerialized, now,
        auth.sessionHash, nowMs,
        bikeId, primaryEntryId, ctx.primaryRow.revision,
        bikeId, secondaryEntryId, ctx.secondaryRow.revision,
        bikeId, bikeId, ctx.machineRow.revision),
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'service',?,?,?, ?,1,NULL,?
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opSecondary, fpSecondary, bikeId, secondaryEntryId, '', ctx.secondaryRow.revision + 1, now,
        opPrimary, bikeId, secondaryEntryId, ctx.secondaryRow.revision),
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'machine',?,?,?, ?,0,?,?
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(opMachine, fpMachine, bikeId, bikeId, '', ctx.machineRow.revision + 1, machineSerialized, now,
        opPrimary, bikeId, bikeId, ctx.machineRow.revision),
    ...invoiceStmts,
    ...jobStmts,
    ...baselineStmts,
    db.prepare(`INSERT INTO fleet_service_merges(
      merge_id, operation_id, machine_id, primary_entry_id, secondary_entry_id,
      before_primary_json, before_secondary_json, before_machine_json,
      moved_invoices_json, moved_jobs_json, moved_baseline_links_json,
      reason, merged_at, merged_by)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,'Fleet'
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)`)
      .bind(mergeId, operationId, bikeId, primaryEntryId, secondaryEntryId,
        ctx.primaryRow.data, ctx.secondaryRow.data, ctx.machineRow.data,
        JSON.stringify(movedInvoicesMeta), JSON.stringify(movedJobsMeta), JSON.stringify(movedBaselineMeta),
        reason, now, opPrimary)
  ]);

  if (!mutPrimary.meta.changes || !mutSecondary.meta.changes || !mutMachine.meta.changes) {
    throw fleetError(409, 'fleet_record_changed');
  }

  return {
    merged: true,
    mergeId,
    bikeId,
    primaryEntryId,
    secondaryEntryId,
    movedInvoices: movedInvoicesMeta.length,
    movedJobs: movedJobsMeta.length
  };
}

export async function listServiceMerges(db, bikeId = '') {
  await ensureSchema0024(db);
  const cleanBike = bikeId ? requireClassicId(bikeId) : '';
  const { results } = await db.prepare(`SELECT merge_id, machine_id, primary_entry_id, secondary_entry_id,
    before_primary_json, before_secondary_json, moved_invoices_json, moved_jobs_json, reason, merged_at, unmerged_at, unmerge_reason
    FROM fleet_service_merges
    WHERE (?='' OR machine_id=?)
    ORDER BY merged_at DESC LIMIT 100`).bind(cleanBike, cleanBike).all();
  return results.map(r => {
    const bp = JSON.parse(r.before_primary_json || '{}');
    const bs = JSON.parse(r.before_secondary_json || '{}');
    const inv = JSON.parse(r.moved_invoices_json || '[]');
    return {
      id: r.merge_id,
      mergeId: r.merge_id,
      bikeId: r.machine_id,
      primaryEntryId: r.primary_entry_id,
      secondaryEntryId: r.secondary_entry_id,
      primaryDate: bp.date || '',
      primaryKm: bp.km ?? null,
      secondaryDate: bs.date || '',
      secondaryKm: bs.km ?? null,
      movedInvoiceCount: inv.length,
      reason: r.reason,
      mergedAt: r.merged_at,
      unmergedAt: r.unmerged_at || '',
      unmergeReason: r.unmerge_reason || ''
    };
  });
}

export async function unmergeServiceMerge(db, auth, input) {
  await ensureSchema0024(db);
  const mergeId = requireClassicId(input?.mergeId);
  if (input?.confirm !== true) throw fleetError(400, 'service_unmerge_confirmation_required');
  const reason = typeof input?.reason === 'string' && input.reason.trim() ? input.reason.trim().slice(0, 400) : 'Αναίρεση συγχώνευσης service';

  const row = await db.prepare(`SELECT * FROM fleet_service_merges WHERE merge_id=?`).bind(mergeId).first();
  if (!row) throw fleetError(404, 'service_merge_not_found');
  if (row.unmerged_at) throw fleetError(409, 'service_merge_already_unmerged');

  const bikeId = row.machine_id;
  const primaryId = row.primary_entry_id;
  const secondaryId = row.secondary_entry_id;
  const [machineRow, primaryRow, secondaryRow, otherHistoryRes] = await Promise.all([
    db.prepare(`SELECT revision,data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0`).bind(bikeId, bikeId).first(),
    db.prepare(`SELECT revision,deleted,data FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=?`).bind(bikeId, primaryId).first(),
    db.prepare(`SELECT revision,deleted FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=?`).bind(bikeId, secondaryId).first(),
    db.prepare(`SELECT record_id,kind,data FROM fleet_records WHERE kind IN ('service','mileage') AND machine_id=? AND deleted=0 AND record_id NOT IN (?,?) LIMIT 501`)
      .bind(bikeId, primaryId, secondaryId).all()
  ]);
  if (!machineRow) throw fleetError(404, 'fleet_machine_missing');
  if (!primaryRow || primaryRow.deleted) throw fleetError(409, 'service_merge_primary_missing');

  const now = new Date().toISOString();
  const nowMs = Date.now();
  const opBase = `unmerge:${mergeId}:${Date.now()}`;
  const beforePrimary = JSON.parse(row.before_primary_json);
  const beforeSecondary = JSON.parse(row.before_secondary_json);
  const restoredPrimary = { ...beforePrimary, updatedAt: now };
  const restoredSecondary = { ...beforeSecondary, updatedAt: now };
  const primarySerialized = stableReviewJson(restoredPrimary);
  const secondarySerialized = stableReviewJson(restoredSecondary);

  const bike = JSON.parse(machineRow.data);
  const historyWithPrimary = [...otherHistoryRes.results, { data: primarySerialized }];
  const metricsFn = restoredSecondary.serviceLifecycle ? serviceLifecycleMetrics : fleetHistoryMetrics;
  const nextMachine = metricsFn(bike, null, restoredSecondary, historyWithPrimary);
  nextMachine.updatedAt = now;
  const machineSerialized = stableReviewJson(nextMachine);

  const [fpP, fpS, fpM] = await Promise.all([
    sha256(primarySerialized),
    sha256(secondarySerialized),
    sha256(machineSerialized)
  ]);

  const movedInvoices = JSON.parse(row.moved_invoices_json || '[]');
  const invStmts = [];
  for (let i = 0; i < movedInvoices.length; i++) {
    const item = movedInvoices[i];
    const invRow = await db.prepare(`SELECT revision,data,deleted FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=?`)
      .bind(bikeId, item.recordId).first();
    if (!invRow || invRow.deleted) continue;
    const invOp = `${opBase}:inv:${i}`;
    const invFp = await sha256(invRow.data);
    invStmts.push(
      db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
        SELECT ?,?,'invoice',?,?,?,?,0,?,?
        WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
          AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(invOp, invFp, bikeId, item.recordId, secondaryId, invRow.revision + 1, invRow.data, now,
          auth.sessionHash, nowMs, bikeId, item.recordId, invRow.revision),
      db.prepare(`UPDATE fleet_records SET service_id=? WHERE kind='invoice' AND machine_id=? AND record_id=? AND deleted=0
        AND EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)`)
        .bind(secondaryId, bikeId, item.recordId, invOp)
    );
  }

  const movedJobs = JSON.parse(row.moved_jobs_json || '[]');
  const jobStmts = movedJobs.map(j =>
    db.prepare(`UPDATE fleet_invoice_jobs SET service_id=?, input=? WHERE operation_id=? AND machine_id=? AND service_id=?
      AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`)
      .bind(secondaryId, j.beforeInput, j.jobId, bikeId, primaryId, auth.sessionHash, nowMs)
  );

  const movedBaseline = JSON.parse(row.moved_baseline_links_json || '[]');
  const baselineStmts = movedBaseline.map(b =>
    db.prepare(`UPDATE fleet_baseline_document_links SET service_id=? WHERE machine_id=? AND service_id=? AND file_key=?
      AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`)
      .bind(secondaryId, bikeId, primaryId, b.fileKey, auth.sessionHash, nowMs)
  );

  const secRev = (secondaryRow?.revision || 0) + 1;
  const [mutP, mutS, mutM] = await db.batch([
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'service',?,?,?, ?,0,?,?
      WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        AND EXISTS(SELECT 1 FROM fleet_service_merges WHERE merge_id=? AND unmerged_at IS NULL)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(`${opBase}:p`, fpP, bikeId, primaryId, '', primaryRow.revision + 1, primarySerialized, now,
        auth.sessionHash, nowMs, bikeId, primaryId, primaryRow.revision, mergeId),
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'service',?,?,?, ?,0,?,?
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(`${opBase}:s`, fpS, bikeId, secondaryId, '', secRev, secondarySerialized, now, `${opBase}:p`),
    db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
      SELECT ?,?,'machine',?,?,?, ?,0,?,?
      WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND revision=?)
      ON CONFLICT(operation_id) DO NOTHING`)
      .bind(`${opBase}:m`, fpM, bikeId, bikeId, '', machineRow.revision + 1, machineSerialized, now,
        `${opBase}:p`, bikeId, bikeId, machineRow.revision),
    ...invStmts,
    ...jobStmts,
    ...baselineStmts,
    db.prepare(`UPDATE fleet_service_merges SET unmerged_at=?, unmerged_by='Fleet', unmerge_reason=?
      WHERE merge_id=? AND unmerged_at IS NULL AND EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)`)
      .bind(now, reason, mergeId, `${opBase}:p`)
  ]);

  if (!mutP.meta.changes || !mutS.meta.changes || !mutM.meta.changes) {
    throw fleetError(409, 'fleet_record_changed');
  }

  return { unmerged: true, mergeId, bikeId, primaryEntryId: primaryId, secondaryEntryId: secondaryId };
}
