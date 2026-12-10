const header=['Κωδικός CPV','Κωδικός','Περιγραφή','Ποσότητα','M.M.','Ποσότητα 2','M.M (2)','Μονάδα μέτρησης EN','Τιμή Μονάδας','Εκπτ. 1 %','Έκπτ. 1','Εκπτ. 2 %','Έκπτ. 2','Εκπτ. 3 %','Έκπτ. 3','Καθαρή Αξία','Σύνολο Εκπτώσεων','Κατηγορία Φ.Π.Α','Σύνολο Φ.Π.Α','Τελικό'];
const row=(desc,n,v,g)=>['','CODE-X',desc,'1,00','Τεμάχια','0,00','','H87',n,'0,00','0,00','0,00','0,00','0,00','0,00',n,'0,00','24',v,g];
const rows=(...values)=>values.map(cells=>({cells}));
export const fixture=()=>[
  {className:'table InvoiceLineTable',rows:rows(header,row('ΔΟΚΙΜΑΣΤΙΚΟ ΦΙΛΤΡΟ','10,00','2,40','12,40'),row('ΔΟΚΙΜΑΣΤΙΚΗ ΕΡΓΑΣΙΑ','5,00','1,20','6,20'))},
  {className:'table',rows:rows(['Σύνολο Καθαρού Ποσού','15,00'],['Σύνολο Φ.Π.Α','3,60'],['Συνολική Αξία','18,60'])},
  {className:'table',rows:rows(['Σειρά Παραστατικού','TEST'],['ΑΑ Παραστατικού','1234'],['Ημερομηνία Έκδοσης','28/11/2026'],['Μοναδικός Αριθμός Καταχώρησης Παραστατικού','123456789012345'])},
  {className:'table Party',section:'issuer',rows:rows(['Επωνυμία','ΣΥΝΘΕΤΙΚΟΣ ΕΚΔΟΤΗΣ'])},
  {className:'table Party',section:'customer',rows:rows(['Επωνυμία','ΣΥΝΘΕΤΙΚΟΣ ΛΗΠΤΗΣ'])}
];

export function portalFixture(){
  const t=fixture();
  t[0].rows[1].cells[2]='Synthetic oil filter';
  t[0].rows[2].cells[2]='Synthetic workshop labor';
  return t;
}
export function portalWithoutSecondUnit(){
  const tables=portalFixture();
  for(const row of tables[0].rows)row.cells=row.cells.filter((_,index)=>index!==6);
  return tables;
}
export function portalWithoutCpvOrSecondUnit(){
  const tables=portalWithoutSecondUnit();
  for(const row of tables[0].rows)row.cells=row.cells.slice(1);
  return tables;
}
export const portalText=[
  'Issue date: 28/11/2026','Net amount: 15.00','VAT amount: 3.60',
  'Total amount: 18.60','MARK: 123456789012345','Synthetic oil filter','Synthetic workshop labor'
].join('\n');
export function portalHtml(tables=portalFixture()){
  const escape=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  return '<html><body>'+tables.map(t=>(t.section==='issuer'?'<h3>Στοιχεία Εκδότη</h3>':t.section==='customer'?'<h3>Στοιχεία Πελάτη</h3>':'')+'<table class="'+escape(t.className||'')+'"><tbody>'+t.rows.map(r=>'<tr>'+r.cells.map(c=>'<td>'+escape(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table>').join('')+'</body></html>';
}
