import { INVOICE_PDF_LIMIT, fetchImpactPdf, renderImpactPortalPdf, validateInvoicePdf } from './impact-reader.js';
import { MAX_INVOICE_TEXT } from '../../src/invoice-extraction.js';
import { readImpactTables, compactImpactEvidence, impactPdfProof, normalizeImpactPdfNumber } from './impact-layout.js';

const MAX_PAGES=20;
const MAX_REQUEST=8192;
const PDF_CHUNK=16384;
const shaPattern=/^[a-f0-9]{64}$/;
class ReaderProblem extends Error {
  constructor(code,status=422) { super(code); this.code=code; this.status=status; }
}
const reply=(body,status=200)=>Response.json(body,{status,headers:{
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'
}});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');

// PDF text is always extracted from the exact validated PDF bytes. Portal
// structural evidence is handled separately and corroborated against this text.
// scanned PDFs, missing glyphs and incomplete fiscal evidence remain review items.
export async function extractInvoicePdfText(pdfjs,bytes) {
  validateInvoicePdf(bytes);
  const task=pdfjs.getDocument({data:bytes.slice(),isEvalSupported:false,disableFontFace:true,
    useSystemFonts:false,useWasm:false,useWorkerFetch:false,stopAtErrors:true});
  try {
    const doc=await task.promise;
    if (!Number.isInteger(doc.numPages)||doc.numPages<1||doc.numPages>MAX_PAGES)
      throw new ReaderProblem('invoice_pdf_page_limit');
    let text='';
    for (let n=1;n<=doc.numPages;n++) {
      const page=await doc.getPage(n);
      try {
        const {items}=await page.getTextContent();
        let row='',lastY=null;
        const flush=()=>{if(row.trim())text+=row.trim()+'\n';row='';lastY=null;};
        for (const item of items) {
          if (typeof item.str!=='string') continue;
          const y=item.transform?.[5];
          if (lastY!==null&&Number.isFinite(y)&&Math.abs(y-lastY)>2) flush();
          if (row&&item.str&&!/\s$/.test(row)&&!/^\s/.test(item.str)) row+=' ';
          row+=item.str;
          if (Number.isFinite(y)) lastY=y;
          if (item.hasEOL) flush();
          if(text.length+row.length>MAX_INVOICE_TEXT)throw new ReaderProblem('invoice_pdf_text_limit');
        }
        flush();
        if(text.length>MAX_INVOICE_TEXT)throw new ReaderProblem('invoice_pdf_text_limit');
      } finally {page.cleanup();}
    }
    if (!text.trim()||text.includes('\ufffd'))throw new ReaderProblem('invoice_pdf_needs_ocr_or_review');
    return text;
  } catch(error) {
    throw error instanceof ReaderProblem?error:new ReaderProblem('invoice_pdf_parse_failed');
  } finally {await task.destroy();}
}

async function sourcePdf(env,sha) {
  const object=await env.FLEET_DOCUMENTS?.get('sha256/'+sha);
  if (!object) throw new ReaderProblem('invoice_source_missing');
  if (!Number.isSafeInteger(object.size)||object.size<1||object.size>INVOICE_PDF_LIMIT)
    throw new ReaderProblem('invoice_pdf_size');
  const bytes=new Uint8Array(await object.arrayBuffer());
  if (bytes.length!==object.size||await hash(bytes)!==sha)throw new ReaderProblem('invoice_source_hash_mismatch');
  return validateInvoicePdf(bytes);
}
function base64(bytes) {
  let binary='';
  for(let offset=0;offset<bytes.length;offset+=PDF_CHUNK)
    binary+=String.fromCharCode(...bytes.subarray(offset,offset+PDF_CHUNK));
  return btoa(binary);
}
async function requestJson(request) {
  const reader=request.body?.getReader();
  if(!reader)throw new ReaderProblem('invalid_invoice_reader_request',400);
  const chunks=[];let total=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();if(done)break;
      total+=value.byteLength;if(total>MAX_REQUEST)throw new ReaderProblem('invalid_invoice_reader_request',400);
      chunks.push(value);
    }
    const bytes=new Uint8Array(total);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } catch(error) {
    await reader.cancel().catch(()=>{});
    throw error instanceof ReaderProblem?error:new ReaderProblem('invalid_invoice_reader_request',400);
  } finally {reader.releaseLock();}
}

// For a private, service-binding-only Worker. Deployment must disable
// workers.dev, preview URLs and public routes. No public reader endpoint.
export function createInvoiceReader({pdfjs,fetcher=fetch,readPortal=readImpactTables}) {
  return {async fetch(request,env) {
    const url=new URL(request.url);
    if(request.method!=='POST'||url.origin!=='https://fleet-invoice-reader.invalid'||url.pathname!=='/read'||url.search)
      return reply({error:'unavailable'},404);
    try {
      const body=await requestJson(request);
      if(!body||Array.isArray(body)||typeof body.qrUrl!=='string'||typeof body.sourceSha256!=='string'||
        Object.keys(body).some(k=>k!=='qrUrl'&&k!=='sourceSha256')||
        (body.sourceSha256&&!shaPattern.test(body.sourceSha256))||(!body.qrUrl&&!body.sourceSha256))
        throw new ReaderProblem('invalid_invoice_reader_request',400);
      let bytes,documentOrigin,portalTables;
      if(body.qrUrl) {
        const source=await fetchImpactPdf(body.qrUrl,{
          fetcher,signal:AbortSignal.any([request.signal,AbortSignal.timeout(12000)]),
          captureHtml:env.FLEET_BROWSER_RENDER_ENABLED==='1'
        });
        if(source instanceof Uint8Array){
          bytes=source;documentOrigin='provider-pdf';
        }else{
          if(request.signal.aborted)throw new ReaderProblem('invoice_browser_unavailable',503);
          try{portalTables=compactImpactEvidence(await readPortal(source.html));}catch{throw new ReaderProblem('invoice_portal_layout_review');}
          if(!portalTables)throw new ReaderProblem('invoice_portal_layout_review');
          bytes=await renderImpactPortalPdf(env.FLEET_BROWSER,source.url);
          documentOrigin='provider-portal-render';
        }
      } else {
        bytes=await sourcePdf(env,body.sourceSha256);
        documentOrigin='stored-pdf';
      }
      let rawText='',readIssue='';
      try { rawText=await extractInvoicePdfText(pdfjs,bytes); }
      catch(error) {
        if (error.code!=='invoice_pdf_needs_ocr_or_review'||documentOrigin==='stored-pdf') throw error;
        readIssue=error.code;
      }
      if(portalTables&&!readIssue){
        let proof=impactPdfProof(portalTables,rawText);
        if(proof.reason==='pdf_fiscal_mismatch'){
          const normalized=normalizeImpactPdfNumber(portalTables,rawText);
          if(normalized!==rawText){
            rawText=normalized;
            proof=impactPdfProof(portalTables,rawText);
          }
        }
        if(!proof.ok)readIssue='invoice_portal_pdf_disagreement';
      }
      return reply({pdfBase64:base64(bytes),rawText,documentOrigin,...(portalTables?{portalTables}:{}),...(readIssue?{readIssue}:{})});
    } catch(error) {
      const known=typeof error?.code==='string'&&/^invoice_[a-z_]+$|^invalid_invoice_reader_request$/.test(error.code);
      return reply({error:known?error.code:'invoice_reader_temporarily_unavailable'},
        known&&[400,422,429,503].includes(error.status)?error.status:503);
    }
  }};
}
