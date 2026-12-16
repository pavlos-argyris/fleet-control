import { invoiceCents } from '../../src/invoice-extraction.js';
import { isValidIsoDate } from '../documents/folder-validation.js';
import { canonicalInvoiceKey, invoiceCanonicalKeys, invoiceNumberParts } from '../invoices/invoice-identity.js';
import { distinctServiceInvoices } from '../maintenance/service-work.js';
import { athensNowParts } from '../notifications/athens-time.js';

const GREEK_MONTHS = [
  'Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος',
  'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'
];

const GREEK_MONTHS_SHORT = [
  'Ιαν', 'Φεβ', 'Μάρ', 'Απρ', 'Μάι', 'Ιούν',
  'Ιούλ', 'Αύγ', 'Σεπ', 'Οκτ', 'Νοέ', 'Δεκ'
];

export function normalizeExpenseDate(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    return isValidIsoDate(iso) ? iso : '';
  }
  const grMatch = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/.exec(trimmed);
  if (grMatch) {
    const iso = `${grMatch[3]}-${grMatch[2].padStart(2, '0')}-${grMatch[1].padStart(2, '0')}`;
    return isValidIsoDate(iso) ? iso : '';
  }
  return '';
}

function monthBounds(year, month1to12) {
  const ym = `${String(year).padStart(4, '0')}-${String(month1to12).padStart(2, '0')}`;
  const lastDay = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  return {
    ym,
    fromDate: `${ym}-01`,
    toDate: `${ym}-${String(lastDay).padStart(2, '0')}`
  };
}

function shiftMonth(year, month1to12, deltaMonths) {
  const dt = new Date(Date.UTC(year, month1to12 - 1 + deltaMonths, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

export function resolveFinancialPeriod(params = {}, now = new Date()) {
  const athens = athensNowParts(now);
  const today = athens.date;
  const [curYear, curMonth] = today.split('-').map(Number);
  const currentMonthKey = today.slice(0, 7);
  const period = String(params.period || 'year').trim().toLowerCase();

  if (period === 'month') {
    const { fromDate, toDate } = monthBounds(curYear, curMonth);
    return {
      period: 'month',
      fromDate,
      toDate: toDate > today ? today : toDate,
      label: `${GREEK_MONTHS[curMonth - 1]} ${curYear}`,
      todayAthens: today,
      currentMonthKey
    };
  }

  if (period === 'prev_month') {
    const prev = shiftMonth(curYear, curMonth, -1);
    const { fromDate, toDate } = monthBounds(prev.year, prev.month);
    return {
      period: 'prev_month',
      fromDate,
      toDate,
      label: `${GREEK_MONTHS[prev.month - 1]} ${prev.year}`,
      todayAthens: today,
      currentMonthKey
    };
  }

  if (period === '6m') {
    const start = shiftMonth(curYear, curMonth, -5);
    const fromDate = monthBounds(start.year, start.month).fromDate;
    return {
      period: '6m',
      fromDate,
      toDate: today,
      label: `${GREEK_MONTHS[start.month - 1]} – ${GREEK_MONTHS[curMonth - 1]} ${curYear}`,
      todayAthens: today,
      currentMonthKey
    };
  }

  if (period === 'all') {
    return {
      period: 'all',
      fromDate: '',
      toDate: '',
      label: 'Συνολικά (διαθέσιμο ιστορικό)',
      todayAthens: today,
      currentMonthKey
    };
  }

  if (period === 'custom') {
    const fromDate = normalizeExpenseDate(params.from || '');
    const toDate = normalizeExpenseDate(params.to || '');
    if (!fromDate || !toDate || fromDate > toDate) {
      const err = new Error('invalid_financial_period');
      err.status = 400;
      err.code = 'invalid_financial_period';
      throw err;
    }
    return {
      period: 'custom',
      fromDate,
      toDate,
      label: `${fromDate} – ${toDate}`,
      todayAthens: today,
      currentMonthKey
    };
  }

  // Default: current calendar year
  return {
    period: 'year',
    fromDate: `${curYear}-01-01`,
    toDate: today,
    label: `Έτος ${curYear}`,
    todayAthens: today,
    currentMonthKey
  };
}

function parseCostStringCents(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return Math.round(raw * 100);
  }
  const s = String(raw).trim();
  if (!s) return null;
  return invoiceCents(s);
}

function safeInvoiceAmountCents(invoice, basis) {
  if (!invoice || typeof invoice !== 'object') return null;
  if (basis === 'net') {
    const net = invoiceCents(invoice.netAmount);
    return net !== null && net >= 0 ? net : null;
  }
  const total = invoiceCents(invoice.totalAmount);
  if (total !== null && total >= 0) return total;
  const net = invoiceCents(invoice.netAmount);
  const vat = invoiceCents(invoice.vatAmount);
  if (net !== null && vat !== null && net >= 0 && vat >= 0) return net + vat;
  return null;
}

function buildInvoiceFiscalKey(invoice) {
  const { issuer, number, mark, date } = invoiceNumberParts(invoice || {});
  if (issuer && number) return `fiscal:${issuer}|${number}|${date}`;
  if (/^\d{6,24}$/.test(mark)) return `mark:${mark}`;
  return canonicalInvoiceKey(invoice);
}

function inDateRange(dateStr, fromDate, toDate) {
  if (!fromDate && !toDate) return true;
  if (!dateStr) return false;
  if (fromDate && dateStr < fromDate) return false;
  if (toDate && dateStr > toDate) return false;
  return true;
}

/**
 * Computes real traveled distance in km for a period using chronological odometer readings.
 * Never returns total lifetime odometer, never fabricates missing intervals, and detects rollbacks/resets.
 */
export function computePeriodDistance(rawReadings, fromDate = '', toDate = '') {
  const readings = [];
  for (const r of rawReadings || []) {
    const date = normalizeExpenseDate(r?.date || '');
    const km = Number(r?.km);
    if (!date || !Number.isFinite(km) || km < 0) continue;
    readings.push({ id: String(r.id || ''), date, km: Math.round(km) });
  }
  readings.sort((a, b) =>
    a.date.localeCompare(b.date) ||
    a.km - b.km ||
    a.id.localeCompare(b.id)
  );

  if (readings.length < 2) {
    return {
      distanceKm: null,
      status: 'insufficient_readings',
      reason: 'Χρειάζονται τουλάχιστον δύο καταγεγραμμένες μετρήσεις χιλιομέτρων.',
      startReading: readings[0] || null,
      endReading: readings.at(-1) || null
    };
  }

  let startIdx = -1;
  let endIdx = -1;

  if (!fromDate && !toDate) {
    startIdx = 0;
    endIdx = readings.length - 1;
  } else {
    const effectiveTo = toDate || '9999-12-31';
    let lastBeforeOrAtStart = -1;
    let firstInRange = -1;
    let lastInRange = -1;
    for (let i = 0; i < readings.length; i++) {
      const d = readings[i].date;
      if (fromDate && d <= fromDate) lastBeforeOrAtStart = i;
      if ((!fromDate || d >= fromDate) && d <= effectiveTo) {
        if (firstInRange === -1) firstInRange = i;
        lastInRange = i;
      }
    }
    if (lastInRange === -1) {
      return {
        distanceKm: null,
        status: 'insufficient_readings',
        reason: 'Δεν υπάρχουν μετρήσεις χιλιομέτρων στην επιλεγμένη περίοδο.',
        startReading: null,
        endReading: null
      };
    }
    startIdx = lastBeforeOrAtStart !== -1 ? lastBeforeOrAtStart : firstInRange;
    endIdx = lastInRange;
  }

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return {
      distanceKm: null,
      status: 'insufficient_readings',
      reason: 'Ανεπαρκείς μετρήσεις ορίων περιόδου για υπολογισμό διανυθέντων χλμ.',
      startReading: readings[startIdx] || null,
      endReading: readings[endIdx] || null
    };
  }

  for (let i = startIdx + 1; i <= endIdx; i++) {
    if (readings[i].km < readings[i - 1].km) {
      return {
        distanceKm: null,
        status: 'anomalous_odometer',
        reason: 'Εντοπίστηκε μείωση ή μηδενισμός χιλιομέτρων στο ιστορικό της περιόδου.',
        startReading: readings[startIdx],
        endReading: readings[endIdx]
      };
    }
  }

  const delta = readings[endIdx].km - readings[startIdx].km;
  if (delta <= 0) {
    return {
      distanceKm: 0,
      status: 'zero_distance',
      reason: 'Μηδενικά διανυθέντα χιλιόμετρα στην επιλεγμένη περίοδο.',
      startReading: readings[startIdx],
      endReading: readings[endIdx]
    };
  }

  return {
    distanceKm: delta,
    status: 'valid',
    reason: '',
    startReading: readings[startIdx],
    endReading: readings[endIdx]
  };
}

function listMonthKeys(fromDate, toDate, currentMonthKey) {
  if (!fromDate || !toDate || fromDate > toDate) return [];
  const [fy, fm] = fromDate.slice(0, 7).split('-').map(Number);
  const [ty, tm] = toDate.slice(0, 7).split('-').map(Number);
  const keys = [];
  let y = fy, m = fm;
  while (y < ty || (y === ty && m <= tm)) {
    const ym = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
    keys.push({
      month: ym,
      label: `${GREEK_MONTHS_SHORT[m - 1]} ${String(y).slice(2)}`,
      isCurrentMonth: ym === currentMonthKey
    });
    m++;
    if (m > 12) { m = 1; y++; }
    if (keys.length >= 120) break;
  }
  return keys;
}

function computeRatios(costCents, distanceKm) {
  if (costCents === null || distanceKm === null || distanceKm <= 0) {
    return { per1000KmCents: null, perKmCents: null };
  }
  return {
    per1000KmCents: Math.round((costCents * 1000) / distanceKm),
    perKmCents: Math.round(costCents / distanceKm)
  };
}

function resolveMachineExpenses({
  machine,
  services,
  invoicesByService,
  insuranceList,
  kteoList,
  sharedKeys,
  basis,
  fromDate,
  toDate
}) {
  const expenses = [];
  let serviceCents = 0;
  let insuranceCents = 0;
  let kteoCents = 0;
  let unknownCostCount = 0;
  let undatedCount = 0;
  let netUnavailableCount = 0;
  let hasUnallocatedSharedInvoice = false;
  const seenMachineInvoiceKeys = new Set();

  for (const svc of services) {
    if (svc.lifecycle === 'cancelled') continue;
    if (/^Αρχικ[ήη]/iu.test(svc.notes || '')) continue;

    const svcDate = normalizeExpenseDate(svc.date || '');
    const rawInvRows = invoicesByService.get(svc.id) || [];
    const distinct = distinctServiceInvoices(rawInvRows);

    if (distinct.length > 0) {
      let allShared = true;
      let anyShared = false;
      let allDuplicate = true;
      let anyConflict = false;
      let anyUnknownAmount = false;
      let sumCents = 0;
      let earliestInvoiceDate = '';
      let primarySupplier = svc.workshop || '';

      for (const item of distinct) {
        const fKey = buildInvoiceFiscalKey(item.invoice);
        const allKeys = invoiceCanonicalKeys(item.invoice);
        if (fKey && sharedKeys.has(fKey)) {
          anyShared = true;
          hasUnallocatedSharedInvoice = true;
          continue;
        }
        allShared = false;
        if (allKeys.some(k => seenMachineInvoiceKeys.has(k))) {
          continue;
        }
        allDuplicate = false;
        for (const k of allKeys) seenMachineInvoiceKeys.add(k);
        if (item.conflict) {
          anyConflict = true;
          continue;
        }
        const invDate = normalizeExpenseDate(item.invoice.invoiceDate || '');
        if (invDate && (!earliestInvoiceDate || invDate < earliestInvoiceDate)) {
          earliestInvoiceDate = invDate;
        }
        if (item.invoice.supplier && !primarySupplier) primarySupplier = item.invoice.supplier;
        const amt = safeInvoiceAmountCents(item.invoice, basis);
        if (amt === null) {
          anyUnknownAmount = true;
          if (basis === 'net' && safeInvoiceAmountCents(item.invoice, 'gross') !== null) {
            netUnavailableCount++;
          }
        } else {
          sumCents += amt;
        }
      }

      if ((allShared && anyShared) || allDuplicate) {
        continue;
      }

      const expenseDate = earliestInvoiceDate || svcDate;
      if (!expenseDate) {
        undatedCount++;
        if (fromDate || toDate) continue;
      } else if (!inDateRange(expenseDate, fromDate, toDate)) {
        continue;
      }

      const costKnown = !anyConflict && !anyUnknownAmount;
      const finalCents = costKnown ? sumCents : null;
      if (finalCents === null) unknownCostCount++;
      else serviceCents += finalCents;

      const title = svc.majorService
        ? 'Μεγάλο service'
        : (svc.oilChanged ? 'Αλλαγή λαδιών' : (Array.isArray(svc.tasks) && svc.tasks.length ? svc.tasks[0] : 'Service'));

      expenses.push({
        id: `service:${svc.id}`,
        category: 'service',
        machineId: machine.id,
        machineName: machine.name,
        sourceId: svc.id,
        title,
        subtitle: primarySupplier || (distinct.length > 1 ? `${distinct.length} τιμολόγια` : 'Επιβεβαιωμένο τιμολόγιο'),
        expenseDate: expenseDate || null,
        costCents: finalCents,
        costKnown,
        basis,
        deepLink: `/fleet-ui/#/machines/${encodeURIComponent(machine.id)}/history/${encodeURIComponent(svc.id)}`
      });
      continue;
    }

    // No confirmed invoice for this service — check manual service.cost only (never pending/unconfirmed invoice)
    if (!svcDate) {
      undatedCount++;
      if (fromDate || toDate) continue;
    } else if (!inDateRange(svcDate, fromDate, toDate)) {
      continue;
    }

    const manualGross = parseCostStringCents(svc.cost);
    let costCents = null;
    if (manualGross !== null) {
      if (basis === 'gross') {
        costCents = manualGross;
      } else {
        netUnavailableCount++;
      }
    }
    if (costCents === null && manualGross !== null) unknownCostCount++;
    if (costCents !== null) serviceCents += costCents;

    // Only emit into expense ledger when cost is recorded or explicitly non-empty
    if (costCents !== null || (manualGross !== null && basis === 'net')) {
      const title = svc.majorService
        ? 'Μεγάλο service'
        : (svc.oilChanged ? 'Αλλαγή λαδιών' : (Array.isArray(svc.tasks) && svc.tasks.length ? svc.tasks[0] : 'Service'));
      expenses.push({
        id: `service:${svc.id}`,
        category: 'service',
        machineId: machine.id,
        machineName: machine.name,
        sourceId: svc.id,
        title,
        subtitle: svc.workshop || 'Χειροκίνητη καταχώριση service',
        expenseDate: svcDate || null,
        costCents,
        costKnown: costCents !== null,
        basis,
        deepLink: `/fleet-ui/#/machines/${encodeURIComponent(machine.id)}/history/${encodeURIComponent(svc.id)}`
      });
    }
  }

  for (const pol of insuranceList) {
    const expDate = normalizeExpenseDate(pol.startDate || '');
    if (!expDate) {
      undatedCount++;
      if (fromDate || toDate) continue;
    } else if (!inDateRange(expDate, fromDate, toDate)) {
      continue;
    }
    let costCents = null;
    if (pol.costKnown && pol.costCents !== null) {
      if (basis === 'gross') {
        costCents = Number(pol.costCents);
      } else {
        netUnavailableCount++;
      }
    }
    if (costCents === null) unknownCostCount++;
    else insuranceCents += costCents;

    expenses.push({
      id: `insurance:${pol.policyId}`,
      category: 'insurance',
      machineId: machine.id,
      machineName: machine.name,
      sourceId: pol.policyId,
      title: `Ασφάλεια${pol.insurer ? ' · ' + pol.insurer : ''}`,
      subtitle: `${pol.startDate} – ${pol.endDate}`,
      expenseDate: expDate || null,
      costCents,
      costKnown: costCents !== null,
      basis,
      deepLink: `/fleet-ui/#/machines/${encodeURIComponent(machine.id)}/insurance`
    });
  }

  for (const k of kteoList) {
    const expDate = normalizeExpenseDate(k.inspectionDate || '');
    if (!expDate) {
      undatedCount++;
      if (fromDate || toDate) continue;
    } else if (!inDateRange(expDate, fromDate, toDate)) {
      continue;
    }
    let costCents = null;
    if (k.costKnown && k.costCents !== null) {
      if (basis === 'gross') {
        costCents = Number(k.costCents);
      } else {
        netUnavailableCount++;
      }
    }
    if (costCents === null) unknownCostCount++;
    else kteoCents += costCents;

    expenses.push({
      id: `kteo:${k.recordId}`,
      category: 'kteo',
      machineId: machine.id,
      machineName: machine.name,
      sourceId: k.recordId,
      title: `ΚΤΕΟ${k.stationName ? ' · ' + k.stationName : ''}`,
      subtitle: k.nextDueDate ? `Επόμενος: ${k.nextDueDate}` : 'Τεχνικός έλεγχος',
      expenseDate: expDate || null,
      costCents,
      costKnown: costCents !== null,
      basis,
      deepLink: `/fleet-ui/#/machines/${encodeURIComponent(machine.id)}/kteo`
    });
  }

  expenses.sort((a, b) =>
    String(b.expenseDate || '').localeCompare(String(a.expenseDate || '')) ||
    a.id.localeCompare(b.id)
  );

  const operatingTotalCents = serviceCents + insuranceCents + kteoCents;
  return {
    serviceCents,
    insuranceCents,
    kteoCents,
    operatingTotalCents,
    unknownCostCount,
    undatedCount,
    netUnavailableCount,
    hasUnallocatedSharedInvoice,
    partialCostCoverage: unknownCostCount > 0 || hasUnallocatedSharedInvoice || undatedCount > 0,
    expenses
  };
}

export function computeFleetFinancials({
  machines,
  servicesByMachine,
  invoicesByMachine,
  readingsByMachine,
  insuranceCosts = [],
  kteoCosts = [],
  profilesByMachine = new Map(),
  periodInfo,
  basis = 'gross',
  now = new Date()
}) {
  const safeBasis = basis === 'net' ? 'net' : 'gross';

  // 1. Detect shared invoices across multiple active machines
  const fiscalOccurrences = new Map();
  for (const m of machines) {
    const invMap = invoicesByMachine.get(m.id) || new Map();
    for (const [serviceId, rows] of invMap.entries()) {
      const distinct = distinctServiceInvoices(rows);
      for (const item of distinct) {
        const fKey = buildInvoiceFiscalKey(item.invoice);
        if (!fKey) continue;
        if (!fiscalOccurrences.has(fKey)) fiscalOccurrences.set(fKey, []);
        fiscalOccurrences.get(fKey).push({
          machineId: m.id,
          machineName: m.name,
          serviceId,
          invoice: item.invoice
        });
      }
    }
  }

  const sharedKeys = new Set();
  const unallocatedSharedInvoices = [];
  for (const [fKey, occs] of fiscalOccurrences.entries()) {
    const distinctMachines = new Set(occs.map(o => o.machineId));
    if (distinctMachines.size > 1) {
      sharedKeys.add(fKey);
      const rep = occs[0].invoice;
      const expDate = normalizeExpenseDate(rep.invoiceDate || '');
      if (inDateRange(expDate, periodInfo.fromDate, periodInfo.toDate)) {
        const amt = safeInvoiceAmountCents(rep, safeBasis);
        unallocatedSharedInvoices.push({
          fiscalKey: fKey,
          supplier: rep.supplier || '',
          invoiceNumber: rep.invoiceNumber || '',
          invoiceDate: expDate || null,
          costCents: amt,
          machineIds: [...distinctMachines],
          machineNames: [...new Set(occs.map(o => o.machineName))]
        });
      }
    }
  }

  const insuranceByMachine = new Map();
  for (const ins of insuranceCosts) {
    if (!insuranceByMachine.has(ins.machineId)) insuranceByMachine.set(ins.machineId, []);
    insuranceByMachine.get(ins.machineId).push(ins);
  }
  const kteoByMachine = new Map();
  for (const k of kteoCosts) {
    if (!kteoByMachine.has(k.machineId)) kteoByMachine.set(k.machineId, []);
    kteoByMachine.get(k.machineId).push(k);
  }

  // 2. Compute authoritative per-machine projections
  const machineResults = machines.map(m => {
    const services = servicesByMachine.get(m.id) || [];
    const invMap = invoicesByMachine.get(m.id) || new Map();
    const readings = readingsByMachine.get(m.id) || [];
    const insList = insuranceByMachine.get(m.id) || [];
    const kList = kteoByMachine.get(m.id) || [];
    const profile = profilesByMachine.get(m.id) || null;

    const periodAgg = resolveMachineExpenses({
      machine: m,
      services,
      invoicesByService: invMap,
      insuranceList: insList,
      kteoList: kList,
      sharedKeys,
      basis: safeBasis,
      fromDate: periodInfo.fromDate,
      toDate: periodInfo.toDate
    });

    const distance = computePeriodDistance(readings, periodInfo.fromDate, periodInfo.toDate);
    const opRatios = computeRatios(periodAgg.operatingTotalCents, distance.distanceKm);
    const maintRatios = computeRatios(periodAgg.serviceCents, distance.distanceKm);

    // Purchase cost (strictly separate from operating costs & €/1,000 km)
    const purchaseCostCents = profile?.purchaseCostCents ?? null;
    const purchaseDate = profile?.purchaseDate || '';
    const allTimeFrom = purchaseDate || '';
    const allTimeAgg = resolveMachineExpenses({
      machine: m,
      services,
      invoicesByService: invMap,
      insuranceList: insList,
      kteoList: kList,
      sharedKeys,
      basis: safeBasis,
      fromDate: allTimeFrom,
      toDate: ''
    });

    const datedAll = allTimeAgg.expenses.map(e => e.expenseDate).filter(Boolean).sort();
    const historyStart = purchaseDate || datedAll[0] || '';
    let coveredMonths = 0;
    let avgMonthlyOperatingCents = null;
    if (historyStart) {
      const [sy, sm] = historyStart.slice(0, 7).split('-').map(Number);
      const [ey, em] = periodInfo.todayAthens.slice(0, 7).split('-').map(Number);
      coveredMonths = Math.max(1, (ey - sy) * 12 + (em - sm) + 1);
      avgMonthlyOperatingCents = Math.round(allTimeAgg.operatingTotalCents / coveredMonths);
    }
    const totalInvestedCents = purchaseCostCents !== null
      ? purchaseCostCents + allTimeAgg.operatingTotalCents
      : null;

    return {
      machineId: m.id,
      machineName: m.name,
      brand: m.brand || '',
      model: m.model || '',
      basis: safeBasis,
      period: periodInfo,
      totals: {
        operatingTotalCents: periodAgg.operatingTotalCents,
        serviceCents: periodAgg.serviceCents,
        insuranceCents: periodAgg.insuranceCents,
        kteoCents: periodAgg.kteoCents
      },
      distance,
      metrics: {
        operatingPer1000KmCents: opRatios.per1000KmCents,
        operatingPerKmCents: opRatios.perKmCents,
        maintenancePer1000KmCents: maintRatios.per1000KmCents,
        maintenancePerKmCents: maintRatios.perKmCents
      },
      coverage: {
        unknownCostCount: periodAgg.unknownCostCount,
        undatedCount: periodAgg.undatedCount,
        netUnavailableCount: periodAgg.netUnavailableCount,
        hasUnallocatedSharedInvoice: periodAgg.hasUnallocatedSharedInvoice,
        partialCostCoverage: periodAgg.partialCostCoverage
      },
      purchase: {
        costCents: purchaseCostCents,
        date: purchaseDate || null,
        documentId: profile?.purchaseDocumentId || null,
        notes: profile?.purchaseNotes || '',
        profileRevision: profile?.revision ?? 0,
        allTimeOperatingCents: allTimeAgg.operatingTotalCents,
        allTimeServiceCents: allTimeAgg.serviceCents,
        allTimeFromDate: historyStart || null,
        coveredMonths,
        averageMonthlyOperatingCents: avgMonthlyOperatingCents,
        totalInvestedCents
      },
      expenses: periodAgg.expenses
    };
  });

  // 3. Fleet totals & weighted ratio (parity guarantee: exact sum of machine totals)
  let fleetOperatingCents = 0;
  let fleetServiceCents = 0;
  let fleetInsuranceCents = 0;
  let fleetKteoCents = 0;
  let fleetUnknownCount = 0;
  let fleetNetUnavailableCount = 0;
  let eligibleOpCostForRatio = 0;
  let eligibleMaintCostForRatio = 0;
  let eligibleDistanceSum = 0;
  let eligibleDistanceMachines = 0;
  let totalPurchaseRecordedCents = 0;
  let purchaseRecordedCount = 0;

  const allExpenses = [];
  for (const mr of machineResults) {
    fleetOperatingCents += mr.totals.operatingTotalCents;
    fleetServiceCents += mr.totals.serviceCents;
    fleetInsuranceCents += mr.totals.insuranceCents;
    fleetKteoCents += mr.totals.kteoCents;
    fleetUnknownCount += mr.coverage.unknownCostCount;
    fleetNetUnavailableCount += mr.coverage.netUnavailableCount;
    if (mr.distance.distanceKm !== null && mr.distance.distanceKm > 0) {
      eligibleDistanceSum += mr.distance.distanceKm;
      eligibleOpCostForRatio += mr.totals.operatingTotalCents;
      eligibleMaintCostForRatio += mr.totals.serviceCents;
      eligibleDistanceMachines++;
    }
    if (mr.purchase.costCents !== null) {
      totalPurchaseRecordedCents += mr.purchase.costCents;
      purchaseRecordedCount++;
    }
    allExpenses.push(...mr.expenses);
  }

  // Monthly & Yearly evolution series
  const datedExpenses = allExpenses.filter(e => Boolean(e.expenseDate));
  const seriesFrom = periodInfo.fromDate || datedExpenses.map(e => e.expenseDate).sort()[0] || periodInfo.todayAthens;
  const seriesTo = periodInfo.toDate || periodInfo.todayAthens;
  const monthBuckets = new Map();
  for (const mMeta of listMonthKeys(seriesFrom, seriesTo, periodInfo.currentMonthKey)) {
    monthBuckets.set(mMeta.month, {
      ...mMeta,
      operatingCents: 0,
      serviceCents: 0,
      insuranceCents: 0,
      kteoCents: 0,
      knownCount: 0,
      unknownCount: 0
    });
  }
  for (const exp of datedExpenses) {
    const ym = exp.expenseDate.slice(0, 7);
    const bucket = monthBuckets.get(ym);
    if (!bucket) continue;
    if (exp.costKnown && exp.costCents !== null) {
      bucket.operatingCents += exp.costCents;
      bucket[exp.category + 'Cents'] += exp.costCents;
      bucket.knownCount++;
    } else {
      bucket.unknownCount++;
    }
  }
  const monthlySeries = [...monthBuckets.values()].map(b => ({
    ...b,
    hasIncompleteData: b.isCurrentMonth || b.unknownCount > 0
  }));

  const yearBuckets = new Map();
  for (const b of monthlySeries) {
    const yr = b.month.slice(0, 4);
    if (!yearBuckets.has(yr)) {
      yearBuckets.set(yr, {
        year: yr,
        operatingCents: 0,
        serviceCents: 0,
        insuranceCents: 0,
        kteoCents: 0,
        unknownCount: 0,
        isCurrentYear: yr === periodInfo.todayAthens.slice(0, 4)
      });
    }
    const yb = yearBuckets.get(yr);
    yb.operatingCents += b.operatingCents;
    yb.serviceCents += b.serviceCents;
    yb.insuranceCents += b.insuranceCents;
    yb.kteoCents += b.kteoCents;
    yb.unknownCount += b.unknownCount;
  }
  const yearlySeries = [...yearBuckets.values()];

  return {
    period: periodInfo,
    basis: safeBasis,
    allowedCategories: ['service', 'insurance', 'kteo'],
    machineCount: machineResults.length,
    totals: {
      operatingTotalCents: fleetOperatingCents,
      serviceCents: fleetServiceCents,
      insuranceCents: fleetInsuranceCents,
      kteoCents: fleetKteoCents
    },
    weightedMetrics: {
      eligibleMachineCount: eligibleDistanceMachines,
      totalMachineCount: machineResults.length,
      eligibleDistanceKm: eligibleDistanceSum > 0 ? eligibleDistanceSum : null,
      operatingPer1000KmCents: eligibleDistanceSum > 0
        ? Math.round((eligibleOpCostForRatio * 1000) / eligibleDistanceSum)
        : null,
      maintenancePer1000KmCents: eligibleDistanceSum > 0
        ? Math.round((eligibleMaintCostForRatio * 1000) / eligibleDistanceSum)
        : null
    },
    coverage: {
      unknownCostCount: fleetUnknownCount,
      netUnavailableCount: fleetNetUnavailableCount,
      unallocatedSharedCount: unallocatedSharedInvoices.length,
      unallocatedSharedInvoices,
      partialCostCoverage: fleetUnknownCount > 0 || unallocatedSharedInvoices.length > 0
    },
    purchaseSummary: {
      recordedCount: purchaseRecordedCount,
      totalMachines: machineResults.length,
      totalPurchaseCents: purchaseRecordedCount > 0 ? totalPurchaseRecordedCents : null
    },
    monthlySeries,
    yearlySeries,
    machines: machineResults
  };
}

export function buildFleetComparison(fleetResult, {
  scope = 'operating',
  sort = 'cost_per_1000km',
  dir = 'desc'
} = {}) {
  const safeScope = scope === 'maintenance' ? 'maintenance' : 'operating';
  const safeSort = ['cost_per_1000km', 'total_cost', 'distance_km'].includes(sort) ? sort : 'cost_per_1000km';
  const safeDir = dir === 'asc' ? 'asc' : 'desc';

  const ranked = [];
  const unavailable = [];

  for (const m of fleetResult.machines) {
    const costCents = safeScope === 'maintenance' ? m.totals.serviceCents : m.totals.operatingTotalCents;
    const per1000KmCents = safeScope === 'maintenance'
      ? m.metrics.maintenancePer1000KmCents
      : m.metrics.operatingPer1000KmCents;
    const perKmCents = safeScope === 'maintenance'
      ? m.metrics.maintenancePerKmCents
      : m.metrics.operatingPerKmCents;
    const distanceKm = m.distance.distanceKm;

    const metricValue = safeSort === 'cost_per_1000km'
      ? per1000KmCents
      : (safeSort === 'total_cost' ? costCents : distanceKm);

    const row = {
      machineId: m.machineId,
      machineName: m.machineName,
      brand: m.brand,
      model: m.model,
      scope: safeScope,
      costCents,
      distanceKm,
      distanceStatus: m.distance.status,
      distanceReason: m.distance.reason,
      per1000KmCents,
      perKmCents,
      partialCostCoverage: m.coverage.partialCostCoverage,
      unknownCostCount: m.coverage.unknownCostCount,
      hasUnallocatedSharedInvoice: m.coverage.hasUnallocatedSharedInvoice
    };

    if (safeSort === 'cost_per_1000km' && per1000KmCents === null) {
      unavailable.push(row);
    } else if (safeSort === 'distance_km' && distanceKm === null) {
      unavailable.push(row);
    } else {
      ranked.push({ ...row, _sortValue: metricValue ?? 0 });
    }
  }

  ranked.sort((a, b) => {
    const diff = safeDir === 'asc' ? a._sortValue - b._sortValue : b._sortValue - a._sortValue;
    if (diff !== 0) return diff;
    return String(a.machineName).localeCompare(String(b.machineName), 'el', { numeric: true }) ||
      a.machineId.localeCompare(b.machineId);
  });

  unavailable.sort((a, b) =>
    String(a.machineName).localeCompare(String(b.machineName), 'el', { numeric: true }) ||
    a.machineId.localeCompare(b.machineId)
  );

  return {
    period: fleetResult.period,
    basis: fleetResult.basis,
    scope: safeScope,
    sort: safeSort,
    dir: safeDir,
    ranked: ranked.map(({ _sortValue, ...rest }) => rest),
    unavailable,
    coverage: fleetResult.coverage
  };
}
