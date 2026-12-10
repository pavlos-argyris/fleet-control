import assert from 'node:assert/strict';
import { fetchImpactPdf, impactUrl, INVOICE_PDF_LIMIT, validateInvoicePdf } from '../cloudflare-worker/hybrid-fleet/invoices/impact-reader.js';
const host='https://einvoice.impact.gr';
const pdf=new TextEncoder().encode('%PDF-1.4\nsynthetic transport fixture\n%%EOF\n');
const response=()=>new Response(pdf,{headers:{'content-type':'application/pdf'}});
assert.equal(impactUrl(host+'/p/example#fragment').href,host+'/p/example');
for (const url of ['http://einvoice.impact.gr/p/x','https://einvoice.impact.gr.evil.example/p/x','https://user@einvoice.impact.gr/p/x','https://einvoice.impact.gr:8443/p/x','https://127.0.0.1/p/x','https://evil.example/']) {
  assert.equal(impactUrl(url),null);
  await assert.rejects(fetchImpactPdf(url,{fetcher:()=>{assert.fail('forbidden request');}}),{code:'invoice_provider_not_allowed'});
}
const calls=[];
assert.deepEqual(await fetchImpactPdf(host+'/p/example',{fetcher:async(url,options)=>{
  calls.push(url);assert.equal(options.redirect,'manual');assert.equal(options.method,'GET');
  return calls.length===1?new Response(null,{status:302,headers:{location:'/pdf/example'}}):response();
}}),pdf);
assert.deepEqual(calls,[host+'/p/example',host+'/pdf/example']);
for (const location of ['https://evil.example/p/x','http://einvoice.impact.gr/p/x','//127.0.0.1/','https://user@einvoice.impact.gr/']) {
  let n=0;
  await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>{n++;return new Response(null,{status:302,headers:{location}})}}),{code:'invoice_redirect_not_allowed'});
  assert.equal(n,1);
}
await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>new Response(null,{status:302,headers:{location:'/p/example'}})}),{code:'invoice_redirect_loop'});
await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>new Response('<html>portal</html>',{headers:{'content-type':'text/html'}})}),{code:'invoice_provider_portal_requires_adapter'});
for (const status of [408,429,500,503]) await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>new Response(null,{status})}),{status:503,code:'invoice_provider_unavailable'});
await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>new Response(null,{status:403})}),{status:422});
await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>{throw new Error('private URL must not leak');}}),{message:'invoice_provider_unavailable',status:503});
await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>new Response(pdf,{headers:{'content-type':'application/pdf','content-length':String(INVOICE_PDF_LIMIT+1)}})}),{code:'invoice_pdf_size'});
await assert.rejects(fetchImpactPdf(host+'/p/example',{fetcher:async()=>new Response(new Uint8Array(INVOICE_PDF_LIMIT+1),{headers:{'content-type':'application/pdf'}})}),{code:'invoice_pdf_size'});
assert.throws(()=>validateInvoicePdf(new TextEncoder().encode('%PDF-1.4 truncated')),{code:'invoice_invalid_pdf'});
assert.throws(()=>validateInvoicePdf(new TextEncoder().encode('<html>%%EOF')),{code:'invoice_invalid_pdf'});
console.log('OK isolated Impact transport: exact HTTPS provider, redirect confinement, bounded download, PDF signature/EOF, portal/manual review, safe retry.');
