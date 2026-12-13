import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { invoiceText } from './fixtures/invoice-layout.mjs';

const require = createRequire(new URL('../cloudflare-worker/package.json',import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');
const { PDFDocument } = require('pdf-lib');
const origin = 'https://fleet-premium.fixture.invalid';
const port = Number(process.env.FLEET_PREVIEW_PORT || 3000);
const lifecyclePreview = process.env.FLEET_PREVIEW_LIFECYCLE === '1';
const browserOrigins = new Set([process.env.FLEET_PREVIEW_ORIGIN].filter(Boolean));
const assetRoot = path.resolve('.build/fleet-cloud-ui');
const previewPin = '6289';
const recovery = 'A'.repeat(43);
const contentTypes = {'.css':'text/css; charset=utf-8','.js':'application/javascript','.html':'text/html; charset=utf-8','.png':'image/png'};
const previewAssets = new Map([
  ['/fleet-preview.js','scripts/fixtures/fleet-premium-preview.js'],
  ['/fleet-preview.css','scripts/fixtures/fleet-premium-preview.css']
]);
const screenshotDirectory = process.env.FLEET_PREVIEW_SCREENSHOTS;
if (screenshotDirectory) {
  for (const file of ['desktop-light.png','mobile-dark.png','mobile-auto.png','service-desktop.png']) {
    previewAssets.set('/screenshots/'+file,path.join(screenshotDirectory,file));
  }
}

async function fixtureInvoice(entry) {
  const number = createHash('sha256').update(entry).digest().readUInt32BE(0).toString().padStart(10,'0');
  const pdf = await PDFDocument.create();
  const fixtureDate = new Date('2026-01-01T00:00:00Z');
  pdf.setCreationDate(fixtureDate);
  pdf.setModificationDate(fixtureDate);
  pdf.addPage([440,220]).drawText('Synthetic Fleet invoice '+number+' - 124.00 EUR',{x:25,y:160,size:16});
  return {
    rawText:invoiceText({count:2,plate:'',km:'',number:'ΤΔΑ'+number}).replace('999999999999999','99999'+number),
    pdfBase64:Buffer.from(await pdf.save()).toString('base64')
  };
}

execFileSync(process.execPath,['scripts/prepare-fleet-cloud-ui.mjs'],{stdio:'inherit'});
async function serveAsset(pathname) {
  const fixture = previewAssets.get(pathname);
  const file = fixture || path.resolve(assetRoot,'.'+pathname);
  if (!fixture && !file.startsWith(assetRoot+path.sep)) return new Response(null,{status:404});
  try {
    let body = await readFile(file);
    if (pathname === '/fleet-ui/index.html') {
      body = body.toString().replace('</head>','<link rel="stylesheet" href="/fleet-preview.css"></head>')
        .replace('</body>','<script src="/fleet-preview.js" defer></script></body>');
    }
    return new Response(body,{headers:{'Content-Type':contentTypes[path.extname(file)],'Cache-Control':'no-store'}});
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error;
    return new Response(null,{status:404});
  }
}

const code = await build({entryPoints:['cloudflare-worker/hybrid-fleet/worker.js'],bundle:true,write:false,format:'esm',platform:'neutral'});
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules:true,script:code.outputFiles[0].text,compatibilityDate:'2026-09-05',
  d1Databases:{FLEET_DB:'premium-ui-fixture'},r2Buckets:['FLEET_DOCUMENTS'],
  bindings:{
    FLEET_REHEARSAL_ENABLED:'1',FLEET_WEB_READ_ENABLED:'1',FLEET_CLASSIC_UI:'1',
    FLEET_WORKSPACE_SCHEMA:'1',FLEET_WORKSPACE_AUTHORITY:'1',FLEET_WORKSPACE_DOCUMENTS:'1',
    FLEET_WORKSPACE_MAINTENANCE:'1',FLEET_INITIAL_TRANSFER_MEDIA_BYTES:'64000000',
    FLEET_SERVICE_LIFECYCLE:lifecyclePreview?'1':'0',
    FLEET_INVOICE_PROCESSING:'1',FLEET_INVOICE_HOSTS:'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256:createHash('sha256').update(recovery).digest('hex'),
    FLEET_PIN_PEPPER:'premium-preview-fixture-pepper-'.repeat(3)
  },
  serviceBindings:{
    FLEET_CLASSIC_ASSETS:request=>serveAsset(new URL(request.url).pathname),
    FLEET_INVOICE_READER:async request=>{
      const {qrUrl} = await request.json();
      // A visible pending/running transition belongs only to this fixture.
      await new Promise(resolve=>setTimeout(resolve,1250));
      const entry = /^https:\/\/invoice\.fixture\.invalid\/verified\/([0-9a-f-]{36})$/.exec(qrUrl || '')?.[1];
      if (!entry) {
        return Response.json({error:'invoice_portal_layout_review'},{status:422});
      }
      return Response.json(await fixtureInvoice(entry));
    }
  }
}));
let server, timer;
try {
  const db = await runtime.getD1Database('FLEET_DB');
  const migrationRoot = 'cloudflare-worker/hybrid-fleet/migrations';
  for (const file of (await readdir(migrationRoot)).sort()) {
    const sql = (await readFile(path.join(migrationRoot,file),'utf8')).replace(/^--.*$/gm,'');
    const trigger = sql.indexOf('CREATE TRIGGER');
    const statements = (trigger===-1?sql:sql.slice(0,trigger)).split(';').filter(value=>value.trim());
    if (trigger!==-1) statements.push(sql.slice(trigger));
    await db.batch(statements.map(value=>db.prepare(value)));
  }
  await db.prepare("INSERT INTO fleet_workspace_authority SELECT 1,epoch,'fixture-owner',0,0,0,1 FROM fleet_rehearsal_state").run();
  await db.prepare("INSERT INTO fleet_invoice_stage VALUES(1,'synthetic',0,1)").run();

  const setup = (route,body,headers={})=>runtime.dispatchFetch(origin+route,{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)
  });
  async function checked(response) {
    if (!response.ok) throw new Error('Fixture request failed '+response.status+' '+await response.text());
    return response;
  }
  await checked(await setup('/api/fleet-web/v1/enroll',{pin:previewPin,recoveryCredential:recovery}));
  const login = await checked(await setup('/api/fleet-web/v1/login',{pin:previewPin}));
  const auth = { Cookie:login.headers.getSetCookie().find(value=>value.startsWith('__Host-fleetSession=')).split(';')[0], 'X-Fleet-CSRF':(await login.json()).csrf };
  const vehicles = [
    ['ΖΧΜ 218',12480,12000],['ΜΚΡ 415',8860,8000],['ΡΝΕ 302',18120,17000],
    ['ΒΚΧ 572',6450,6000],['ΧΝΤ 606',15312,15000],['ΕΖΚ 941',3280,3000],
    ['ΚΡΜ 747',9710,9000],['ΝΕΧ 528',10490,10000],['ΥΝΡ 629',24470,24000]
  ];
  const staleCheckDate = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const recentDate = new Date(Date.now()-3*86400000).toISOString().slice(0,10);
  const checkDate = new Date().toISOString().slice(0,10);
  for (const [name,km,lastServiceKm] of vehicles) {
    const id = randomUUID();
    const history = [{id:randomUUID(),type:'service',km:lastServiceKm,date:recentDate,
      oilChanged:true,tasks:['Αλλαγή λαδιών','Έλεγχος φρένων'],workshop:'Συνθετικό συνεργείο',cost:'38.50'}];
    await checked(await setup('/fleet-ui/api/sync/bike',{bike:{id,name,lastServiceKm,intervalKm:1000,history}},auth));
    const mileageDate = name === 'ΧΝΤ 606' ? staleCheckDate : checkDate;
    await checked(await setup('/fleet-ui/api/sync/bike',{mileage:{id:randomUUID(),bikeId:id,km,date:mileageDate}},auth));
    if (lifecyclePreview && name === 'ΜΚΡ 415') {
      await checked(await setup('/fleet-ui/api/admin/service-lifecycle',{
        operationId:randomUUID(),action:'plan',bikeId:id,entryId:randomUUID(),revision:0,
        data:{date:checkDate,requestedWork:['Έλεγχος φρένων']}
      },auth));
    }
  }

  let processing = false;
  const worker = await runtime.getWorker();
  async function runSyntheticQueue() {
    if (processing) return;
    processing = true;
    try {
      const pending = await db.prepare("SELECT 1 FROM fleet_invoice_jobs WHERE status IN ('queued','running') LIMIT 1").first();
      if (pending) await worker.scheduled({cron:'* * * * *'});
      else {
        clearInterval(timer);
        timer = null;
      }
    }
    catch (error) { console.error('Synthetic queue: '+error.message); }
    finally { processing = false; }
  }

  server = createServer(async (request,response)=>{
    try {
      const target = new URL(request.url,origin);
      const {pathname} = target;
      let result;
      if (previewAssets.has(pathname) || (pathname.startsWith('/fleet-ui/') &&
        !pathname.startsWith('/fleet-ui/api/') && pathname !== '/fleet-ui/' && pathname !== '/fleet-ui/index.html')) {
        result = await serveAsset(pathname);
      } else {
        const headers = new Headers();
        for (const key of ['cookie','content-type','x-fleet-csrf']) {
          if (request.headers[key]) headers.set(key,request.headers[key]);
        }
        if (request.headers.origin && browserOrigins.has(request.headers.origin)) headers.set('Origin',origin);
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > 9*1024*1024) {
            response.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        result = await runtime.dispatchFetch(origin+pathname+target.search,{
          method:request.method,headers,body:chunks.length?Buffer.concat(chunks):undefined
        });
        if (!timer && result.ok && request.method === 'POST' &&
            (pathname.startsWith('/fleet-ui/api/service-documents/') ||
             pathname.startsWith('/fleet-ui/api/admin/service-documents/') || pathname === '/api/fleet-web/v1/scan')) {
          timer = setInterval(runSyntheticQueue,1800);
        }
      }
      const headers = Object.fromEntries(result.headers);
      for (const name of ['connection','transfer-encoding','content-length','content-encoding']) delete headers[name];
      if (result.headers.has('set-cookie')) headers['set-cookie'] = result.headers.getSetCookie();
      response.writeHead(result.status,headers);
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      console.error('Synthetic preview: '+error.message);
      if (!response.headersSent) response.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});
      response.end('Σφάλμα απομονωμένης προεπισκόπησης.');
    }
  });
  await new Promise((resolve,reject)=>server.listen(port,'0.0.0.0',resolve).once('error',reject));
  const activePort = server.address().port;
  browserOrigins.add(`http://localhost:${activePort}`);
  browserOrigins.add(`http://127.0.0.1:${activePort}`);
  console.log(`Synthetic Fleet Preview at port ${activePort}. Fixture PIN: ${previewPin}.`);
} catch (error) {
  clearInterval(timer);
  server?.close();
  await runtime.dispose();
  throw error;
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async ()=>{
  clearInterval(timer);
  server.close();
  await runtime.dispose();
  process.exit(0);
});
