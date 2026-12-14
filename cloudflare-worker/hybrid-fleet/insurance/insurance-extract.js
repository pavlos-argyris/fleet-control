import { invoicePlate } from '../../src/invoice-extraction.js';
import { extractDocumentText } from '../documents/pdf-text-extract.js';
import { isValidIsoDate } from '../documents/folder-validation.js';

const KNOWN_INSURERS = [
  'INTERAMERICAN',
  'ANYTIME',
  'HELLAS DIRECT',
  'ERGO',
  'ALLIANZ',
  'AXA',
  'GENERALI',
  'GROUPAMA',
  'MONDIAL',
  'EUROINS',
  'EUROLIFE',
  'MINETTA',
  'ETHNIKI',
  'ΕΘΝΙΚΗ',
  'ΑΤΛΑΝΤΙΚΗ ΕΝΩΣΗ',
  'ΥΔΡΟΓΕΙΟΣ',
  'ΣΥΝΕΤΑΙΡΙΣΤΙΚΗ',
  'ΙΝΤΕΡΣΑΛΟΝΙΚΑ',
  'INTERSALONICA'
];

function toIsoDate(raw) {
  if (!raw) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw);
  if (m) {
    const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(raw);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return isValidIsoDate(iso) ? iso : null;
  }
  return null;
}

function parseCents(rawAmount) {
  if (!rawAmount) return null;
  let clean = rawAmount.replace(/\s+/g, '').replace(/€/g, '');
  if (/^\d{1,4}(?:\.\d{3})*,\d{2}$/.test(clean)) {
    clean = clean.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+,\d{2}$/.test(clean)) {
    clean = clean.replace(',', '.');
  } else if (/^\d{1,4}(?:,\d{3})*\.\d{2}$/.test(clean)) {
    clean = clean.replace(/,/g, '');
  }
  const num = Number(clean);
  if (!Number.isFinite(num) || num < 0 || num > 10000000) return null;
  return Math.round(num * 100);
}

function extractDateTimeNear(text, labelsPattern) {
  const rx = new RegExp(
    `(?:${labelsPattern})[^\\d\\n]{0,28}(\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2})(?:[^\\d\\n]{0,12}(\\d{2}:\\d{2}))?`,
    'i'
  );
  const match = rx.exec(text);
  if (!match) return null;
  const date = toIsoDate(match[1]);
  if (!date) return null;
  const time = match[2] && /^([01]\d|2[0-3]):[0-5]\d$/.test(match[2]) ? match[2] : '';
  return { date, time };
}

export async function extractInsuranceFromPdfBytes(bytes, machineData = {}, options = {}) {
  const extracted = await extractDocumentText(options.env || null, bytes, {
    sha256: options.sha256 || '',
    ocrText: options.ocrText || ''
  });
  if (!extracted.ok) {
    return {
      ok: false,
      extractionStatus: extracted.isImageOnly ? 'needs_ocr' : 'needs_review',
      isImageOnly: Boolean(extracted.isImageOnly),
      pageCount: extracted.pageCount || 1,
      reason: extracted.reason,
      fields: {},
      warnings: [{
        code: extracted.isImageOnly ? 'image_only_pdf_needs_ocr' : 'manual_review_required',
        message: extracted.isImageOnly
          ? 'Το σαρωμένο PDF δεν περιέχει επιλέξιμο κείμενο (image-only). Αποθήκευσε το πρωτότυπο PDF και συμπλήρωσε χειροκίνητα.'
          : 'Δεν βρέθηκε αναγνώσιμο κείμενο PDF (πιθανώς σαρωμένο αρχείο).'
      }],
      extractedTextPreview: ''
    };
  }

  const text = extracted.text;
  const upper = text.toUpperCase();

  const startHit = extractDateTimeNear(text, 'Έναρξη|Απο|Από|Ισχύει\\s+από|Start(?:\\s+Date)?|Valid\\s+From|Effective');
  const endHit = extractDateTimeNear(text, 'Λήξη|Εως|Έως|Μέχρι|End(?:\\s+Date)?|Valid\\s+Until|Expir(?:y|es|ation)');

  let startDate = startHit?.date || null;
  let startTime = startHit?.time || '';
  let endDate = endHit?.date || null;
  let endTime = endHit?.time || '';

  if (!startDate && !endDate) {
    const allDates = [...text.matchAll(/(\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/g)]
      .map(m => toIsoDate(m[1]))
      .filter(Boolean);
    if (allDates.length >= 2) {
      startDate = allDates[0];
      endDate = allDates[1];
    }
  }

  let insurer = '';
  for (const candidate of KNOWN_INSURERS) {
    if (upper.includes(candidate)) {
      insurer = candidate;
      break;
    }
  }

  let policyNumber = '';
  const policyMatch = /(?:Αριθμός\s*Συμβολαίου|Συμβόλαιο|Policy\s*(?:No|Number|#))\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/]{3,36})/i.exec(text);
  if (policyMatch) policyNumber = policyMatch[1].trim();

  let plateOnPolicy = '';
  const plateMatch = /(?:Πινακίδα|Αρ\.?\s*Κυκλοφορίας|Registration|Plate)\s*[:#]?\s*([A-ZΑ-Ω]{2,4}[\s-]?\d{3,4})/i.exec(text)
    || /\b([A-ZΑ-Ω]{3}[\s-]?\d{3,4})\b/.exec(upper);
  if (plateMatch) plateOnPolicy = plateMatch[1].replace(/\s+/g, ' ').trim();

  let costCents = null;
  const costMatch = /(?:Σύνολο\s*Ασφαλίστρων|Μικτά\s*Ασφάλιστρα|Πληρωτέο\s*Ποσό|Συνολικό\s*Κόστος|Total\s*Premium|Total)\s*[:#]?\s*(\d[\d.,]*)\s*€?/i.exec(text)
    || /(\d{1,4}(?:[.,]\d{2}))\s*€/.exec(text);
  if (costMatch) costCents = parseCents(costMatch[1]);

  const warnings = [];
  const machinePlateKey = invoicePlate(machineData.plateKey || machineData.name || '');
  const extractedPlateKey = invoicePlate(plateOnPolicy);
  if (machinePlateKey && extractedPlateKey && machinePlateKey !== extractedPlateKey) {
    warnings.push({
      code: 'plate_mismatch',
      extractedPlate: plateOnPolicy,
      machinePlate: machineData.name || machinePlateKey,
      message: `Η πινακίδα του PDF (${plateOnPolicy}) διαφέρει από τη μηχανή (${machineData.name || machinePlateKey}).`
    });
  }
  if (startDate && endDate && endDate < startDate) {
    warnings.push({
      code: 'date_order_invalid',
      message: 'Η ημερομηνία λήξης προηγείται της έναρξης.'
    });
  }
  if (!startDate || !endDate) {
    warnings.push({
      code: 'incomplete_dates',
      message: 'Δεν αναγνωρίστηκαν πλήρως οι ημερομηνίες έναρξης/λήξης. Απαιτείται χειροκίνητη επιβεβαίωση.'
    });
  }

  return {
    ok: Boolean(startDate && endDate),
    extractionStatus: startDate && endDate ? 'extracted_preview' : 'needs_review',
    reason: startDate && endDate ? '' : 'incomplete_insurance_fields',
    fields: {
      insurer,
      policyNumber,
      plateOnPolicy,
      startDate,
      startTime,
      endDate,
      endTime,
      costCents,
      currency: 'EUR'
    },
    warnings,
    extractedTextPreview: text.slice(0, 1200)
  };
}
