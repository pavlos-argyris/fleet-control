// Isolated transport for the verified QR provider. No credentials, logging,
// automatic off-origin redirects, or third-party requests.
// HTML portals are rendered only through the opt-in private Browser Run binding.
const HOST='einvoice.impact.gr';
export const INVOICE_PDF_LIMIT=8*1024*1024;
const MAX_REDIRECTS=3;
const TIMEOUT=12000;
const decoder=new TextDecoder();
class ReaderProblem extends Error {
  constructor(code,status=422) { super(code); this.code=code; this.status=status; }
}
export function impactUrl(value,base) {
  try {
    if (typeof value!=='string'||value.length>4096) return null;
    const url=new URL(value,base);
    if (url.protocol!=='https:'||url.hostname!==HOST||url.port||url.username||url.password) return null;
    url.hash='';
    return url;
  } catch { return null; }
}
async function discard(response) {
  try { await response.body?.cancel(); } catch {}
}
async function boundedBytes(response,limit=INVOICE_PDF_LIMIT,sizeCode='invoice_pdf_size') {
  const size=response.headers.get('content-length');
  if (size!==null&&(!/^\d+$/.test(size)||Number(size)>limit)) {
    await discard(response); throw new ReaderProblem(sizeCode);
  }
  const reader=response.body?.getReader();
  if (!reader) throw new ReaderProblem('invoice_pdf_empty');
  const chunks=[]; let total=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>limit) throw new ReaderProblem(sizeCode);
      chunks.push(value);
    }
    const result=new Uint8Array(total); let offset=0;
    for (const chunk of chunks) {result.set(chunk,offset); offset+=chunk.byteLength;}
    return result;
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw error instanceof ReaderProblem?error:new ReaderProblem('invoice_provider_unavailable',503);
  } finally { reader.releaseLock(); }
}
export function validateInvoicePdf(bytes) {
  if (!(bytes instanceof Uint8Array)||bytes.length>INVOICE_PDF_LIMIT||
      !decoder.decode(bytes.subarray(0,8)).startsWith('%PDF-')||
      !/%%EOF\s*$/.test(decoder.decode(bytes.subarray(Math.max(0,bytes.length-1024)))))
    throw new ReaderProblem('invoice_invalid_pdf');
  return bytes;
}
export async function fetchImpactPdf(qrUrl,{fetcher=fetch,signal=AbortSignal.timeout(TIMEOUT),captureHtml=false}={}) {
  let url=impactUrl(qrUrl);
  if (!url) throw new ReaderProblem('invoice_provider_not_allowed');
  const seen=new Set();
  for (let redirects=0;redirects<=MAX_REDIRECTS;redirects++) {
    if (seen.has(url.href)) throw new ReaderProblem('invoice_redirect_loop');
    seen.add(url.href);
    let response;
    try {
      response=await fetcher(url.href,{method:'GET',redirect:'manual',signal,
        headers:{Accept:'application/pdf, text/html;q=0.5','Cache-Control':'no-cache'}});
    } catch { throw new ReaderProblem('invoice_provider_unavailable',503); }
    if ([301,302,303,307,308].includes(response.status)) {
      const location=response.headers.get('location');
      await discard(response);
      const next=impactUrl(location,url.href);
      if (!next||redirects===MAX_REDIRECTS) throw new ReaderProblem('invoice_redirect_not_allowed');
      url=next;
      continue;
    }
    if (!response.ok) {
      await discard(response);
      if (response.status===408||response.status===429||response.status>=500)
        throw new ReaderProblem('invoice_provider_unavailable',503);
      throw new ReaderProblem('invoice_provider_rejected');
    }
    const mime=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    if (mime==='text/html'&&captureHtml) {
      const htmlBytes=await boundedBytes(response,1024*1024,'invoice_portal_size');
      try {return {html:new TextDecoder('utf-8',{fatal:true}).decode(htmlBytes),url:url.href};}
      catch {throw new ReaderProblem('invoice_portal_encoding');}
    }
    if (mime!=='application/pdf'&&mime!=='application/octet-stream') {
      await discard(response);
      throw new ReaderProblem(mime==='text/html'?'invoice_provider_portal_requires_adapter':'invoice_provider_content_type');
    }
    return validateInvoicePdf(await boundedBytes(response));
  }
  throw new ReaderProblem('invoice_redirect_not_allowed');
}


// The real provider portal contains the invoice in server-rendered HTML.
// Keep JavaScript disabled and allow only HTTPS resources on the same origin.
// A print rendition is not an issuer-signed original PDF; retain its provenance.
export async function renderImpactPortalPdf(browser,qrUrl) {
  const url=impactUrl(qrUrl);
  if (!url) throw new ReaderProblem('invoice_provider_not_allowed');
  if (typeof browser?.quickAction!=='function')
    throw new ReaderProblem('invoice_browser_unavailable',503);
  let response;
  try {
    response=await browser.quickAction('pdf',{
      url:url.href,setJavaScriptEnabled:false,
      allowRequestPattern:['^https://einvoice\\.impact\\.gr/'],
      allowResourceTypes:['document','stylesheet','image','font'],
      gotoOptions:{waitUntil:'load',timeout:12000},
      actionTimeout:10000,
      pdfOptions:{format:'a4',printBackground:true,preferCSSPageSize:true,
        displayHeaderFooter:false,timeout:10000}
    });
  } catch {
    throw new ReaderProblem('invoice_browser_unavailable',503);
  }
  if (!response?.ok) {
    await discard(response||{});
    const status=response?.status;
    if (status===429) throw new ReaderProblem('invoice_browser_quota_deferred',429);
    if (!status||status===408||status>=500)
      throw new ReaderProblem('invoice_browser_unavailable',503);
    throw new ReaderProblem('invoice_browser_rejected');
  }
  const mime=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
  if (mime!=='application/pdf'&&mime!=='application/octet-stream') {
    await discard(response);
    throw new ReaderProblem('invoice_browser_invalid_response');
  }
  return validateInvoicePdf(await boundedBytes(response));
}
