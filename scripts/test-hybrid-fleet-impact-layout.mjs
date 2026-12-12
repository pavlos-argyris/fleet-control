import assert from 'node:assert/strict';
import {parseImpactTables,compactImpactEvidence,impactPdfProof,normalizeImpactPdfNumber} from '../cloudflare-worker/hybrid-fleet/invoices/impact-layout.js';
import {fixture,portalFixture,portalWithoutSecondUnit,portalWithoutCpvOrSecondUnit,portalText} from './fixtures/impact-structured-invoice.mjs';
const ok=parseImpactTables(fixture());
assert.equal(ok.ok,true,JSON.stringify(ok));
assert.equal(ok.data.invoiceNumber,'TEST-1234');
assert.equal(ok.data.invoiceDate,'2026-11-28');
assert.equal(ok.data.mark,'123456789012345');
assert.equal(ok.data.supplier,'ΣΥΝΘΕΤΙΚΟΣ ΕΚΔΟΤΗΣ');
assert.equal(ok.data.totalAmount,'18.60');
assert.equal(ok.data.vatAmount,'3.60');
assert.equal(ok.rowCount,2);
assert.deepEqual(ok.data.lineItems,['ΔΟΚΙΜΑΣΤΙΚΟ ΦΙΛΤΡΟ','ΔΟΚΙΜΑΣΤΙΚΗ ΕΡΓΑΣΙΑ']);
for(const [mutate,reason] of [
  [t=>t[0].rows[2].cells.pop(),'incomplete_item_row'],
  [t=>t[0].rows[1].cells[19]='13,40','item_amount_mismatch'],
  [t=>t[0].rows.pop(),'summary_amount_mismatch'],
  [t=>t.push(structuredClone(t[0])),'ambiguous_item_table'],
  [t=>t[1].rows.push({cells:['Σύνολο ΦΠΑ','4,60']}),'vat_missing_or_conflicting'],
  [t=>t[2].rows.pop(),'mark_missing_or_conflicting'],
  [t=>t[0].rows[1].nested=true,'incomplete_item_row'],
  [t=>t[2].rows[2].cells[1]='31/02/2026','date_missing_or_conflicting']
]){
  const t=fixture();mutate(t);
  assert.deepEqual(parseImpactTables(t),{ok:false,reason});
}
console.log('PASS Impact structured layout: exact 20 columns, fiscal identity, issuer scope, line sums, conflict and malformed-table guards');

const evidence=compactImpactEvidence(portalFixture());
assert.ok(evidence);
const responsive=portalFixture();
responsive.push(structuredClone(responsive[0]));
assert.deepEqual(compactImpactEvidence(responsive),evidence);
responsive.at(-1).rows[1].cells[2]='Άλλη περιγραφή';
assert.equal(compactImpactEvidence(responsive),null);
assert.ok(!JSON.stringify(evidence).includes('ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ'));
assert.equal(impactPdfProof(evidence,portalText).ok,true);
assert.equal(impactPdfProof(evidence,portalText.replace('123456789012345','123456789012346')).reason,'pdf_mark_mismatch');
assert.equal(impactPdfProof(evidence,portalText.replace('18.60','19.60')).reason,'pdf_fiscal_mismatch');
assert.equal(impactPdfProof(evidence,portalText.replace('Synthetic workshop labor','Other work')).reason,'pdf_description_mismatch');
const repeated=portalFixture();
repeated[0].rows[2].cells[2]=repeated[0].rows[1].cells[2];
assert.equal(impactPdfProof(compactImpactEvidence(repeated),portalText).reason,'pdf_description_mismatch');
assert.equal(parseImpactTables([{rows:[{cells:[null]}]}]).ok,false);
console.log('PASS compact portal evidence and PDF identity/date/amount/description corroboration');

const shorter=portalWithoutSecondUnit();
assert.deepEqual(parseImpactTables(shorter),parseImpactTables(portalFixture()));
const compatible=compactImpactEvidence(shorter);
assert.ok(compatible);
assert.ok(compatible[0].rows.every(row=>row.cells.length===20));
assert.equal(impactPdfProof(compatible,portalText).ok,true);
assert.equal(impactPdfProof(compatible,portalText.replace('18.60','19.60')).reason,'pdf_fiscal_mismatch');
const padded='Invoice number: TEST0001234\n'+portalText;
const normalized=normalizeImpactPdfNumber(compatible,padded);
assert.equal(normalized,'Invoice number: TEST1234\n'+portalText);
assert.equal(impactPdfProof(compatible,normalized).ok,true);
for(const value of [padded.replace('TEST','OTHER'),padded.replace('1234\n','4321\n')]){
  assert.equal(normalizeImpactPdfNumber(compatible,value),value);
  assert.equal(impactPdfProof(compatible,value).reason,'pdf_fiscal_mismatch');
}
assert.equal(impactPdfProof(compatible,normalizeImpactPdfNumber(compatible,padded.replace('18.60','19.60'))).reason,'pdf_fiscal_mismatch');
for(const [mutate,reason] of [
  [t=>t[0].rows[1].cells.splice(6,0,''),'incomplete_item_row'],
  [t=>t[0].rows[1].cells.pop(),'incomplete_item_row'],
  [t=>{const other=portalFixture()[0];other.rows[1].cells[2]='Άλλη περιγραφή';t.push(other);},'ambiguous_item_table'],
  [t=>t[0].rows[0].cells[6]='Unknown column','ambiguous_item_table'],
  [t=>t[0].rows.pop(),'summary_amount_mismatch']
]){
  const tables=portalWithoutSecondUnit();
  mutate(tables);
  assert.deepEqual(parseImpactTables(tables),{ok:false,reason});
  assert.equal(compactImpactEvidence(tables),null);
}
console.log('PASS Impact without second unit: complete rows, unambiguous layout, canonical evidence and PDF totals');

const compactLayout=portalWithoutCpvOrSecondUnit();
assert.deepEqual(parseImpactTables(compactLayout),parseImpactTables(portalFixture()));
const compactLayoutEvidence=compactImpactEvidence(compactLayout);
assert.deepEqual(compactLayoutEvidence[0].rows[1].cells,compatible[0].rows[1].cells);
assert.equal(impactPdfProof(compactLayoutEvidence,portalText).ok,true);
compactLayout[0].rows[1].cells=portalWithoutSecondUnit()[0].rows[1].cells;
assert.deepEqual(parseImpactTables(compactLayout),{ok:false,reason:'incomplete_item_row'});
assert.equal(compactImpactEvidence(compactLayout),null);
