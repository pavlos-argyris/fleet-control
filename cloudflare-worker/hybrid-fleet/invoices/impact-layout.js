// Read the actual server-rendered Impact invoice table, not a flattened PDF
// row or an AI-inferred field. The transport must already have verified the
// exact HTTPS provider origin. This module never executes portal JavaScript.
import {invoiceCents,parseInvoiceText,MAX_INVOICE_ITEMS} from '../../src/invoice-extraction.js';
const MAX_HTML=1024*1024,MAX_TABLES=128,MAX_ROWS=4096,MAX_CELL=8192;
const clean=v=>String(v??'').replace(/[\u00a0\s]+/g,' ').trim();
const fold=v=>clean(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/:$/,'').trim();
const HEADERS=['Κωδικός CPV','Κωδικός','Περιγραφή','Ποσότητα','M.M.','Ποσότητα 2','M.M (2)','Μονάδα μέτρησης EN','Τιμή Μονάδας','Εκπτ. 1 %','Έκπτ. 1','Εκπτ. 2 %','Εκπτ. 2','Εκπτ. 3 %','Εκπτ. 3','Καθαρή Αξία','Σύνολο Εκπτώσεων','Κατηγορία Φ.Π.Α','Σύνολο Φ.Π.Α','Τελικό'].map(fold);
const CPV_COLUMN=0,SECOND_UNIT_COLUMN=6;
const ITEM_LAYOUTS=[[],[SECOND_UNIT_COLUMN],[CPV_COLUMN,SECOND_UNIT_COLUMN]]
  .map(omitted=>({omitted,headers:HEADERS.filter((_,index)=>!omitted.includes(index))}));
class LayoutProblem extends Error {}
const fail=code=>{throw new LayoutProblem(code);};
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const issueDate=v=>{
  const m=clean(v).match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const s=m?m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0'):clean(v);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s))return '';
  const d=new Date(s+'T12:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s?s:'';
};
const money=v=>{
  if(!/^-?\d+(?:[.,]\d{3})*[.,]\d{2}$/.test(clean(v)))fail('invalid_money');
  const n=invoiceCents(v);if(n===null||n<0)fail('invalid_money');return n;
};
const canonicalMoney=n=>(n/100).toFixed(2);
const val=c=>clean(typeof c==='string'?c:c?.text);
const cells=r=>r.cells.map(val);
const validRow=r=>!r.nested&&!r.unsafe&&r.cells.every(c=>typeof c==='string'||(c.colspan===1&&c.rowspan===1));
function itemLayout(row){
  if(!validRow(row))return null;
  const header=cells(row).map(fold);
  return ITEM_LAYOUTS.find(layout=>same(header,layout.headers))??null;
}

function itemCells(row,layout,header=false){
  const values=cells(row);
  for(const column of layout.omitted)values.splice(column,0,header?HEADERS[column]:'');
  return values;
}

const uniqueValue=(values,normalize,code,required=true)=>{
  const candidates=values.filter(v=>clean(v)!=='').map(normalize);
  if(candidates.some(v=>v===''||v===null||v===undefined))fail(code);
  const keys=[...new Set(candidates)];
  if(keys.length>1||(!keys.length&&required))fail(code);
  return keys[0];
};

// HTMLRewriter handles entity decoding and HTML tree boundaries. Nested tables,
// colspan/rowspan, script/style in a cell and ambiguous headers cannot become
// item evidence. Bounded input and output avoid unbounded provider documents.
export async function readImpactTables(html,Rewriter=globalThis.HTMLRewriter){
  if(typeof html!=='string'||new TextEncoder().encode(html).length>MAX_HTML||typeof Rewriter!=='function')fail('html_unavailable_or_too_large');
  const tables=[],stack=[];let totalRows=0,section='',heading=null,broken=false;
  const rw=new Rewriter();
  for(const tag of ['h1','h2','h3','h4','h5','h6','caption']){
    rw.on(tag,{element(e){const h={text:''};heading=h;e.onEndTag(()=>{const v=fold(h.text);if(v==='στοιχεια εκδοτη')section='issuer';else if(v==='στοιχεια πελατη'||v==='στοιχεια ληπτη')section='customer';else if(v.startsWith('στοιχεια '))section='';if(heading===h)heading=null;});},text(t){if(heading){heading.text+=t.text;if(heading.text.length>MAX_CELL)fail('html_cell_limit');}}});
  }
  rw.on('table',{element(e){
    const parent=stack.at(-1);if(parent?.row)parent.row.nested=true;
    const table={className:e.getAttribute('class')||'',section,rows:[],row:null,cell:null};
    if(tables.length>=MAX_TABLES)fail('html_table_limit');
    tables.push(table);stack.push(table);
    e.onEndTag(()=>{if(stack.at(-1)!==table||table.row||table.cell)broken=true;else stack.pop();});
  }});
  rw.on('tr',{element(e){
    const t=stack.at(-1);if(!t)return;
    if(t.row||++totalRows>MAX_ROWS)fail('html_row_limit');
    const r={cells:[],nested:false,unsafe:false};t.row=r;
    e.onEndTag(()=>{if(t.row!==r||t.cell)broken=true;else{t.rows.push(r);t.row=null;}});
  }});
  const cellHandler={
    element(e){const t=stack.at(-1),r=t?.row;if(!r)return;
      if(t.cell||r.cells.length>=64)fail('html_cell_limit');
      const c={text:'',colspan:Number(e.getAttribute('colspan')||1),rowspan:Number(e.getAttribute('rowspan')||1)};
      t.cell=c;e.onEndTag(()=>{if(t.cell!==c)broken=true;else{r.cells.push(c);t.cell=null;}});
    },
    text(v){const c=stack.at(-1)?.cell;if(c){c.text+=v.text;if(c.text.length>MAX_CELL)fail('html_cell_limit');}}
  };
  rw.on('td',cellHandler).on('th',cellHandler);
  rw.on('br',{element(){const c=stack.at(-1)?.cell;if(c)c.text+=' ';}});
  for(const tag of ['script','style','template','input','iframe'])rw.on(tag,{element(){const r=stack.at(-1)?.row;if(r)r.unsafe=true;}});
  await rw.transform(new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}})).arrayBuffer();
  if(broken||stack.length)fail('html_unbalanced_tables');
  return tables;
}

export function parseImpactTables(tables){
  try{
    if(!Array.isArray(tables)||tables.length>MAX_TABLES)fail('invalid_tables');
    let totalRows=0;
    for(const t of tables){
      if(!t||!Array.isArray(t.rows)||(totalRows+=t.rows.length)>MAX_ROWS)fail('invalid_tables');
      for(const r of t.rows){
        if(!r||!Array.isArray(r.cells)||r.cells.length>64||r.cells.some(c=>typeof c==='string'?c.length>MAX_CELL:!c||typeof c.text!=='string'||c.text.length>MAX_CELL))fail('invalid_tables');
      }
    }
    const candidates=[];
    for(const t of tables){
      // Desktop and responsive tables use different CSS classes. Require the exact unique header, not a cosmetic class.
      for(let i=0;i<t.rows.length;i++){
        const layout=itemLayout(t.rows[i]);
        if(layout)candidates.push({table:t,index:i,layout});
      }
    }
    if(candidates.length!==1)fail('ambiguous_item_table');
    const {table,index,layout}=candidates[0];
    const records=table.rows.slice(index+1);
    if(!records.length||records.length>MAX_INVOICE_ITEMS)fail('item_count');
    const lineItems=[], rows=[];let lineNet=0,lineVat=0,lineGross=0;
    for(const r of records){
      if(!validRow(r)||r.cells.length!==layout.headers.length)fail('incomplete_item_row');
      const c=itemCells(r,layout);
      const description=c[2];
      if(!description||description.length>500||!/[\p{L}]/u.test(description)||/[\u0000-\u001f|]/.test(description))fail('invalid_item_description');
      const net=money(c[15]),vat=money(c[18]),gross=money(c[19]);
      if(Math.abs(net+vat-gross)>1)fail('item_amount_mismatch');
      lineNet+=net;lineVat+=vat;lineGross+=gross;
      if(![lineNet,lineVat,lineGross].every(Number.isSafeInteger))fail('amount_overflow');
      lineItems.push(description);
      rows.push({description, code:c[1], quantity:c[3], unit:c[4],
        netAmount:canonicalMoney(net), vatAmount:canonicalMoney(vat), totalAmount:canonicalMoney(gross)});
    }
    const pairs=[];
    for(const t of tables){
      let sec=t.section||'';
      for(const r of t.rows){
        if(!r.nested&&!r.unsafe&&(r.cells.length===1||(r.cells.length===2&&!val(r.cells[1])))){
          const h=fold(val(r.cells[0]));
          if(h==='στοιχεια εκδοτη')sec='issuer';
          else if(h==='στοιχεια πελατη'||h==='στοιχεια ληπτη')sec='customer';
          else if(h.startsWith('στοιχεια '))sec='';
          continue;
        }
        if(validRow(r)&&r.cells.length===2)pairs.push({section:sec,label:fold(val(r.cells[0])),value:val(r.cells[1])});
      }
    }
    const all=(...labels)=>pairs.filter(p=>labels.map(fold).includes(p.label)).map(p=>p.value);
    const net=uniqueValue(all('Σύνολο Καθαρού Ποσού','Σύνολο Καθαρής Αξίας'),money,'net_missing_or_conflicting');
    const vat=uniqueValue(all('Σύνολο Φ.Π.Α','Σύνολο ΦΠΑ'),money,'vat_missing_or_conflicting');
    const gross=uniqueValue(all('Συνολική Αξία'),money,'gross_missing_or_conflicting');
    if(gross<=0||Math.abs(net+vat-gross)>1||Math.abs(lineNet-net)>1||Math.abs(lineVat-vat)>1||Math.abs(lineGross-gross)>1)fail('summary_amount_mismatch');
    const series=uniqueValue(all('Σειρά Παραστατικού'),v=>/^[\p{L}\d-]{1,24}$/u.test(clean(v))?clean(v).toUpperCase():'','series_missing_or_conflicting');
    const number=uniqueValue(all('ΑΑ Παραστατικού'),v=>/^\d{1,40}$/.test(clean(v))?clean(v):'','number_missing_or_conflicting');
    const date=uniqueValue(all('Ημερομηνία Έκδοσης'),issueDate,'date_missing_or_conflicting');
    const mark=uniqueValue(all('Μοναδικός Αριθμός Καταχώρησης Παραστατικού'),v=>/^\d{6,24}$/.test(clean(v))?clean(v):'','mark_missing_or_conflicting');
    const issuer=uniqueValue(pairs.filter(p=>p.section==='issuer'&&p.label===fold('Επωνυμία')).map(p=>p.value),v=>clean(v).length>2&&clean(v).length<=240?clean(v):'','issuer_conflict',false);
    const comments=uniqueValue(all('Σχόλια','Παρατηρήσεις'),clean,'comments_conflict',false);
    const data={invoiceNumber:series+'-'+number,invoiceDate:date,netAmount:canonicalMoney(net),vatAmount:canonicalMoney(vat),totalAmount:canonicalMoney(gross),mark,lineItems,workPerformed:lineItems.join('\n')};
    if(issuer)data.supplier=issuer;
    if(comments&&comments.length<=2000){
      const parsed=parseInvoiceText('Σχόλια: '+comments);
      if(parsed.problems.some(p=>['plate','odometerKm'].includes(p.field)))fail('ambiguous_vehicle_comments');
      if(parsed.data.plate)data.plate=parsed.data.plate;
      if(parsed.data.odometerKm)data.odometerKm=parsed.data.odometerKm;
      data.comments=comments;
    }
    return {ok:true,layout:'impact-20-column-v1',data,rows,rowCount:records.length,completeTable:true};
  }catch(e){if(e instanceof LayoutProblem)return {ok:false,reason:e.message};throw e;}
}
export async function parseImpactHtml(html,Rewriter){
  try{return parseImpactTables(await readImpactTables(html,Rewriter));}
  catch(e){if(e instanceof LayoutProblem)return {ok:false,reason:e.message};return {ok:false,reason:'html_parse_failed'};}
}

// Impact prints the same series and ordinal with extra zero padding. Normalize
// just the matching PDF token so previously shipped verifiers can still use
// their exact comparison. The PDF itself is kept unchanged.
export function normalizeImpactPdfNumber(tables,rawText){
  const parsed=parseImpactTables(tables);
  if(!parsed.ok)return rawText;
  const printed=parseInvoiceText(rawText).data.invoiceNumber?.match(/^(\p{L}+)([-/]?)(\d+)$/u);
  const issued=parsed.data.invoiceNumber.match(/^(\p{L}+)-(\d+)$/u);
  if(!printed||!issued||printed[1]!==issued[1]||printed[3]===issued[2]||
     printed[3].replace(/^0+/,'')!==issued[2].replace(/^0+/,''))return rawText;
  const token=new RegExp('(?<![\\p{L}\\p{N}/-])('+printed[1]+printed[2]+')'+printed[3]+'(?![\\p{L}\\p{N}/-])','giu');
  return rawText.replace(token,(_,prefix)=>prefix+issued[2]);
}

// Recompute the structural proof against text extracted from the exact PDF
// bytes. The MARK is an exact numeric identity, not a guessed invoice number.
// Do not turn the DOM into fabricated PDF text or relax ordinary PDF rules.
export function impactPdfProof(tables,rawText){
  const structured=parseImpactTables(tables);
  if(!structured.ok)return structured;
  if(typeof rawText!=='string'||!rawText.trim()||rawText.length>128000)return {ok:false,reason:'invalid_pdf_text'};
  const data=structured.data, pdf=parseInvoiceText(rawText);
  const compact=v=>String(v||'').normalize('NFKD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^\p{L}\d]/gu,'');
  const flat=compact(rawText);
  const markPattern=new RegExp('(?<!\\d)'+data.mark.split('').join('\\s*')+'(?!\\d)');
  if(!markPattern.test(rawText))return {ok:false,reason:'pdf_mark_mismatch'};
  if(pdf.problems.some(p=>p.code==='conflicting-values'&&['invoiceNumber','invoiceDate','netAmount','vatAmount','totalAmount'].includes(p.field)))return {ok:false,reason:'pdf_fiscal_conflict'};
  if(pdf.data.invoiceDate!==data.invoiceDate||
      invoiceCents(pdf.data.netAmount)!==invoiceCents(data.netAmount)||
      invoiceCents(pdf.data.totalAmount)!==invoiceCents(data.totalAmount)||
      (pdf.data.vatAmount&&invoiceCents(pdf.data.vatAmount)!==invoiceCents(data.vatAmount))||
      (pdf.data.invoiceNumber&&compact(pdf.data.invoiceNumber)!==compact(data.invoiceNumber)))return {ok:false,reason:'pdf_fiscal_mismatch'};
  // Match repeated descriptions separately; one printed occurrence cannot
  // prove two items. Reject short/ambiguous descriptions instead of guessing.
  const ranges=[];
  for(const item of data.lineItems){
    const value=compact(item);
    if(value.length<3)return {ok:false,reason:'pdf_description_ambiguous'};
    let start=0,matched=false;
    while(start<=flat.length-value.length){
      const at=flat.indexOf(value,start);if(at<0)break;
      const end=at+value.length;
      if(!ranges.some(r=>at<r[1]&&end>r[0])){ranges.push([at,end]);matched=true;break;}
      start=at+1;
    }
    if(!matched)return {ok:false,reason:'pdf_description_mismatch'};
  }
  for(const field of ['plate','odometerKm']){
    if(data[field]&&pdf.data[field]&&data[field]!==pdf.data[field])return {ok:false,reason:'pdf_vehicle_conflict'};
  }
  return {...structured,version:'impact-html-pdf-v1',problems:[],fields:{},pdfCorroborated:true};
}

// Retain only the exact invoice evidence, not customer address, portal HTML,
// URLs, scripts, or unrelated tables. Revalidate it on both ledger and Android.
export function compactImpactEvidence(tables){
  let original=parseImpactTables(tables);
  if(original.reason==='ambiguous_item_table'){
    // Some portals emit both desktop and responsive versions of the same
    // table. Remove only exact item copies after normalizing known columns.
    const seen=new Set();
    tables=tables.map(t=>{
      const header=t.rows.findIndex(itemLayout);
      if(header<0)return t;
      const layout=itemLayout(t.rows[header]),records=t.rows.slice(header+1);
      if(!records.length||records.length>MAX_INVOICE_ITEMS||
          records.some(row=>!validRow(row)||row.cells.length!==layout.headers.length))return t;
      const signature=JSON.stringify(records.map(row=>itemCells(row,layout)));
      if(seen.has(signature))return {...t,rows:t.rows.slice(0,header)};
      seen.add(signature);
      return t;
    });
    original=parseImpactTables(tables);
  }
  if(!original.ok)return null;
  const labels=new Set(['Σύνολο Καθαρού Ποσού','Σύνολο Καθαρής Αξίας','Σύνολο Φ.Π.Α','Σύνολο ΦΠΑ','Συνολική Αξία','Σειρά Παραστατικού','ΑΑ Παραστατικού','Ημερομηνία Έκδοσης','Μοναδικός Αριθμός Καταχώρησης Παραστατικού','Σχόλια','Παρατηρήσεις'].map(fold));
  const evidence=[];
  for(const t of tables){
    const header=t.rows.findIndex(itemLayout);
    if(header>=0){
      // Emit the existing 20-column evidence so deployed verifiers can
      // independently check the same amounts and PDF after a Reader update.
      const layout=itemLayout(t.rows[header]);
      evidence.push({rows:[
        {cells:itemCells(t.rows[header],layout,true)},
        ...t.rows.slice(header+1).map(r=>({cells:itemCells(r,layout)}))
      ]});
    }
    let sec=t.section||'';
    const generalRows=[], issuerRows=[];
    for(const r of t.rows){
      if(!r.nested&&!r.unsafe&&(r.cells.length===1||(r.cells.length===2&&!val(r.cells[1])))){
        const h=fold(val(r.cells[0]));
        if(h==='στοιχεια εκδοτη')sec='issuer';
        else if(h==='στοιχεια πελατη'||h==='στοιχεια ληπτη')sec='customer';
        else if(h.startsWith('στοιχεια '))sec='';
        continue;
      }
      if(!validRow(r)||r.cells.length!==2)continue;
      const lbl=fold(val(r.cells[0]));
      if(sec==='issuer'&&lbl===fold('Επωνυμία'))issuerRows.push({cells:cells(r)});
      else if(labels.has(lbl))generalRows.push({cells:cells(r)});
    }
    if(issuerRows.length)evidence.push({section:'issuer',rows:issuerRows});
    if(generalRows.length)evidence.push({section:'',rows:generalRows});
  }
  if(new TextEncoder().encode(JSON.stringify(evidence)).length>48*1024)return null;
  const compact=parseImpactTables(evidence);
  if(!compact.ok||JSON.stringify(compact.data)!==JSON.stringify(original.data))return null;
  return evidence;
}
