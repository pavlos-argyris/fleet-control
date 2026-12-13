import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { invoiceReconciliationSql, planInvoiceReconciliation } from './hybrid-fleet-invoice-reconcile.mjs';
import { invoiceText } from './fixtures/invoice-layout.mjs';
import { pullMutations } from '../cloudflare-worker/hybrid-fleet/sync/ledger.js';
import { serviceLifecycleView } from '../cloudflare-worker/hybrid-fleet/maintenance/service-lifecycle.js';
import { distinctServiceInvoices } from '../cloudflare-worker/hybrid-fleet/maintenance/service-work.js';
import { restoreFleetWorkspaceChange } from '../server-runtime/fleet-cloud-workspace.js';
import { restoreFleetCloudDocument } from '../server-runtime/fleet-cloud-document.js';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const { JSDOM } = require('jsdom');
const base = 'https://fleet-classic.fixture.invalid';
const recovery = 'A'.repeat(43), pin = '6289';
const pdf = Buffer.from('%PDF-1.4\nSynthetic fixture\n%%EOF').toString('base64');
const secondPdf = Buffer.from('%PDF-1.4\nSecond synthetic fixture\n%%EOF').toString('base64');
const retryPdf = Buffer.from('%PDF-1.4\nRetry synthetic fixture\n%%EOF').toString('base64');
const photoPdf = Buffer.from('%PDF-1.4\nSynthetic photo QR invoice\n%%EOF').toString('base64');
const lifecyclePdf=Buffer.from('%PDF-1.4\nSynthetic lifecycle stored source\n%%EOF');
const lifecycleReport=(name,sequence,options={})=>({
  rawText:invoiceText({number:'ΤΔΑ00002'+sequence,...options})
    .replace('999999999999999','9999999999992'+sequence).replace('Εργασία 1',name),
  pdfBase64:Buffer.from('%PDF-1.4\nSynthetic lifecycle '+sequence+'\n%%EOF').toString('base64')
});
const rawPdf = Buffer.from('%PDF-1.4\nSynthetic manual attachment\n%%EOF');
const unreadPdf = Buffer.from('%PDF-1.4\nSynthetic initially unreadable invoice\n%%EOF');
const photo = Buffer.from([255,216,255,224,0,4,0,0,255,217]);
const digest = value => createHash('sha256').update(value).digest('hex');
const api = '/fleet-ui/api/';
const lifecycleEnabled = !process.argv.includes('--legacy-service');
const pinApi = '/api/fleet-web/v1/';
const assets = path.resolve('.build/fleet-cloud-ui');
const format = { '.css':'text/css', '.js':'application/javascript', '.html':'text/html', '.png':'image/png' };
const asset = request => {
  const file = path.resolve(assets, '.' + new URL(request.url).pathname);
  if (!file.startsWith(assets + path.sep) || !fs.existsSync(file)) return new Response(null, {status:404});
  return new Response(fs.readFileSync(file), {headers:{'Content-Type':format[path.extname(file)]}});
};
execFileSync(process.execPath,['scripts/prepare-fleet-cloud-ui.mjs'],{stdio:'inherit'});
const fleetRoot = 'cloudflare-worker/hybrid-fleet/';
const uiRoot = fleetRoot + 'ui/';
const entry = fleetRoot + 'worker.js';
const code = await build({ entryPoints:[entry], metafile:true, write:false, bundle:true, format:'esm', platform:'neutral' });
for (const [file, module] of Object.entries(code.metafile.inputs)) {
  if (!file.startsWith(fleetRoot) || file === entry || file.startsWith(uiRoot)) continue;
  assert.ok(module.imports.every(dependency => !dependency.path.startsWith(uiRoot)),
    file + ' must access Fleet data through its domain interfaces');
}
let lifecycleReaderEntered, lifecycleReaderResume;
let invoiceReads = 0, retryReads = 0, batchReads = 0, unreadReads = 0, automaticKm='8800';
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules:true, script:code.outputFiles[0].text, compatibilityDate:'2026-09-05',
  d1Databases:{ FLEET_DB:'classic-ui-fixture', ANDROID_DB:'classic-android-fixture' }, r2Buckets:['FLEET_DOCUMENTS'],
  bindings:{
    FLEET_REHEARSAL_ENABLED:'1', FLEET_WEB_READ_ENABLED:'1', FLEET_CLASSIC_UI:'1',
    FLEET_WORKSPACE_SCHEMA:'1', FLEET_WORKSPACE_AUTHORITY:'1', FLEET_WORKSPACE_MAINTENANCE:'1',
    FLEET_WORKSPACE_DOCUMENTS:'1', FLEET_SERVICE_LIFECYCLE:lifecycleEnabled?'1':'0', FLEET_INITIAL_TRANSFER_MEDIA_BYTES:'64000000',
    FLEET_INVOICE_PROCESSING:'1', FLEET_INVOICE_HOSTS:'invoice.fixture.invalid',
    FLEET_RECOVERY_CREDENTIAL_SHA256:digest(recovery), FLEET_PIN_PEPPER:'synthetic-fixture-pepper-'.repeat(3)
  },
  serviceBindings:{
    FLEET_CLASSIC_ASSETS:asset,
    FLEET_INVOICE_READER:async request => {
      const {qrUrl,sourceSha256}=await request.json();
      if (sourceSha256===digest(rawPdf)) return Response.json({error:'invoice_pdf_needs_ocr_or_review'},{status:422});
      if (qrUrl.endsWith('/unread')) {
        const pdfBase64=unreadPdf.toString('base64');
        if (++unreadReads===1) return Response.json({pdfBase64,rawText:'',documentOrigin:'provider-pdf',readIssue:'invoice_pdf_needs_ocr_or_review'});
        const result=lifecycleReport('Εργασία 1','12',{plate:'ΖΧΖ 555',km:'9130'});
        return Response.json({...result,pdfBase64,documentOrigin:'provider-pdf'});
      }
      if (qrUrl.endsWith('/explicit-overrides-legacy')) return Response.json(lifecycleReport('Εργασία 1','13',
        {plate:'ΖΧΖ 555',km:'9130'}));
      if (sourceSha256===digest(lifecyclePdf)) {
        const result=lifecycleReport('Εργασία αλλαγής λαδιών','01');
        result.rawText=result.rawText.replace('Εργασία 3 1,00','Επισκευή φρένου 2,00')
          .replace('Εργασία 4 1,00','Επισκευή φρένου 1,00');
        return Response.json({...result,pdfBase64:lifecyclePdf.toString('base64'),documentOrigin:'stored-pdf'});
      }
      if (qrUrl.endsWith('/lifecycle-materials')) {
        await new Promise(resolve=>{
          lifecycleReaderResume=resolve;
          lifecycleReaderEntered();
        });
        return Response.json(lifecycleReport('Λάδι κινητήρα','02'));
      }
      if (qrUrl.endsWith('/lifecycle-more')) return Response.json(lifecycleReport('Αλλαγή λαδιών','03'));
      if (qrUrl.endsWith('/lifecycle-ambiguous')) return Response.json(lifecycleReport('Εργασία 1','04',
        {plate:'ΖΧΖ 555',km:'9130',date:'05/12/2026'}));
      if (!qrUrl && sourceSha256) return Response.json({
        rawText:invoiceText({number:'ΤΔΑ0000180'}).replace('999999999999999','999999999999980'),
        pdfBase64:Buffer.from('%PDF-1.4\nStored batch document\n%%EOF').toString('base64'),documentOrigin:'stored-pdf'
      });
      if(qrUrl.endsWith('/batch')) {
        if (++batchReads===1) return Response.json({error:'invoice_reader_needs_review'},{status:422});
        return Response.json({
          rawText:invoiceText({number:'ΤΔΑ0000181'}).replace('999999999999999','999999999999981'),
          pdfBase64:Buffer.from('%PDF-1.4\nBatch QR invoice\n%%EOF').toString('base64')
        });
      }
      if(qrUrl.endsWith('/automatic')) return Response.json({
        rawText:invoiceText({number:'ΤΔΑ0000182',plate:'ΑΑΑ 111',km:automaticKm,date:'02/12/2026'}).replace('999999999999999','999999999999982'),
        pdfBase64:Buffer.from('%PDF-1.4\nAutomatic QR invoice\n%%EOF').toString('base64')
      });
      assert.match(qrUrl,/^https:\/\/invoice\.fixture\.invalid\/(one|two|retry|photo)$/);
      invoiceReads++;
      if (qrUrl.endsWith('/photo')) {
        assert.equal(sourceSha256,digest(photo));
        return Response.json({
          rawText:invoiceText({plate:'ΑΑΑ 111',km:'8700',number:'ΤΔΑ0000126'}).replace('999999999999999','999999999999996'),
          pdfBase64:photoPdf
        });
      }
      if (qrUrl.endsWith('/retry')) {
        if (++retryReads===1) return Response.json({ error:'synthetic_reader_needs_review' },{status:422});
        return Response.json({
          rawText:invoiceText({plate:'ΑΑΑ 111',km:'8700',number:'ΤΔΑ0000125'}).replace('999999999999999','999999999999997'),
          pdfBase64:retryPdf
        });
      }
      if (qrUrl.endsWith('/two')) return Response.json({
        rawText:invoiceText({plate:'ΑΑΑ 111',km:'8700',number:'ΤΔΑ0000124'}).replace('999999999999999','999999999999998'),
        pdfBase64:secondPdf
      });
      return Response.json({ rawText:invoiceText({plate:'ΑΑΑ 111',km:'8700'}), pdfBase64:pdf });
    }
  }
}));

const cookiesFor = response => response.headers.getSetCookie().map(value=>value.split(';')[0]).filter(value=>!value.endsWith('='));
async function reply(response, expected) {
  const data = await response.json();
  assert.equal(response.status,expected,JSON.stringify(data));
  return data;
}

let browser, browserPage, browserCsrf;
try {
  const db = await runtime.getD1Database('FLEET_DB');
  for (const file of fs.readdirSync('cloudflare-worker/hybrid-fleet/migrations').sort()) {
    const sql = fs.readFileSync('cloudflare-worker/hybrid-fleet/migrations/'+file,'utf8').replace(/^--.*$/gm,'');
    const trigger = sql.indexOf('CREATE TRIGGER');
    const statements = (trigger===-1?sql:sql.slice(0,trigger)).split(';').filter(statement=>statement.trim());
    if (trigger!==-1) statements.push(sql.slice(trigger));
    await db.batch(statements.map(statement=>db.prepare(statement)));
  }
  // This fixture has no Android origin. Its database models the state after
  // the existing, separately tested authenticated authority handoff.
  await db.prepare(`INSERT INTO fleet_workspace_authority
    SELECT 1,epoch,'fixture-owner',0,0,0,1 FROM fleet_rehearsal_state`).run();
  await db.prepare("INSERT INTO fleet_invoice_stage VALUES(1,'synthetic',0,1)").run();

  const request = (route,{body,cookie,csrf}={}) => runtime.dispatchFetch(base+route,{
    method:body?'POST':'GET',headers:{
      ...(cookie?{Cookie:cookie}:{}), ...(csrf?{'X-Fleet-CSRF':csrf}:{}),
      ...(body?{Origin:base,'Content-Type':'application/json'}:{})
    },body:body?JSON.stringify(body):undefined
  });
  assert.equal((await request(api+'sync?view=cards')).status,401);
  assert.equal((await request(api+'admin/employees')).status,404);
  const enrolled = await request(pinApi+'enroll',{body:{pin,recoveryCredential:recovery}});
  assert.equal(enrolled.status,200);
  const login = await request(pinApi+'login',{body:{pin}});
  const cookie = cookiesFor(login).join('; ');
  assert.equal(cookie.startsWith('__Host-fleetSession='),true);
  const { csrf } = await reply(login,200);
  const get = name => request(api+name,{cookie});
  const post = (name,body) => request(api+name,{cookie,csrf,body});
  const upload = async (bikeId,entryId,bytes,mime,name,token=csrf) => {
    const form=new FormData();
    form.append('bikeId',bikeId);
    form.append('entryId',entryId);
    form.append('uploadId',randomUUID());
    form.append('file',new Blob([bytes],{type:mime}),name);
    const formRequest=new Request(base+api+'service-documents',{method:'POST',body:form});
    return runtime.dispatchFetch(formRequest.url,{method:'POST',headers:{
      Cookie:cookie,Origin:base,'X-Fleet-CSRF':token,'Content-Type':formRequest.headers.get('Content-Type')
    },body:await formRequest.arrayBuffer()});
  };
  const bikeId = randomUUID(), initialId = randomUUID(), serviceId = randomUUID();
  const initial = {id:initialId,type:'service',km:8000,date:'2026-11-27',oilChanged:true,tasks:['Αρχική ένδειξη αλλαγής λαδιών']};
  const newBike = {id:bikeId,name:'ΑΑΑ 111',intervalKm:1000,lastServiceKm:8000,cloudRevision:0,history:[initial]};
  assert.equal((await request(api+'sync/bike',{cookie,body:{bike:newBike}})).status,403);
  const saved = await reply(await post('sync/bike',{bike:newBike}),200);
  assert.deepEqual(await reply(await get('sync?view=cards&sinceVersion='+saved.version),200),
    {unchanged:true,version:saved.version});
  assert.equal((await reply(await post('sync/bike',{bike:newBike}),200)).version,saved.version);
  assert.equal(saved.bike.history[0].id,initialId);
  assert.equal(saved.bike.history[0].lifecycle,null);
  assert.equal(saved.bike.history[0].receivedOn,'');
  assert.equal(saved.bike.lastServiceKm,8000);
  const historyView = 'sync/bike?view=history&id='+bikeId;
  const { bike } = await reply(await get(historyView),200);
  const mileage = {id:randomUUID(),bikeId,km:8840,date:'2026-12-01'};
  const check = await reply(await post('sync/bike',{mileage}),200);
  assert.equal(check.entry.id,mileage.id);
  assert.equal(check.card.currentKm,8840);
  const service = {id:serviceId,type:'service',km:8800,date:'2026-12-02',oilChanged:true,tasks:['Αλλαγή λαδιών']};
  await reply(await post('sync/bike',{bike:{...bike,history:[service]}}),409);
  await reply(await post('sync/bike',{bike:{...bike,cloudRevision:check.card.cloudRevision,history:[service]}}),200);
  let beforeDisabledInvoice;
  if (!lifecycleEnabled) {
    const previousLifecycle=JSON.stringify({phase:'in_workshop',sentOn:service.date,receivedOn:'',requestedWork:['Έλεγχος φρένων']});
    await db.prepare("UPDATE fleet_records SET data=json_set(data,'$.serviceLifecycle',json(?)) WHERE kind='service' AND record_id=?")
      .bind(previousLifecycle,serviceId).run();
    beforeDisabledInvoice=await db.prepare("SELECT revision,data FROM fleet_records WHERE kind='service' AND record_id=?").bind(serviceId).first();
  }
  const scan = {bikeId,entryId:serviceId,value:'https://invoice.fixture.invalid/one',targetedOperationId:randomUUID()};
  const queued = await reply(await post('service-documents/import-targeted-qr',scan),200);
  assert.ok(queued.queued);
  assert.equal((await reply(await post('service-documents/import-targeted-qr',scan),200)).jobId,queued.jobId);
  assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * * *'})).outcome,'ok');
  const complete = await reply(await get('service-documents/jobs/'+queued.jobId),200);
  assert.equal(complete.status,'completed');
  const legacyRestartPath='admin/service-documents/restart';
  const oldId=randomUUID();
  const recovered=await reply(await post(legacyRestartPath,{jobId:oldId,bikeId,entryId:serviceId,qrUrl:scan.value}),200);
  assert.equal(recovered.jobId,queued.jobId);
  assert.equal(recovered.documentId,complete.documentId);
  await reply(await post(legacyRestartPath,{jobId:oldId,bikeId,entryId:initialId,qrUrl:scan.value}),404);
  if (beforeDisabledInvoice) {
    const after=await db.prepare("SELECT revision,data FROM fleet_records WHERE kind='service' AND record_id=?").bind(serviceId).first();
    assert.deepEqual(after,beforeDisabledInvoice,'With lifecycle disabled, a verified QR cannot change existing service state');
  }
  const alleged={sha256:'a'.repeat(64),reviewedAt:'2026-12-11T12:00:00Z',totalAmount:'10,00',lineItems:['Αλλαγή λαδιών']};
  const disputed=distinctServiceInvoices([
    {record_id:'disputed-one',data:JSON.stringify(alleged)},
    {record_id:'disputed-two',data:JSON.stringify({...alleged,totalAmount:'20,00'})}
  ]);
  const disputedView=serviceLifecycleView({serviceLifecycle:{phase:'received'}},disputed);
  assert.equal(disputedView.invoices[0].reviewRequired,true);
  assert.equal(disputedView.lifecycle,'received');
  assert.equal(disputedView.completion,undefined);
  const previouslyCompleted={phase:'received',completion:{source:'invoice',invoiceId:'disputed-two',at:alleged.reviewedAt}};
  assert.equal(serviceLifecycleView({serviceLifecycle:previouslyCompleted},disputed).lifecycle,'received');
  const manuallyCompleted={...previouslyCompleted,completion:{source:'manual',at:alleged.reviewedAt}};
  assert.equal(serviceLifecycleView({serviceLifecycle:manuallyCompleted},disputed).lifecycle,'completed');

  const already = await reply(await post('service-documents/import-targeted-qr',{...scan,targetedOperationId:randomUUID()}),200);
  assert.equal(already.attachment.key,complete.attachment.key);
  await reply(await post('service-documents/import-targeted-qr',{...scan,entryId:initialId,targetedOperationId:randomUUID()}),409);
  const restored = await reply(await get(historyView),200);
  const legacyInvoiced=restored.bike.history.find(entry=>entry.id===serviceId);
  assert.equal(legacyInvoiced.attachments[0].key,complete.attachment.key);
  assert.equal(legacyInvoiced.lifecycle,'completed');
  assert.equal(legacyInvoiced.receivedOn,'');
  assert.equal(restored.bike.history.find(entry=>entry.id===initialId).attachments.length,0);
  const invoiceList = await reply(await get('admin/service-documents?paged=1'),200);
  assert.equal(invoiceList.documents[0].entryId,serviceId);
  assert.equal(invoiceList.documents[0].status,'confirmed');
  const file = 'service-documents/'+complete.attachment.key.split('/').map(encodeURIComponent).join('/');
  assert.equal((await request(api+file)).status,401);
  const document = await get(file);
  assert.equal(Buffer.from(await document.arrayBuffer()).toString('base64'),pdf);
  assert.equal(invoiceReads,1);
  const historyEdit = 'admin/fleet/'+bikeId+'/history/'+serviceId+'/edit';
  const entryRevision = restored.bike.history.find(entry=>entry.id===serviceId).cloudRevision;
  const correction = {km:8810,date:service.date,tasks:service.tasks,oilChanged:true,
    cloudRevision:entryRevision,cloudMachineRevision:restored.bike.cloudRevision};
  await reply(await post(historyEdit,{...correction,cloudMachineRevision:correction.cloudMachineRevision-1}),409);
  assert.equal((await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===serviceId).km,8800);

  const appointmentRoute = 'admin/service-appointments';
  const planned = { action:'create',id:randomUUID(),bikeId,date:'2026-12-03',tasks:['Αλλαγή φίλτρου'],notes:'Συνθετικό ραντεβού' };
  assert.equal((await request(api+appointmentRoute,{cookie,body:planned})).status,403);
  const appointment = await reply(await post(appointmentRoute,planned),200);
  assert.equal(appointment.appointment.status,'planned');
  assert.equal(appointment.bike.currentKm,restored.bike.currentKm);
  assert.equal((await reply(await post(appointmentRoute,planned),200)).version,appointment.version);
  const planEdit = { ...planned,action:'edit',date:'2026-12-04',expectedUpdatedAt:appointment.appointment.updatedAt };
  const rescheduled = await reply(await post(appointmentRoute,planEdit),200);
  assert.equal(rescheduled.appointment.status,'planned');
  assert.equal(rescheduled.appointment.date,planEdit.date);
  const finishPlan = { ...planned,action:'complete',confirm:true,km:8830,oilChanged:false,majorService:false,
    expectedUpdatedAt:rescheduled.appointment.updatedAt,expectedBikeUpdatedAt:rescheduled.bike.updatedAt };
  await reply(await post(appointmentRoute,{...finishPlan,expectedBikeUpdatedAt:appointment.bike.updatedAt}),409);
  const donePlan = await reply(await post(appointmentRoute,finishPlan),200);
  assert.equal(donePlan.appointment.status,'completed');
  assert.equal(donePlan.bike.history.find(entry=>entry.id===donePlan.entryId)?.appointmentId,planned.id);
  assert.equal((await reply(await post(appointmentRoute,finishPlan),200)).entryId,donePlan.entryId);
  assert.equal((await reply(await get(appointmentRoute),200)).bikes[0].appointments[0].completedEntryId,donePlan.entryId);
  const otherPlan = await reply(await post(appointmentRoute,{...planned,id:randomUUID()}),200);
  const cancelled = await reply(await post(appointmentRoute,{action:'cancel',id:otherPlan.appointment.id,bikeId,
    expectedUpdatedAt:otherPlan.appointment.updatedAt}),200);
  assert.equal(cancelled.appointment.status,'cancelled');
  assert.equal(cancelled.bike.history.length,donePlan.bike.history.length);

  const shell = await request('/');
  assert.equal(shell.status,200);
  assert.match(shell.headers.get('Content-Security-Policy'),/connect-src 'self'/);
  const dom = new JSDOM(await shell.text(),{url:base,runScripts:'outside-only',pretendToBeVisual:true});
  const observers=[];
  try {
    const w=dom.window;
    w.fetch=(url,options={})=>runtime.dispatchFetch(new URL(url,base),{
      ...options, headers:{...options.headers,Cookie:cookie,Origin:base}
    });
    w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
    w.TextEncoder=TextEncoder;
    w.TextDecoder=TextDecoder;
    w.MutationObserver=class extends w.MutationObserver {
      constructor(callback) { super(callback); observers.push(this); }
    };
    for (const script of w.document.querySelectorAll('script[src]')) {
      w.eval(await asset({url:script.src}).text());
    }
    for (let attempt=0;attempt<80&&!w.document.querySelector('.bike-card');attempt++)
      await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(w.document.querySelector('#bikeCount').textContent,'1');
    assert.ok(w.document.querySelector('.bike-card'));
    assert.ok(w.document.getElementById('detailServiceButton'));
    assert.ok(w.document.getElementById('openQuickCheckButton'));
  } finally {
    for (const observer of observers) observer.disconnect();
    dom.window.close();
  }
  console.log('PASS original Fleet DOM and Cloudflare Worker: cards, mileage, history, replay, invoice-to-service link, file and route isolation with Android blocked.');

  if (!process.argv.includes('--worker-only')) {
  browser = await chromium.launch({headless:true,executablePath:process.env.FLEET_CHROMIUM||undefined,args:['--no-sandbox']});
  const context = await browser.newContext({viewport:{width:390,height:900},locale:'el-GR'});
  // Fresh browser context: the PIN must be sufficient on first visit.
  const unexpected = [];
  await context.route('**/*',async route=>{
    const req = route.request(), url = new URL(req.url());
    if (url.origin!==base) { unexpected.push(url.origin); return route.abort(); }
    const response = url.pathname.startsWith('/fleet-ui/') && !url.pathname.startsWith(api)
      ? asset({url:req.url()})
      : await runtime.dispatchFetch(req.url(),{
        method:req.method(), headers:await req.allHeaders(), body:req.postDataBuffer()
      });
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  const page = browserPage = await context.newPage();
  const jsErrors = [];
  page.on('pageerror',error=>jsErrors.push(error.message));
  await page.goto(base);
  const immutableAssetUrls = await page.locator('script[src^="/fleet-ui/assets/"],link[href^="/fleet-ui/assets/"]')
    .evaluateAll(nodes => nodes.map(node => node.getAttribute('src') || node.getAttribute('href')));
  assert.ok(immutableAssetUrls.length > 0);
  assert.ok(immutableAssetUrls.every(url => /\?build=[0-9a-f]{40}$/.test(url)),
    'Cloudflare UI static assets must use the exact build id to bypass stale immutable browser caches');
  await page.locator('#unlockDialog[open]').waitFor();
  assert(await page.locator('#cloudFleetShell').isHidden());
  await page.locator('#unlockPin').fill(pin);
  const browserLogin=page.waitForResponse(response=>response.url()===base+pinApi+'login');
  await page.getByRole('button',{name:'Σύνδεση',exact:true}).click();
  browserCsrf=(await (await browserLogin).json()).csrf;
  await page.locator('#bikeList .bike-card').waitFor();
  assert.equal(await page.evaluate(()=>window.FleetFollowupAdapter?.cloudQueue),true,
    'The packaged independent Cloudflare UI must expose the D1 invoice retry adapter');
  const invoiceStates=await page.evaluate(({legacyInvoiced,qrUrl})=>{
    const model=window.FleetServiceModel;
    const old={...legacyInvoiced,updatedAt:'2026-01-01T00:00:00Z',invoiceData:{qrUrl}};
    const failed={...old,attachments:[],invoiceData:{qrUrl,qrProcessingStatus:'error'}};
    const queued={...old,attachments:[],invoiceData:{qrUrl,qrJobId:'queued-fixture',qrProcessingStatus:'processing'},
      invoiceJobs:[{jobId:'queued-fixture',queueStatus:'queued'}]};
    return [old,failed,queued].map(entry=>{
      const {status,visible,attention}=model.qrDocumentState(entry,Date.parse('2026-12-12T12:00:00Z'));
      return {status,visible,attention};
    });
  },{legacyInvoiced,qrUrl:scan.value});
  assert.deepEqual(invoiceStates,[{status:'completed',visible:false,attention:false},
    {status:'error',visible:true,attention:true},{status:'processing',visible:true,attention:false}]);
  assert.equal(await page.locator('#bikeCount').textContent(),'1');
  assert(await page.getByRole('heading',{name:'Τα μηχανάκια μου'}).isVisible());
  await page.getByRole('button',{name:'Άνοιγμα καρτέλας ΑΑΑ 111'}).click();
  await page.locator('#detailView').waitFor({state:'visible'});
  assert(await page.getByRole('button',{name:'Νέο service'}).isVisible());
  assert(await page.getByRole('button',{name:'Ενημέρωση χλμ.'}).isVisible());
  await page.getByRole('button',{name:'Ενημέρωση χλμ.'}).click();
  await page.locator('#quickCurrentKm').fill('8900');
  const savedMileage = page.waitForResponse(response=>
    response.url()===base+api+'sync/bike' && response.request().method()==='POST' &&
    response.request().postDataJSON()?.mileage?.km===8900
  );
  await page.getByRole('button',{name:'Αποθήκευση ελέγχου'}).click();
  assert.equal((await (await savedMileage).json()).card.currentKm,8900);
  assert.equal((await reply(await get(historyView),200)).bike.currentKm,8900);
  if (await page.locator('#quickCheckView').isVisible()) await page.locator('#quickCheckBackButton').click();
  if (!(await page.locator('#detailView').isVisible())) {
    await page.getByRole('button',{name:'Άνοιγμα καρτέλας ΑΑΑ 111'}).click();
  }
  await page.locator('nav [data-ui-bike-tab="history"]').click();
  await page.locator('[data-edit-history="'+serviceId+'"]').click();
  await page.locator('#historyEntryKm').fill('8810');
  await page.locator('#historyEntrySaveButton').click();
  await page.locator('[data-impact-cancel]').click();
  assert.equal((await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===serviceId).km,8800);
  await page.locator('#historyEntrySaveButton').click();
  const corrected = page.waitForResponse(response=>response.url()===base+api+historyEdit&&response.request().method()==='POST');
  await page.locator('[data-impact-confirm]').click();
  assert.equal((await corrected).status(),200);
  const updated = (await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===serviceId);
  assert.equal(updated.km,8810);
  assert.equal(updated.attachments[0].key,complete.attachment.key);
  await page.locator('nav [data-ui-bike-tab="summary"]').click();
  await page.locator('#nextServiceAdd').fill('Έλεγχος ιμάντα');
  const savedNote = page.waitForResponse(response=>
    response.url()===base+api+'sync/bike' && response.request().method()==='POST' &&
    response.request().postDataJSON()?.bike?.nextServiceNotes?.some(note=>note.text==='Έλεγχος ιμάντα')
  );
  await page.locator('#nextServiceSave').click();
  const noteReply = await savedNote;
  assert.equal(noteReply.status(),200);
  const plannedNote = (await noteReply.json()).bike.nextServiceNotes[0];
  assert.equal(plannedNote.status,'pending');
  const fresh = (await reply(await get(historyView),200)).bike;
  await reply(await post('sync/bike',{bike:{...fresh,history:[],nextServiceNotes:[]}}),400);
  await page.locator('#detailServiceButton').click();
  await page.locator('#serviceKm').fill('8920');
  await page.locator('#serviceNotes').fill('Έλεγχος φρένων');
  await page.locator('[data-next-note-done]').check();
  const savedService = page.waitForResponse(response=>
    response.url()===base+api+'sync/bike' && response.request().method()==='POST' &&
    response.request().postDataJSON()?.bike?.history?.some(entry=>entry.type==='service'&&entry.km===8920)
  );
  await page.locator('#serviceForm button[type=submit].primary-button').click();
  await page.locator('[data-impact-confirm]').click();
  const {bike:afterService} = await (await savedService).json();
  const newService = afterService.history.find(entry=>entry.type==='service'&&entry.km===8920);
  assert.ok(newService?.id);
  const doneNote = afterService.nextServiceNotes.find(note=>note.id===plannedNote.id);
  assert.equal(doneNote.status,'completed');
  assert.equal(doneNote.completedEntryId,newService.id);
  assert.ok(newService.tasks.includes(plannedNote.text));
  await page.locator('nav [data-ui-bike-tab="history"]').click();
  await page.locator('[data-edit-history="'+newService.id+'"]').click();
  await page.locator('#historyEntryInvoiceQrValue').fill('https://invoice.fixture.invalid/two');
  const acceptedQr = page.waitForResponse(response=>response.url()===base+api+'service-documents/import-targeted-qr');
  await page.locator('#saveExistingServiceQr').click();
  const accepted = await (await acceptedQr).json();
  assert.ok(accepted.queued&&accepted.jobId);
  assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * * *'})).outcome,'ok');
  const completed = await reply(await get('service-documents/jobs/'+accepted.jobId),200);
  assert.equal(completed.status,'completed');
  const {bike:afterQr} = await reply(await get(historyView),200);
  assert.equal(afterQr.history.find(entry=>entry.id===newService.id).attachments[0].key,completed.attachment.key);
  assert.equal(afterQr.history.find(entry=>entry.id===serviceId).attachments[0].key,complete.attachment.key);
  assert.equal(invoiceReads,2);
  await page.locator('#historyEntryInvoiceFile').setInputFiles({
    name:'Χειροκίνητο.pdf',mimeType:'application/pdf',buffer:rawPdf
  });
  const submittedFile=page.waitForResponse(response=>response.url()===base+api+'service-documents'&&response.request().method()==='POST');
  await page.locator('#historyEntrySaveButton').click();
  const uploaded=await submittedFile;
  assert.equal(uploaded.status(),200);
  const uploadedKey=(await uploaded.json()).attachment.key;
  const raw=await get('service-documents/'+uploadedKey.split('/').map(encodeURIComponent).join('/'));
  assert.equal(raw.status,200);
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()),rawPdf);
  assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * *'})).outcome,'ok');
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(jsErrors,[]);
  console.log('PASS Chromium original Fleet UI: PIN, mileage, service creation and correction, reminders, targeted QR and attachment links with Android blocked.');
  }
  const retryScan = { ...scan,entryId:initialId,value:'https://invoice.fixture.invalid/retry',targetedOperationId:randomUUID() };
  const retryJob = await reply(await post('service-documents/import-targeted-qr',retryScan),200);
  assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * * *'})).outcome,'ok');
  assert.equal((await reply(await get('service-documents/jobs/'+retryJob.jobId),200)).status,'error');
  const restartPath = 'admin/service-documents/restart';
  const restart = {bikeId,entryId:initialId,jobId:retryJob.jobId,qrUrl:retryScan.value};
  await reply(await post(restartPath,{...restart,entryId:serviceId}),404);
  const requeued = await reply(await post(restartPath,restart),200);
  assert.ok(requeued.queued);
  assert.equal((await reply(await post(restartPath,restart),200)).jobId,retryJob.jobId);
  assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * * *'})).outcome,'ok');
  assert.equal(retryReads,2);
  const invoice = await reply(await post(restartPath,restart),200);
  assert.equal(invoice.status,'completed');
  assert.equal((await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===initialId).attachments[0].key,invoice.attachment.key);
  console.log('PASS Classic Fleet retries the same verified invoice target once and preserves confirmed attachments.');
  await reply(await upload(bikeId,mileage.id,photo,'image/jpeg','photo.jpg'),404);
  await reply(await upload(bikeId,initialId,photo,'application/pdf','photo.pdf'),415);
  await reply(await upload(bikeId,initialId,photo,'image/jpeg','photo.jpg','invalid'),403);
  const originalPhoto=await reply(await upload(bikeId,initialId,photo,'image/jpeg','Πρωτότυπο.jpg'),200);
  assert.equal((await reply(await upload(bikeId,initialId,photo,'image/jpeg','Πρωτότυπο.jpg'),200)).attachment.key,originalPhoto.attachment.key);
  await reply(await upload(bikeId,serviceId,photo,'image/jpeg','Πρωτότυπο.jpg'),409);
  const photoLink = {bikeId,entryId:initialId,value:'https://invoice.fixture.invalid/photo',sourcePhotoKey:originalPhoto.attachment.key};
  await reply(await post('service-documents/import-qr',{...photoLink,entryId:serviceId}),409);
  const photoJob=await reply(await post('service-documents/import-qr',photoLink),200);
  assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * * *'})).outcome,'ok');
  const photoInvoice=await reply(await get('service-documents/jobs/'+photoJob.jobId),200);
  assert.equal(photoInvoice.status,'completed');
  assert.ok(photoInvoice.attachment.sourcePhoto.key);
  const photoDownload=await get('service-documents/'+photoInvoice.attachment.sourcePhoto.key.split('/').map(encodeURIComponent).join('/'));
  assert.equal(photoDownload.status,200);
  assert.deepEqual(Buffer.from(await photoDownload.arrayBuffer()),photo);
  const photosAfter=(await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===initialId).attachments;
  assert.equal(photosAfter.filter(file=>file.id===originalPhoto.attachment.id).length,0);
  assert.equal(photosAfter.filter(file=>file.key===photoInvoice.attachment.key).length,1);
  const androidDb = await runtime.getD1Database('ANDROID_DB');
  await androidDb.batch([
    androidDb.prepare("CREATE TABLE fleet_snapshot(id INTEGER PRIMARY KEY,data TEXT,source TEXT,version INTEGER,updated_at TEXT)"),
    androidDb.prepare("INSERT INTO fleet_snapshot VALUES(1,'{\"bikes\":[]}','android',0,'')"),
    androidDb.prepare("CREATE TABLE vehicle_archives(bike_id TEXT PRIMARY KEY,active INTEGER)"),
    androidDb.prepare("CREATE TABLE vehicle_registry(bike_id TEXT PRIMARY KEY,name TEXT,odometer INTEGER,status TEXT,version INTEGER,updated_at TEXT)"),
    androidDb.prepare("CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,user_id TEXT,action TEXT,response TEXT,created_at TEXT)"),
    androidDb.prepare("CREATE TABLE native_objects(key TEXT PRIMARY KEY,sha256 TEXT,content_type TEXT)"),
    androidDb.prepare("CREATE TABLE audit_log(id TEXT PRIMARY KEY,timestamp TEXT,user_id TEXT,user_name TEXT,role TEXT,action TEXT,object_type TEXT,object_id TEXT,old_value TEXT,new_value TEXT,reason TEXT,ip_address TEXT,device_id TEXT,admin_pin_used INTEGER)")
  ]);
  const { epoch } = await db.prepare('SELECT epoch FROM fleet_rehearsal_state').first();
  let cursor = 0, pageResult;
  const storedDocuments=new Map();
  const native={DB:androidDb,SERVICE_DOCS:{
    put:async (key,file,meta)=>{
      storedDocuments.set(key,meta);
      await androidDb.prepare('INSERT INTO native_objects VALUES(?,?,?)').bind(key,file.sha256,file.type).run();
    }
  }};
  do {
    pageResult = await pullMutations(db,cursor,true);
    for (const change of pageResult.changes) {
      if (change.operationId.startsWith('workspace:')) {
        const replay = JSON.stringify({epoch,change});
        assert.equal((await reply(await restoreFleetWorkspaceChange({DB:androidDb},replay),200)).status,'applied');
        assert.equal((await reply(await restoreFleetWorkspaceChange({DB:androidDb},replay),200)).reused,true);
      }
      if (change.data?.documentOnly) {
        const document=change.data;
        const bytes=document.contentType==='image/jpeg'?photo:rawPdf;
        const file={__file:true,...document,type:document.contentType,
          slice:(start,end)=>new Blob([bytes.subarray(start,end)])};
        const saved=await reply(await restoreFleetCloudDocument(native,epoch,change,file),200);
        assert.equal(saved.document.entryId,change.serviceId);
        assert.equal((await reply(await restoreFleetCloudDocument(native,epoch,change,file),200)).reused,true);
      }
    }
    cursor = pageResult.nextCursor;
  } while (pageResult.hasMore);
  const android = JSON.parse(await androidDb.prepare('SELECT data FROM fleet_snapshot WHERE id=1').first('data')).bikes[0];
  const cloud = (await reply(await get(historyView),200)).bike;
  assert.deepEqual(android.serviceAppointments,cloud.serviceAppointments);
  assert.equal(android.history.find(entry=>entry.id===donePlan.entryId).appointmentId,planned.id);
  assert.deepEqual(android.nextServiceNotes,cloud.nextServiceNotes);
  assert.equal(storedDocuments.size,process.argv.includes('--worker-only')?1:2);
  assert.equal(android.history.find(entry=>entry.id===initialId).attachments[0].name,originalPhoto.attachment.name);
  console.log('PASS Android replay: original attachments, appointments and reminders apply once with their original service links.');

  const archivedId = randomUUID(), trashId = randomUUID(), restoredId = randomUUID();
  const originalBytes = Buffer.from('%PDF-1.4\nOriginal synthetic file\n%%EOF');
  const originalHash = digest(originalBytes);
  const originalKey = 'service-documents/'+bikeId+'/'+initialId+'/Αρχικό αρχείο.pdf';
  const originalDocument = {name:'Αρχικό αρχείο.pdf',contentType:'application/pdf',
    sha256:originalHash,size:originalBytes.length};
  const archiveRows = [
    {kind:'machine-archive',machineId:archivedId,recordId:'',data:{
      machine:{id:archivedId,name:'ΣΥΝΘΕΤΙΚΟ'},active:true,name:'ΣΥΝΘΕΤΙΚΟ',odometer:5100,
      status:'available',archivedAt:'2026-11-15T10:00:00.000Z',reason:'Δοκιμή'
    }},
    {kind:'history-trash',machineId:bikeId,recordId:trashId,data:{
      label:'ΑΑΑ 111',entry:{type:'check',id:randomUUID(),date:'2026-11-15',km:8011},deletedAt:'2026-11-16T10:00:00.000Z'
    }},
    {kind:'history-trash',machineId:bikeId,recordId:restoredId,data:{
      label:'ΑΑΑ 111',entry:{type:'service',id:randomUUID(),date:'2026-11-17',km:8020,
        attachments:[{key:originalKey,name:originalDocument.name}]},
      deletedAt:'2026-11-18T10:00:00.000Z',restoredAt:'2026-11-19T10:00:00.000Z'
    }},
    {kind:'document',machineId:'',recordId:originalKey,data:originalDocument}
  ];
  const archivedBytes = archiveRows.map(row=>Buffer.from(JSON.stringify(row)));
  const archive = Buffer.from(archivedBytes.map(bytes=>bytes.toString()).join('\n')+'\n');
  let start=0;
  const index = archiveRows.map((row,position)=>{
    const bytes=archivedBytes[position], end=start+bytes.length+1;
    const details = row.kind==='machine-archive' ? {archived:true} :
      row.kind==='document' ? {sha256:originalHash,size:originalBytes.length} : {};
    const statement=db.prepare('INSERT INTO fleet_baseline_rows VALUES(?,?,?,?,?,?,?,?)')
      .bind(position+1,row.kind,row.machineId,row.recordId,start,end,digest(bytes),JSON.stringify(details));
    start=end;
    return statement;
  });
  await db.batch([
    db.prepare('INSERT INTO fleet_baseline VALUES(1,?,?,1)').bind(epoch,JSON.stringify({dataBytes:archive.length})),
    db.prepare("INSERT INTO fleet_baseline_projection(id,epoch,state) VALUES(1,?,'verified')").bind(epoch),
    db.prepare("INSERT INTO fleet_baseline_parts VALUES('records',0,?,?,?,?)")
      .bind(digest(archive),archive.length,digest(archive),new Uint8Array(archive)),
    db.prepare("INSERT INTO fleet_baseline_document_links VALUES(?,?,?)").bind(originalKey,bikeId,initialId),
    ...index
  ]);
  assert.equal((await request(api+'admin/vehicles/archived')).status,401);
  assert.deepEqual((await reply(await get('admin/vehicles/archived'),200)).vehicles.map(value=>value.id),[archivedId]);
  assert.deepEqual((await reply(await get('admin/service-trash'),200)).records.map(value=>value.id),[trashId]);
  assert.deepEqual((await reply(await get('admin/service-trash?bikeId='+bikeId+'&restored=1'),200)).records.map(value=>value.id),[restoredId,trashId]);
  assert.equal((await reply(await get('admin/service-trash?bikeId='+archivedId),200)).records.length,0);
  const fallbackFiles = (await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===initialId).attachments;
  const original = fallbackFiles.find(value=>value.id===originalKey);
  assert.equal(original.name,originalDocument.name);
  assert.equal(original.contentType,originalDocument.contentType);
  const documents = await runtime.getR2Bucket('FLEET_DOCUMENTS');
  await documents.put('sha256/'+originalHash,originalBytes,{sha256:originalHash,httpMetadata:{contentType:original.contentType}});
  const originalDownload = original.key.split('/').map(encodeURIComponent).join('/');
  const originalResponse = await get('service-documents/'+originalDownload);
  assert.equal(originalResponse.status,200);
  assert.deepEqual(Buffer.from(await originalResponse.arrayBuffer()),originalBytes);
  const trashPreview = await reply(await get('admin/service-trash?id='+trashId),200);
  assert.equal(trashPreview.impact.kind,'restore');
  assert.equal(trashPreview.impact.entry.km,8011);
  const differentService = await reply(await get('admin/service-trash?id='+restoredId),200);
  assert.deepEqual(differentService.files,[{name:originalDocument.name,available:false}]);
  console.log('PASS original file names, verified document download, archive and service-trash lists after PIN login.');

  const batchPath='admin/service-documents/retry-batch';
  const run=async()=>assert.equal((await (await runtime.getWorker()).scheduled({cron:'* * * * *'})).outcome,'ok');
  const batchScan=await reply(await post('service-documents/import-targeted-qr',{
    bikeId,entryId:initialId,value:'https://invoice.fixture.invalid/batch',targetedOperationId:randomUUID()
  }),200);
  await run();
  const failed=await reply(await get('service-documents/jobs/'+batchScan.jobId+'?history=1'),200);
  assert.equal(failed.queueStatus,'review');
  assert.equal(failed.history[0].reason,'invoice_reader_needs_review');
  const storedBytes=Buffer.from('%PDF-1.4\nStored batch document\n%%EOF');
  const stored=await reply(await upload(bikeId,serviceId,storedBytes,'application/pdf','Επανάληψη.pdf'),200);
  const batch={batchId:randomUUID(),items:[{jobId:batchScan.jobId},{key:stored.attachment.key}]};
  await reply(await request(api+batchPath,{body:batch,cookie}),403);
  await reply(await post(batchPath,{...batch,items:[...batch.items,{key:'invalid'}]}),400);
  assert.equal((await reply(await get(batchPath),200)).batch,null);
  const responses=await Promise.all([post(batchPath,batch),post(batchPath,batch)]);
  const acceptedBatches=await Promise.all(responses.map(response=>reply(response,200)));
  assert.deepEqual(acceptedBatches.map(row=>row.batch.counts.queued),[2,2]);
  assert.equal(acceptedBatches.filter(row=>row.batch.replayed).length,1);
  await reply(await post(batchPath,{...batch,items:[batch.items[0]]}),409);
  // No browser or Android fetch runs the work. Invoking only the cron drains both jobs.
  await Promise.all([run(),run()]);
  await run();
  const done=await reply(await get(batchPath+'?id='+batch.batchId),200);
  assert.deepEqual(done.batch.counts,{queued:0,running:0,completed:2,review:0,deferred:0});
  assert.equal(done.batch.active,false);
  assert.equal(batchReads,2);
  const sameOriginal=await get('service-documents/'+stored.attachment.key.split('/').map(encodeURIComponent).join('/'));
  assert.deepEqual(Buffer.from(await sameOriginal.arrayBuffer()),storedBytes);
  const pdfService=(await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===serviceId);
  assert.equal(pdfService.attachments.filter(file=>file.ocr?.matchAuthority==='original-service-pdf').length,1);
  assert.equal(pdfService.attachments.filter(file=>file.id===stored.attachment.id).length,0);
  automaticKm=String(pdfService.km);
  const automatic=await reply(await post('service-documents/import-qr',{value:'https://invoice.fixture.invalid/automatic'}),200);
  await run();
  const matched=await reply(await get('service-documents/jobs/'+automatic.jobId),200);
  assert.equal(matched.status,'completed',JSON.stringify(matched));
  assert.equal(matched.attachment.ocr.matchAuthority,'unique-plate-mileage-date');
  assert.ok(matched.attachment.key.includes('/'+serviceId+'/'));
  console.log('PASS atomic QR/PDF batch, duplicate ACK replay, CSRF, cron progress, immutable PDF and strict automatic service matching.');

  const unread={...scan,value:'https://invoice.fixture.invalid/unread',targetedOperationId:randomUUID()};
  const unreadJob=await reply(await post('service-documents/import-targeted-qr',unread),200);
  await run();
  const unreadState=await reply(await get('service-documents/jobs/'+unreadJob.jobId+'?history=1'),200);
  assert.equal(unreadState.reason,'invoice_pdf_needs_ocr_or_review');
  const unreadList=await reply(await get('admin/service-documents?paged=1'),200);
  const originalPdf=unreadList.documents.find(row=>row.jobId===unreadJob.jobId);
  assert.ok(originalPdf.key);
  assert.equal(unreadList.documents.filter(row=>row.key===originalPdf.key).length,1);
  const heldPdf=await get('service-documents/'+originalPdf.key.split('/').map(encodeURIComponent).join('/'));
  assert.equal(heldPdf.status,200);
  assert.deepEqual(Buffer.from(await heldPdf.arrayBuffer()),unreadPdf);
  await reply(await post('service-documents/import-targeted-qr',{...unread,entryId:initialId,targetedOperationId:randomUUID()}),409);
  await reply(await post(restartPath,{bikeId,entryId:serviceId,jobId:unreadJob.jobId,qrUrl:unread.value}),200);
  await run();
  const repaired=await reply(await get('service-documents/jobs/'+unreadJob.jobId+'?history=1'),200);
  assert.equal(repaired.status,'completed',JSON.stringify(repaired));
  assert.equal(repaired.attachment.ocr.odometerKm,'9130');
  assert.ok(repaired.history.some(attempt=>attempt.reason==='invoice_pdf_needs_ocr_or_review'));
  const settled=await reply(await get('admin/service-documents?paged=1'),200);
  assert.ok(!settled.documents.some(row=>row.jobId===unreadJob.jobId));

  const legacyQr='https://invoice.fixture.invalid/explicit-overrides-legacy',legacyId=randomUUID();
  const legacyInput={operationId:legacyId,sourceId:legacyId,source:'legacy-operation',explicitId:'',
    machineId:bikeId,serviceId:initialId,qrValue:legacyQr,sourceKey:'',sourceSha256:''};
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,status,reason,available_at,initial_import)
    VALUES(?,?,?,?,?,?,'review','original_target_conflict',?,1)`).bind(legacyId,digest(legacyId),bikeId,initialId,
    digest(legacyQr),JSON.stringify(legacyInput),Date.now()).run();
  const chosen={...scan,value:legacyQr,targetedOperationId:randomUUID()};
  const choices=await Promise.all([post('service-documents/import-targeted-qr',chosen),post('service-documents/import-targeted-qr',chosen)]);
  for (const response of choices) assert.equal((await reply(response,200)).jobId,legacyId);
  assert.deepEqual(JSON.parse(await db.prepare('SELECT input FROM fleet_invoice_jobs WHERE operation_id=?')
    .bind(legacyId).first('input')).priorInput,legacyInput);
  await run();
  const chosenInvoice=await reply(await get('service-documents/jobs/'+legacyId),200);
  assert.equal(chosenInvoice.status,'completed');
  assert.ok(chosenInvoice.attachment.key.includes('/'+serviceId+'/'));
  const savedBeforeLegacy=await reply(await post(restartPath,{bikeId,entryId:serviceId,jobId:legacyId,qrUrl:scan.value}),200);
  assert.equal(savedBeforeLegacy.invoiceId,complete.invoiceId);
  await reply(await post('service-documents/import-targeted-qr',{...chosen,entryId:initialId,targetedOperationId:randomUUID()}),409);

  const fiscalRow=await db.prepare(`SELECT machine_id,service_id,record_id,revision,data FROM fleet_records
    WHERE kind='invoice' AND machine_id=? AND service_id=? AND record_id=?`)
    .bind(bikeId,serviceId,'pdf:'+digest(storedBytes)).first();
  const redundant={...fiscalRow,record_id:'synthetic-duplicate-pdf',data:JSON.stringify({
    ...JSON.parse(fiscalRow.data),targetedOperationId:'',matchAuthority:''
  })};
  const inventory=[{sha256:digest(storedBytes),size:storedBytes.length}];
  const candidate=planInvoiceReconciliation([fiscalRow,redundant],inventory);
  assert.equal(candidate.proposed[0].canonicalId,fiscalRow.record_id);
  assert.equal(candidate.proposed[0].cents.totalAmount,12400);
  assert.equal(planInvoiceReconciliation([fiscalRow,{...redundant,service_id:initialId}],inventory).review[0].reason,'target_conflict');
  assert.equal(planInvoiceReconciliation([fiscalRow,redundant],[]).review[0].reason,'file_unverified');
  const corrected={...redundant,data:JSON.stringify({...JSON.parse(redundant.data),comments:'Χειροκίνητη διόρθωση'})};
  assert.equal(planInvoiceReconciliation([fiscalRow,corrected],inventory).review[0].reason,'protected_fields_conflict');
  await db.prepare(`INSERT INTO fleet_records(kind,machine_id,service_id,record_id,revision,deleted,data)
    VALUES('invoice',?,?,?,?,0,?)`).bind(redundant.machine_id,redundant.service_id,redundant.record_id,redundant.revision,redundant.data).run();
  const sourceCursor=await db.prepare('SELECT MAX(cursor) AS cursor FROM fleet_mutations').first('cursor');
  const plan={...candidate,sourceCursor,planId:'1'.repeat(64),backupSha256:'2'.repeat(64)};
  assert.equal((await db.prepare(invoiceReconciliationSql({...plan,sourceCursor:sourceCursor-1})).run()).meta.changes,0);
  assert.equal((await db.prepare(invoiceReconciliationSql(plan)).run()).meta.changes,1);
  assert.equal((await db.prepare(invoiceReconciliationSql(plan)).run()).meta.changes,0);
  const visible=async()=>((await reply(await get(historyView),200)).bike.history.find(entry=>entry.id===serviceId)).attachments;
  assert.equal((await visible()).some(file=>file.id===redundant.record_id),false);
  assert.equal(await db.prepare("SELECT data FROM fleet_records WHERE kind='invoice' AND record_id=?")
    .bind(redundant.record_id).first('data'),redundant.data);
  await db.prepare("UPDATE fleet_invoice_duplicate_audit SET reversed_at='synthetic-reversal' WHERE plan_id=?").bind(plan.planId).run();
  assert.equal((await visible()).some(file=>file.id===redundant.record_id),true);
  console.log('PASS financial dry-run, file evidence, conflicting service protection, cursor fence and reversible duplicate visibility.');

  if (!lifecycleEnabled) {
    const disabled=await reply(await post('admin/service-lifecycle',{
      operationId:randomUUID(),bikeId,entryId:randomUUID(),revision:0,action:'plan',data:{date:'2026-12-05'}
    }),409);
    assert.equal(disabled.error,'service_lifecycle_unavailable');
    assert.equal((await reply(await get(historyView),200)).canWriteServiceLifecycle,false);
    console.log('PASS the existing Fleet flows and disabled lifecycle writes with the production switch closed.');
  } else {
    const lifecyclePath='admin/service-lifecycle', lifecycleBike=randomUUID(), lifecycleId=randomUUID();
    const addition={...newBike,id:lifecycleBike,name:'ΖΧΖ 555',history:[{...initial,id:randomUUID()}]};
    await reply(await post('sync/bike',{bike:addition}),200);
    const lifecycleHistory='sync/bike?view=history&id='+lifecycleBike;
    const getLifecycle=async id=>{
      const {bike}=await reply(await get(lifecycleHistory),200);
      return {bike,entry:bike.history.find(value=>value.id===id)};
    };
    const command=(action,entryId,revision,data)=>({action,bikeId:lifecycleBike,entryId,revision,data,operationId:randomUUID()});
    const lifecycleWrite=async input=>reply(await post(lifecyclePath,input),200);
    const planService=command('plan',lifecycleId,0,{date:'2026-12-04',requestedWork:['service']});
    await reply(await request(api+lifecyclePath,{body:planService,cookie}),403);
    const planned=await lifecycleWrite(planService);
    assert.equal(planned.entry.lifecycle,'planned');
    assert.equal(planned.entry.km,null);
    assert.deepEqual(planned.entry.requestedWork,['service']);
    assert.deepEqual(planned.entry.confirmedWork,[]);
    assert.equal((await lifecycleWrite(planService)).replayed,true);
    const sendService=command('send',lifecycleId,planned.entry.cloudRevision,
      {date:'2026-12-05',km:9120,requestedWork:['service','Αλλαγή λαδιών']});
    const sent=await lifecycleWrite(sendService);
    assert.equal(sent.entry.lifecycle,'in_workshop');
    assert.equal(sent.entry.receivedOn,'');
    assert.equal((await getLifecycle(lifecycleId)).bike.lastServiceKm,8000);
    await reply(await post(lifecyclePath,{...sendService,operationId:randomUUID()}),409);

    const targeted={bikeId:lifecycleBike,entryId:lifecycleId,value:'https://invoice.fixture.invalid/lifecycle-materials',
      targetedOperationId:randomUUID()};
    const queuedLifecycle=await reply(await post('service-documents/import-targeted-qr',targeted),200);
    const state=async id=>reply(await get('service-documents/jobs/'+id),200);
    assert.equal((await state(queuedLifecycle.jobId)).phase,'pending');
    assert.equal((await getLifecycle(lifecycleId)).entry.lifecycle,'in_workshop');
    const started=new Promise(resolve=>lifecycleReaderEntered=resolve);
    const scheduledRun=run();
    await started;
    try {
      assert.equal((await state(queuedLifecycle.jobId)).phase,'processing');
      assert.equal((await getLifecycle(lifecycleId)).entry.lifecycle,'in_workshop');
      await lifecycleWrite(command('edit',lifecycleId,sent.entry.cloudRevision,{km:9130,notes:'Χειροκίνητη σημείωση'}));
    } finally {
      lifecycleReaderResume();
      await scheduledRun;
    }
    const committed=await state(queuedLifecycle.jobId);
    assert.equal(committed.phase,'success');
    let current=await getLifecycle(lifecycleId);
    assert.equal(current.entry.lifecycle,'completed');
    assert.equal(current.entry.workshopPhase,'in_workshop');
    assert.equal(current.entry.receivedOn,'');
    assert.equal(current.entry.date,'2026-12-05');
    assert.equal(current.entry.km,9130);
    assert.equal(current.entry.notes,'Χειροκίνητη σημείωση');
    assert.equal(current.entry.manualFields.notes,true);
    assert.equal(current.entry.invoiceTotalCents,12400);
    assert.notEqual(current.entry.invoices[0].plate,'ΖΧΖ-555');
    assert.equal(current.entry.invoices[0].invoiceDate,'2026-10-28');
    assert.equal(current.entry.invoices[0].odometerKm,'9000');
    assert.equal(current.entry.invoiceRecordedAt,current.entry.invoices[0].recordedAt);
    assert.equal(current.bike.lastServiceKm,8000);
    assert.equal(current.entry.confirmedWork.some(line=>line.label==='Λάδι κινητήρα'),false);

    const confirmedAgain=await reply(await post('service-documents/import-targeted-qr',{...targeted,targetedOperationId:randomUUID()}),200);
    assert.equal(confirmedAgain.invoiceId,committed.invoiceId);
    assert.equal(confirmedAgain.documentId,committed.documentId);
    assert.equal((await getLifecycle(lifecycleId)).entry.invoiceTotalCents,12400);
    const received=await lifecycleWrite(command('receive',lifecycleId,current.entry.cloudRevision,{date:'2026-12-06'}));
    assert.equal(received.entry.workshopPhase,'received');
    assert.equal(received.entry.receivedOn,'2026-12-06');
    assert.equal(received.entry.lifecycle,'completed');

    const source=await reply(await upload(lifecycleBike,lifecycleId,lifecyclePdf,'application/pdf','Συνθετικό.pdf'),200);
    const retry={batchId:randomUUID(),items:[{key:source.attachment.key}]};
    await reply(await post(batchPath,retry),200);
    await run();
    assert.equal((await reply(await get(batchPath+'?id='+retry.batchId),200)).batch.counts.completed,1);
    await reply(await post(batchPath,retry),200);
    current=await getLifecycle(lifecycleId);
    assert.equal(current.entry.invoices.length,2);
    assert.equal(current.entry.invoiceTotalCents,24800);
    assert.equal(current.bike.lastServiceKm,9130);
    const brakes=current.entry.confirmedWork.filter(line=>line.label==='Επισκευή φρένου');
    assert.equal(brakes.length,2);
    assert.notEqual(brakes[0].id,brakes[1].id);
    assert.deepEqual(brakes.map(line=>line.provenance[0].quantity),['2,00','1,00']);
    const oil=current.entry.confirmedWork.find(line=>line.label==='Αλλαγή λαδιών');
    assert.ok(oil.provenance[0].invoiceId && oil.provenance[0].documentId);
    const correctionCommand=command('edit',lifecycleId,current.entry.cloudRevision,{
      km:9140,oilChanged:false,notes:'Επιβεβαιωμένη διόρθωση',tasks:['Χειροκίνητη εργασία'],
      workCorrections:{[oil.id]:{exclude:true}}
    });
    await lifecycleWrite(correctionCommand);
    const beforeRetry=await getLifecycle(lifecycleId);
    await db.prepare(`CREATE TRIGGER synthetic_invoice_transaction_failure BEFORE INSERT ON fleet_workspace_journal
      WHEN NEW.operation_id IN (SELECT m.operation_id FROM fleet_mutations m
        WHERE m.kind='service' AND m.record_id='${lifecycleId}')
      BEGIN SELECT RAISE(ABORT,'synthetic workspace journal failure'); END`).run();
    const more=await reply(await post('service-documents/import-targeted-qr',
      {...targeted,value:'https://invoice.fixture.invalid/lifecycle-more',targetedOperationId:randomUUID()}),200);
    await run();
    assert.equal((await state(more.jobId)).phase,'pending');
    assert.equal((await getLifecycle(lifecycleId)).entry.invoiceTotalCents,beforeRetry.entry.invoiceTotalCents);
    assert.equal((await getLifecycle(lifecycleId)).entry.cloudRevision,beforeRetry.entry.cloudRevision);
    await db.prepare('DROP TRIGGER synthetic_invoice_transaction_failure').run();
    await db.prepare('UPDATE fleet_invoice_jobs SET available_at=0 WHERE operation_id=?').bind(more.jobId).run();
    await run();
    assert.equal((await state(more.jobId)).phase,'success');
    assert.equal((await lifecycleWrite(correctionCommand)).replayed,true);
    current=await getLifecycle(lifecycleId);
    assert.equal(current.entry.km,9140);
    assert.equal(current.entry.notes,'Επιβεβαιωμένη διόρθωση');
    assert.equal(current.entry.oilChanged,false);
    assert.equal(current.bike.lastServiceKm,8000);
    assert.equal(current.entry.invoiceTotalCents,37200);
    assert.ok(!current.entry.confirmedWork.some(line=>line.id===oil.id));
    assert.ok(current.entry.confirmedWork.some(line=>line.label==='Χειροκίνητη εργασία'&&line.manual));
    assert.equal(current.entry.confirmedWork.filter(line=>line.label==='Αλλαγή λαδιών').length,1);

    const manualId=randomUUID(), otherId=randomUUID();
    const manual=await lifecycleWrite(command('send',manualId,0,{date:'2026-12-05',km:9130,requestedWork:['Μεγάλο service']}));
    const waiting=await lifecycleWrite(command('receive',manualId,manual.entry.cloudRevision,{date:'2026-12-06'}));
    assert.equal(waiting.entry.lifecycle,'received');
    assert.equal(waiting.entry.invoiceRecordedAt,'');
    assert.equal((await getLifecycle(manualId)).bike.hasMajorService,false);
    const manualComplete=await lifecycleWrite(command('complete',manualId,waiting.entry.cloudRevision,{tasks:['Μεγάλο service']}));
    assert.equal(manualComplete.entry.completion.source,'manual');
    assert.equal(manualComplete.entry.invoiceRecordedAt,'');
    assert.equal((await getLifecycle(manualId)).bike.lastMajorServiceKm,9130);
    await lifecycleWrite(command('send',otherId,0,{date:'2026-12-05',km:9130}));
    const ambiguous=await reply(await post('service-documents/import-qr',
      {value:'https://invoice.fixture.invalid/lifecycle-ambiguous'}),200);
    await run();
    const unresolved=await state(ambiguous.jobId);
    assert.equal(unresolved.phase,'failure');
    assert.equal(unresolved.reason,'invoice_matching_ambiguous');
    assert.match(unresolved.message,/μοναδικό service/);
    assert.equal((await getLifecycle(otherId)).entry.lifecycle,'in_workshop');

    const originalSize=current.entry.attachments.find(file=>file.id===committed.invoiceId).size;
    const originalLifecyclePdf=Buffer.from(lifecycleReport('Λάδι κινητήρα','02').pdfBase64,'base64');
    await documents.delete('sha256/'+committed.documentId);
    assert.equal((await state(queuedLifecycle.jobId)).reason,'invoice_document_not_durable');
    assert.equal((await state(queuedLifecycle.jobId)).phase,'failure');
    assert.equal(originalLifecyclePdf.length,originalSize);
    await documents.put('sha256/'+committed.documentId,originalLifecyclePdf,{sha256:committed.documentId,
      httpMetadata:{contentType:'application/pdf'}});

    const replayedLifecycle=await db.prepare(`SELECT m.revision,m.data,j.before_data FROM fleet_mutations m
      JOIN fleet_workspace_journal j ON j.operation_id=m.operation_id WHERE m.kind='service' AND m.machine_id=?
      AND m.record_id=? ORDER BY m.revision`).bind(lifecycleBike,lifecycleId).all();
    assert.equal(replayedLifecycle.results.length,current.entry.cloudRevision);
    for (const [index,row] of replayedLifecycle.results.entries()) {
      assert.equal(row.before_data,index===0?null:replayedLifecycle.results[index-1].data);
    }
    console.log('PASS service lifecycle, independent receipt dates, verified invoice completion, multiple PDFs/QRs, manual corrections and maintenance cycles with Android blocked.');
    if (browserPage) {
      const untouched=await getLifecycle(otherId);
      const update=command('edit',otherId,untouched.entry.cloudRevision,{requestedWork:['Έλεγχος μετάδοσης']});
      const browserResult=await browserPage.evaluate(async ({path,csrf,update,historyPath,jobPath})=>{
        const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Fleet-CSRF':csrf},
          body:JSON.stringify(update)});
        const history=await (await fetch(historyPath)).json();
        const invoice=await (await fetch(jobPath)).json();
        return {status:response.status,entry:(await response.json()).entry,enabled:history.canWriteServiceLifecycle,invoice};
      },{path:api+lifecyclePath,csrf:browserCsrf,update,historyPath:api+lifecycleHistory,
        jobPath:api+'service-documents/jobs/'+queuedLifecycle.jobId});
      assert.equal(browserResult.status,200);
      assert.equal(browserResult.enabled,true);
      assert.deepEqual(browserResult.entry.requestedWork,['Έλεγχος μετάδοσης']);
      assert.deepEqual(browserResult.entry.confirmedWork,[]);
      assert.equal(browserResult.invoice.documentId,committed.documentId);
      assert.equal(browserResult.invoice.phase,'success');
      console.log('PASS Chromium PIN/CSRF browser session against the lifecycle and verified invoice API.');
    }

  }



} finally {
  await browser?.close();
  await runtime.dispose();
}
