import { invoiceCents, parseInvoiceText } from '../../src/invoice-extraction.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { parseImpactTables } from '../invoices/impact-layout.js';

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
export function distinctServiceInvoices(rows) {
  const invoices = new Map();
  const ordered=rows.slice().sort((a,b)=>a.record_id.localeCompare(b.record_id));
  for (const row of ordered) {
    const invoice=JSON.parse(row.data);
    if (!confirmedServiceInvoice(invoice)) continue;
    const prior=invoices.get(invoice.sha256);
    if (prior) {
      prior.equivalents.push(row.record_id);
      if (evidence(prior.invoice)!==evidence(invoice)) prior.conflict=true;
    } else {
      invoices.set(invoice.sha256,{id:row.record_id,invoice,equivalents:[],conflict:false});
    }
  }
  return [...invoices.values()];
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
