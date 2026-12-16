import { invoiceCents, parseInvoiceText } from '../../src/invoice-extraction.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { parseImpactTables } from '../invoices/impact-layout.js';
import { invoiceCanonicalKeys, invoiceNumberParts } from '../invoices/invoice-identity.js';

const fold = value => value.normalize('NFD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[\s\u00a0]+/gu, ' ').trim();
const aliases = new Map([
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
const workAction = /^(?:αλλαγη|αντικατασταση|τοποθετηση|επισκευη|ελεγχος|ρυθμιση|καθαρισμος)\s+\S|^(?:εργασια|εργασιες)(?:\s|$)|^(?:service|σερβις)$/;
const labelFor = label => aliases.get(fold(label)) || label;

export function confirmedServiceInvoice(invoice) {
  return Boolean(!invoice?.documentOnly && /^[a-f0-9]{64}$/.test(invoice?.sha256 || '') &&
    typeof invoice?.reviewedAt === 'string' && Number.isFinite(Date.parse(invoice.reviewedAt)) &&
    Array.isArray(invoice.lineItems));
}

function invoiceRows(invoice) {
  if (invoice.documentOrigin === 'provider-portal-render') {
    const proof = parseImpactTables(invoice.portalTables || []);
    if (proof.ok) return proof.rows;
  }
  return invoice.rawText ? parseInvoiceText(invoice.rawText).itemRows : [];
}

export function confirmedServiceWork(entry, invoices) {
  const manual = entry.serviceLifecycle?.manualFields || {};
  const corrections = entry.serviceLifecycle?.workCorrections || {};
  const occurrences = new Map(), manualTasks = manual.tasks === true;
  const tasks = Array.isArray(entry.tasks) ? entry.tasks.flatMap(value=>typeof value==='string'?value.split(/\r?\n/):[]) : [];
  const work = tasks.flatMap(label => {
    if (!label.trim()) return [];
    const original = label.trim(), occurrence = (occurrences.get(original) || 0)+1;
    occurrences.set(original,occurrence);
    return [{id:'manual:'+encodeURIComponent(original)+':'+occurrence, label:labelFor(original), manual:manualTasks,
      provenance:[{source:manualTasks?'manual':'legacy'}]}];
  });
  for (const {id, invoice, equivalents=[], conflict} of invoices) {
    if (conflict) continue;
    const rows = invoiceRows(invoice);
    invoice.lineItems.forEach((description, lineIndex) => {
      if (typeof description !== 'string' || !description.trim()) return;
      const workId = id+':line:'+lineIndex;
      const correction = corrections[workId];
      if (correction?.exclude || !correction && !aliases.has(fold(description)) && !workAction.test(fold(description))) return;
      const label = correction?.label || description;
      const row = rows[lineIndex]?.description === description ? rows[lineIndex] : {};
      const provenance=[id,...equivalents].map(invoiceId=>({
        source:'invoice', invoiceId, documentId:invoice.sha256, lineIndex, description,
        code:row.code || '', quantity:row.quantity || '', unit:row.unit || '',
        netAmount:row.netAmount || '', vatAmount:row.vatAmount || '', totalAmount:row.totalAmount || ''
      }));
      if (correction) provenance.push({source:'manual'});
      work.push({id:workId,label:labelFor(label),manual:Boolean(correction),provenance});
    });
  }
  return work;
}

// Distinct PDFs remain subject to the existing audited fiscal reconciliation.
const evidenceFields=['supplier','invoiceNumber','invoiceDate','plate','odometerKm','netAmount','vatAmount',
  'totalAmount','lineItems','rawText','portalTables','comments'];
const evidence=invoice=>stableReviewJson(evidenceFields.map(field=>invoice[field] ?? null));
function sameFiscalCore(a, b) {
  const pa = invoiceNumberParts(a), pb = invoiceNumberParts(b);
  if (pa.number && pb.number && pa.number !== pb.number) return false;
  if (pa.date && pb.date && pa.date !== pb.date) return false;
  if (invoiceCents(a.totalAmount) !== invoiceCents(b.totalAmount)) return false;
  if (invoiceCents(a.netAmount) !== null && invoiceCents(b.netAmount) !== null &&
      invoiceCents(a.netAmount) !== invoiceCents(b.netAmount)) return false;
  if (invoiceCents(a.vatAmount) !== null && invoiceCents(b.vatAmount) !== null &&
      invoiceCents(a.vatAmount) !== invoiceCents(b.vatAmount)) return false;
  return true;
}

export function distinctServiceInvoices(rows) {
  const groups = [];
  const keyToGroup = new Map();
  const ordered = rows.slice().sort((a, b) => a.record_id.localeCompare(b.record_id));
  for (const row of ordered) {
    const invoice = JSON.parse(row.data);
    if (!confirmedServiceInvoice(invoice)) continue;
    const keys = invoiceCanonicalKeys(invoice);
    let prior = null;
    for (const k of keys) {
      if (keyToGroup.has(k)) { prior = keyToGroup.get(k); break; }
    }
    if (prior) {
      prior.equivalents.push(row.record_id);
      if (prior.invoice.sha256 === invoice.sha256) {
        if (evidence(prior.invoice) !== evidence(invoice)) prior.conflict = true;
      } else if (!sameFiscalCore(prior.invoice, invoice)) {
        prior.conflict = true;
      }
      for (const k of keys) keyToGroup.set(k, prior);
    } else {
      const group = { id: row.record_id, invoice, equivalents: [], conflict: false };
      groups.push(group);
      for (const k of keys) keyToGroup.set(k, group);
    }
  }
  return groups;
}

export function serviceInvoiceFacts(invoices) {
  let invoiceTotalCents = 0, invoiceTotalsComplete = true;
  const documents = invoices.map(({id, invoice, equivalents=[], conflict}) => {
    const totalCents = invoiceCents(invoice.totalAmount);
    if (!conflict && totalCents !== null) invoiceTotalCents += totalCents;
    else invoiceTotalsComplete=false;
    return {invoiceId:id, documentId:invoice.sha256, recordedAt:invoice.reviewedAt,
      ...(equivalents.length?{relatedInvoiceIds:equivalents}:{}),
      ...(conflict?{reviewRequired:true,message:'Το ίδιο αρχείο έχει διαφορετικά καταχωρισμένα στοιχεία. Χρειάζεται έλεγχος.'}:{}),
      invoiceDate:invoice.invoiceDate || '', plate:invoice.plate || '', odometerKm:invoice.odometerKm || '',
      netAmount:invoice.netAmount || '', vatAmount:invoice.vatAmount || '', totalAmount:invoice.totalAmount || ''};
  });
  return {documents, invoiceTotalCents, invoiceTotalsComplete};
}

export function withConfirmedMaintenance(entry, invoices) {
  const lifecycle = entry.serviceLifecycle;
  if (!lifecycle || !lifecycle.sentOn || !Number.isSafeInteger(entry.km)) return entry;
  const work = confirmedServiceWork(entry,invoices);
  const manual = lifecycle.manualFields || {};
  return {...entry,
    oilChanged:manual.oilChanged ? entry.oilChanged === true : work.some(row=>row.label==='Αλλαγή λαδιών'),
    majorService:manual.majorService ? entry.majorService === true : work.some(row=>row.label==='Μεγάλο service')};
}

const noteAliases = new Map([
  ...aliases,
  ['λαδια', 'Αλλαγή λαδιών'],
  ['λαδι', 'Αλλαγή λαδιών'],
  ['φιλτρο λαδιου', 'Αλλαγή φίλτρου λαδιού']
]);

function noteQualifiers(text) {
  const f = fold(text);
  const pos = [];
  if (/\b(?:μπροστ\S*|εμπρος\S*|front)\b/u.test(f)) pos.push('front');
  if (/\b(?:πισω|οπισθ\S*|rear)\b/u.test(f)) pos.push('rear');
  if (/\b(?:αριστερ\S*|left)\b/u.test(f)) pos.push('left');
  if (/\b(?:δεξι\S*|right)\b/u.test(f)) pos.push('right');
  let verb = '';
  if (/^(?:ελεγχ\S*|check|inspect)\b/u.test(f)) verb = 'check';
  else if (/^(?:αλλαγ\S*|αντικαταστ\S*|τοποθετ\S*|replace|change)\b/u.test(f)) verb = 'replace';
  else if (/^(?:επισκευ\S*|ρυθμισ\S*|καθαρισμ\S*|repair)\b/u.test(f)) verb = 'repair';
  const alias = noteAliases.get(f);
  const canonical = alias ? fold(alias) : f;
  return { folded: f, canonical, pos: pos.sort().join('+'), verb };
}

function noteMatchesConfirmedWork(noteText, workItem) {
  const n = noteQualifiers(noteText);
  const w = noteQualifiers(workItem.label || '');
  if (!n.folded || !w.folded) return false;
  if (n.pos !== w.pos) return false;
  if (n.verb && w.verb && n.verb !== w.verb) return false;
  if ((n.verb === 'check') !== (w.verb === 'check')) {
    // Check/inspection note never proves or gets proved by replacement unless identical canonical text
    if (n.canonical !== w.canonical) return false;
  }
  return n.canonical === w.canonical || n.folded === w.folded;
}

export function classifyTransferredNotes(transferredNotes, confirmedWork) {
  const notes = Array.isArray(transferredNotes) ? transferredNotes : [];
  const work = Array.isArray(confirmedWork) ? confirmedWork : [];
  const confirmed = [];
  const unconfirmed = [];
  const decisions = [];
  for (const raw of notes) {
    const note = typeof raw === 'string'
      ? { id: '', text: raw.trim(), createdAt: '' }
      : (raw && typeof raw.text === 'string' ? { id: String(raw.id || ''), text: raw.text.trim(), createdAt: String(raw.createdAt || '') } : null);
    if (!note || !note.text) continue;
    const match = work.find(item => noteMatchesConfirmedWork(note.text, item));
    if (match) {
      confirmed.push(note);
      decisions.push({ id: note.id, text: note.text, confirmed: true, matchedWorkId: match.id || '', matchedLabel: match.label || '' });
    } else {
      unconfirmed.push(note);
      decisions.push({ id: note.id, text: note.text, confirmed: false, matchedWorkId: '', matchedLabel: '' });
    }
  }
  return { confirmed, unconfirmed, decisions };
}
