import assert from 'node:assert/strict';
import {parseImpactTables} from '../cloudflare-worker/hybrid-fleet/impact-layout.js';
const header=['Κωδικός CPV','Κωδικός','Περιγραφή','Ποσότητα','M.M.','Ποσότητα 2','M.M (2)','Μονάδα μέτρησης EN','Τιμή Μονάδας','Εκπτ. 1 %','Έκπτ. 1','Εκπτ. 2 %','Έκπτ. 2','Εκπτ. 3 %','Έκπτ. 3','Καθαρή Αξία','Σύνολο Εκπτώσεων','Κατηγορία Φ.Π.Α','Σύνολο Φ.Π.Α','Τελικό'];
const row=(desc,n,v,g)=>['','CODE-X',desc,'1,00','Τεμάχια','0,00','','H87',n,'0,00','0,00','0,00','0,00','0,00','0,00',n,'0,00','24',v,g];
const rows=(...values)=>values.map(cells=>({cells}));
const fixture=()=>[
  {className:'table InvoiceLineTable',rows:rows(header,row('ΔΟΚΙΜΑΣΤΙΚΟ ΦΙΛΤΡΟ','10,00','2,40','12,40'),row('ΔΟΚΙΜΑΣΤΙΚΗ ΕΡΓΑΣΙΑ','5,00','1,20','6,20'))},
  {className:'table',rows:rows(['Σύνολο Καθαρού Ποσού','15,00'],['Σύνολο Φ.Π.Α','3,60'],['Συνολική Αξία','18,60'])},
  {className:'table',rows:rows(['Σειρά Παραστατικού','TEST'],['ΑΑ Παραστατικού','1234'],['Ημερομηνία Έκδοσης','28/11/2026'],['Μοναδικός Αριθμός Καταχώρησης Παραστατικού','123456789012345'])},
  {className:'table Party',section:'issuer',rows:rows(['Επωνυμία','ΣΥΝΘΕΤΙΚΟΣ ΕΚΔΟΤΗΣ'])},
  {className:'table Party',section:'customer',rows:rows(['Επωνυμία','ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ'])}
];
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
