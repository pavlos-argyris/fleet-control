import { ensureSchema0024 } from '../database/schema-0024.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { classicVisibleInvoice, documentKey, invoiceFile } from '../documents/classic-files.js';
import { verifiedServiceTarget } from '../maintenance/classic-maintenance.js';
import { fleetError, requireClassicId, sha256, validFleetRecordId, validOperationId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { confirmedInvoiceForServiceQr, documentQr, visibleReconciledInvoice } from './invoice-identity.js';
import { resolveInvoiceSupplier } from './supplier-normalization.js';
import { invoiceJobProgress, invoiceReason, manuallyRetryableInvoiceReasons, visibleInvoiceJob } from './invoice-retry.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';

const ACTIVE_TARGET = `EXISTS(SELECT 1 FROM fleet_records s JOIN fleet_records b ON b.kind='machine'
  AND b.machine_id=s.machine_id AND b.record_id=s.machine_id AND b.deleted=0
  WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0)`;

async function r2Verified(bucket, sha, size) {
  if (!bucket || !/^[a-f0-9]{64}$/.test(sha || '') || !Number.isSafeInteger(size) || size <= 0) return false;
  const head = await bucket.head('sha256/' + sha);
  return Boolean(head && head.size === size && head.checksums?.toJSON()?.sha256 === sha);
}

export async function invoiceSummary(db) {
  await ensureSchema0024(db);
  const [stamp, jobsRes, unreviewedRes, baselineFilesRes, dismissedRes] = await Promise.all([
    db.prepare('SELECT COALESCE(MAX(cursor),0) AS version FROM fleet_mutations').first(),
    db.prepare(`SELECT j.operation_id,j.machine_id,j.service_id,j.status,j.reason,j.input,raw.record_id AS original_pdf
      FROM fleet_invoice_jobs j
      LEFT JOIN fleet_records raw ON raw.kind='invoice' AND raw.machine_id=j.machine_id AND raw.service_id=j.service_id
        AND raw.record_id=j.invoice_id AND raw.deleted=0 AND json_extract(raw.data,'$.documentOnly')=1
      WHERE j.status IN ('queued','running','review') AND ${visibleInvoiceJob}
      LIMIT 501`).all(),
    db.prepare(`SELECT i.record_id,i.machine_id,i.service_id,
      COALESCE(json_extract(i.data,'$.documentOnly'),0) AS doc_only,
      COALESCE(json_extract(i.data,'$.contentType'),'') AS content_type
      FROM fleet_records i
      JOIN fleet_records b ON b.machine_id=i.machine_id AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0
      JOIN fleet_records s ON s.machine_id=i.machine_id AND s.kind='service' AND s.record_id=i.service_id AND s.deleted=0
      WHERE i.kind='invoice' AND i.deleted=0 AND ${classicVisibleInvoice}
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=1
      LIMIT 501`).all(),
    db.prepare(`SELECT l.file_key,l.machine_id,l.service_id
      FROM fleet_baseline_document_links l
      JOIN fleet_baseline_rows d ON d.kind='document' AND d.machine_id='' AND d.record_id=l.file_key
      JOIN fleet_records b ON b.kind='machine' AND b.machine_id=l.machine_id AND b.record_id=b.machine_id AND b.deleted=0
      JOIN fleet_records s ON s.kind='service' AND s.machine_id=l.machine_id AND s.record_id=l.service_id AND s.deleted=0
      WHERE (json_extract(d.details,'$.contentType')='application/pdf'
        OR (json_extract(d.details,'$.contentType') IS NULL AND lower(l.file_key) LIKE '%.pdf'))
      AND NOT EXISTS(SELECT 1 FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
        AND i.machine_id=l.machine_id AND (json_extract(i.data,'$.attachmentKey')=l.file_key
          OR json_extract(i.data,'$.sourcePhotoKey')=l.file_key))
      LIMIT 501`).all(),
    db.prepare('SELECT COUNT(*) AS n FROM fleet_invoice_dismissed WHERE reopened_at IS NULL').first().catch(() => ({ n: 0 }))
  ]);

  const retrySourceKeys = new Set();
  const reviewJobs = [];
  let processingCount = 0;
  for (const job of jobsRes.results) {
    const source = JSON.parse(job.input);
    const key = job.original_pdf
      ? documentKey(job.machine_id, job.service_id, 'invoice', job.original_pdf)
      : source.source === 'stored-pdf'
        ? documentKey(job.machine_id, job.service_id, source.sourceRevision ? 'invoice' : 'original', source.sourceId)
        : '';
    if (key) retrySourceKeys.add(key);
    if (job.status === 'review') reviewJobs.push(job);
    else processingCount++;
  }

  const unreviewedDocs = unreviewedRes.results.filter(row =>
    !retrySourceKeys.has(documentKey(row.machine_id, row.service_id, 'invoice', row.record_id))
  );
  const baselineDocs = baselineFilesRes.results.filter(row =>
    !retrySourceKeys.has(documentKey(row.machine_id, row.service_id, 'original', row.file_key))
  );

  const reviewEntryIds = [...new Set([
    ...reviewJobs.map(j => j.machine_id + ':' + j.service_id),
    ...unreviewedDocs.map(d => d.machine_id + ':' + d.service_id),
    ...baselineDocs.map(f => f.machine_id + ':' + f.service_id)
  ])];

  return {
    loaded: true,
    version: stamp?.version ?? 0,
    reviewCount: reviewJobs.length + unreviewedDocs.length + baselineDocs.length,
    processingCount,
    dismissedCount: Number(dismissedRes?.n || 0),
    reviewEntryIds
  };
}

export async function listDismissedInvoiceJobs(db) {
  await ensureSchema0024(db);
  const { results } = await db.prepare(`
    SELECT d.job_id,d.machine_id,d.service_id,d.reason AS dismiss_reason,d.dismissed_at,d.dismissed_by,
      j.status AS job_status,j.reason AS job_reason,j.input,
      json_extract(b.data,'$.name') AS bike_name,
      json_extract(s.data,'$.date') AS service_date,
      json_extract(s.data,'$.km') AS service_km
    FROM fleet_invoice_dismissed d
    JOIN fleet_invoice_jobs j ON j.operation_id=d.job_id
    LEFT JOIN fleet_records b ON b.kind='machine' AND b.machine_id=d.machine_id AND b.record_id=b.machine_id AND b.deleted=0
    LEFT JOIN fleet_records s ON s.kind='service' AND s.machine_id=d.machine_id AND s.record_id=d.service_id AND s.deleted=0
    WHERE d.reopened_at IS NULL
    ORDER BY d.dismissed_at DESC, d.job_id
    LIMIT 200
  `).all();
  return results.map(r => {
    const input = JSON.parse(r.input || '{}');
    return {
      jobId: r.job_id,
      bikeId: r.machine_id,
      bikeName: r.bike_name || '',
      entryId: r.service_id,
      serviceDate: r.service_date || '',
      serviceKm: r.service_km ?? null,
      name: input.name || 'Τιμολόγιο QR',
      qrUrl: documentQr(input.qrValue || input.qrUrl || ''),
      jobStatus: r.job_status,
      jobReason: r.job_reason,
      jobReasonLabel: invoiceReason(r.job_reason),
      dismissReason: r.dismiss_reason,
      dismissedAt: r.dismissed_at,
      dismissedBy: r.dismissed_by
    };
  });
}

export async function listJobTargets(db) {
  const [bikesRes, servicesRes] = await Promise.all([
    db.prepare(`SELECT record_id, json_extract(data,'$.name') AS name, json_extract(data,'$.currentKm') AS current_km
      FROM fleet_records WHERE kind='machine' AND machine_id=record_id AND deleted=0
      ORDER BY json_extract(data,'$.name'), record_id LIMIT 41`).all(),
    db.prepare(`SELECT machine_id, record_id,
      json_extract(data,'$.date') AS date, json_extract(data,'$.km') AS km,
      json_extract(data,'$.notes') AS notes, json_extract(data,'$.workshop') AS workshop,
      json_extract(data,'$.serviceLifecycle.phase') AS phase
      FROM fleet_records WHERE kind='service' AND deleted=0
      ORDER BY json_extract(data,'$.date') DESC, record_id DESC LIMIT 2000`).all()
  ]);
  const byBike = new Map();
  for (const b of bikesRes.results) {
    byBike.set(b.record_id, { bikeId: b.record_id, bikeName: b.name, currentKm: b.current_km, services: [] });
  }
  for (const s of servicesRes.results) {
    if (s.phase === 'cancelled') continue;
    const entry = byBike.get(s.machine_id);
    if (!entry) continue;
    entry.services.push({
      entryId: s.record_id,
      date: s.date || '',
      km: s.km ?? null,
      workshop: s.workshop || '',
      notes: s.notes || '',
      phase: s.phase || ''
    });
  }
  return [...byBike.values()];
}

export async function inspectInvoiceJob(db, bucket, jobId) {
  await ensureSchema0024(db);
  const id = requireClassicId(jobId);
  const job = await db.prepare(`SELECT j.*,
    json_extract(b.data,'$.name') AS bike_name,
    json_extract(s.data,'$.date') AS service_date,
    json_extract(s.data,'$.km') AS service_km,
    json_extract(s.data,'$.notes') AS service_notes
    FROM fleet_invoice_jobs j
    LEFT JOIN fleet_records b ON b.kind='machine' AND b.machine_id=j.machine_id AND b.record_id=b.machine_id AND b.deleted=0
    LEFT JOIN fleet_records s ON s.kind='service' AND s.machine_id=j.machine_id AND s.record_id=j.service_id AND s.deleted=0
    WHERE j.operation_id=?`).bind(id).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');

  const input = JSON.parse(job.input || '{}');
  const qrUrl = documentQr(input.qrValue || input.qrUrl || '');
  const sourceSha = input.sourceSha256 || '';

  const [attemptsRes, dismissedRow, auditRes, matchingRes, baselineRes] = await Promise.all([
    db.prepare(`SELECT generation,started_at AS startedAt,finished_at AS finishedAt,status,reason
      FROM fleet_invoice_attempts WHERE operation_id=? ORDER BY generation DESC,started_at DESC LIMIT 20`).bind(id).all(),
    db.prepare('SELECT * FROM fleet_invoice_dismissed WHERE job_id=?').bind(id).first().catch(() => null),
    db.prepare(`SELECT id,action,before_status,before_reason,after_status,after_reason,reason,created_at,actor
      FROM fleet_invoice_resolution_audit WHERE job_id=? ORDER BY created_at DESC LIMIT 20`).bind(id).all().catch(() => ({ results: [] })),
    db.prepare(`SELECT i.record_id,i.machine_id,i.service_id,i.data,
      json_extract(b.data,'$.name') AS bike_name, json_extract(s.data,'$.date') AS service_date, json_extract(s.data,'$.km') AS service_km
      FROM fleet_records i
      LEFT JOIN fleet_records b ON b.kind='machine' AND b.machine_id=i.machine_id AND b.record_id=b.machine_id AND b.deleted=0
      LEFT JOIN fleet_records s ON s.kind='service' AND s.machine_id=i.machine_id AND s.record_id=i.service_id AND s.deleted=0
      WHERE i.kind='invoice' AND i.deleted=0 AND ${visibleReconciledInvoice}
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
        AND ((?<>'' AND json_extract(i.data,'$.qrUrl')=?) OR (?<>'' AND json_extract(i.data,'$.sha256')=?) OR (?<>'' AND i.record_id=?))
      LIMIT 10`).bind(qrUrl, qrUrl, sourceSha, sourceSha, job.invoice_id || '', job.invoice_id || '').all(),
    qrUrl ? db.prepare(`SELECT machine_id,record_id,json_extract(details,'$.date') AS date,json_extract(details,'$.invoiceJobId') AS job_id
      FROM fleet_baseline_rows WHERE kind='history' AND json_extract(details,'$.invoiceQr')=? LIMIT 5`).bind(qrUrl).all()
      : Promise.resolve({ results: [] })
  ]);

  const matchingInvoices = await Promise.all(matchingRes.results.map(async row => {
    const data = JSON.parse(row.data);
    const resolvedSup = resolveInvoiceSupplier({
      supplier: data.supplier,
      rawText: data.rawText,
      portalTables: data.portalTables
    });
    const verified = await r2Verified(bucket, data.sha256, data.size);
    return {
      invoiceId: row.record_id,
      bikeId: row.machine_id,
      bikeName: row.bike_name || '',
      entryId: row.service_id,
      serviceDate: row.service_date || '',
      serviceKm: row.service_km ?? null,
      invoiceDate: data.invoiceDate || '',
      invoiceNumber: data.invoiceNumber || '',
      totalAmount: data.totalAmount || '',
      supplier: resolvedSup.supplier || data.supplier || '',
      reviewedAt: data.reviewedAt || '',
      sha256: data.sha256 || '',
      r2Verified: verified,
      sameTarget: row.machine_id === job.machine_id && row.service_id === job.service_id
    };
  }));

  const isDismissed = Boolean(dismissedRow && !dismissedRow.reopened_at);
  return {
    job: {
      jobId: job.operation_id,
      status: job.status,
      reason: job.reason,
      reasonMessage: invoiceReason(job.reason),
      attempts: job.attempts,
      source: input.source || '',
      name: input.name || 'Τιμολόγιο QR',
      qrUrl,
      sourceSha256: sourceSha,
      priorTarget: input.priorTarget || null,
      ...invoiceJobProgress(job.status, job.reason, job.available_at)
    },
    target: {
      bikeId: job.machine_id,
      bikeName: job.bike_name || '',
      entryId: job.service_id,
      serviceDate: job.service_date || '',
      serviceKm: job.service_km ?? null,
      exists: Boolean(job.bike_name && job.service_date)
    },
    matchingInvoices,
    baselineHints: baselineRes.results,
    dismissed: isDismissed ? {
      reason: dismissedRow.reason,
      dismissedAt: dismissedRow.dismissed_at,
      dismissedBy: dismissedRow.dismissed_by
    } : null,
    attempts: attemptsRes.results.map(a => ({ ...a, message: invoiceReason(a.reason) })),
    resolutionAudit: auditRes.results,
    allowedActions: {
      checkExisting: job.status === 'review' && !isDismissed,
      manualLink: job.status === 'review' && !isDismissed,
      retry: job.status === 'review' && !isDismissed && manuallyRetryableInvoiceReasons.includes(job.reason),
      dismiss: job.status === 'review' && !isDismissed,
      reopen: isDismissed
    }
  };
}

export async function checkExistingInvoiceForJob(env, auth, input) {
  const db = env.FLEET_DB;
  await ensureSchema0024(db);
  const bucket = env.FLEET_DOCUMENTS;
  const jobId = input?.jobId;
  if (!validOperationId(jobId || '')) throw fleetError(400, 'invalid_invoice_job');

  const job = await db.prepare('SELECT * FROM fleet_invoice_jobs WHERE operation_id=?').bind(jobId).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  const dismissed = await db.prepare('SELECT reopened_at FROM fleet_invoice_dismissed WHERE job_id=?').bind(jobId).first().catch(() => null);
  if (dismissed && !dismissed.reopened_at) throw fleetError(409, 'invoice_job_dismissed');

  if (job.status === 'already_confirmed' || job.status === 'completed') {
    return { resolved: true, replayed: true, status: job.status, invoiceId: job.invoice_id || '', message: 'Η εκκρεμότητα έχει ήδη επιβεβαιωθεί.' };
  }
  if (job.status !== 'review') {
    return { resolved: false, status: job.status, message: 'Η εργασία βρίσκεται ακόμη σε επεξεργασία.' };
  }

  const parsed = JSON.parse(job.input || '{}');
  const qrUrl = documentQr(parsed.qrValue || parsed.qrUrl || '');
  const sourceSha = parsed.sourceSha256 || '';

  let receipt = qrUrl
    ? await confirmedInvoiceForServiceQr(db, bucket, job.machine_id, job.service_id, qrUrl)
    : null;

  if (!receipt && sourceSha && /^[a-f0-9]{64}$/.test(sourceSha)) {
    const { results } = await db.prepare(`SELECT i.record_id,i.service_id,i.data FROM fleet_records i
      WHERE i.kind='invoice' AND i.machine_id=? AND i.service_id=? AND i.deleted=0 AND ${visibleReconciledInvoice}
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
        AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
        AND json_extract(i.data,'$.sha256')=?
        AND NOT EXISTS(SELECT 1 FROM fleet_records other WHERE other.kind='invoice' AND other.deleted=0
          AND (other.machine_id<>i.machine_id OR other.service_id<>i.service_id)
          AND COALESCE(json_extract(other.data,'$.reviewedAt'),'')<>''
          AND json_extract(other.data,'$.sha256')=json_extract(i.data,'$.sha256'))
      LIMIT 2`).bind(job.machine_id, job.service_id, sourceSha).all();
    if (results.length === 1) {
      const d = JSON.parse(results[0].data);
      if (await r2Verified(bucket, d.sha256, d.size)) receipt = results[0];
    }
  }

  if (!receipt) {
    // Check why it didn't match so we report accurately without hiding
    const elsewhere = qrUrl ? await db.prepare(`SELECT i.machine_id,i.service_id,i.record_id,
      json_extract(b.data,'$.name') AS bike_name, json_extract(s.data,'$.date') AS service_date
      FROM fleet_records i
      LEFT JOIN fleet_records b ON b.kind='machine' AND b.machine_id=i.machine_id AND b.record_id=b.machine_id AND b.deleted=0
      LEFT JOIN fleet_records s ON s.kind='service' AND s.machine_id=i.machine_id AND s.record_id=i.service_id AND s.deleted=0
      WHERE i.kind='invoice' AND i.deleted=0 AND ${visibleReconciledInvoice}
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
        AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
        AND json_extract(i.data,'$.qrUrl')=? LIMIT 2`).bind(qrUrl).all() : { results: [] };
    if (elsewhere.results.length) {
      const other = elsewhere.results[0];
      return {
        resolved: false,
        reason: 'target_conflict',
        conflict: other,
        message: `Βρέθηκε επιβεβαιωμένο τιμολόγιο σε ${other.machine_id === job.machine_id ? 'άλλο service του ίδιου οχήματος' : 'άλλο μηχανάκι'} (${other.bike_name || other.machine_id} · ${other.service_date || ''}). Χρησιμοποίησε «Σύνδεση με υπάρχον service» ή «Κατάργηση εκκρεμότητας».`
      };
    }
    return {
      resolved: false,
      reason: 'no_verified_match',
      message: 'Δεν βρέθηκε ήδη επιβεβαιωμένο και επαληθευμένο PDF τιμολόγιο για το ίδιο service.'
    };
  }

  const now = new Date().toISOString();
  const nowMs = Date.now();
  const auditId = crypto.randomUUID();
  const evidence = stableReviewJson({ invoiceId: receipt.record_id, qrUrl, sourceSha });

  const [updated] = await db.batch([
    db.prepare(`UPDATE fleet_invoice_jobs SET status='already_confirmed', reason='', invoice_id=?
      WHERE operation_id=? AND status='review' AND reason=?
        AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='invoice' AND machine_id=? AND service_id=?
          AND record_id=? AND deleted=0)`).bind(
      receipt.record_id, jobId, job.reason, auth.sessionHash, nowMs,
      job.machine_id, job.service_id, receipt.record_id
    ),
    db.prepare(`INSERT INTO fleet_invoice_resolution_audit(
      id, job_id, action, before_status, before_reason, before_machine_id, before_service_id,
      after_status, after_reason, after_machine_id, after_service_id, reason, evidence, actor, created_at)
      SELECT ?, ?, 'reconcile_confirmed', ?, ?, ?, ?, 'already_confirmed', '', ?, ?, 'Επαληθευμένη αντιστοίχιση υπάρχοντος τιμολογίου', ?, 'Fleet', ?
      WHERE EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE operation_id=? AND status='already_confirmed')`)
      .bind(auditId, jobId, job.status, job.reason, job.machine_id, job.service_id,
        job.machine_id, job.service_id, evidence, now, jobId)
  ]);

  if (!updated.meta.changes) {
    throw fleetError(409, 'invoice_resolution_conflict');
  }
  return {
    resolved: true,
    status: 'already_confirmed',
    invoiceId: receipt.record_id,
    message: 'Το υπάρχον τιμολόγιο επιβεβαιώθηκε με ασφάλεια για το service.'
  };
}

export async function manualLinkInvoiceJob(env, auth, input) {
  const db = env.FLEET_DB;
  await ensureSchema0024(db);
  const bucket = env.FLEET_DOCUMENTS;
  const { jobId, bikeId, entryId, previewOnly = false, confirm = false } = input || {};
  if (!validOperationId(jobId || '') || !validFleetRecordId(bikeId) || !validFleetRecordId(entryId)) {
    throw fleetError(400, 'invalid_invoice_job');
  }

  const job = await db.prepare('SELECT * FROM fleet_invoice_jobs WHERE operation_id=?').bind(jobId).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  const dismissed = await db.prepare('SELECT reopened_at FROM fleet_invoice_dismissed WHERE job_id=?').bind(jobId).first().catch(() => null);
  if (dismissed && !dismissed.reopened_at) throw fleetError(409, 'invoice_job_dismissed');
  if (job.status !== 'review') throw fleetError(409, 'invoice_job_not_in_review');

  await verifiedServiceTarget(db, bikeId, entryId);
  const targetRow = await db.prepare(`SELECT json_extract(b.data,'$.name') AS bike_name,
    json_extract(s.data,'$.date') AS service_date, json_extract(s.data,'$.km') AS service_km
    FROM fleet_records s JOIN fleet_records b ON b.kind='machine' AND b.machine_id=s.machine_id AND b.record_id=b.machine_id AND b.deleted=0
    WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0`).bind(bikeId, entryId).first();

  const parsed = JSON.parse(job.input || '{}');
  const qrUrl = documentQr(parsed.qrValue || parsed.qrUrl || '');
  const sourceSha = parsed.sourceSha256 || '';

  // Check if already attached elsewhere or on this target
  const existingMatches = await db.prepare(`SELECT i.record_id,i.machine_id,i.service_id,i.data,
    json_extract(b.data,'$.name') AS bike_name, json_extract(s.data,'$.date') AS service_date
    FROM fleet_records i
    LEFT JOIN fleet_records b ON b.kind='machine' AND b.machine_id=i.machine_id AND b.record_id=b.machine_id AND b.deleted=0
    LEFT JOIN fleet_records s ON s.kind='service' AND s.machine_id=i.machine_id AND s.record_id=i.service_id AND s.deleted=0
    WHERE i.kind='invoice' AND i.deleted=0 AND ${visibleReconciledInvoice}
      AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
      AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
      AND ((?<>'' AND json_extract(i.data,'$.qrUrl')=?) OR (?<>'' AND json_extract(i.data,'$.sha256')=?))
    LIMIT 5`).bind(qrUrl, qrUrl, sourceSha, sourceSha).all();

  const otherTarget = existingMatches.results.find(r => r.machine_id !== bikeId || r.service_id !== entryId);
  if (otherTarget) {
    const conflictInfo = {
      conflict: true,
      conflictCode: 'invoice_attached_elsewhere',
      existingTarget: {
        bikeId: otherTarget.machine_id,
        bikeName: otherTarget.bike_name || otherTarget.machine_id,
        entryId: otherTarget.service_id,
        serviceDate: otherTarget.service_date || '',
        invoiceId: otherTarget.record_id
      },
      message: `Το παραστατικό ανήκει ήδη σε άλλο service (${otherTarget.bike_name || otherTarget.machine_id} · ${otherTarget.service_date || ''}). Δεν επιτρέπεται διπλή καταχώρηση.`
    };
    if (previewOnly || !confirm) return { preview: true, ...conflictInfo };
    throw fleetError(409, 'invoice_attached_elsewhere');
  }

  const sameTarget = existingMatches.results.find(r => r.machine_id === bikeId && r.service_id === entryId);
  const sameTargetVerified = sameTarget
    ? await r2Verified(bucket, JSON.parse(sameTarget.data).sha256, JSON.parse(sameTarget.data).size)
    : false;

  if (previewOnly || !confirm) {
    return {
      preview: true,
      conflict: false,
      alreadyConfirmedOnTarget: Boolean(sameTarget && sameTargetVerified),
      canLinkAndQueue: !(sameTarget && sameTargetVerified),
      target: {
        bikeId,
        bikeName: targetRow?.bike_name || '',
        entryId,
        serviceDate: targetRow?.service_date || '',
        serviceKm: targetRow?.service_km ?? null
      },
      message: sameTarget && sameTargetVerified
        ? 'Το επιβεβαιωμένο τιμολόγιο υπάρχει ήδη στο επιλεγμένο service και θα επιβεβαιωθεί η εργασία.'
        : 'Το παραστατικό θα συνδεθεί με το επιλεγμένο service και θα προστεθεί στην ουρά ανάγνωσης.'
    };
  }

  const now = new Date().toISOString();
  const nowMs = Date.now();
  const auditId = crypto.randomUUID();

  if (sameTarget && sameTargetVerified) {
    const updatedInput = stableReviewJson({
      ...parsed,
      machineId: bikeId,
      serviceId: entryId,
      explicitId: parsed.explicitId || job.operation_id,
      priorTarget: parsed.priorTarget || { machineId: job.machine_id, serviceId: job.service_id, reason: job.reason }
    });
    const [updated] = await db.batch([
      db.prepare(`UPDATE fleet_invoice_jobs
        SET machine_id=?, service_id=?, input=?, status='already_confirmed', reason='', invoice_id=?, generation=generation+1
        WHERE operation_id=? AND status='review' AND ${ACTIVE_TARGET}
          AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`).bind(
        bikeId, entryId, updatedInput, sameTarget.record_id, jobId, bikeId, entryId, auth.sessionHash, nowMs
      ),
      db.prepare(`INSERT INTO fleet_invoice_resolution_audit(
        id, job_id, action, before_status, before_reason, before_machine_id, before_service_id,
        after_status, after_reason, after_machine_id, after_service_id, reason, evidence, actor, created_at)
        SELECT ?, ?, 'manual_link', ?, ?, ?, ?, 'already_confirmed', '', ?, ?, 'Χειροκίνητη σύνδεση με επιβεβαιωμένο service', ?, 'Fleet', ?
        WHERE EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE operation_id=? AND status='already_confirmed')`)
        .bind(auditId, jobId, job.status, job.reason, job.machine_id, job.service_id,
          bikeId, entryId, stableReviewJson({ invoiceId: sameTarget.record_id }), now, jobId)
    ]);
    if (!updated.meta.changes) throw fleetError(409, 'invoice_resolution_conflict');
    return { linked: true, status: 'already_confirmed', invoiceId: sameTarget.record_id, bikeId, entryId };
  }

  const updatedInput = stableReviewJson({
    ...parsed,
    machineId: bikeId,
    serviceId: entryId,
    explicitId: parsed.explicitId || job.operation_id,
    priorTarget: parsed.priorTarget || { machineId: job.machine_id, serviceId: job.service_id, reason: job.reason }
  });
  // Clear reviewReason if imported with one so runInvoiceQueue can process the explicit target
  const cleanedObj = JSON.parse(updatedInput);
  delete cleanedObj.reviewReason;
  const finalInput = stableReviewJson(cleanedObj);

  const [updated] = await db.batch([
    db.prepare(`UPDATE fleet_invoice_jobs
      SET machine_id=?, service_id=?, input=?, status='queued', reason='', attempts=0,
        generation=generation+1, recovery_checked=1, available_at=?, lease_token=NULL, lease_until=NULL
      WHERE operation_id=? AND status='review' AND ${ACTIVE_TARGET}
        AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND (qr_hash='' OR NOT EXISTS(SELECT 1 FROM fleet_invoice_jobs q WHERE q.qr_hash=fleet_invoice_jobs.qr_hash
          AND q.operation_id<>fleet_invoice_jobs.operation_id AND q.status IN ('queued','running','completed','already_confirmed')))`)
      .bind(bikeId, entryId, finalInput, nowMs, jobId, bikeId, entryId, auth.sessionHash, nowMs),
    db.prepare(`INSERT INTO fleet_invoice_resolution_audit(
      id, job_id, action, before_status, before_reason, before_machine_id, before_service_id,
      after_status, after_reason, after_machine_id, after_service_id, reason, evidence, actor, created_at)
      SELECT ?, ?, 'manual_link', ?, ?, ?, ?, 'queued', '', ?, ?, 'Χειροκίνητη επιλογή στόχου service', ?, 'Fleet', ?
      WHERE EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE operation_id=? AND status='queued')`)
      .bind(auditId, jobId, job.status, job.reason, job.machine_id, job.service_id,
        bikeId, entryId, stableReviewJson({ bikeId, entryId }), now, jobId)
  ]);

  if (!updated.meta.changes) throw fleetError(409, 'invoice_resolution_conflict');
  return { linked: true, queued: true, status: 'queued', jobId, bikeId, entryId };
}

export async function dismissInvoiceJob(env, auth, input) {
  const db = env.FLEET_DB;
  await ensureSchema0024(db);
  const { jobId, reason, confirm } = input || {};
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!validOperationId(jobId || '') || confirm !== true || cleanReason.length < 3 || cleanReason.length > 500) {
    throw fleetError(400, 'invalid_invoice_dismiss');
  }

  const job = await db.prepare('SELECT * FROM fleet_invoice_jobs WHERE operation_id=?').bind(jobId).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  const existing = await db.prepare('SELECT * FROM fleet_invoice_dismissed WHERE job_id=?').bind(jobId).first().catch(() => null);
  if (existing && !existing.reopened_at) {
    return { dismissed: true, replayed: true, jobId };
  }
  if (job.status !== 'review') throw fleetError(409, 'invoice_job_not_in_review');

  const now = new Date().toISOString();
  const nowMs = Date.now();
  const auditId = crypto.randomUUID();
  const fingerprint = await sha256(stableReviewJson({ jobId, qrHash: job.qr_hash, machineId: job.machine_id, serviceId: job.service_id }));

  const [written] = await db.batch([
    db.prepare(`INSERT INTO fleet_invoice_dismissed(job_id, qr_hash, machine_id, service_id, fingerprint, reason, dismissed_at, dismissed_by, reopened_at, reopened_by)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'Fleet', NULL, NULL
      WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
        AND EXISTS(SELECT 1 FROM fleet_invoice_jobs WHERE operation_id=? AND status='review')
      ON CONFLICT(job_id) DO UPDATE SET
        reason=excluded.reason, dismissed_at=excluded.dismissed_at, dismissed_by='Fleet', reopened_at=NULL, reopened_by=NULL`)
      .bind(jobId, job.qr_hash || '', job.machine_id || '', job.service_id || '', fingerprint, cleanReason, now,
        auth.sessionHash, nowMs, jobId),
    db.prepare(`INSERT INTO fleet_invoice_resolution_audit(
      id, job_id, action, before_status, before_reason, before_machine_id, before_service_id,
      after_status, after_reason, after_machine_id, after_service_id, reason, evidence, actor, created_at)
      SELECT ?, ?, 'dismiss', ?, ?, ?, ?, 'dismissed', 'invoice_dismissed', ?, ?, ?, ?, 'Fleet', ?
      WHERE EXISTS(SELECT 1 FROM fleet_invoice_dismissed WHERE job_id=? AND reopened_at IS NULL)`)
      .bind(auditId, jobId, job.status, job.reason, job.machine_id, job.service_id,
        job.machine_id, job.service_id, cleanReason, stableReviewJson({ fingerprint }), now, jobId)
  ]);

  if (!written.meta.changes) throw fleetError(409, 'invoice_resolution_conflict');
  return { dismissed: true, jobId, reason: cleanReason, dismissedAt: now };
}

export async function reopenInvoiceJob(env, auth, input) {
  const db = env.FLEET_DB;
  await ensureSchema0024(db);
  const { jobId, reason, confirm } = input || {};
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!validOperationId(jobId || '') || confirm !== true || cleanReason.length < 3 || cleanReason.length > 500) {
    throw fleetError(400, 'invalid_invoice_reopen');
  }

  const job = await db.prepare('SELECT * FROM fleet_invoice_jobs WHERE operation_id=?').bind(jobId).first();
  if (!job) throw fleetError(404, 'invoice_job_missing');
  const existing = await db.prepare('SELECT * FROM fleet_invoice_dismissed WHERE job_id=? AND reopened_at IS NULL').bind(jobId).first().catch(() => null);
  if (!existing) throw fleetError(404, 'invoice_dismissed_not_found');

  const now = new Date().toISOString();
  const nowMs = Date.now();
  const auditId = crypto.randomUUID();

  const [written] = await db.batch([
    db.prepare(`UPDATE fleet_invoice_dismissed SET reopened_at=?, reopened_by='Fleet'
      WHERE job_id=? AND reopened_at IS NULL
        AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`).bind(now, jobId, auth.sessionHash, nowMs),
    db.prepare(`INSERT INTO fleet_invoice_resolution_audit(
      id, job_id, action, before_status, before_reason, before_machine_id, before_service_id,
      after_status, after_reason, after_machine_id, after_service_id, reason, evidence, actor, created_at)
      SELECT ?, ?, 'reopen', 'dismissed', 'invoice_dismissed', ?, ?, ?, ?, ?, ?, ?, '{}', 'Fleet', ?
      WHERE EXISTS(SELECT 1 FROM fleet_invoice_dismissed WHERE job_id=? AND reopened_at=?)`)
      .bind(auditId, jobId, job.machine_id, job.service_id, job.status, job.reason, job.machine_id, job.service_id,
        cleanReason, now, jobId, now)
  ]);

  if (!written.meta.changes) throw fleetError(409, 'invoice_resolution_conflict');
  return { reopened: true, jobId, status: job.status, reason: job.reason };
}

/**
 * Retroactively normalizes confirmed supplier names (e.g. recipient leaked as supplier
 * -> YAMAHA ΝΟΥΛΑΣ Ο.Ε.) on stored invoice records via workspace ledger mutations
 * with dry-run support, idempotency, and zero loss of rawText, PDFs, or fiscal IDs.
 */
export async function backfillInvoiceSuppliers(env, auth, input) {
  const db = env.FLEET_DB;
  await ensureSchema0024(db);
  const dryRun = input?.dryRun === true;
  if (!dryRun && input?.confirm !== true) {
    throw fleetError(400, 'invalid_supplier_backfill');
  }
  const { results } = await db.prepare(`
    SELECT i.machine_id, i.service_id, i.record_id, i.revision, i.data,
      s.data AS service_data
    FROM fleet_records i
    LEFT JOIN fleet_records s ON s.kind='service' AND s.machine_id=i.machine_id AND s.record_id=i.service_id AND s.deleted=0
    WHERE i.kind='invoice' AND i.deleted=0 AND ${visibleReconciledInvoice}
      AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
      AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
    ORDER BY i.machine_id, i.record_id LIMIT 500
  `).all();

  const candidates = [];
  for (const row of results) {
    const inv = JSON.parse(row.data);
    const svc = row.service_data ? JSON.parse(row.service_data) : {};
    const manualWorkshop = Boolean(svc.serviceLifecycle?.manualFields?.workshop && svc.workshop);
    const resolved = resolveInvoiceSupplier({
      supplier: inv.supplier,
      rawText: inv.rawText,
      portalTables: inv.portalTables,
      workshop: svc.workshop || '',
      manualWorkshop
    });
    const nextSupplier = resolved.supplier || '';
    const currSupplier = String(inv.supplier || '').trim();
    if (!resolved.normalized || nextSupplier === currSupplier) continue;
    if (resolved.source !== 'canonical-yamaha-noulas' && resolved.source !== 'issuer-recovered' && resolved.source !== 'manual') continue;
    candidates.push({
      machineId: row.machine_id,
      serviceId: row.service_id,
      recordId: row.record_id,
      revision: row.revision,
      beforeSupplier: currSupplier,
      afterSupplier: nextSupplier,
      source: resolved.source,
      inv
    });
  }

  if (dryRun || !candidates.length) {
    return {
      dryRun,
      scanned: results.length,
      matched: candidates.length,
      updated: 0,
      changes: candidates.map(c => ({
        bikeId: c.machineId,
        entryId: c.serviceId,
        invoiceId: c.recordId,
        source: c.source,
        replaced: Boolean(c.beforeSupplier)
      }))
    };
  }

  let updated = 0;
  const now = new Date().toISOString();
  const nowMs = Date.now();
  for (const item of candidates) {
    const nextData = {
      ...item.inv,
      supplier: item.afterSupplier,
      rawSupplier: item.inv.rawSupplier || item.beforeSupplier
    };
    const serialized = stableReviewJson(nextData);
    const opHash = await sha256(stableReviewJson({
      action: 'supplier_backfill',
      machineId: item.machineId,
      recordId: item.recordId,
      revision: item.revision,
      supplier: item.afterSupplier
    }));
    const opId = 'supplier-backfill:' + opHash.slice(0, 32);
    const fp = await sha256(serialized);
    const [mut] = await db.batch([
      db.prepare(`INSERT INTO fleet_mutations(operation_id,fingerprint,kind,machine_id,record_id,service_id,revision,deleted,data,committed_at)
        SELECT ?,?,'invoice',?,?,?,?,0,?,?
        WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
          AND EXISTS(SELECT 1 FROM fleet_records WHERE kind='invoice' AND machine_id=? AND record_id=? AND revision=? AND deleted=0)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(opId, fp, item.machineId, item.recordId, item.serviceId, item.revision + 1, serialized, now,
          auth.sessionHash, nowMs, item.machineId, item.recordId, item.revision),
      db.prepare(`INSERT INTO fleet_workspace_journal(operation_id, before_data)
        SELECT ?, ? WHERE EXISTS(SELECT 1 FROM fleet_mutations WHERE operation_id=?)
        ON CONFLICT(operation_id) DO NOTHING`)
        .bind(opId, JSON.stringify(item.inv), opId)
    ]);
    if (mut.meta.changes) updated++;
  }
  return { dryRun: false, scanned: results.length, matched: candidates.length, updated };
}
