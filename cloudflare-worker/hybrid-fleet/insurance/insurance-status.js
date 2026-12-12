const athensFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Athens',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

export function athensNowParts(now = new Date()) {
  const parts = {};
  for (const p of athensFormatter.formatToParts(now)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hour}:${parts.minute}`
  };
}

export function calendarDaysDiff(fromYmd, toYmd) {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86400000);
}

export function addCalendarDays(ymd, deltaDays) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yyyy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function policyStatus(policy, athensNow = athensNowParts()) {
  if (policy.archived) return 'archived';
  if (athensNow.date < policy.startDate) return 'upcoming';
  if (athensNow.date === policy.startDate && policy.startTime && athensNow.time < policy.startTime) {
    return 'upcoming';
  }
  if (athensNow.date > policy.endDate) return 'expired';
  if (athensNow.date === policy.endDate && policy.endTime && athensNow.time >= policy.endTime) {
    return 'expired';
  }
  return 'active';
}

function comparePolicyChrono(a, b) {
  if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
  if ((a.startTime || '') !== (b.startTime || '')) return (a.startTime || '') < (b.startTime || '') ? -1 : 1;
  if (a.endDate !== b.endDate) return a.endDate < b.endDate ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function areContiguousOrOverlapping(prev, next) {
  const diff = calendarDaysDiff(prev.endDate, next.startDate);
  if (diff < 1) return true;
  if (diff === 1) {
    return true;
  }
  return false;
}

export function analyzeMachineInsurance(policies, now = new Date()) {
  const athensNow = athensNowParts(now);
  const annotated = policies.map(p => ({
    ...p,
    status: policyStatus(p, athensNow)
  }));

  const nonArchived = annotated.filter(p => !p.archived).sort(comparePolicyChrono);
  const activePolicies = nonArchived.filter(p => p.status === 'active');
  const activePolicy = activePolicies[0] || null;
  const upcomingPolicies = nonArchived.filter(p => p.status === 'upcoming');
  const expiredPolicies = nonArchived.filter(p => p.status === 'expired');
  const latestExpiredPolicy = expiredPolicies.length
    ? [...expiredPolicies].sort((a, b) => (a.endDate !== b.endDate ? (a.endDate > b.endDate ? -1 : 1) : comparePolicyChrono(b, a)))[0]
    : null;

  const gaps = [];
  const overlaps = [];

  for (let i = 0; i < nonArchived.length - 1; i++) {
    const prev = nonArchived[i];
    const next = nonArchived[i + 1];
    const diff = calendarDaysDiff(prev.endDate, next.startDate);

    if (diff > 1) {
      gaps.push({
        type: 'between_policies',
        previousPolicyId: prev.id,
        nextPolicyId: next.id,
        fromDate: addCalendarDays(prev.endDate, 1),
        toDate: addCalendarDays(next.startDate, -1),
        gapDays: diff - 1
      });
    } else if (diff === 0 && prev.endTime && next.startTime && next.startTime > prev.endTime) {
      gaps.push({
        type: 'same_day_time_gap',
        previousPolicyId: prev.id,
        nextPolicyId: next.id,
        fromDate: prev.endDate,
        toDate: next.startDate,
        fromTime: prev.endTime,
        toTime: next.startTime,
        gapDays: 0
      });
    } else if (diff < 0) {
      overlaps.push({
        firstPolicyId: prev.id,
        secondPolicyId: next.id,
        fromDate: next.startDate,
        toDate: prev.endDate < next.endDate ? prev.endDate : next.endDate,
        overlapDays: Math.abs(diff) + 1
      });
    } else if (diff === 0 && !(prev.endTime && next.startTime && next.startTime >= prev.endTime)) {
      overlaps.push({
        firstPolicyId: prev.id,
        secondPolicyId: next.id,
        fromDate: next.startDate,
        toDate: prev.endDate,
        overlapDays: 1
      });
    }
  }

  let currentUncoveredGap = null;
  if (!activePolicy && (latestExpiredPolicy || upcomingPolicies.length > 0)) {
    currentUncoveredGap = {
      type: 'current_uncovered_gap',
      previousPolicyId: latestExpiredPolicy?.id || null,
      nextPolicyId: upcomingPolicies[0]?.id || null,
      fromDate: latestExpiredPolicy ? addCalendarDays(latestExpiredPolicy.endDate, 1) : athensNow.date,
      toDate: upcomingPolicies[0] ? addCalendarDays(upcomingPolicies[0].startDate, -1) : null,
      daysUncoveredSoFar: latestExpiredPolicy ? Math.max(0, calendarDaysDiff(latestExpiredPolicy.endDate, athensNow.date)) : 0
    };
  }

  // Compute continuous covered-until date starting from activePolicy through contiguous upcoming renewals
  let continuousUntilDate = activePolicy ? activePolicy.endDate : null;
  let renewedAhead = false;
  if (activePolicy) {
    let tail = activePolicy;
    for (const next of upcomingPolicies) {
      if (calendarDaysDiff(next.startDate, tail.endDate) >= 0 || areContiguousOrOverlapping(tail, next)) {
        if (next.endDate > continuousUntilDate) {
          continuousUntilDate = next.endDate;
          tail = next;
        }
        renewedAhead = true;
      } else {
        break;
      }
    }
  }

  let machineStatus = 'unknown';
  let daysRemaining = null;
  let daysOverdue = null;

  if (activePolicy) {
    const effectiveEnd = continuousUntilDate || activePolicy.endDate;
    daysRemaining = calendarDaysDiff(athensNow.date, activePolicy.endDate);
    const continuousDaysRemaining = calendarDaysDiff(athensNow.date, effectiveEnd);
    machineStatus = continuousDaysRemaining <= 30 ? 'expiring_soon' : 'active';
  } else if (upcomingPolicies.length > 0) {
    machineStatus = 'upcoming_only';
    if (latestExpiredPolicy) {
      daysOverdue = calendarDaysDiff(latestExpiredPolicy.endDate, athensNow.date);
    }
  } else if (latestExpiredPolicy) {
    machineStatus = 'expired';
    daysOverdue = calendarDaysDiff(latestExpiredPolicy.endDate, athensNow.date);
  }

  return {
    evaluatedAtDate: athensNow.date,
    evaluatedAtTime: athensNow.time,
    timezone: 'Europe/Athens',
    basedOnRecordedDataOnly: true,
    machineStatus,
    daysRemaining,
    daysOverdue,
    renewedAhead,
    continuousUntilDate,
    activePolicy,
    upcomingPolicies,
    latestExpiredPolicy,
    gaps,
    currentUncoveredGap,
    overlaps,
    hasCoverageGap: Boolean(currentUncoveredGap || gaps.length > 0),
    hasOverlap: overlaps.length > 0 || activePolicies.length > 1,
    policies: annotated
  };
}

export function serializeInsurancePolicyRow(row) {
  return {
    id: row.id,
    machineId: row.machine_id,
    documentId: row.document_id || null,
    pdfSha256: row.pdf_sha256 || null,
    insurer: row.insurer || '',
    policyNumber: row.policy_number || '',
    plateOnPolicy: row.plate_on_policy || '',
    startDate: row.start_date,
    startTime: row.start_time || '',
    endDate: row.end_date,
    endTime: row.end_time || '',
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

// Contract for #154 (Notifications & Obligations)
export async function exportInsuranceObligations(db, now = new Date()) {
  const [machinesRes, policiesRes] = await db.batch([
    db.prepare(`SELECT record_id AS machineId, data FROM fleet_records
                WHERE kind='machine' AND machine_id=record_id AND deleted=0 ORDER BY machine_id`),
    db.prepare(`SELECT * FROM fleet_insurance_policies WHERE archived=0 ORDER BY start_date ASC, end_date ASC, id ASC`)
  ]);

  const byMachine = new Map();
  for (const row of policiesRes.results) {
    if (!byMachine.has(row.machine_id)) byMachine.set(row.machine_id, []);
    byMachine.get(row.machine_id).push(serializeInsurancePolicyRow(row));
  }

  return machinesRes.results.map(m => {
    const machineData = JSON.parse(m.data);
    const analysis = analyzeMachineInsurance(byMachine.get(m.machineId) || [], now);
    return {
      machineId: m.machineId,
      machineName: machineData.name || m.machineId,
      ...analysis
    };
  });
}

// Contract for #155 (Financials) - unknown cost stays null, never 0
export async function exportInsuranceCosts(db, { machineId = '', fromDate = '', toDate = '' } = {}) {
  const clauses = ['archived=0'];
  const binds = [];
  if (machineId) {
    clauses.push('machine_id=?');
    binds.push(machineId);
  }
  if (fromDate) {
    clauses.push('start_date>=?');
    binds.push(fromDate);
  }
  if (toDate) {
    clauses.push('start_date<=?');
    binds.push(toDate);
  }
  const { results } = await db.prepare(
    `SELECT * FROM fleet_insurance_policies WHERE ${clauses.join(' AND ')} ORDER BY start_date DESC, id DESC`
  ).bind(...binds).all();

  return results.map(row => ({
    policyId: row.id,
    machineId: row.machine_id,
    documentId: row.document_id || null,
    insurer: row.insurer || '',
    policyNumber: row.policy_number || '',
    startDate: row.start_date,
    endDate: row.end_date,
    costCents: row.cost_cents === null || row.cost_cents === undefined ? null : Number(row.cost_cents),
    currency: row.currency || 'EUR',
    costKnown: row.cost_cents !== null && row.cost_cents !== undefined
  }));
}
