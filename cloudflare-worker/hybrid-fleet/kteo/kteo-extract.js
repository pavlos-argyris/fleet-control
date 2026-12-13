import { invoicePlate } from '../../src/invoice-extraction.js';
import { extractDocumentText } from '../documents/pdf-text-extract.js';
import { isValidIsoDate } from '../documents/folder-validation.js';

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

function extractDateNear(text, labelsPattern) {
  const rx = new RegExp(
    `(?:${labelsPattern})[^\\d\\n]{0,32}(\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2})`,
    'i'
  );
  const match = rx.exec(text);
  return match ? toIsoDate(match[1]) : null;
}

export async function extractKteoFromPdfBytes(bytes, machineData = {}, options = {}) {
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

  // Never compute or guess nextDueDate from inspectionDate; extract only if explicitly stated.
  const inspectionDate = extractDateNear(
    text,
    'Ημερομηνία\\s*Ελέγχου|Ημ\\.\\s*Ελέγχου|Έλεγχος|Inspection\\s*Date|Date\\s*of\\s*Inspection'
  );
  const nextDueDate = extractDateNear(
    text,
    'Επόμενος\\s*Έλεγχος|Ημ\\.\\s*Επόμενου|Ισχύει\\s*[ΈΕ]ως|Next\\s*Inspection|Next\\s*Due|Valid\\s*Until'
  );

  let certificateNumber = '';
  const certMatch = /(?:Αρ\.?\s*Δελτίου|Αριθμός\s*Πιστοποιητικού|Certificate\s*(?:No|Number|#)|ΔΤΕ)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/]{3,36})/i.exec(text);
  if (certMatch) certificateNumber = certMatch[1].trim();

  let stationName = '';
  const stationMatch = /(?:ΚΤΕΟ|Σταθμός|Station)\s*[:\-]?\s*([^\n]{3,80})/i.exec(text);
  if (stationMatch) stationName = stationMatch[1].trim().slice(0, 120);

  let plateOnDocument = '';
  const plateMatch = /(?:Πινακίδα|Αρ\.?\s*Κυκλοφορίας|Registration|Plate)\s*[:#]?\s*([A-ZΑ-Ω]{2,4}[\s-]?\d{3,4})/i.exec(text)
    || /\b([A-ZΑ-Ω]{3}[\s-]?\d{3,4})\b/.exec(upper);
  if (plateMatch) plateOnDocument = plateMatch[1].replace(/\s+/g, ' ').trim();

  let costCents = null;
  const costMatch = /(?:Σύνολο|Τέλος\s*Ελέγχου|Πληρωτέο|Κόστος|Total|Fee)\s*[:#]?\s*(\d[\d.,]*)\s*€?/i.exec(text)
    || /(\d{1,4}(?:[.,]\d{2}))\s*€/.exec(text);
  if (costMatch) costCents = parseCents(costMatch[1]);

  const warnings = [];
  const machinePlateKey = invoicePlate(machineData.plateKey || machineData.name || '');
  const extractedPlateKey = invoicePlate(plateOnDocument);
  if (machinePlateKey && extractedPlateKey && machinePlateKey !== extractedPlateKey) {
    warnings.push({
      code: 'plate_mismatch',
      extractedPlate: plateOnDocument,
      machinePlate: machineData.name || machinePlateKey,
      message: `Η πινακίδα του PDF (${plateOnDocument}) διαφέρει από τη μηχανή (${machineData.name || machinePlateKey}).`
    });
  }
  if (!nextDueDate) {
    warnings.push({
      code: 'next_due_not_found',
      message: 'Δεν αναγράφεται ρητά ημερομηνία επόμενου ελέγχου στο PDF. Δεν γίνεται αυτόματη εκτίμηση νομικής προθεσμίας.'
    });
  }
  if (inspectionDate && nextDueDate && nextDueDate < inspectionDate) {
    warnings.push({
      code: 'date_order_invalid',
      message: 'Η ημερομηνία επόμενου ελέγχου προηγείται της ημερομηνίας ελέγχου.'
    });
  }

  return {
    ok: Boolean(inspectionDate),
    extractionStatus: inspectionDate ? 'extracted_preview' : 'needs_review',
    reason: inspectionDate ? '' : 'incomplete_kteo_fields',
    fields: {
      inspectionDate,
      nextDueDate,
      stationName,
      certificateNumber,
      plateOnDocument,
      costCents,
      currency: 'EUR'
    },
    warnings,
    extractedTextPreview: text.slice(0, 1200)
  };
}
