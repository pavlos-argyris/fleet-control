import { invoicePlate } from '../../src/invoice-extraction.js';
import { extractDocumentText } from './pdf-text-extract.js';

function normalizeDateToken(raw) {
  if (!raw) return '';
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw.trim());
  if (iso) {
    const y = Number(iso[1]), m = Number(iso[2]), d = Number(iso[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  const gr = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(raw.trim());
  if (gr) {
    let y = Number(gr[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    const m = Number(gr[2]), d = Number(gr[1]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return '';
}

function cleanFieldText(value, maxLen = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').replace(/^[:\-\s]+|[:\-\s]+$/g, '').trim().slice(0, maxLen);
}

function matchLineValue(lines, patterns) {
  for (const line of lines) {
    for (const rx of patterns) {
      const m = rx.exec(line);
      if (m && m[1]) {
        const cleaned = cleanFieldText(m[1], 140);
        if (cleaned) return cleaned;
      }
    }
  }
  return '';
}

function normalizeVin(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length >= 11 && cleaned.length <= 17 && !/[IOQ]/.test(cleaned)) {
    return cleaned;
  }
  if (cleaned.length >= 8 && cleaned.length <= 20) return cleaned;
  return '';
}

function buildFieldEntry(value, currentValue, confidenceIfPresent = 'high') {
  const hasVal = value !== null && value !== undefined && value !== '';
  const normVal = hasVal ? String(value).trim() : '';
  const normCur = currentValue !== null && currentValue !== undefined && currentValue !== '' ? String(currentValue).trim() : '';
  return {
    value: hasVal ? value : null,
    confidence: hasVal ? confidenceIfPresent : 'missing',
    currentValue: normCur || null,
    differs: Boolean(hasVal && normCur && normVal.toUpperCase() !== normCur.toUpperCase())
  };
}

export function extractRegistrationFromText(text, machineData = {}, currentProfile = null) {
  const rawText = typeof text === 'string' ? text : '';
  const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const full = lines.join('\n');

  // Plate (A)
  let plate = matchLineValue(lines, [
    /(?:^|\s)(?:\(A\)|A(?=\s|:|\.))[\s:.\-]*(?:Αρ\.?\s*Κυκλοφορίας|Πινακίδα|Registration)?\s*[:.\-]?\s*([A-ZΑ-Ω]{2,4}[\s-]?\d{3,4})\b/i,
    /(?:Αρ\.?\s*Κυκλοφορίας|Αριθμός\s*Κυκλοφορίας|Πινακίδα|Registration\s*(?:No|Number))\s*[:.\-]?\s*([A-ZΑ-Ω]{2,4}[\s-]?\d{3,4})\b/i
  ]);
  let plateConfidence = plate ? 'high' : 'missing';
  if (!plate) {
    const loose = /\b([A-ZΑ-Ω]{3}[\s-]?\d{3,4})\b/.exec(full.toUpperCase());
    if (loose) {
      plate = cleanFieldText(loose[1], 24);
      plateConfidence = 'low';
    }
  }

  // First Registration Date (B)
  const dateRaw = matchLineValue(lines, [
    /(?:^|\s)(?:\(B\)|B(?=\s|:|\.))[\s:.\-]*(?:Ημ\.?\s*(?:1ης|Πρώτης)\s*Κυκλοφορίας|First\s*Registration)?\s*[:.\-]?\s*(\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4})/i,
    /(?:Ημ(?:ερομηνία)?\.?\s*(?:1ης|Πρώτης)\s*(?:Κυκλοφορίας|Άδειας)|1η\s*Άδεια)\s*[:.\-]?\s*(\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4})/i
  ]);
  const firstRegistrationDate = normalizeDateToken(dateRaw);

  // Make / Brand (D.1)
  const make = matchLineValue(lines, [
    /(?:^|\b)(?:D\.?1|\(D\.?1\))\s*[:.\-]?\s*(?:Μάρκα|Κατασκευαστής|Make|Brand)?\s*[:.\-]?\s*([^\n;|]{2,60})/i,
    /(?:Μάρκα|Κατασκευαστής|Make|Brand)\s*[:.\-]?\s*([^\n;|]{2,60})/i
  ]);

  // Model / Type (D.2 / D.3)
  const model = matchLineValue(lines, [
    /(?:^|\b|\s)(?:D\.?3|\(D\.?3\))\s*[:.\-]?\s*(?:Εμπορική\s*Ονομασία|Μοντέλο|Commercial\s*Name|Model)?\s*[:.\-]?\s*([^\n;|]{2,80})/i,
    /(?:^|\b|\s)(?:D\.?2|\(D\.?2\))\s*[:.\-]?\s*(?:Τύπος|Μοντέλο|Type|Model)?\s*[:.\-]?\s*([^\n;|]{2,80})/i,
    /(?:Μοντέλο|Τύπος\s*Οχήματος|Εμπορική\s*Ονομασία|Model)\s*[:.\-]?\s*([^\n;|]{2,80})/i
  ]);

  // VIN / Frame (E)
  const vinRaw = matchLineValue(lines, [
    /(?:^|\s)(?:\(E\)|E(?=\s|:|\.))[\s:.\-]*(?:Αρ\.?\s*Πλαισίου|VIN|Chassis)?\s*[:.\-]?\s*([A-Z0-9]{11,20})\b/i,
    /(?:Αρ\.?\s*Πλαισίου|Αριθμός\s*Πλαισίου|VIN)\s*[:.\-]?\s*([A-Z0-9]{11,20})\b/i
  ]) || (/\b([A-HJ-NPR-Z0-9]{17})\b/.exec(full.toUpperCase())?.[1] || '');
  const vin = normalizeVin(vinRaw);
  const vinConfidence = vin ? (vin.length === 17 ? 'high' : 'low') : 'missing';

  // Displacement cc (P.1)
  const ccRaw = matchLineValue(lines, [
    /(?:^|\b)(?:P\.?1|\(P\.?1\))\s*[:.\-]?\s*(?:Κυβισμός|Κυβ\.?\s*Εκ\.?|Capacity)?\s*[:.\-]?\s*(\d{2,4})\s*(?:cc|cm3|κ\.?ε\.?)?/i,
    /(?:Κυβισμός|Κυβικά)\s*[:.\-]?\s*(\d{2,4})\b/i,
    /\b(\d{2,4})\s*(?:cc|cm³|cm3|κ\.ε\.)\b/i
  ]);
  const ccNum = ccRaw ? Number(ccRaw.replace(/\D/g, '')) : null;
  const displacementCc = Number.isInteger(ccNum) && ccNum >= 25 && ccNum <= 3000 ? ccNum : null;

  // Power kW (P.2)
  const powerKw = matchLineValue(lines, [
    /(?:^|\b)(?:P\.?2|\(P\.?2\))\s*[:.\-]?\s*(?:Ισχύς|Μέγιστη\s*Ισχύς|Power)?\s*[:.\-]?\s*([\d.,]+\s*(?:kW|kw|PS|hp)?)/i,
    /(?:Ισχύς|Μέγιστη\s*Ισχύς)\s*[:.\-]?\s*([\d.,]+\s*(?:kW|kw|PS|hp)?)/i
  ]);

  // Fuel (P.3)
  const fuel = matchLineValue(lines, [
    /(?:^|\b)(?:P\.?3|\(P\.?3\))\s*[:.\-]?\s*(?:Καύσιμο|Είδος\s*Καυσίμου|Fuel)?\s*[:.\-]?\s*([^\n;|]{2,40})/i,
    /(?:Καύσιμο|Είδος\s*Καυσίμου|Fuel)\s*[:.\-]?\s*([^\n;|]{2,40})/i
  ]);

  // Color (R)
  const color = matchLineValue(lines, [
    /(?:^|\s)(?:\(R\)|R(?=\s|:|\.))[\s:.\-]*(?:Χρώμα|Color|Colour)?\s*[:.\-]?\s*([^\n;|]{2,40})/i,
    /(?:Χρώμα|Color|Colour)\s*[:.\-]?\s*([^\n;|]{2,40})/i
  ]);

  // Seats (S.1)
  const seatsRaw = matchLineValue(lines, [
    /(?:^|\b)(?:S\.?1|\(S\.?1\))\s*[:.\-]?\s*(?:Θέσεις|Αριθμός\s*Θέσεων|Seats)?\s*[:.\-]?\s*(\d{1,2})\b/i,
    /(?:Αριθμός\s*Θέσεων|Θέσεις)\s*[:.\-]?\s*(\d{1,2})\b/i
  ]);
  const seatsNum = seatsRaw ? Number(seatsRaw.replace(/\D/g, '')) : null;
  const seats = Number.isInteger(seatsNum) && seatsNum >= 1 && seatsNum <= 10 ? seatsNum : null;

  // Holder / Owner (C.1 / C.2)
  const holderName = matchLineValue(lines, [
    /(?:^|\b)(?:C\.?1(?:\.1)?|C\.?2|\(C\.?1\))\s*[:.\-]?\s*(?:Κάτοχος|Ιδιοκτήτης|Επώνυμο|Holder|Owner)?\s*[:.\-]?\s*([^\n;|]{2,100})/i,
    /(?:Κάτοχος|Ιδιοκτήτης|Στοιχεία\s*Κατόχου)\s*[:.\-]?\s*([^\n;|]{2,100})/i
  ]);

  // Vehicle Category (J)
  const categoryCode = matchLineValue(lines, [
    /(?:^|\s)(?:\(J\)|J(?=\s|:|\.))[\s:.\-]*(?:Κατηγορία|Category)?\s*[:.\-]?\s*([A-Z0-9]{1,8}(?:\s*-\s*[^\n;|]{1,30})?)/i,
    /(?:Κατηγορία\s*Οχήματος)\s*[:.\-]?\s*([^\n;|]{1,40})/i
  ]);

  // Additional legal/technical fields labeled explicitly (e.g. G, F.1, P.5, V.7, U.1)
  const extraFields = {};
  const extraPatterns = [
    ['G (Μάζα σε κατάσταση λειτουργίας)', /(?:^|\s)(?:\(G\)|G(?=\s|:|\.))[\s:.\-]*(?:Μάζα[^\n:]*[:.\-]?\s*)?(\d{2,4}\s*kg?)/i],
    ['F.1 (Μέγιστη αποδεκτή μάζα)', /(?:^|\b)(?:F\.?1|\(F\.?1\))\s*[:.\-]?\s*(\d{2,4}\s*kg?)/i],
    ['P.5 (Κωδικός κινητήρα)', /(?:^|\b)(?:P\.?5|\(P\.?5\))\s*[:.\-]?\s*([A-Z0-9\-/]{3,40})/i],
    ['U.1 (Στάθμη θορύβου στάσης)', /(?:^|\b)(?:U\.?1|\(U\.?1\))\s*[:.\-]?\s*([\d.,]+\s*dB(?:\(A\))?)/i],
    ['V.7 (Εκπομπές CO2)', /(?:^|\b)(?:V\.?7|\(V\.?7\))\s*[:.\-]?\s*([\d.,]+\s*g\/km)/i]
  ];
  for (const [label, rx] of extraPatterns) {
    const val = matchLineValue(lines, [rx]);
    if (val) extraFields[label] = val;
  }

  const fields = {
    plateOnLicense: buildFieldEntry(plate || null, currentProfile?.plateOnLicense || machineData.name || '', plateConfidence),
    make: buildFieldEntry(make || null, currentProfile?.make || machineData.brand || '', make ? 'high' : 'missing'),
    model: buildFieldEntry(model || null, currentProfile?.model || machineData.model || '', model ? 'high' : 'missing'),
    displacementCc: buildFieldEntry(displacementCc, currentProfile?.displacementCc ?? null, displacementCc ? 'medium' : 'missing'),
    vin: buildFieldEntry(vin || null, currentProfile?.vin || '', vinConfidence),
    firstRegistrationDate: buildFieldEntry(firstRegistrationDate || null, currentProfile?.firstRegistrationDate || '', firstRegistrationDate ? 'high' : 'missing'),
    fuel: buildFieldEntry(fuel || null, currentProfile?.fuel || '', fuel ? 'medium' : 'missing'),
    powerKw: buildFieldEntry(powerKw || null, currentProfile?.powerKw || '', powerKw ? 'medium' : 'missing'),
    color: buildFieldEntry(color || null, currentProfile?.color || '', color ? 'medium' : 'missing'),
    seats: buildFieldEntry(seats, currentProfile?.seats ?? null, seats ? 'medium' : 'missing'),
    holderName: buildFieldEntry(holderName || null, currentProfile?.holderName || '', holderName ? 'medium' : 'missing'),
    categoryCode: buildFieldEntry(categoryCode || null, currentProfile?.categoryCode || '', categoryCode ? 'medium' : 'missing')
  };

  const warnings = [];
  const machinePlateKey = invoicePlate(machineData.plateKey || machineData.name || '');
  const extractedPlateKey = invoicePlate(plate || '');
  if (machinePlateKey && extractedPlateKey && machinePlateKey !== extractedPlateKey) {
    warnings.push({
      code: 'plate_mismatch',
      severity: 'critical',
      extractedPlate: plate,
      machinePlate: machineData.name || machinePlateKey,
      message: `Η πινακίδα στην άδεια (${plate}) δεν ταιριάζει με το επιλεγμένο μηχανάκι (${machineData.name || machinePlateKey}). Δεν έγινε αυτόματη μεταφορά.`
    });
  }
  if (currentProfile?.vin && vin && currentProfile.vin.toUpperCase() !== vin.toUpperCase()) {
    warnings.push({
      code: 'vin_mismatch',
      severity: 'critical',
      extractedVin: vin,
      currentVin: currentProfile.vin,
      message: `Ο αριθμός πλαισίου/VIN (${vin}) διαφέρει από τον αποθηκευμένο (${currentProfile.vin}).`
    });
  }
  const lowFields = Object.entries(fields).filter(([, f]) => f.confidence === 'low').map(([k]) => k);
  if (lowFields.length > 0) {
    warnings.push({
      code: 'low_confidence_fields',
      severity: 'warning',
      fields: lowFields,
      message: 'Ορισμένα πεδία έχουν χαμηλή βεβαιότητα και απαιτούν έλεγχο πριν την αποθήκευση.'
    });
  }

  const recognizedCount = Object.values(fields).filter(f => f.value !== null && f.value !== '').length;
  return {
    ok: recognizedCount > 0,
    extractionStatus: recognizedCount >= 2 ? 'extracted_preview' : 'needs_review',
    reason: recognizedCount > 0 ? '' : 'no_registration_fields_detected',
    fields,
    extraFields,
    warnings,
    recognizedCount,
    extractedTextPreview: rawText.slice(0, 1400)
  };
}

export async function extractRegistrationFromPdf(env, bytes, machineData = {}, currentProfile = null, options = {}) {
  const textResult = await extractDocumentText(env, bytes, options);
  if (!textResult.ok) {
    return {
      ok: false,
      extractionStatus: textResult.isImageOnly ? 'needs_ocr' : 'needs_review',
      isImageOnly: textResult.isImageOnly,
      pageCount: textResult.pageCount,
      source: textResult.source,
      reason: textResult.reason,
      fields: extractRegistrationFromText('', machineData, currentProfile).fields,
      extraFields: {},
      warnings: [{
        code: textResult.isImageOnly ? 'image_only_pdf_needs_ocr' : 'pdf_unreadable',
        severity: 'warning',
        message: textResult.isImageOnly
          ? 'Το σαρωμένο PDF δεν περιέχει επιλέξιμο κείμενο (image-only). Αποθήκευσε το πρωτότυπο PDF και συμπλήρωσε ή επικόλλησε τα στοιχεία χειροκίνητα.'
          : 'Δεν κατέστη δυνατή η αυτόματη ανάγνωση κειμένου. Συμπλήρωσε τα στοιχεία χειροκίνητα.'
      }],
      recognizedCount: 0,
      extractedTextPreview: ''
    };
  }
  const parsed = extractRegistrationFromText(textResult.text, machineData, currentProfile);
  return {
    ...parsed,
    isImageOnly: false,
    pageCount: textResult.pageCount,
    source: textResult.source
  };
}
