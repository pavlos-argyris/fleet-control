import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { portalHtml,portalText,portalWithoutSecondUnit,portalWithoutCpvOrSecondUnit } from './fixtures/impact-structured-invoice.mjs';
const require=createRequire(new URL('../cloudflare-worker/package.json',import.meta.url));
const {build}=require('esbuild');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {PDFDocument,StandardFonts}=require('pdf-lib');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-reader-runtime-'));
let runtime,layoutRuntime;
try {
  const bundle=path.join(dir,'reader.mjs');
  await build({
    entryPoints:['cloudflare-worker/hybrid-fleet/reader-runtime.js'],
    outfile:bundle,bundle:true,format:'esm',platform:'neutral',
    minify:true,target:'es2024',
    // No Node libraries or canvas dependencies are available/required for
    // text-only extraction; Workerd must actually instantiate this bundle.
    external:['node:*','@napi-rs/canvas']
  });
  const source=fs.readFileSync(bundle,'utf8');
  const compressed=gzipSync(source).length;
  assert.ok(compressed<3*1024*1024,'Reader bundle exceeds free Worker compressed size');
  runtime=new Miniflare(convertV4MiniflareOptions({
    modules:true,script:source,compatibilityDate:'2026-09-05',
    r2Buckets:['FLEET_DOCUMENTS']
  }));
  const r2=await runtime.getR2Bucket('FLEET_DOCUMENTS');
  const pdf=await PDFDocument.create();
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  for (const [number,label] of [[1,'Invoice number: INV-123'],[2,'Total: 59.00']]){
    const page=pdf.addPage([600,800]);page.drawText(label,{x:40,y:740,font,size:12});
  }
  const bytes=await pdf.save({useObjectStreams:false});
  const sha=createHash('sha256').update(bytes).digest('hex');
  await r2.put('sha256/'+sha,bytes);
  const post=body=>runtime.dispatchFetch('https://fleet-invoice-reader.invalid/read',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const res=await post({qrUrl:'',sourceSha256:sha});
  assert.equal(res.status,200,await res.clone().text());
  const report=await res.json();
  assert.equal(report.documentOrigin,'stored-pdf');
  assert.match(report.rawText,/Invoice number: INV-123/);
  assert.match(report.rawText,/Total: 59\.00/);
  assert.deepEqual(Buffer.from(report.pdfBase64,'base64'),Buffer.from(bytes));
  const invalid=await post({qrUrl:'',sourceSha256:'0'.repeat(64)});
  assert.equal(invalid.status,422);
  const route=await runtime.dispatchFetch('https://public.example/read',{method:'POST',body:'{}'});
  assert.equal(route.status,404);
  // Run the same HTMLRewriter/structural proof in actual Workerd, not a
  // Node-only DOM substitute. A malformed provider table must remain review.
  const layoutBundle=await build({stdin:{contents:`
    import {readImpactTables,compactImpactEvidence,impactPdfProof} from './cloudflare-worker/hybrid-fleet/invoices/impact-layout.js';
    export default {async fetch(request){
      const {html,text}=await request.json();
      const tables=compactImpactEvidence(await readImpactTables(html));
      return Response.json(tables?impactPdfProof(tables,text):{ok:false});
    }};`,resolveDir:process.cwd(),loader:'js'},bundle:true,format:'esm',platform:'neutral',write:false});
  layoutRuntime=new Miniflare(convertV4MiniflareOptions({modules:true,script:layoutBundle.outputFiles[0].text,compatibilityDate:'2026-09-05'}));
  const testLayout=async (html,text)=>await (await layoutRuntime.dispatchFetch('https://fixture.invalid/',{
    method:'POST',body:JSON.stringify({html,text}),headers:{'content-type':'application/json'}
  })).json();
  assert.equal((await testLayout(portalHtml(),portalText)).ok,true);
  assert.equal((await testLayout(portalHtml(portalWithoutSecondUnit()),portalText)).ok,true);
  assert.equal((await testLayout(portalHtml(portalWithoutCpvOrSecondUnit()),portalText)).ok,true);
  assert.equal((await testLayout(portalHtml(),portalText.replace('123456789012345','123456789012346'))).ok,false);
  assert.equal((await testLayout(portalHtml().replace('Σύνολο Φ.Π.Α','Μη έγκυρη στήλη'),portalText)).ok,false);
  console.log('PASS actual Workerd HTMLRewriter and PDF corroboration');
  // Preserve exactly the bytes exercised above; never rebuild after validation.
  if(process.env.FLEET_READER_EXPORT==='1') {
    const out=path.resolve('verification/invoice-reader-bundle');
    fs.mkdirSync(out,{recursive:true});
    const artifact=Buffer.from(source,'utf8');
    const digest=createHash('sha256').update(artifact).digest('hex');
    const commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
    assert.match(commit,/^[a-f0-9]{40}$/);
    fs.writeFileSync(path.join(out,'reader.mjs'),artifact);
    fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({
      format:'fleet-invoice-reader-bundle-v1',commit,sha256:digest,
      bytes:artifact.length,gzipBytes:compressed,compatibilityDate:'2026-09-05',
      privateOnly:true,test:'Workerd PDF extraction + R2 source hash + route guard + HTML structural corroboration'
    },null,2)+'\n');
  }
  console.log('PASS private Workerd reader: pinned PDF.js real multi-page PDF, R2 hash, route guard, gzip bundle bytes='+compressed);
} finally {
  if(layoutRuntime)await layoutRuntime.dispose();
  if(runtime)await runtime.dispose();
  fs.rmSync(dir,{recursive:true,force:true});
}
