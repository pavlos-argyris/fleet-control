export const CANONICAL_YAMAHA_NOULAS = 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.';

const fold = value => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/gu, '')
  .toUpperCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

const clean = value => String(value ?? '').replace(/[\u00a0\s]+/gu, ' ').trim();

function sectionTag(label) {
  const f = fold(label);
  if (!f) return null;
  if (/^(?:ΣΤΟΙΧΕΙΑ\s+(?:ΕΚΔΟΤΗ|ΠΩΛΗΤΗ|ΠΡΟΜΗΘΕΥΤΗ)|ΕΚΔΟΤΗΣ|ΠΩΛΗΤΗΣ)$/.test(f)) return 'issuer';
  if (/^(?:ΣΤΟΙΧΕΙΑ\s+(?:ΠΕΛΑΤΗ|ΛΗΠΤΗ|ΑΠΟΔΕΚΤΗ|ΑΓΟΡΑΣΤΗ)|ΠΕΛΑΤΗΣ|ΛΗΠΤΗΣ|ΑΠΟΔΕΚΤΗΣ|ΑΓΟΡΑΣΤΗΣ)$/.test(f)) return 'recipient';
  if (/^ΣΤΟΙΧΕΙΑ\s+/.test(f)) return '';
  return null;
}

/**
 * Extracts explicit issuer and recipient party details from raw invoice text and
 * optional Impact portal tables without conflating customer/recipient with issuer.
 */
export function extractIssuerAndRecipient(rawText, portalTables) {
  let issuerName = '';
  let recipientName = '';
  let issuerVat = '';
  let recipientVat = '';

  if (Array.isArray(portalTables)) {
    for (const table of portalTables) {
      let sec = table?.section === 'issuer' ? 'issuer' : table?.section === 'customer' ? 'recipient' : '';
      for (const row of Array.isArray(table?.rows) ? table.rows : []) {
        const cells = Array.isArray(row?.cells) ? row.cells.map(c => clean(typeof c === 'string' ? c : c?.text)) : [];
        if (cells.length === 1 || (cells.length === 2 && !cells[1])) {
          const nextSec = sectionTag(cells[0]);
          if (nextSec !== null) sec = nextSec;
          continue;
        }
        if (cells.length !== 2) continue;
        const lbl = fold(cells[0]);
        const val = cells[1];
        if (!val) continue;
        if (sec === 'issuer') {
          if (lbl === 'ΕΠΩΝΥΜΙΑ' || lbl === 'ΟΝΟΜΑΣΙΑ') issuerName = issuerName || val;
          else if (lbl === 'ΑΦΜ' || lbl === 'Α Φ Μ') issuerVat = issuerVat || val;
        } else if (sec === 'recipient') {
          if (lbl === 'ΕΠΩΝΥΜΙΑ' || lbl === 'ΟΝΟΜΑΣΙΑ') recipientName = recipientName || val;
          else if (lbl === 'ΑΦΜ' || lbl === 'Α Φ Μ') recipientVat = recipientVat || val;
        }
      }
    }
  }

  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n').map(clean).filter(Boolean);
  let sec = '';
  for (const row of lines) {
    const rowTag = sectionTag(row);
    if (rowTag !== null) {
      sec = rowTag;
      continue;
    }
    const colon = row.indexOf(':');
    if (colon <= 0) continue;
    const rawLabel = row.slice(0, colon);
    const val = clean(row.slice(colon + 1));
    if (!val || val.length < 2) continue;
    const fLabel = fold(rawLabel);

    if (/^(?:ΠΡΟΜΗΘΕΥΤΗΣ|ΕΚΔΟΤΗΣ|ΠΩΛΗΤΗΣ|ΕΠΩΝΥΜΙΑ\s+(?:ΕΚΔΟΤΗ|ΠΡΟΜΗΘΕΥΤΗ|ΠΩΛΗΤΗ)|SUPPLIER|ISSUER)$/.test(fLabel)) {
      if (sec !== 'recipient') issuerName = issuerName || val;
      continue;
    }
    if (/^(?:ΠΕΛΑΤΗΣ|ΛΗΠΤΗΣ|ΑΠΟΔΕΚΤΗΣ|ΑΓΟΡΑΣΤΗΣ|ΕΠΩΝΥΜΙΑ\s+(?:ΠΕΛΑΤΗ|ΛΗΠΤΗ)|CUSTOMER|RECIPIENT)$/.test(fLabel)) {
      sec = 'recipient';
      recipientName = recipientName || val;
      continue;
    }
    if (fLabel === 'ΕΠΩΝΥΜΙΑ' || fLabel === 'ΟΝΟΜΑΣΙΑ' || fLabel === 'NAME') {
      if (sec === 'issuer') issuerName = issuerName || val;
      else if (sec === 'recipient') recipientName = recipientName || val;
    } else if (fLabel === 'ΑΦΜ' || fLabel === 'Α Φ Μ' || fLabel === 'VAT') {
      if (sec === 'issuer') issuerVat = issuerVat || val;
      else if (sec === 'recipient') recipientVat = recipientVat || val;
    }
  }

  return { issuerName, recipientName, issuerVat, recipientVat };
}

/**
 * Matches confirmed spelling variants of the YAMAHA ΝΟΥΛΑΣ Ο.Ε. workshop
 * while avoiding accidental matches on unrelated workshops, KTEO, or insurance.
 */
export function isYamahaNoulasText(value) {
  const f = fold(value);
  if (!f) return false;
  if (/(?:ΚΤΕΟ|KTEO|ΑΣΦΑΛ|INSURANCE)/.test(f)) return false;
  if (/(?<![\p{L}\p{N}])(?:ΝΟΥΛΑΣ|ΝΟΥΛΑ|NOULAS)(?![\p{L}\p{N}])/u.test(f)) {
    if (/(?<![\p{L}\p{N}])(?:YAMAHA|YAMAH|ΜΟΤΟ|MOTO|ΣΥΝΕΡΓΕΙΟ|Ο\s*Ε|ΟΕ|ΕΠΙΣΚΕΥ[\p{L}\p{N}]*|ΑΝΤΑΛΛΑΚΤ[\p{L}\p{N}]*)(?![\p{L}\p{N}])/u.test(f)) return true;
    // Direct standalone company/workshop label such as "ΝΟΥΛΑΣ Ο.Ε." or "ΝΟΥΛΑΣ"
    return f.split(' ').length <= 4;
  }
  return false;
}

/**
 * Resolves the safe commercial supplier display name from stored supplier,
 * raw invoice evidence (distinguishing issuer from recipient), and any manual edit.
 */
export function resolveInvoiceSupplier({
  supplier = '',
  rawText = '',
  portalTables = null,
  workshop = '',
  manualWorkshop = false
} = {}) {
  const stored = clean(supplier);
  const manual = clean(workshop);
  if (manualWorkshop && manual) {
    return {
      supplier: manual,
      source: 'manual',
      normalized: manual !== stored,
      replacedRecipient: false,
      needsReview: false,
      rawSupplier: stored && stored !== manual ? stored : ''
    };
  }

  const parties = extractIssuerAndRecipient(rawText, portalTables);
  const recipientKey = fold(parties.recipientName);
  const storedKey = fold(stored);
  const storedIsRecipient = Boolean(recipientKey && storedKey && (storedKey === recipientKey || (storedKey.length >= 6 && recipientKey.includes(storedKey))));

  const issuer = clean(parties.issuerName);
  const effectiveCandidate = !storedIsRecipient && stored ? stored : issuer;

  if (isYamahaNoulasText(issuer) || (!storedIsRecipient && isYamahaNoulasText(stored))) {
    return {
      supplier: CANONICAL_YAMAHA_NOULAS,
      source: 'canonical-yamaha-noulas',
      normalized: stored !== CANONICAL_YAMAHA_NOULAS,
      replacedRecipient: storedIsRecipient,
      needsReview: false,
      rawSupplier: stored && stored !== CANONICAL_YAMAHA_NOULAS ? stored : ''
    };
  }

  // Fallback for older confirmed invoices with blank/recipient supplier whose verified workshop or rawText proves Noulas
  if ((storedIsRecipient || !stored) && (isYamahaNoulasText(manual) || (/(?:^|\n)\s*[^\n]*(?:YAMAHA|ΝΟΥΛΑΣ|NOULAS)/iu.test(String(rawText || '')) && isYamahaNoulasText(String(rawText || '').slice(0, 600))))) {
    const rawHeader = String(rawText || '').slice(0, 600);
    const hasNoulasOutsideRecipient = isYamahaNoulasText(manual) || isYamahaNoulasText(rawHeader.replace(parties.recipientName || '\0', ''));
    if (hasNoulasOutsideRecipient) {
      return {
        supplier: CANONICAL_YAMAHA_NOULAS,
        source: 'canonical-yamaha-noulas',
        normalized: stored !== CANONICAL_YAMAHA_NOULAS,
        replacedRecipient: storedIsRecipient,
        needsReview: false,
        rawSupplier: stored && stored !== CANONICAL_YAMAHA_NOULAS ? stored : ''
      };
    }
  }

  if (storedIsRecipient) {
    if (issuer && fold(issuer) !== recipientKey) {
      return {
        supplier: issuer,
        source: 'issuer-recovered',
        normalized: true,
        replacedRecipient: true,
        needsReview: false,
        rawSupplier: stored
      };
    }
    return {
      supplier: '',
      source: 'recipient-stripped',
      normalized: true,
      replacedRecipient: true,
      needsReview: true,
      rawSupplier: stored
    };
  }

  return {
    supplier: effectiveCandidate || '',
    source: effectiveCandidate ? 'stored' : 'empty',
    normalized: Boolean(effectiveCandidate && effectiveCandidate !== stored),
    replacedRecipient: false,
    needsReview: false,
    rawSupplier: ''
  };
}
