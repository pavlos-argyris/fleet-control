import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { exportInsuranceObligations } from '../insurance/insurance-status.js';
import { exportKteoObligations } from '../kteo/kteo-status.js';
import { insuranceEnabled, kteoEnabled, webPushEnabled } from '../shared/features.js';
import { athensNowParts, calendarDaysDiff } from '../shared/athens-calendar.js';
import { classifyBeforeThreshold, isPolicyOverdueNow } from './notification-timing.js';
import { resolveVapidConfig } from './vapid-config.js';
import { sendWebPushToSubscription } from './web-push.js';

const BUCKET_ORDER = new Map([
  ['overdue', 0],
  ['gaps', 1],
  ['due_7d', 2],
  ['due_30d', 3],
  ['unknown', 4],
  ['upcoming', 5]
]);

function deepLinkFor(machineId, domain) {
  return `/fleet-ui/#/machines/${encodeURIComponent(machineId)}/${domain}`;
}

export async function buildFleetObligations(db, env, now = new Date(), filters = {}) {
  const athensNow = athensNowParts(now);
  const items = [];

  if (insuranceEnabled(env)) {
    const insMachines = await exportInsuranceObligations(db, now);
    for (const m of insMachines) {
      if (filters.machineId && m.machineId !== filters.machineId) continue;

      if (m.machineStatus === 'unknown') {
        items.push({
          id: `insurance:unknown:${m.machineId}`,
          domain: 'insurance',
          kind: 'insurance_unknown',
          bucket: 'unknown',
          severity: 'warning',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: '',
          dueDate: null,
          daysRemaining: null,
          daysOverdue: null,
          deepLink: deepLinkFor(m.machineId, 'insurance'),
          title: `${m.machineName} · Ασφάλεια: Χωρίς καταχώριση`,
          details: 'Δεν υπάρχει καταχωρισμένο ασφαλιστήριο συμβόλαιο.'
        });
      }

      if (m.activePolicy) {
        const effectiveEnd = m.continuousUntilDate || m.activePolicy.endDate;
        const effectiveDays = calendarDaysDiff(athensNow.date, effectiveEnd);
        const rawDays = calendarDaysDiff(athensNow.date, m.activePolicy.endDate);
        const overdueNow = isPolicyOverdueNow(m.activePolicy, athensNow) && !m.renewedAhead;
        if (overdueNow) {
          items.push({
            id: `insurance:overdue:${m.machineId}:${m.activePolicy.id}`,
            domain: 'insurance',
            kind: 'expiry',
            bucket: 'overdue',
            severity: 'critical',
            machineId: m.machineId,
            machineName: m.machineName,
            sourceRecordId: m.activePolicy.id,
            dueDate: m.activePolicy.endDate,
            daysRemaining: null,
            daysOverdue: Math.max(0, calendarDaysDiff(m.activePolicy.endDate, athensNow.date)),
            deepLink: deepLinkFor(m.machineId, 'insurance'),
            title: `${m.machineName} · Ασφάλεια έληξε (${m.activePolicy.endDate})`,
            details: m.activePolicy.insurer || 'Ασφαλιστήριο συμβόλαιο'
          });
        } else if (effectiveDays <= 30) {
          const targetPolicyId = m.renewedAhead ? (m.upcomingPolicies.at(-1)?.id || m.activePolicy.id) : m.activePolicy.id;
          items.push({
            id: `insurance:due:${m.machineId}:${targetPolicyId}`,
            domain: 'insurance',
            kind: 'expiry',
            bucket: effectiveDays <= 7 ? 'due_7d' : 'due_30d',
            severity: effectiveDays <= 7 ? 'critical' : 'warning',
            machineId: m.machineId,
            machineName: m.machineName,
            sourceRecordId: targetPolicyId,
            dueDate: effectiveEnd,
            daysRemaining: effectiveDays,
            daysOverdue: null,
            deepLink: deepLinkFor(m.machineId, 'insurance'),
            title: `${m.machineName} · Λήξη ασφάλειας (${effectiveEnd})`,
            details: m.activePolicy.insurer || 'Ασφαλιστήριο συμβόλαιο'
          });
        } else if (rawDays <= 30 && m.hasCoverageGap && m.gaps.length > 0) {
          // Active policy ends soon and next upcoming policy leaves a real coverage gap
          items.push({
            id: `insurance:due:${m.machineId}:${m.activePolicy.id}`,
            domain: 'insurance',
            kind: 'expiry',
            bucket: rawDays <= 7 ? 'due_7d' : 'due_30d',
            severity: rawDays <= 7 ? 'critical' : 'warning',
            machineId: m.machineId,
            machineName: m.machineName,
            sourceRecordId: m.activePolicy.id,
            dueDate: m.activePolicy.endDate,
            daysRemaining: rawDays,
            daysOverdue: null,
            deepLink: deepLinkFor(m.machineId, 'insurance'),
            title: `${m.machineName} · Λήξη ασφάλειας (${m.activePolicy.endDate})`,
            details: 'Μεσολαβεί κενό κάλυψης πριν από το επόμενο συμβόλαιο.'
          });
        }
      } else if (m.latestExpiredPolicy) {
        const overdueDays = Math.max(0, calendarDaysDiff(m.latestExpiredPolicy.endDate, athensNow.date));
        items.push({
          id: `insurance:overdue:${m.machineId}:${m.latestExpiredPolicy.id}`,
          domain: 'insurance',
          kind: 'expiry',
          bucket: 'overdue',
          severity: 'critical',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.latestExpiredPolicy.id,
          dueDate: m.latestExpiredPolicy.endDate,
          daysRemaining: null,
          daysOverdue: overdueDays,
          deepLink: deepLinkFor(m.machineId, 'insurance'),
          title: `${m.machineName} · Εκπρόθεσμη ασφάλεια (${m.latestExpiredPolicy.endDate})`,
          details: m.latestExpiredPolicy.insurer || 'Απαιτείται ενεργό ασφαλιστήριο'
        });
      }

      if (m.currentUncoveredGap && !m.latestExpiredPolicy && m.upcomingPolicies.length > 0) {
        items.push({
          id: `insurance:gap-current:${m.machineId}:${m.upcomingPolicies[0].id}`,
          domain: 'insurance',
          kind: 'coverage_gap',
          bucket: 'gaps',
          severity: 'critical',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.upcomingPolicies[0].id,
          dueDate: m.currentUncoveredGap.fromDate,
          daysRemaining: null,
          daysOverdue: 0,
          deepLink: deepLinkFor(m.machineId, 'insurance'),
          title: `${m.machineName} · Κενό κάλυψης έως ${m.upcomingPolicies[0].startDate}`,
          details: 'Υπάρχει μόνο μελλοντικό ασφαλιστήριο.'
        });
      }

      for (const gap of m.gaps) {
        items.push({
          id: `insurance:gap:${m.machineId}:${gap.previousPolicyId || 'none'}:${gap.fromDate}`,
          domain: 'insurance',
          kind: 'coverage_gap',
          bucket: 'gaps',
          severity: 'critical',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: gap.previousPolicyId || gap.nextPolicyId || '',
          dueDate: gap.fromDate,
          daysRemaining: calendarDaysDiff(athensNow.date, gap.fromDate),
          daysOverdue: null,
          deepLink: deepLinkFor(m.machineId, 'insurance'),
          title: `${m.machineName} · Κενό ασφαλιστικής κάλυψης (${gap.fromDate} – ${gap.toDate})`,
          details: `Μη καλυμμένες ημέρες: ${gap.gapDays}`
        });
      }
    }
  }

  if (kteoEnabled(env)) {
    const kteoMachines = await exportKteoObligations(db, now);
    for (const m of kteoMachines) {
      if (filters.machineId && m.machineId !== filters.machineId) continue;
      if (m.machineStatus === 'not_required') continue;

      if (m.machineStatus === 'unknown' || m.machineStatus === 'missing_record' || m.machineStatus === 'next_due_unknown') {
        items.push({
          id: `kteo:${m.machineStatus}:${m.machineId}`,
          domain: 'kteo',
          kind: m.machineStatus === 'unknown' ? 'kteo_unknown' : 'kteo_missing',
          bucket: 'unknown',
          severity: 'warning',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.latestRecord?.id || '',
          dueDate: null,
          daysRemaining: null,
          daysOverdue: null,
          deepLink: deepLinkFor(m.machineId, 'kteo'),
          title: `${m.machineName} · ΚΤΕΟ: Άγνωστη/Ελλιπής ημερομηνία`,
          details: m.machineStatus === 'next_due_unknown'
            ? 'Έχει καταχωριστεί έλεγχος χωρίς ημερομηνία επόμενου ΚΤΕΟ.'
            : 'Δεν έχει δηλωθεί έλεγχος ΚΤΕΟ ή εξαίρεση.'
        });
        continue;
      }

      if (m.machineStatus === 'overdue') {
        items.push({
          id: `kteo:overdue:${m.machineId}:${m.latestRecord.id}`,
          domain: 'kteo',
          kind: 'kteo_due',
          bucket: 'overdue',
          severity: 'critical',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.latestRecord.id,
          dueDate: m.latestRecord.nextDueDate || m.latestRecord.inspectionDate,
          daysRemaining: null,
          daysOverdue: m.daysOverdue ?? 0,
          deepLink: deepLinkFor(m.machineId, 'kteo'),
          title: `${m.machineName} · ΚΤΕΟ εκπρόθεσμο (${m.latestRecord.nextDueDate || m.latestRecord.inspectionDate})`,
          details: m.latestRecord.stationName || 'Τεχνικός έλεγχος ΚΤΕΟ'
        });
      } else if (m.machineStatus === 'due_soon') {
        items.push({
          id: `kteo:due:${m.machineId}:${m.latestRecord.id}`,
          domain: 'kteo',
          kind: 'kteo_due',
          bucket: m.daysRemaining <= 7 ? 'due_7d' : 'due_30d',
          severity: m.daysRemaining <= 7 ? 'critical' : 'warning',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.latestRecord.id,
          dueDate: m.latestRecord.nextDueDate,
          daysRemaining: m.daysRemaining,
          daysOverdue: null,
          deepLink: deepLinkFor(m.machineId, 'kteo'),
          title: `${m.machineName} · Προθεσμία ΚΤΕΟ (${m.latestRecord.nextDueDate})`,
          details: m.latestRecord.stationName || 'Τεχνικός έλεγχος ΚΤΕΟ'
        });
      }
    }
  }

  items.sort((a, b) => {
    const ba = BUCKET_ORDER.get(a.bucket) ?? 99;
    const bb = BUCKET_ORDER.get(b.bucket) ?? 99;
    if (ba !== bb) return ba - bb;
    if ((a.dueDate || '9999-99-99') !== (b.dueDate || '9999-99-99')) {
      return (a.dueDate || '9999-99-99') < (b.dueDate || '9999-99-99') ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const counters = {
    total: items.length,
    overdue: items.filter(i => i.bucket === 'overdue').length,
    due7d: items.filter(i => i.bucket === 'due_7d').length,
    due30d: items.filter(i => i.bucket === 'due_30d').length,
    gaps: items.filter(i => i.bucket === 'gaps').length,
    unknown: items.filter(i => i.bucket === 'unknown').length
  };

  const filtered = items.filter(i => {
    if (filters.domain && i.domain !== filters.domain) return false;
    if (filters.bucket) {
      if (filters.bucket === 'due_30d') return i.bucket === 'due_30d' || i.bucket === 'due_7d';
      return i.bucket === filters.bucket;
    }
    return true;
  });

  return {
    evaluatedAtDate: athensNow.date,
    evaluatedAtTime: athensNow.time,
    timezone: 'Europe/Athens',
    allowedDomains: ['insurance', 'kteo'],
    counters,
    obligations: filtered
  };
}

function buildDesiredNotificationSpecs(insMachines, kteoMachines, athensNow, filterMachineId = '') {
  const specs = [];

  for (const m of insMachines) {
    if (filterMachineId && m.machineId !== filterMachineId) continue;

    if (m.activePolicy) {
      const effectiveEnd = m.continuousUntilDate || m.activePolicy.endDate;
      const effectiveDays = calendarDaysDiff(athensNow.date, effectiveEnd);
      const rawDays = calendarDaysDiff(athensNow.date, m.activePolicy.endDate);
      const overdueNow = isPolicyOverdueNow(m.activePolicy, athensNow) && !m.renewedAhead;

      if (overdueNow) {
        specs.push({
          dedupKey: `insurance:${m.machineId}:${m.activePolicy.id}:${m.activePolicy.endDate}:overdue_daily:${athensNow.date}`,
          domain: 'insurance',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.activePolicy.id,
          thresholdKind: 'overdue_daily',
          dueDate: m.activePolicy.endDate,
          triggerDate: athensNow.date,
          deepLink: deepLinkFor(m.machineId, 'insurance'),
          title: `Ληγμένη ασφάλεια · ${m.machineName}`,
          body: `Η ασφάλεια (${m.machineName}) έληξε στις ${m.activePolicy.endDate}${m.activePolicy.endTime ? ' ' + m.activePolicy.endTime : ''}.`
        });
      } else {
        const activeTargetDays = (m.hasCoverageGap && m.gaps.length > 0) ? rawDays : effectiveDays;
        const activeDueDate = (m.hasCoverageGap && m.gaps.length > 0) ? m.activePolicy.endDate : effectiveEnd;
        const activePolicyId = (m.hasCoverageGap && m.gaps.length > 0)
          ? m.activePolicy.id
          : (m.renewedAhead ? (m.upcomingPolicies.at(-1)?.id || m.activePolicy.id) : m.activePolicy.id);
        const hit = classifyBeforeThreshold(activeTargetDays);
        if (hit) {
          specs.push({
            dedupKey: `insurance:${m.machineId}:${activePolicyId}:${activeDueDate}:${hit.kind}`,
            domain: 'insurance',
            machineId: m.machineId,
            machineName: m.machineName,
            sourceRecordId: activePolicyId,
            thresholdKind: hit.kind,
            dueDate: activeDueDate,
            triggerDate: athensNow.date,
            deepLink: deepLinkFor(m.machineId, 'insurance'),
            title: `Ασφάλεια λήγει ${hit.label} · ${m.machineName}`,
            body: `Το ασφαλιστήριο για ${m.machineName} λήγει στις ${activeDueDate}.`
          });
        }
      }
    } else if (m.latestExpiredPolicy) {
      specs.push({
        dedupKey: `insurance:${m.machineId}:${m.latestExpiredPolicy.id}:${m.latestExpiredPolicy.endDate}:overdue_daily:${athensNow.date}`,
        domain: 'insurance',
        machineId: m.machineId,
        machineName: m.machineName,
        sourceRecordId: m.latestExpiredPolicy.id,
        thresholdKind: 'overdue_daily',
        dueDate: m.latestExpiredPolicy.endDate,
        triggerDate: athensNow.date,
        deepLink: deepLinkFor(m.machineId, 'insurance'),
        title: `Εκπρόθεσμη ασφάλεια · ${m.machineName}`,
        body: `Η ασφάλεια (${m.machineName}) έληξε στις ${m.latestExpiredPolicy.endDate} και παραμένει χωρίς ενεργή κάλυψη.`
      });
    }

    for (const gap of m.gaps) {
      specs.push({
        dedupKey: `insurance:${m.machineId}:${gap.previousPolicyId || 'none'}:${gap.fromDate}:coverage_gap`,
        domain: 'insurance',
        machineId: m.machineId,
        machineName: m.machineName,
        sourceRecordId: gap.previousPolicyId || gap.nextPolicyId || '',
        thresholdKind: 'coverage_gap',
        dueDate: gap.fromDate,
        triggerDate: athensNow.date,
        deepLink: deepLinkFor(m.machineId, 'insurance'),
        title: `Κενό κάλυψης ασφάλειας · ${m.machineName}`,
        body: `Εντοπίστηκε κενό κάλυψης (${gap.fromDate} – ${gap.toDate}, ${gap.gapDays} ημέρες).`
      });
    }
  }

  for (const m of kteoMachines) {
    if (filterMachineId && m.machineId !== filterMachineId) continue;
    if (m.machineStatus === 'not_required' || !m.latestRecord) continue;

    if (m.machineStatus === 'overdue') {
      const dueDate = m.latestRecord.nextDueDate || m.latestRecord.inspectionDate;
      specs.push({
        dedupKey: `kteo:${m.machineId}:${m.latestRecord.id}:${dueDate}:overdue_daily:${athensNow.date}`,
        domain: 'kteo',
        machineId: m.machineId,
        machineName: m.machineName,
        sourceRecordId: m.latestRecord.id,
        thresholdKind: 'overdue_daily',
        dueDate,
        triggerDate: athensNow.date,
        deepLink: deepLinkFor(m.machineId, 'kteo'),
        title: `Εκπρόθεσμο ΚΤΕΟ · ${m.machineName}`,
        body: `Ο έλεγχος ΚΤΕΟ για ${m.machineName} έληξε (${dueDate}).`
      });
    } else if (m.latestRecord.nextDueDate) {
      const daysUntil = calendarDaysDiff(athensNow.date, m.latestRecord.nextDueDate);
      const hit = classifyBeforeThreshold(daysUntil);
      if (hit) {
        specs.push({
          dedupKey: `kteo:${m.machineId}:${m.latestRecord.id}:${m.latestRecord.nextDueDate}:${hit.kind}`,
          domain: 'kteo',
          machineId: m.machineId,
          machineName: m.machineName,
          sourceRecordId: m.latestRecord.id,
          thresholdKind: hit.kind,
          dueDate: m.latestRecord.nextDueDate,
          triggerDate: athensNow.date,
          deepLink: deepLinkFor(m.machineId, 'kteo'),
          title: `ΚΤΕΟ λήγει ${hit.label} · ${m.machineName}`,
          body: `Ο επόμενος έλεγχος ΚΤΕΟ για ${m.machineName} είναι στις ${m.latestRecord.nextDueDate}.`
        });
      }
    }
  }

  return specs;
}

export async function reconcileAndDispatchNotifications(env, {
  now = new Date(),
  triggerSource = 'cron',
  machineId = '',
  fetchImpl = fetch
} = {}) {
  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);
  const athensNow = athensNowParts(now);
  const nowIso = now.toISOString();

  const insMachines = insuranceEnabled(env) ? await exportInsuranceObligations(db, now) : [];
  const kteoMachines = kteoEnabled(env) ? await exportKteoObligations(db, now) : [];
  const specs = buildDesiredNotificationSpecs(insMachines, kteoMachines, athensNow, machineId);
  const desiredKeys = new Set(specs.map(s => s.dedupKey));

  // Cancel obsolete open events (resolved by continuous renewal, date correction, archive, or not_required)
  const openEventsRes = await db.prepare(
    `SELECT id, dedup_key AS dedupKey, domain, machine_id AS machineId
     FROM fleet_notification_events
     WHERE status IN ('pending', 'sent', 'delivery_unavailable', 'delivery_failed')
       ${machineId ? 'AND machine_id=?' : ''}`
  ).bind(...(machineId ? [machineId] : [])).all();

  const toCancel = openEventsRes.results.filter(ev => {
    if (ev.domain === 'insurance' && !insuranceEnabled(env)) return false;
    if (ev.domain === 'kteo' && !kteoEnabled(env)) return false;
    return !desiredKeys.has(ev.dedupKey);
  });

  let cancelledCount = 0;
  if (toCancel.length > 0) {
    const cancelStmts = toCancel.map(ev =>
      db.prepare(
        `UPDATE fleet_notification_events
         SET status='cancelled', cancelled_at=?, cancel_reason='resolved_or_superseded', updated_at=?
         WHERE id=? AND status IN ('pending', 'sent', 'delivery_unavailable', 'delivery_failed')`
      ).bind(nowIso, nowIso, ev.id)
    );
    const res = await db.batch(cancelStmts);
    cancelledCount = res.reduce((sum, r) => sum + (r.meta?.changes || 0), 0);
  }

  // Insert new deduplicated notification events
  let createdCount = 0;
  const newlyCreatedIds = [];
  if (specs.length > 0) {
    const insertStmts = specs.map(s => {
      const id = crypto.randomUUID();
      newlyCreatedIds.push({ id, spec: s });
      return db.prepare(
        `INSERT INTO fleet_notification_events(
           id, dedup_key, domain, machine_id, machine_name, source_record_id,
           threshold_kind, due_date, trigger_date, status, delivery_channel,
           deep_link, title, body, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'in_app', ?, ?, ?, ?, ?)
         ON CONFLICT(dedup_key) DO NOTHING`
      ).bind(
        id, s.dedupKey, s.domain, s.machineId, s.machineName, s.sourceRecordId,
        s.thresholdKind, s.dueDate, s.triggerDate, s.deepLink, s.title, s.body, nowIso, nowIso
      );
    });
    const insertRes = await db.batch(insertStmts);
    createdCount = insertRes.reduce((sum, r) => sum + (r.meta?.changes || 0), 0);
  }

  // Deliver pending events via admin-only Web Push (if configured and active subscriptions exist)
  const pendingRes = await db.prepare(
    `SELECT id, domain, machine_id AS machineId, machine_name AS machineName, threshold_kind AS thresholdKind,
            due_date AS dueDate, deep_link AS deepLink, title, body
     FROM fleet_notification_events
     WHERE status='pending' ${machineId ? 'AND machine_id=?' : ''}
     ORDER BY created_at ASC LIMIT 24`
  ).bind(...(machineId ? [machineId] : [])).all();

  let pushedCount = 0;
  let failedCount = 0;

  if (pendingRes.results.length > 0) {
    const pushFlag = webPushEnabled(env);
    const vapid = pushFlag ? await resolveVapidConfig(env) : null;
    const pushConfigured = Boolean(pushFlag && vapid);
    const subsRes = pushConfigured
      ? await db.prepare(
          `SELECT id, endpoint, p256dh, auth_secret AS authSecret
           FROM fleet_admin_push_subscriptions WHERE active=1 AND owner_scope='fleet-owner' LIMIT 10`
        ).all()
      : { results: [] };
    const subscriptions = subsRes.results;
    const pushEnv = vapid ? {
      FLEET_VAPID_PUBLIC_KEY: vapid.publicKey,
      FLEET_VAPID_PRIVATE_KEY: vapid.privateKey,
      FLEET_VAPID_SUBJECT: vapid.subject
    } : env;

    const statusStmts = [];
    if (!pushConfigured || subscriptions.length === 0) {
      const code = !pushConfigured ? 'web_push_disabled' : 'no_active_admin_subscription';
      for (const ev of pendingRes.results) {
        statusStmts.push(
          db.prepare(
            `UPDATE fleet_notification_events
             SET status='delivery_unavailable', delivery_channel='in_app', error_code=?, updated_at=?
             WHERE id=? AND status='pending'`
          ).bind(code, nowIso, ev.id)
        );
      }
    } else {
      for (const ev of pendingRes.results) {
        let deliveredAny = false;
        let lastError = '';
        for (const sub of subscriptions) {
          const outcome = await sendWebPushToSubscription(pushEnv, sub, {
            id: ev.id,
            domain: ev.domain,
            machineId: ev.machineId,
            thresholdKind: ev.thresholdKind,
            dueDate: ev.dueDate,
            deepLink: ev.deepLink,
            title: ev.title,
            body: ev.body
          }, fetchImpl);
          if (outcome.ok) {
            deliveredAny = true;
            statusStmts.push(
              db.prepare(
                `UPDATE fleet_admin_push_subscriptions SET last_success_at=?, last_error='', updated_at=? WHERE id=?`
              ).bind(nowIso, nowIso, sub.id)
            );
          } else {
            lastError = outcome.code;
            if (outcome.deactivated) {
              statusStmts.push(
                db.prepare(
                  `UPDATE fleet_admin_push_subscriptions SET active=0, last_error=?, updated_at=? WHERE id=?`
                ).bind(outcome.code, nowIso, sub.id)
              );
            } else {
              statusStmts.push(
                db.prepare(
                  `UPDATE fleet_admin_push_subscriptions SET last_error=?, updated_at=? WHERE id=?`
                ).bind(outcome.code, nowIso, sub.id)
              );
            }
          }
        }
        if (deliveredAny) {
          pushedCount++;
          statusStmts.push(
            db.prepare(
              `UPDATE fleet_notification_events
               SET status='sent', delivery_channel='web_push', sent_at=?, error_code='', updated_at=?
               WHERE id=? AND status='pending'`
            ).bind(nowIso, nowIso, ev.id)
          );
        } else {
          failedCount++;
          statusStmts.push(
            db.prepare(
              `UPDATE fleet_notification_events
               SET status='delivery_failed', delivery_channel='web_push', error_code=?, updated_at=?
               WHERE id=? AND status='pending'`
            ).bind(lastError || 'push_failed', nowIso, ev.id)
          );
        }
      }
    }
    if (statusStmts.length > 0) await db.batch(statusStmts);
  }

  await db.prepare(
    `INSERT INTO fleet_notification_runs(
       run_date_athens, trigger_source, evaluated_count, created_count,
       cancelled_count, pushed_count, failed_count, ran_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    athensNow.date, triggerSource, specs.length, createdCount,
    cancelledCount, pushedCount, failedCount, nowIso
  ).run();

  return {
    runDateAthens: athensNow.date,
    triggerSource,
    evaluatedCount: specs.length,
    createdCount,
    cancelledCount,
    pushedCount,
    failedCount
  };
}
