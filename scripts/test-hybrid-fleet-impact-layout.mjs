import assert from 'node:assert/strict';
import {parseImpactTables,compactImpactEvidence,impactPdfProof} from '../cloudflare-worker/hybrid-fleet/impact-layout.js';
import {fixture,portalFixture,portalText} from './fixtures/impact-structured-invoice.mjs';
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
