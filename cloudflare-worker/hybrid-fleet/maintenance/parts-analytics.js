import { classicVisibleInvoice } from '../documents/classic-files.js';
import { canonicalInvoiceKey } from '../invoices/invoice-identity.js';
import { resolveInvoiceSupplier } from '../invoices/supplier-normalization.js';
import { confirmedServiceItems, foldText, parseItemIdentity } from './service-items.js';
import { distinctServiceInvoices } from './service-work.js';

const PERIOD_RULE_NOTE = 'Ολοκληρωμένο διάστημα υπολογίζεται όταν η τελική επιβεβαιωμένη αλλαγή ανήκει στην επιλεγμένη περίοδο, αξιοποιώντας την αμέσως προηγούμενη καταγεγραμμένη αλλαγή πριν από την έναρξη (εφόσον τα χλμ. είναι έγκυρα και αύξοντα).';
const DISCLAIMER_NOTE = 'Τα στοιχεία αφορούν καταγεγραμμένα διαστήματα χιλιομέτρων από επιβεβαιωμένο ιστορικό· δεν αποτελούν εγγύηση διάρκειας ζωής, πρόβλεψη βλάβης ή απόδειξη ανωτερότητας μάρκας.';

const SEARCH_SYNONYMS = [
  ['tyres', /(?<![\p{L}\p{N}])(?:λαστιχ[\p{L}\p{N}]*|ελαστικ[\p{L}\p{N}]*|tyre[\p{L}\p{N}]*|tire[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['tubes', /(?<![\p{L}\p{N}])(?:αεροθαλαμ[\p{L}\p{N}]*|σαμπρελ[\p{L}\p{N}]*|inner\s*tube[\p{L}\p{N}]*|tube[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['brake_shoes', /(?<![\p{L}\p{N}])(?:σιαγων[\p{L}\p{N}]*|σαγων[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['brake_pads', /(?<![\p{L}\p{N}])(?:τακακ[\p{L}\p{N}]*|pad[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['brakes_group', /(?<![\p{L}\p{N}])(?:φρεν[\p{L}\p{N}]*|brake[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['filters', /(?<![\p{L}\p{N}])(?:φιλτρ[\p{L}\p{N}]*|filter[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['spark_plugs', /(?<![\p{L}\p{N}])(?:μπουζ[\p{L}\p{N}]*|spark[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['oils', /(?<![\p{L}\p{N}])(?:λαδι[\p{L}\p{N}]*|λιπαντ[\p{L}\p{N}]*|oil[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u],
  ['chains_sprockets', /(?<![\p{L}\p{N}])(?:αλυσιδ[\p{L}\p{N}]*|γραναζ[\p{L}\p{N}]*|chain[\p{L}\p{N}]*|sprocket[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u]
];

const QUERY_STOPWORDS = new Set(['για', 'του', 'της', 'των', 'στο', 'στη', 'στην', 'στον', 'με', 'και', 'απο', 'σε', 'παπι', 'παπιου', 'μηχανακι', 'μοτο']);

function greekStemVariations(token) {
  const f = foldText(token);
  if (f.length < 3) return [f];
  const stems = new Set([f]);
  // Strip common Greek singular/plural endings for forgiving exact search
  const trimmed = f.replace(/(?:ους|ων|ες|οι|ας|ος|ου|α|ο|η|ι|s)$/u, '');
  if (trimmed.length >= 3) stems.add(trimmed);
  return [...stems];
}

function queryMatchesEvent(ev, rawQuery) {
  const fQuery = foldText(rawQuery);
  if (!fQuery) return true;
  const hay = foldText([
    ev.label,
    ev.comparableLabel,
    ev.categoryLabel,
    ev.brand,
    ev.code,
    ev.dimension,
    ev.supplier,
    ev.plate,
    ev.make,
    ev.model,
    ev.notes
  ].filter(Boolean).join(' '));

  const tokens = fQuery.split(/\s+/).filter(Boolean);
  const meaningful = tokens.filter(t => !QUERY_STOPWORDS.has(t));
  const activeTokens = meaningful.length ? meaningful : tokens;
  return activeTokens.every(tok => {
    const stems = greekStemVariations(tok);
    if (stems.some(s => hay.includes(s))) return true;
    for (const [group, re] of SEARCH_SYNONYMS) {
      if (!re.test(tok)) continue;
      if (group === 'brakes_group' && (ev.categoryKey === 'brake_shoes' || ev.categoryKey === 'brake_pads' || /(?<![\p{L}\p{N}])(?:σιαγων|τακακ|δισκοπλ|φρεν)/u.test(hay))) {
        return true;
      }
      if (ev.categoryKey === group) return true;
      if (group === 'tyres' && ev.categoryKey === 'tyres') return true;
    }
    return false;
  });
}

function extractBikeMeta(machineData = {}) {
  const explicitMake = String(machineData.make || machineData.brand || '').trim();
  const explicitModel = String(machineData.model || '').trim();
  if (explicitMake || explicitModel) {
    return { make: explicitMake, model: explicitModel };
  }
  // Safe optional parsing only if stored as free notes/name hints; empty if unavailable
  const notes = String(machineData.notes || '').trim();
  const makeHit = notes.match(/\b(YAMAHA|HONDA|SUZUKI|KAWASAKI|SYM|KYMCO|DAYTONA|PIAGGIO|MODENAS)\b/i);
  return { make: makeHit ? makeHit[1].toUpperCase() : '', model: '' };
}

function isOdometerResetOrInvalid(prevKm, currKm, currNotes) {
  if (!Number.isSafeInteger(prevKm) || !Number.isSafeInteger(currKm) || prevKm <= 0 || currKm <= 0) return true;
  if (currKm <= prevKm) return true;
  if (/αλλαγ[ήη]\s+κοντ[έε]ρ|odometer\s+reset|μηδενισμ[όο]ς\s+χλμ/iu.test(String(currNotes || ''))) return true;
  return false;
}

/**
 * Computes normalized confirmed parts & work events, dynamic categories,
 * chronological per-bike intervals, and fleet-wide comparison across comparable parts.
 */
export function buildPartsCatalog(bikes = [], query = {}) {
  const bikeFilter = String(query.bikeId || '').trim();
  const q = String(query.q || '').trim();
  const categoryFilter = String(query.category || '').trim();
  const comparableFilter = String(query.comparableKey || '').trim();
  const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom || '') ? query.dateFrom : '';
  const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo || '') ? query.dateTo : '';
  const plateFilter = foldText(query.plate || '').replace(/[\s-]/g, '');
  const makeFilter = foldText(query.make || '');
  const modelFilter = foldText(query.model || '');
  const sortMode = query.sort === 'avg_asc' || query.sort === 'date_asc' || query.sort === 'km_desc'
    ? query.sort
    : (query.sort === 'avg_desc' ? 'avg_desc' : 'date_desc');
  const limit = Math.max(1, Math.min(200, Number(query.limit) || 60));
  const offset = Math.max(0, Number(query.offset) || 0);

  const allRawEvents = [];
  const bikeCurrentKm = new Map();
  const bikeMetaMap = new Map();
  const plateSet = new Set();
  const makeSet = new Set();
  const modelSet = new Set();

  for (const bike of Array.isArray(bikes) ? bikes : []) {
    const bId = String(bike?.id || '');
    if (!bId) continue;
    const plate = String(bike.name || '');
    const meta = extractBikeMeta(bike);
    bikeCurrentKm.set(bId, Number.isSafeInteger(bike.currentKm) && bike.currentKm > 0 ? bike.currentKm : null);
    bikeMetaMap.set(bId, { bikeId: bId, plate, make: meta.make, model: meta.model });
    if (plate) plateSet.add(plate);
    if (meta.make) makeSet.add(meta.make);
    if (meta.model) modelSet.add(meta.model);

    if (bikeFilter && bId !== bikeFilter) continue;
    if (plateFilter && !foldText(plate).replace(/[\s-]/g, '').includes(plateFilter)) continue;
    if (makeFilter && foldText(meta.make) !== makeFilter) continue;
    if (modelFilter && foldText(meta.model) !== modelFilter) continue;

    const seenBikeInvoicePartKeys = new Set();
    for (const entry of Array.isArray(bike.history) ? bike.history : []) {
      if (entry?.type !== 'service') continue;
      if (entry.lifecycle === 'cancelled' || entry.serviceLifecycle?.phase === 'cancelled') continue;
      const items = Array.isArray(entry.confirmedItems)
        ? entry.confirmedItems
        : confirmedServiceItems(entry, [], Array.isArray(entry.attachments) ? entry.attachments : []);
      if (!items.length) continue;

      const supResolved = resolveInvoiceSupplier({
        supplier: entry.invoiceData?.supplier || entry.workshop || '',
        rawText: entry.invoiceData?.rawText || '',
        workshop: entry.workshop || '',
        manualWorkshop: Boolean(entry.serviceLifecycle?.manualFields?.workshop && entry.workshop)
      });
      const supplier = supResolved.supplier || entry.workshop || '';
      const entryInvoiceKey = canonicalInvoiceKey(entry.invoiceData);

      // Collapse identical comparableKey within SAME service so same-service duplicate never creates 0-km interval
      const perServiceBucket = new Map();
      for (const item of items) {
        if (item.categoryKey === 'major_service') continue; // Summary bucket is not an individual replaceable spare part
        const parsed = item.comparableKey ? item : parseItemIdentity(item.label || '');
        const cKey = parsed.comparableKey || ('other|' + foldText(item.label));
        if (entryInvoiceKey && item.kind !== 'work') {
          const bikeInvPartKey = entryInvoiceKey + '::' + cKey;
          if (seenBikeInvoicePartKeys.has(bikeInvPartKey)) continue;
          seenBikeInvoicePartKeys.add(bikeInvPartKey);
        }
        const existing = perServiceBucket.get(cKey);
        if (existing) {
          existing.quantity = Math.max(existing.quantity || 1, item.quantity || 1);
          if (existing.costCents === null && item.costCents !== null) existing.costCents = item.costCents;
          if (item.kind === 'work') {
            existing.kind = 'work';
            existing.invoicedOnly = false;
          }
          continue;
        }
        perServiceBucket.set(cKey, {
          eventId: `${bId}:${entry.id}:${cKey}`,
          bikeId: bId,
          plate,
          make: meta.make,
          model: meta.model,
          serviceId: String(entry.id),
          date: String(entry.date || ''),
          km: Number.isSafeInteger(entry.km) && entry.km > 0 ? entry.km : null,
          supplier,
          notes: String(entry.notes || ''),
          hasAttachment: Array.isArray(entry.attachments) && entry.attachments.length > 0,
          label: item.label,
          kind: item.kind || 'part',
          invoicedOnly: item.kind !== 'work',
          quantity: item.quantity || 1,
          unit: item.unit || '',
          costCents: Number.isSafeInteger(item.costCents) ? item.costCents : null,
          categoryKey: parsed.categoryKey,
          categoryLabel: parsed.categoryLabel,
          subtypeKey: parsed.subtypeKey || '',
          dimension: parsed.dimension || '',
          position: parsed.position || '',
          code: parsed.code || '',
          brand: parsed.brand || '',
          comparableKey: cKey,
          comparableLabel: parsed.comparableLabel || item.label
        });
      }
      for (const ev of perServiceBucket.values()) {
        allRawEvents.push(ev);
      }
    }
  }

  // Apply text query filter before dynamic category counting (or count after plate/make/model/dateTo)
  const scopedEvents = allRawEvents.filter(ev => {
    if (q && !queryMatchesEvent(ev, q)) return false;
    return true;
  });

  // Dynamic categories across events matching date range (if date filter set) & bike/search scope
  const inDateRange = d => (!dateFrom || d >= dateFrom) && (!dateTo || d <= dateTo);
  const categoryMap = new Map();
  for (const ev of scopedEvents) {
    if (!inDateRange(ev.date)) continue;
    const cur = categoryMap.get(ev.categoryKey) || { key: ev.categoryKey, label: ev.categoryLabel, count: 0 };
    cur.count++;
    categoryMap.set(ev.categoryKey, cur);
  }
  const categories = [...categoryMap.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'el'));

  // Events in chosen category (before narrowing to single comparableKey) determine comparableOptions
  const catEvents = scopedEvents.filter(ev => !categoryFilter || ev.categoryKey === categoryFilter);
  const comparableMap = new Map();
  for (const ev of catEvents) {
    if (!inDateRange(ev.date)) continue;
    const cur = comparableMap.get(ev.comparableKey) || { key: ev.comparableKey, label: ev.comparableLabel, count: 0 };
    cur.count++;
    comparableMap.set(ev.comparableKey, cur);
  }
  const comparableOptions = [...comparableMap.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'el'));

  // Determine effective comparableKey for numerical interval analysis
  const selectedComparable = comparableFilter || (comparableOptions.length === 1 ? comparableOptions[0].key : '');
  const filteredChronoPool = catEvents.filter(ev => !selectedComparable || ev.comparableKey === selectedComparable);

  // Build chronological sequences per (bikeId, comparableKey)
  const sequences = new Map();
  for (const ev of filteredChronoPool) {
    if (dateTo && ev.date > dateTo) continue;
    const seqKey = ev.bikeId + '::' + ev.comparableKey;
    const list = sequences.get(seqKey) || [];
    list.push(ev);
    sequences.set(seqKey, list);
  }

  const annotatedEvents = [];
  const bikeStatsMap = new Map();
  let fleetIntervalSum = 0;
  let fleetIntervalCount = 0;
  const fleetIntervalBikes = new Set();

  for (const list of sequences.values()) {
    list.sort((a, b) => a.date.localeCompare(b.date) || ((a.km ?? 0) - (b.km ?? 0)) || a.serviceId.localeCompare(b.serviceId));

    // Attach prevDeltaKm onto each event cleanly
    for (let i = 0; i < list.length; i++) {
      const curr = list[i];
      const prev = i > 0 ? list[i - 1] : null;
      let deltaKm = null;
      let deltaInvalidReason = '';
      if (prev) {
        if (isOdometerResetOrInvalid(prev.km, curr.km, curr.notes)) {
          deltaInvalidReason = 'invalid_or_unknown_km';
        } else {
          deltaKm = curr.km - prev.km;
        }
      }
      const inRange = inDateRange(curr.date);
      if (inRange) {
        annotatedEvents.push({
          ...curr,
          previousChangeDate: prev?.date || '',
          previousChangeKm: prev?.km ?? null,
          deltaKm,
          deltaInvalidReason
        });
      }

      // Numerical stats ONLY computed when a single comparable part (or single comparableKey sequence) is targeted
      if (!selectedComparable && comparableOptions.length > 1) continue;

      const statKey = curr.bikeId + '::' + curr.comparableKey;
      const bStat = bikeStatsMap.get(statKey) || {
        bikeId: curr.bikeId,
        plate: curr.plate,
        make: curr.make,
        model: curr.model,
        comparableKey: curr.comparableKey,
        comparableLabel: curr.comparableLabel,
        confirmedCount: 0,
        intervals: [],
        invalidIntervals: 0,
        lastChangeDate: '',
        lastChangeKm: null
      };
      if (inRange) {
        bStat.confirmedCount++;
        if (!bStat.lastChangeDate || curr.date >= bStat.lastChangeDate) {
          bStat.lastChangeDate = curr.date;
          bStat.lastChangeKm = curr.km;
        }
        // Period rule: completed interval belongs to period if curr.date is within [dateFrom, dateTo],
        // allowing immediately preceding change `prev` even when `prev.date < dateFrom`.
        if (prev) {
          if (deltaKm !== null) {
            bStat.intervals.push(deltaKm);
            fleetIntervalSum += deltaKm;
            fleetIntervalCount++;
            fleetIntervalBikes.add(curr.bikeId);
          } else {
            bStat.invalidIntervals++;
          }
        }
      }
      bikeStatsMap.set(statKey, bStat);
    }
  }

  // Sort display events newest-first (or user chosen order)
  if (sortMode === 'date_asc') {
    annotatedEvents.sort((a, b) => a.date.localeCompare(b.date) || ((a.km ?? 0) - (b.km ?? 0)));
  } else if (sortMode === 'km_desc') {
    annotatedEvents.sort((a, b) => ((b.km ?? -1) - (a.km ?? -1)) || b.date.localeCompare(a.date));
  } else {
    annotatedEvents.sort((a, b) => b.date.localeCompare(a.date) || ((b.km ?? 0) - (a.km ?? 0)) || b.serviceId.localeCompare(a.serviceId));
  }

  const comparisonRows = [...bikeStatsMap.values()].map(s => {
    const currentKm = bikeCurrentKm.get(s.bikeId) ?? null;
    const validIntervalCount = s.intervals.length;
    const avgIntervalKm = validIntervalCount > 0
      ? Math.round(s.intervals.reduce((sum, v) => sum + v, 0) / validIntervalCount)
      : null;
    const lastIntervalKm = validIntervalCount > 0 ? s.intervals[s.intervals.length - 1] : null;
    const kmSinceLastChange = currentKm !== null && s.lastChangeKm !== null && currentKm >= s.lastChangeKm
      ? currentKm - s.lastChangeKm
      : null;
    const status = validIntervalCount > 0 ? 'ready' : (s.invalidIntervals > 0 ? 'unavailable' : 'insufficient');
    return {
      bikeId: s.bikeId,
      plate: s.plate,
      make: s.make,
      model: s.model,
      comparableKey: s.comparableKey,
      comparableLabel: s.comparableLabel,
      confirmedCount: s.confirmedCount,
      validIntervalCount,
      avgIntervalKm,
      lastIntervalKm,
      lastChangeDate: s.lastChangeDate,
      lastChangeKm: s.lastChangeKm,
      kmSinceLastChange,
      status,
      statusLabel: status === 'ready' ? '' : (status === 'unavailable' ? 'Μη διαθέσιμο' : 'Ανεπαρκές ιστορικό'),
      smallSample: validIntervalCount > 0 && validIntervalCount < 2
    };
  });

  comparisonRows.sort((a, b) => {
    if ((a.avgIntervalKm === null) !== (b.avgIntervalKm === null)) {
      return a.avgIntervalKm === null ? 1 : -1;
    }
    if (a.avgIntervalKm !== null && b.avgIntervalKm !== null) {
      const cmp = sortMode === 'avg_asc' ? (a.avgIntervalKm - b.avgIntervalKm) : (b.avgIntervalKm - a.avgIntervalKm);
      if (cmp !== 0) return cmp;
    }
    return a.plate.localeCompare(b.plate, 'el');
  });

  const singleMetrics = (selectedComparable || comparableOptions.length === 1) && comparisonRows.length === 1 && bikeFilter
    ? comparisonRows[0]
    : null;

  const fleetAvgKm = fleetIntervalCount > 0 ? Math.round(fleetIntervalSum / fleetIntervalCount) : null;

  return {
    categories,
    comparableOptions,
    selectedComparable,
    requiresComparableSelection: !selectedComparable && comparableOptions.length > 1,
    totalEvents: annotatedEvents.length,
    events: annotatedEvents.slice(offset, offset + limit),
    summary: singleMetrics || {
      confirmedCount: annotatedEvents.length,
      lastChangeDate: annotatedEvents[0]?.date || '',
      lastChangeKm: annotatedEvents[0]?.km ?? null,
      kmSinceLastChange: null,
      avgIntervalKm: fleetIntervalCount > 0 ? fleetAvgKm : null,
      validIntervalCount: fleetIntervalCount,
      status: fleetIntervalCount > 0 ? 'ready' : 'insufficient'
    },
    comparison: {
      comparableKey: selectedComparable,
      comparableLabel: comparableOptions.find(c => c.key === selectedComparable)?.label || '',
      fleetAvgKm,
      sampleIntervals: fleetIntervalCount,
      sampleBikes: fleetIntervalBikes.size,
      rows: comparisonRows,
      disclaimer: DISCLAIMER_NOTE
    },
    filterOptions: {
      plates: [...plateSet].sort((a, b) => a.localeCompare(b, 'el')),
      makes: [...makeSet].sort((a, b) => a.localeCompare(b, 'el')),
      models: [...modelSet].sort((a, b) => a.localeCompare(b, 'el'))
    },
    periodRuleNote: PERIOD_RULE_NOTE
  };
}

/**
 * Bounded query helper loading active records for fleet or single-bike parts history
 * without scanning R2 documents or triggering any write/OCR side effects.
 */
export function partsHistoryQueryParams(searchParams) {
  return {
    bikeId: searchParams.get('bikeId') || '',
    q: searchParams.get('q') || '',
    category: searchParams.get('category') || '',
    comparableKey: searchParams.get('comparableKey') || '',
    dateFrom: searchParams.get('dateFrom') || '',
    dateTo: searchParams.get('dateTo') || '',
    plate: searchParams.get('plate') || '',
    make: searchParams.get('make') || '',
    model: searchParams.get('model') || '',
    sort: searchParams.get('sort') || 'date_desc',
    limit: searchParams.get('limit') || '60',
    offset: searchParams.get('offset') || '0'
  };
}
