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
    ['ΖΧΜ 218',12480,12000],['ΜΚΡ 415',8860,8000],['ΡΝΕ 302',32500,30192],
    ['ΒΚΧ 572',6450,6000],['ΧΝΤ 606',15312,15000],['ΕΖΚ 941',3280,3000],
    ['ΚΡΜ 747',9710,9000],['ΝΕΧ 528',10490,10000],['ΥΝΡ 629',24470,24000],
    ['ΜΡΥ 015',12450,12000],['ΑΒΓ 0154',8300,8000]
  ];
  const staleCheckDate = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const recentDate = new Date(Date.now()-3*86400000).toISOString().slice(0,10);
  const olderDate = new Date(Date.now()-30*86400000).toISOString().slice(0,10);
  const checkDate = new Date().toISOString().slice(0,10);
  const bucket = await runtime.getR2Bucket('FLEET_DOCUMENTS');
  async function putFixturePdf(label) {
    const { pdfBase64, rawText } = await fixtureInvoice(label);
    const bytes = Buffer.from(pdfBase64, 'base64');
    const digest = createHash('sha256').update(bytes).digest('hex');
    await bucket.put('sha256/' + digest, bytes, { sha256: digest, httpMetadata: { contentType: 'application/pdf' } });
    return { sha256: digest, size: bytes.length, rawText };
  }
  const bikeIdByName = new Map();
  let mpySvc1 = '', abgSvc1 = '', abgSvc2 = '';
  for (const [name,km,lastServiceKm] of vehicles) {
    const id = randomUUID();
    bikeIdByName.set(name, id);
    const svcId = randomUUID();
    const history = [{
      id: svcId, type: 'service', km: lastServiceKm, date: recentDate,
      oilChanged: true, tasks: ['Αλλαγή λαδιών', 'Έλεγχος φρένων'], workshop: 'Συνθετικό συνεργείο', cost: '38.50',
      ...(name === 'ΜΡΥ 015' ? {
        majorService: true,
        serviceLifecycle: {
          phase: 'completed',
          sentOn: recentDate,
          receivedOn: recentDate,
          requestedWork: ['Αλλαγή λαδιών', 'Έλεγχος πίσω δισκόπλακας'],
          transferredNotes: [
            { id: 'tn-1', text: 'Αλλαγή λαδιών', createdAt: recentDate + 'T08:00:00Z' },
            { id: 'tn-2', text: 'Έλεγχος πίσω δισκόπλακας', createdAt: recentDate + 'T08:00:00Z' }
          ],
          manualFields: { km: true }
        }
      } : {})
    }];
    let secondSvc = null;
    if (name === 'ΜΡΥ 015' || name === 'ΑΒΓ 0154') {
      const svc2 = randomUUID();
      if (name === 'ΜΡΥ 015') mpySvc1 = svcId;
      else { abgSvc1 = svcId; abgSvc2 = svc2; }
      secondSvc = {
        id: svc2, type: 'service', km: Math.max(0, lastServiceKm - 2000), date: olderDate,
        oilChanged: false, tasks: ['Γενικός έλεγχος'], workshop: 'Συνθετικό συνεργείο', cost: '22.00'
      };
    }
    if (name === 'ΡΝΕ 302') {
      const dMid = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
      const dOld = new Date(Date.now() - 240 * 86400000).toISOString().slice(0, 10);
      history[0].km = 30192;
      history[0].tasks = ['Σιαγώνες φρένων', 'Αλλαγή λαδιών'];
      history[0].workshop = 'ΝΟΥΛΑΣ Ο.Ε.';
      history[0].cost = '45.00';
      const snapRne = await checked(await setup('/fleet-ui/api/sync/bike', { bike: { id, name, lastServiceKm: 30192, intervalKm: 3000, history } }, auth));
      void snapRne;
      for (const [svcDate, svcKm] of [[dMid, 21800], [dOld, 13450]]) {
        const snapRes = await checked(await runtime.dispatchFetch(origin + '/fleet-ui/api/sync/bike?view=history&id=' + id, { headers: auth }));
        const snap = await snapRes.json();
        await checked(await setup('/fleet-ui/api/sync/bike', {
          bike: {
            ...snap.bike,
            history: [...snap.bike.history, {
              id: randomUUID(), type: 'service', km: svcKm, date: svcDate,
              oilChanged: false, tasks: ['Σιαγώνες φρένων'], workshop: 'YAMAHA ΝΟΥΛΑΣ Ο.Ε.', cost: '18.00'
            }]
          }
        }, auth));
      }
      await checked(await setup('/fleet-ui/api/sync/bike', { mileage: { id: randomUUID(), bikeId: id, km: 32500, date: checkDate } }, auth));
      continue;
    }
    await checked(await setup('/fleet-ui/api/sync/bike',{bike:{id,name,lastServiceKm,intervalKm:1000,history}},auth));
    if (secondSvc) {
      const snapRes = await checked(await runtime.dispatchFetch(origin + '/fleet-ui/api/sync/bike?view=history&id=' + id, { headers: auth }));
      const snap = await snapRes.json();
      await checked(await setup('/fleet-ui/api/sync/bike', {
        bike: { ...snap.bike, history: [...snap.bike.history, secondSvc] }
      }, auth));
    }
    if (name === 'ΖΧΜ 218') {
      const snapRes = await checked(await runtime.dispatchFetch(origin + '/fleet-ui/api/sync/bike?view=history&id=' + id, { headers: auth }));
      const snap = await snapRes.json();
      await checked(await setup('/fleet-ui/api/sync/bike', {
        bike: {
          ...snap.bike,
          cloudNotesBasis: JSON.stringify(snap.bike.nextServiceNotes || []),
          nextServiceNotes: [
            { id: randomUUID(), text: 'Έλεγχος πίσω τακάκια', status: 'pending', createdAt: recentDate + 'T09:00:00.000Z', updatedAt: recentDate + 'T09:00:00.000Z', sourceEntryId: '', completedEntryId: '' },
            { id: randomUUID(), text: 'Ρύθμιση ρελαντί', status: 'pending', createdAt: recentDate + 'T09:01:00.000Z', updatedAt: recentDate + 'T09:01:00.000Z', sourceEntryId: '', completedEntryId: '' }
          ]
        }
      }, auth));
    }
    if (name !== 'ΜΡΥ 015') {
      const mileageDate = (name === 'ΧΝΤ 606' || name === 'ΑΒΓ 0154') ? staleCheckDate : checkDate;
      await checked(await setup('/fleet-ui/api/sync/bike',{mileage:{id:randomUUID(),bikeId:id,km,date:mileageDate}},auth));
    }
    if (lifecyclePreview && name === 'ΜΚΡ 415') {
      await checked(await setup('/fleet-ui/api/admin/service-lifecycle',{
        operationId:randomUUID(),action:'plan',bikeId:id,entryId:randomUUID(),revision:0,
        data:{date:checkDate,requestedWork:['Έλεγχος φρένων']}
      },auth));
    }
  }
  // Seed #180 synthetic PDFs (with QR, without QR, multi-PDF) + conflict/processing/dismissed invoice jobs
  const mpyPdf = await putFixturePdf('mpy-oil');
  const abgPdf1 = await putFixturePdf('abg-1');
  const abgPdf2 = await putFixturePdf('abg-2');
  const abgNoQrPdf = await putFixturePdf('abg-noqr');
  const mpyId = bikeIdByName.get('ΜΡΥ 015');
  const abgId = bikeIdByName.get('ΑΒΓ 0154');
  const nowIso = new Date().toISOString();
  // Persist ΜΡΥ 015 serviceLifecycle directly so transferredNotes (confirmed vs unconfirmed) render regardless of lifecycle flag
  const mpySvcRow = await db.prepare("SELECT data FROM fleet_records WHERE kind='service' AND machine_id=? AND record_id=?").bind(mpyId, mpySvc1).first();
  if (mpySvcRow?.data) {
    const mpyData = JSON.parse(mpySvcRow.data);
    mpyData.majorService = true;
    mpyData.serviceLifecycle = {
      phase: 'completed',
      completion: { source: 'manual', at: nowIso },
      sentOn: recentDate,
      receivedOn: recentDate,
      requestedWork: ['Αλλαγή λαδιών', 'Έλεγχος πίσω δισκόπλακας'],
      transferredNotes: [
        { id: randomUUID(), text: 'Αλλαγή λαδιών', createdAt: recentDate + 'T08:00:00.000Z' },
        { id: randomUUID(), text: 'Έλεγχος πίσω δισκόπλακας', createdAt: recentDate + 'T08:00:00.000Z' }
      ],
      manualFields: { km: true, tasks: true, oilChanged: true, majorService: true }
    };
    await db.prepare("UPDATE fleet_records SET data=? WHERE kind='service' AND machine_id=? AND record_id=?")
      .bind(JSON.stringify(mpyData), mpyId, mpySvc1).run();
  }
  const nowIso2 = nowIso;
  void nowIso2;
  const mpyLineItems = [
    'Μεγάλο service',
    'Αλλαγή λαδιών',
    'Λάδι κινητήρα YAMALUBE 10W-40',
    'Φίλτρο λαδιού',
    'Σιαγώνες φρένων',
    'Μπουζί NGK C7HSA',
    'Ελαστικό 2.50–17',
    'Ελαστικό 2.75–17',
    'Αεροθάλαμος',
    'Κάλυμμα μαρσπιέ οδηγού'
  ];
  const mpyRawText = [
    'Στοιχεία Εκδότη',
    'Επωνυμία: ΝΟΥΛΑΣ Ο.Ε.',
    'ΑΦΜ: 099999999',
    'Στοιχεία Πελάτη',
    'Επωνυμία: ΣΥΝΘΕΤΙΚΟΣ ΠΕΛΑΤΗΣ Ο.Ε.',
    'Κωδικός Περιγραφή Ποσότητα Τελικό',
    ...mpyLineItems.map(t => `${t} 1 Τεμάχια 5,00`),
    'Συνολική Αξία: 50,00'
  ].join('\n');
  const invRows = [
    [mpyId, mpySvc1, randomUUID(), {
      name: 'ΤΔΑ-00105.pdf', contentType: 'application/pdf', sha256: mpyPdf.sha256, size: mpyPdf.size,
      reviewedAt: nowIso, qrUrl: 'https://invoice.fixture.invalid/verified/mpy-015',
      supplier: 'ΣΥΝΘΕΤΙΚΟΣ ΠΕΛΑΤΗΣ Ο.Ε.', invoiceNumber: 'ΤΔΑ-105', invoiceDate: recentDate,
      totalAmount: '50.00', workPerformed: mpyLineItems.join('\n'),
      lineItems: mpyLineItems, rawText: mpyRawText
    }],
    [abgId, abgSvc1, randomUUID(), {
      name: 'ΤΔΑ-00201.pdf', contentType: 'application/pdf', sha256: abgPdf1.sha256, size: abgPdf1.size,
      reviewedAt: nowIso, qrUrl: 'https://invoice.fixture.invalid/verified/abg-201',
      supplier: 'ΜΟΤΟ ΚΕΝΤΡΟ ΑΘΗΝΩΝ', invoiceNumber: 'ΤΔΑ-201', invoiceDate: recentDate, totalAmount: '38.50',
      workPerformed: 'Αλλαγή λαδιών\nΈλεγχος φρένων',
      lineItems: ['Αλλαγή λαδιών', 'Έλεγχος φρένων']
    }],
    [abgId, abgSvc1, randomUUID(), {
      name: 'ΤΔΑ-00202.pdf', contentType: 'application/pdf', sha256: abgPdf2.sha256, size: abgPdf2.size,
      reviewedAt: nowIso, supplier: 'ΜΟΤΟ ΚΕΝΤΡΟ ΑΘΗΝΩΝ', invoiceNumber: 'ΤΔΑ-202', invoiceDate: recentDate, totalAmount: '15.00',
      workPerformed: 'Συμπλήρωμα υγρών',
      lineItems: ['Συμπλήρωμα υγρών']
    }],
    [abgId, abgSvc2, randomUUID(), {
      name: 'ΑΠΥ-00199.pdf', contentType: 'application/pdf', sha256: abgNoQrPdf.sha256, size: abgNoQrPdf.size,
      reviewedAt: nowIso, supplier: 'Moto Express', invoiceNumber: 'ΑΠΥ-199', invoiceDate: olderDate, totalAmount: '22.00',
      workPerformed: 'Γενικός έλεγχος\nΦίλτρο αέρα\nΜπουζί NGK CR7HSA',
      lineItems: ['Γενικός έλεγχος', 'Φίλτρο αέρα', 'Μπουζί NGK CR7HSA']
    }]
  ];
  for (const [mId, sId, recId, invData] of invRows) {
    await db.prepare("INSERT INTO fleet_records(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES('invoice',?,?,?,1,0,?)")
      .bind(mId, recId, sId, JSON.stringify(invData)).run();
  }
  const conflictQr = 'https://invoice.fixture.invalid/conflict-180';
  const conflictHash = createHash('sha256').update(conflictQr).digest('hex');
  const queuedQr = 'https://invoice.fixture.invalid/queued-180';
  const queuedHash = createHash('sha256').update(queuedQr).digest('hex');
  const dismissedQr = 'https://invoice.fixture.invalid/dismissed-180';
  const dismissedHash = createHash('sha256').update(dismissedQr).digest('hex');
  const conflictJobId = randomUUID();
  const queuedJobId = randomUUID();
  const dismissedJobId = randomUUID();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','original_target_conflict',1,?)`)
    .bind(conflictJobId, 'fp-conflict-180', abgId, abgSvc2, conflictHash,
      JSON.stringify({ qrUrl: conflictQr, qrValue: conflictQr, name: 'Σύγκρουση-16-11.pdf' }), Date.now()).run();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'queued','',0,?)`)
    .bind(queuedJobId, 'fp-queued-180', mpyId, mpySvc1, queuedHash,
      JSON.stringify({ qrUrl: queuedQr, qrValue: queuedQr, name: 'Ουρά-επεξεργασίας.pdf' }), Date.now()).run();
  await db.prepare(`INSERT INTO fleet_invoice_jobs(operation_id,fingerprint,machine_id,service_id,qr_hash,input,initial_import,status,reason,attempts,available_at)
    VALUES(?,?,?,?,?,?,0,'review','unreadable_qr',1,?)`)
    .bind(dismissedJobId, 'fp-dismissed-180', mpyId, mpySvc1, dismissedHash,
      JSON.stringify({ qrUrl: dismissedQr, qrValue: dismissedQr, name: 'Παλαιό-QR.pdf' }), Date.now() - 86400000).run();
  await db.prepare(`INSERT INTO fleet_invoice_dismissed(job_id,qr_hash,machine_id,service_id,fingerprint,reason,dismissed_at,dismissed_by)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(dismissedJobId, dismissedHash, mpyId, mpySvc1, 'fp-dismissed-180', 'Παλιό διπλότυπο', nowIso, 'Fleet').run();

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
