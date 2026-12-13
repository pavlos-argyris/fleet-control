import { invoiceCents, parseInvoiceText } from '../../src/invoice-extraction.js';
import { parseImpactTables } from '../invoices/impact-layout.js';

export const foldText = value => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/gu, '')
  .toLowerCase()
  .replace(/[\u2010-\u2015\u2212]/gu, '-')
  .replace(/[\s\u00a0]+/gu, ' ')
  .trim();

const ALIAS_LABELS = new Map([
  ['αλλαγη λαδιων', 'Αλλαγή λαδιών'],
  ['εργασια αλλαγης λαδιων', 'Αλλαγή λαδιών'],
  ['αντικατασταση λαδιων', 'Αλλαγή λαδιών'],
  ['αλλαγη λαδιου', 'Αλλαγή λαδιών'],
  ['αλλαγη λιπαντικου κινητηρα', 'Αλλαγή λαδιών'],
  ['oil change', 'Αλλαγή λαδιών'],
  ['engine oil change', 'Αλλαγή λαδιών'],
  ['μεγαλο service', 'Μεγάλο service'],
  ['μεγαλο σερβις', 'Μεγάλο service'],
  ['major service', 'Μεγάλο service']
]);

const WORK_ACTION_RE = /^(?:αλλαγ\S*|αντικαταστ\S*|τοποθετ\S*|επισκευ\S*|ελεγχ\S*|ρυθμισ\S*|καθαρισμ\S*|εργασι\S*|service|σερβις)(?![\p{L}\p{N}])/u;
const NOISE_LINE_RE = /^(?:κωδικος\s+περιγραφη|περιγραφη\s+ποσοτητα|σελιδα\s+\d|page\s+\d|εκ\s+μεταφορας|μεταφορα\s+(?:απο|σε)|συνεχεια\s+(?:απο|σε)|συνολ\S*\s*(?:αξια|φ\.?π\.?α|καθαρ\S*|ποσ\S*|εκπτωσ\S*)|γενικο\s+συνολο|καθαρη\s+αξια|πληρωτεο|υπολοιπο|φ\.?π\.?α\.?|οροι\s+πληρωμης|τροπος\s+πληρωμης|τοις\s+μετρητοις|στοιχεια\s+(?:εκδοτη|πελατη|ληπτη)|α\.?φ\.?μ\.?|δ\.?ο\.?υ\.?|τηλεφων\S*|διευθυνσ\S*|ημερομηνια\s+εκδοσης|αριθμος\s+παραστατικου|μ\.?αρ\.?κ\.?|subtotal|total|vat(?![\p{L}\p{N}])|payment\s+terms)/u;
const PURE_NUMBER_RE = /^[\d.,\s€$%/-]+$/u;

const KNOWN_BRANDS = [
  'YAMALUBE', 'YAMAHA', 'NGK', 'DENSO', 'BOSCH', 'MICHELIN', 'METZELER',
  'PIRELLI', 'DUNLOP', 'BRIDGESTONE', 'CST', 'KENDA', 'IRC', 'MAXXIS',
  'MOTUL', 'CASTROL', 'SHELL', 'VALVOLINE', 'ELF', 'HIFLOFILTRO', 'HIFLO',
  'FERODO', 'EBC', 'NEWFREN', 'SBS', 'TRW', 'RK', 'DID', 'KOYO', 'SKF', 'YUASA'
];

const GREEK_POSITIONS = [
  ['front', /(?<![\p{L}\p{N}])(?:μπροστ[\p{L}\p{N}]*|εμπροσ[\p{L}\p{N}]*|front)(?![\p{L}\p{N}])/u],
  ['rear', /(?<![\p{L}\p{N}])(?:πισω|οπισθ[\p{L}\p{N}]*|rear)(?![\p{L}\p{N}])/u],
  ['left', /(?<![\p{L}\p{N}])(?:αριστερ[\p{L}\p{N}]*|left)(?![\p{L}\p{N}])/u],
  ['right', /(?<![\p{L}\p{N}])(?:δεξι[\p{L}\p{N}]*|right)(?![\p{L}\p{N}])/u]
];

const STOP_STEMS = new Set([
  'αλλαγη', 'αλλαγης', 'αντικατασταση', 'αντικαταστασης', 'τοποθετηση', 'επισκευη',
  'ελεγχος', 'ρυθμιση', 'καθαρισμος', 'εργασια', 'εργασιες', 'service', 'σερβις',
  'για', 'του', 'της', 'των', 'στο', 'στη', 'στην', 'στον', 'με', 'και', 'απο', 'σε',
  'μπροστα', 'μπροστινο', 'μπροστινα', 'εμπρος', 'πισω', 'οπισθιο', 'οπισθια',
  'αριστερο', 'δεξι', 'δεξιο', 'δεξια', 'εργοστασιακο', 'γνησιο'
]);

const STEM_LABELS = new Map([
  ['αλυσιδ', 'Αλυσίδα'],
  ['γραναζ', 'Γρανάζια'],
  ['καλυμμ', 'Κάλυμμα'],
  ['μαρσπιε', 'Μαρσπιέ'],
  ['ντιζ', 'Ντίζα'],
  ['μπαταρι', 'Μπαταρία'],
  ['λαμπ', 'Λάμπα'],
  ['ρουλεμαν', 'Ρουλεμάν'],
  ['τσιμουχ', 'Τσιμούχα'],
  ['ιμαντ', 'Ιμάντας'],
  ['δισκ', 'Δίσκος'],
  ['αμορτισερ', 'Αμορτισέρ'],
  ['μπουζοπιπ', 'Μπουζοπίπα'],
  ['ρελε', 'Ρελέ'],
  ['διακοπτ', 'Διακόπτης'],
  ['καθρεπτ', 'Καθρέπτης'],
  ['φλας', 'Φλας'],
  ['σελα', 'Σέλα']
]);

export function canonicalWorkLabel(label) {
  const clean = String(label || '').replace(/[\s\u00a0]+/gu, ' ').trim();
  return ALIAS_LABELS.get(foldText(clean)) || clean;
}

export function isNoiseInvoiceLine(label) {
  const f = foldText(label);
  if (!f || f.length < 2) return true;
  if (PURE_NUMBER_RE.test(f)) return true;
  if (!/[\p{L}]/u.test(f)) return true;
  if (NOISE_LINE_RE.test(f)) return true;
  return false;
}

function normalizeQuantity(rawQty) {
  const txt = String(rawQty ?? '').replace(',', '.').trim();
  const n = Number(txt);
  return Number.isFinite(n) && n > 0 && n <= 10000 ? n : 1;
}

function lineCostCents(row) {
  if (!row || typeof row !== 'object') return null;
  const total = invoiceCents(row.totalAmount);
  if (total !== null && total >= 0) return total;
  const net = invoiceCents(row.netAmount);
  return net !== null && net >= 0 ? net : null;
}

function extractPosition(folded) {
  const hits = [];
  for (const [key, re] of GREEK_POSITIONS) {
    if (re.test(folded)) hits.push(key);
  }
  return hits.sort().join('+');
}

function extractDimension(folded) {
  // Tyre/tube formats like 2.50-17, 2.75-17, 80/90-17, 2.50/2.75-17
  const tyreDim = folded.match(/\b(\d(?:[.,]\d{1,2})?(?:\/\d(?:[.,]\d{1,2})?)?\s*-\s*\d{2}|\d{2,3}\s*\/\s*\d{2}\s*-\s*\d{2})\b/u);
  if (tyreDim) {
    return tyreDim[1].replace(/,/g, '.').replace(/\s+/g, '').toUpperCase();
  }
  // Viscosity like 10W-40 / 10W40
  const visc = folded.match(/\b(\d{1,2}w\s*-?\s*\d{2})\b/u);
  if (visc) {
    return visc[1].replace(/\s+/g, '').replace(/^(\d{1,2}w)(\d{2})$/i, '$1-$2').toUpperCase();
  }
  // Chain spec like 428H / 428H-110L
  const chain = folded.match(/\b(\d{3}h?(?:-\d{2,3}l?)?)\b/u);
  if (chain) return chain[1].toUpperCase();
  return '';
}

function extractCode(original, folded, rowCode, dimension) {
  const rc = String(rowCode || '').trim().toUpperCase();
  if (rc && rc.length >= 3 && /^[A-ZΑ-Ω0-9_\-/]+$/i.test(rc)) return rc;
  const matches = String(original || '').toUpperCase().match(/\b(?=[A-Z0-9\-]*\d)(?=[A-Z0-9\-]*[A-Z])[A-Z0-9\-]{3,16}\b/g) || [];
  for (const token of matches) {
    if (dimension && token.replace(/\s+/g, '') === dimension) continue;
    if (/^\d{1,2}W-?\d{2}$/i.test(token)) continue;
    return token;
  }
  if (/^μπουζ/u.test(folded)) {
    const plug = String(original || '').toUpperCase().match(/\b[BC]R?\d[A-Z0-9\-]{1,8}\b/);
    if (plug) return plug[0];
  }
  return '';
}

function extractBrand(original) {
  const upper = String(original || '').toUpperCase();
  for (const brand of KNOWN_BRANDS) {
    if (new RegExp(`(?:^|[^A-ZΑ-Ω0-9])${brand}(?:$|[^A-ZΑ-Ω0-9])`, 'u').test(upper)) return brand;
  }
  return '';
}

function dynamicFallbackCategory(folded) {
  const tokens = folded.replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok.length < 3 || STOP_STEMS.has(tok) || /^\d+$/.test(tok)) continue;
    for (const [stem, label] of STEM_LABELS.entries()) {
      if (tok.startsWith(stem)) {
        return { categoryKey: 'part:' + stem, categoryLabel: label, subtypeKey: stem };
      }
    }
    const cleanTok = tok.slice(0, 8);
    const nice = tok.charAt(0).toUpperCase() + tok.slice(1);
    return { categoryKey: 'part:' + cleanTok, categoryLabel: nice, subtypeKey: cleanTok };
  }
  return { categoryKey: 'other', categoryLabel: 'Λοιπά ανταλλακτικά', subtypeKey: 'other' };
}

/**
 * Computes structured comparable identity for an item or service work description.
 * Preserves distinct sizes (2.50-17 vs 2.75-17), positions (front vs rear),
 * filter/oil distinctions, and codes, without ever guessing missing placement.
 */
export function parseItemIdentity(description, row = {}) {
  const original = String(description || '').replace(/[\s\u00a0]+/gu, ' ').trim();
  const folded = foldText(original);
  const dimension = extractDimension(folded);
  const position = extractPosition(folded);
  const code = extractCode(original, folded, row.code, dimension);
  const brand = extractBrand(original);

  let categoryKey = 'other';
  let categoryLabel = 'Λοιπά';
  let subtypeKey = '';

  if (/(?<![\p{L}\p{N}])(?:φιλτρ[\p{L}\p{N}]*|filter[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'filters';
    categoryLabel = 'Φίλτρα';
    if (/λαδι/u.test(folded) || /\boil\b/u.test(folded)) subtypeKey = 'oil_filter';
    else if (/αερ/u.test(folded) || /\bair\b/u.test(folded)) subtypeKey = 'air_filter';
    else if (/βενζιν|καυσιμ|\bfuel\b/u.test(folded)) subtypeKey = 'fuel_filter';
    else subtypeKey = 'generic_filter';
  } else if (/(?<![\p{L}\p{N}])(?:σιαγων[\p{L}\p{N}]*|σαγων[\p{L}\p{N}]*|brake\s*shoe[\p{L}\p{N}]*|drum\s*shoe[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'brake_shoes';
    categoryLabel = 'Σιαγώνες';
    subtypeKey = 'brake_shoes';
  } else if (/(?<![\p{L}\p{N}])(?:τακακ[\p{L}\p{N}]*|brake\s*pad[\p{L}\p{N}]*|pads?)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'brake_pads';
    categoryLabel = 'Τακάκια';
    subtypeKey = 'brake_pads';
  } else if (/(?<![\p{L}\p{N}])(?:αεροθαλαμ[\p{L}\p{N}]*|σαμπρελ[\p{L}\p{N}]*|inner\s*tube|tube)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'tubes';
    categoryLabel = 'Αεροθάλαμοι';
    subtypeKey = 'tube';
  } else if (/(?<![\p{L}\p{N}])(?:ελαστικ[\p{L}\p{N}]*|λαστιχ[\p{L}\p{N}]*|tyres?|tires?)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'tyres';
    categoryLabel = 'Ελαστικά';
    subtypeKey = 'tyre';
  } else if (/(?<![\p{L}\p{N}])(?:μπουζ[\p{L}\p{N}]*|spark\s*plugs?)(?![\p{L}\p{N}])/u.test(folded) || /^[BC]R?\d[A-Z0-9]{2,6}$/i.test(code)) {
    categoryKey = 'spark_plugs';
    categoryLabel = 'Μπουζί';
    subtypeKey = 'spark_plug';
  } else if (/(?<![\p{L}\p{N}])(?:αλυσιδ[\p{L}\p{N}]*|γραναζ[\p{L}\p{N}]*|chains?|sprockets?)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'chains_sprockets';
    categoryLabel = 'Αλυσίδα & γρανάζια';
    if (/σετ|kit/u.test(folded) || (/αλυσιδ/u.test(folded) && /γραναζ/u.test(folded))) subtypeKey = 'drive_kit';
    else if (/γραναζ|sprocket/u.test(folded)) subtypeKey = 'sprocket';
    else subtypeKey = 'chain';
  } else if ((/(?<![\p{L}\p{N}])(?:λαδι[\p{L}\p{N}]*|λιπαντικ[\p{L}\p{N}]*|oil|yamalube|motul|castrol)(?![\p{L}\p{N}])/u.test(folded) || /^\d{1,2}W-\d{2}$/.test(dimension)) && !/τσιμουχ|αντλι/u.test(folded)) {
    categoryKey = 'oils';
    categoryLabel = 'Λάδια';
    subtypeKey = /βαλβολιν|gear/u.test(folded) ? 'gear_oil' : 'engine_oil';
  } else if (/(?<![\p{L}\p{N}])(?:μεγαλο\s+(?:service|σερβις)|major\s+service)(?![\p{L}\p{N}])/u.test(folded)) {
    categoryKey = 'major_service';
    categoryLabel = 'Μεγάλο service';
    subtypeKey = 'major_service';
  } else {
    const dyn = dynamicFallbackCategory(folded);
    categoryKey = dyn.categoryKey;
    categoryLabel = dyn.categoryLabel;
    subtypeKey = dyn.subtypeKey;
  }

  // Comparable identity preserves dimension, explicit position, subtype & plug/part code
  const dimPart = categoryKey === 'oils' ? '' : dimension; // Same oil change intervals stay comparable unless distinct type
  const codePart = (categoryKey === 'spark_plugs' || categoryKey === 'other' || categoryKey.startsWith('part:')) ? code : '';
  const stemNoun = categoryKey.startsWith('part:') || categoryKey === 'other'
    ? folded.replace(/(?<![\p{L}\p{N}])(?:αλλαγη|αντικατασταση|τοποθετηση|επισκευη|ελεγχος|ρυθμιση|καθαρισμος)(?![\p{L}\p{N}])/gu, '').replace(/\s+/gu, ' ').trim().slice(0, 64)
    : subtypeKey;

  const comparableKey = [categoryKey, stemNoun, dimPart, position, codePart].join('|');
  const labelBits = [];
  if (subtypeKey === 'oil_filter') labelBits.push('Φίλτρο λαδιού');
  else if (subtypeKey === 'air_filter') labelBits.push('Φίλτρο αέρα');
  else if (subtypeKey === 'fuel_filter') labelBits.push('Φίλτρο καυσίμου');
  else if (subtypeKey === 'engine_oil') labelBits.push('Λάδια κινητήρα');
  else if (subtypeKey === 'brake_shoes') labelBits.push('Σιαγώνες φρένων');
  else if (subtypeKey === 'brake_pads') labelBits.push('Τακάκια φρένων');
  else if (subtypeKey === 'tyre') labelBits.push('Ελαστικό');
  else if (subtypeKey === 'tube') labelBits.push('Αεροθάλαμος');
  else if (subtypeKey === 'spark_plug') labelBits.push('Μπουζί');
  else labelBits.push(original);

  if (dimension && !foldText(labelBits[0]).includes(foldText(dimension)) && categoryKey !== 'oils') labelBits.push(dimension);
  if (codePart && !foldText(labelBits[0]).includes(foldText(codePart))) labelBits.push(codePart);
  if (position === 'front') labelBits.push('(Εμπρός)');
  else if (position === 'rear') labelBits.push('(Πίσω)');
  else if (position === 'left') labelBits.push('(Αριστερό)');
  else if (position === 'right') labelBits.push('(Δεξί)');

  return {
    categoryKey,
    categoryLabel,
    subtypeKey,
    dimension,
    position,
    code,
    brand,
    comparableKey,
    comparableLabel: labelBits.join(' ')
  };
}

function extractRows(invoice) {
  if (invoice.documentOrigin === 'provider-portal-render') {
    const proof = parseImpactTables(invoice.portalTables || []);
    if (proof.ok) return proof.rows;
  }
  return invoice.rawText ? parseInvoiceText(invoice.rawText).itemRows : [];
}

function classifyItemKind(label, explicitManualOrLegacy = false) {
  if (explicitManualOrLegacy) return 'work';
  const f = foldText(label);
  if (ALIAS_LABELS.has(f) || WORK_ACTION_RE.test(f)) return 'work';
  return 'part';
}

function isEngineOilPart(item) {
  return item.kind === 'part' && item.categoryKey === 'oils' && item.subtypeKey === 'engine_oil';
}

function isOilChangeWork(item) {
  return item.kind === 'work' && foldText(canonicalWorkLabel(item.label)) === 'αλλαγη λαδιων';
}

/**
 * Projects a unified deduplicated list of ALL confirmed service work items and
 * confirmed invoiced spare parts for a single service entry (retroactively compatible
 * with older services lacking serviceLifecycle). Never mutates DB state or cycles.
 */
export function confirmedServiceItems(entry, distinctInvoices = [], legacyAttachments = []) {
  if (!entry || typeof entry !== 'object') return [];
  const manual = entry.serviceLifecycle?.manualFields || {};
  const corrections = entry.serviceLifecycle?.workCorrections || {};
  const manualTasksFlag = manual.tasks === true;
  const rawItems = [];

  // 1. Collect manual / legacy entry.tasks
  const taskOccurrences = new Map();
  const tasks = Array.isArray(entry.tasks)
    ? entry.tasks.flatMap(v => (typeof v === 'string' ? v.split(/\r?\n/) : []))
    : [];
  for (const raw of tasks) {
    const clean = raw.replace(/[\s\u00a0]+/gu, ' ').trim();
    if (!clean || isNoiseInvoiceLine(clean)) continue;
    const occ = (taskOccurrences.get(clean) || 0) + 1;
    taskOccurrences.set(clean, occ);
    const label = canonicalWorkLabel(clean);
    const idMeta = parseItemIdentity(label);
    rawItems.push({
      id: 'manual:' + encodeURIComponent(clean) + ':' + occ,
      label,
      rawDescription: clean,
      kind: 'work',
      invoicedOnly: false,
      manual: manualTasksFlag,
      quantity: 1,
      unit: '',
      costCents: null,
      ...idMeta,
      provenance: [{ source: manualTasksFlag ? 'manual' : 'legacy' }]
    });
  }

  // Track exact invoice sources to guard against retry / duplicate OCR rows
  const seenSources = new Set();
  const seenDocIds = new Set();
  const seenInvoiceRecordIds = new Set();

  const pushInvoiceSource = ({ invId, equivalents = [], invoice, docSha, fallbackConfirmed = false }) => {
    if (!invoice || typeof invoice !== 'object') return;
    if (docSha) seenDocIds.add(docSha);
    seenInvoiceRecordIds.add(invId);
    for (const eq of equivalents) seenInvoiceRecordIds.add(eq);

    const rows = extractRows(invoice);
    const lines = Array.isArray(invoice.lineItems) && invoice.lineItems.length
      ? invoice.lineItems
      : (fallbackConfirmed && typeof invoice.workPerformed === 'string'
        ? invoice.workPerformed.split(/\r?\n/).map(v => v.trim()).filter(Boolean)
        : []);

    lines.forEach((description, lineIndex) => {
      if (typeof description !== 'string') return;
      const cleanDesc = description.replace(/[\s\u00a0]+/gu, ' ').trim();
      if (!cleanDesc || isNoiseInvoiceLine(cleanDesc)) return;

      const workId = invId + ':line:' + lineIndex;
      const correction = corrections[workId];
      if (correction?.exclude) return;

      const dedupKey = JSON.stringify([docSha || invId, lineIndex]);
      if (seenSources.has(dedupKey)) return;
      seenSources.add(dedupKey);

      const finalDesc = correction?.label ? correction.label.trim() : cleanDesc;
      const canonical = canonicalWorkLabel(finalDesc);
      const row = rows[lineIndex]?.description === cleanDesc
        ? rows[lineIndex]
        : (rows.find(r => r.description === cleanDesc) || (rows.length === lines.length ? rows[lineIndex] : {}));
      const idMeta = parseItemIdentity(canonical, row);
      const kind = classifyItemKind(canonical, Boolean(correction));
      const qty = normalizeQuantity(row.quantity);
      const costCents = lineCostCents(row);

      const provenance = [invId, ...equivalents].map(invoiceRecordId => ({
        source: 'invoice',
        invoiceId: invoiceRecordId,
        documentId: docSha || invoice.sha256 || invId,
        lineIndex,
        description: cleanDesc,
        code: idMeta.code || '',
        quantity: row.quantity ? String(row.quantity) : (qty > 1 ? String(qty) : ''),
        unit: row.unit || '',
        netAmount: row.netAmount || '',
        vatAmount: row.vatAmount || '',
        totalAmount: row.totalAmount || ''
      }));
      if (correction) provenance.push({ source: 'manual' });

      rawItems.push({
        id: workId,
        label: canonical,
        rawDescription: cleanDesc,
        kind,
        invoicedOnly: kind === 'part',
        manual: Boolean(correction),
        quantity: qty,
        unit: row.unit || '',
        costCents,
        lineIds: [(docSha || invId) + ':' + lineIndex],
        ...idMeta,
        provenance
      });
    });
  };

  // 2. Confirmed distinct invoices
  for (const item of distinctInvoices) {
    if (item.conflict) continue;
    pushInvoiceSource({
      invId: item.id,
      equivalents: item.equivalents || [],
      invoice: item.invoice,
      docSha: item.invoice?.sha256 || ''
    });
  }

  // 3. Fallback for legacy attachments whose confirmed ocr wasn't passed via distinctInvoices
  for (const file of Array.isArray(legacyAttachments) ? legacyAttachments : []) {
    const ocr = file?.ocr;
    if (!ocr || (!ocr.confirmedAt && !ocr.reviewedAt)) continue;
    const sha = /^[a-f0-9]{64}$/.test(ocr.sha256 || '') ? ocr.sha256 : '';
    if ((sha && seenDocIds.has(sha)) || (file.id && seenInvoiceRecordIds.has(file.id))) continue;
    pushInvoiceSource({
      invId: file.id || file.key || 'att',
      invoice: ocr,
      docSha: sha || file.id || file.key || 'att',
      fallbackConfirmed: true
    });
  }

  // 4. Smart display-level duplicate folding
  const foldedList = [];
  const mergedProvenances = (existing, incoming) => {
    const existingKeys = new Set(existing.map(p =>
      p.source === 'invoice' ? `${p.invoiceId}|${p.documentId}|${p.lineIndex}` : p.source
    ));
    for (const p of incoming) {
      const pk = p.source === 'invoice' ? `${p.invoiceId}|${p.documentId}|${p.lineIndex}` : p.source;
      if (!existingKeys.has(pk)) {
        existing.push(p);
        existingKeys.add(pk);
      }
    }
  };

  for (const item of rawItems) {
    const itemFold = foldText(item.label);
    let match = foldedList.find(existing => {
      // Exact folded label / approved alias match (same dimension, position & code)
      if (foldText(existing.label) === itemFold &&
          existing.dimension === item.dimension &&
          existing.position === item.position &&
          existing.code === item.code) {
        return true;
      }
      // Manual/confirmed oil-change + engine-oil line inside SAME service -> fold into ONE readable entry
      if ((isOilChangeWork(existing) && isEngineOilPart(item)) ||
          (isOilChangeWork(item) && isEngineOilPart(existing))) {
        return true;
      }
      // Exact same comparable item across action + bare part (e.g. "Αλλαγή πίσω τακάκια" + "Τακάκια φρένων πίσω")
      if (existing.comparableKey === item.comparableKey &&
          existing.categoryKey !== 'other' &&
          !existing.categoryKey.startsWith('part:') &&
          existing.dimension === item.dimension &&
          existing.position === item.position &&
          existing.code === item.code &&
          existing.kind !== item.kind) {
        return true;
      }
      return false;
    });

    if (match) {
      const matchHadInvoice = match.provenance.some(p => p.source === 'invoice');
      mergedProvenances(match.provenance, item.provenance);
      // Upgrade part -> work when manual or verified action exists
      if (item.kind === 'work' && match.kind === 'part') {
        match.kind = 'work';
        match.invoicedOnly = false;
        if (!isEngineOilPart(item)) {
          match.label = isOilChangeWork(item) ? 'Αλλαγή λαδιών' : item.label;
        }
      }
      if (isOilChangeWork(match) && isEngineOilPart(item)) {
        match.comparableKey = item.comparableKey;
        match.comparableLabel = item.comparableLabel;
        match.categoryKey = item.categoryKey;
        match.categoryLabel = item.categoryLabel;
        match.subtypeKey = item.subtypeKey;
        if (item.dimension && !foldText(match.label).includes(foldText(item.dimension))) {
          match.label = `Αλλαγή λαδιών (${item.dimension})`;
        }
        if (item.brand) match.brand = item.brand;
      } else if (isOilChangeWork(item) && isEngineOilPart(match)) {
        const spec = match.dimension;
        match.label = spec ? `Αλλαγή λαδιών (${spec})` : 'Αλλαγή λαδιών';
        match.kind = 'work';
        match.invoicedOnly = false;
      }
      if (match.costCents === null && item.costCents !== null) match.costCents = item.costCents;
      if (item.manual) match.manual = true;

      // Only sum quantity when folding distinct confirmed PART lines of the exact same item,
      // never when folding an action/labor task with its material line or re-reading the same source line.
      const matchLineSet = new Set(match.lineIds || []);
      const newDistinctLine = (item.lineIds || []).some(lid => !matchLineSet.has(lid));
      if (newDistinctLine && matchHadInvoice && item.kind === 'part' && !isEngineOilPart(item) &&
          item.provenance.some(p => p.source === 'invoice')) {
        match.quantity = (match.quantity || 1) + (item.quantity || 1);
        for (const lid of item.lineIds || []) matchLineSet.add(lid);
        match.lineIds = [...matchLineSet];
        if (match.costCents !== null && item.costCents !== null && item.costCents > 0) {
          match.costCents += item.costCents;
        }
      } else {
        for (const lid of item.lineIds || []) matchLineSet.add(lid);
        match.lineIds = [...matchLineSet];
        if (item.quantity > (match.quantity || 1)) match.quantity = item.quantity;
      }
      continue;
    }

    // Legitimate multiple separate invoice lines of exact same part on same invoice -> merge cleanly preserving qty
    const sameInvoiceDuplicatePart = item.lineIds?.length && foldedList.find(existing =>
      existing.kind === 'part' && item.kind === 'part' &&
      foldText(existing.label) === itemFold &&
      existing.dimension === item.dimension &&
      existing.position === item.position &&
      existing.code === item.code &&
      existing.lineIds?.length &&
      existing.lineIds.every(lid => lid !== item.lineIds[0])
    );
    if (sameInvoiceDuplicatePart) {
      mergedProvenances(sameInvoiceDuplicatePart.provenance, item.provenance);
      sameInvoiceDuplicatePart.quantity = (sameInvoiceDuplicatePart.quantity || 1) + (item.quantity || 1);
      sameInvoiceDuplicatePart.lineIds.push(...item.lineIds);
      if (sameInvoiceDuplicatePart.costCents !== null && item.costCents !== null) {
        sameInvoiceDuplicatePart.costCents += item.costCents;
      }
      continue;
    }

    foldedList.push({
      id: item.id,
      label: item.label,
      kind: item.kind,
      invoicedOnly: item.invoicedOnly,
      manual: item.manual,
      quantity: item.quantity,
      unit: item.unit,
      costCents: item.costCents,
      categoryKey: item.categoryKey,
      categoryLabel: item.categoryLabel,
      subtypeKey: item.subtypeKey,
      dimension: item.dimension,
      position: item.position,
      code: item.code,
      brand: item.brand,
      comparableKey: item.comparableKey,
      comparableLabel: item.comparableLabel,
      lineIds: item.lineIds ? [...item.lineIds] : [],
      provenance: [...item.provenance]
    });
  }

  return foldedList.map(({ lineIds: _ignored, ...rest }) => rest);
}
