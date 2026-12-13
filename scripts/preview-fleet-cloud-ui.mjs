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
    FLEET_DIGITAL_FOLDER:'1',FLEET_INSURANCE_ENABLED:'1',FLEET_KTEO_ENABLED:'1',
    FLEET_NOTIFICATIONS_ENABLED:'1',FLEET_WEB_PUSH_ENABLED:'1',FLEET_FINANCIALS_ENABLED:'1',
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

  // Seed synthetic #182 Digital Folder, Registration, Insurance, KTEO, Obligations & Purchase fixtures
  const zxmId = bikeIdByName.get('ΖΧΜ 218');
  const xntId = bikeIdByName.get('ΧΝΤ 606');
  const ezkId = bikeIdByName.get('ΕΖΚ 941');
  const rneId = bikeIdByName.get('ΡΝΕ 302');
  const addDaysIso = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

  async function putSyntheticCompliancePdf(lines) {
    const doc = await PDFDocument.create();
    const p = doc.addPage([595, 842]);
    let y = 780;
    for (const ln of lines) {
      p.drawText(ln, { x: 48, y, size: 12 });
      y -= 20;
    }
    return new Uint8Array(await doc.save());
  }

  async function apiFormPost(routePath, fields, pdfBytes, filename) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== null) fd.append(k, String(v));
    }
    if (pdfBytes) fd.append('file', new Blob([pdfBytes], { type: 'application/pdf' }), filename);
    const formReq = new Request(origin + routePath, { method: 'POST', body: fd });
    const res = await runtime.dispatchFetch(origin + routePath, {
      method: 'POST',
      headers: { ...auth, Origin: origin, 'Content-Type': formReq.headers.get('Content-Type') },
      body: await formReq.arrayBuffer()
    });
    return checked(res);
  }

  if (zxmId && xntId && ezkId && rneId) {
    const zxmRegPdf = await putSyntheticCompliancePdf([
      '(A) Registration: ZXM 218',
      '(B) First Registration: 12/05/2023',
      '(D.1) Make: YAMAHA',
      '(D.3) Model: CRYPTON S 115',
      '(E) VIN: JYA98765432100218',
      '(P.1) Capacity: 114 cc',
      '(P.2) Power: 7.0 kW',
      '(P.3) Fuel: PETROL',
      '(R) Color: BLUE',
      '(S.1) Seats: 2',
      '(C.1) Holder: SYNTHETIC FLEET OWNER',
      '(J) Category: L3e'
    ]);
    const zxmRegDoc = await (await apiFormPost('/api/fleet-web/v1/folder/documents', {
      operationId: 'seed-182-zxm-reg-001',
      machineId: zxmId,
      category: 'registration',
      title: 'Άδεια κυκλοφορίας ZXM 218',
      documentDate: '2023-05-12'
    }, zxmRegPdf, 'adeia-zxm218.pdf')).json();

    await checked(await setup(`/api/fleet-web/v1/vehicles/${zxmId}/profile`, {
      operationId: 'seed-182-zxm-prof-02',
      expectedRevision: 0,
      plateOnLicense: 'ΖΧΜ 218',
      make: 'YAMAHA',
      model: 'CRYPTON S 115',
      displacementCc: 114,
      vin: 'JYA98765432100218',
      firstRegistrationDate: '2023-05-12',
      fuel: 'PETROL',
      powerKw: '7.0 kW',
      color: 'BLUE',
      seats: 2,
      holderName: 'SYNTHETIC FLEET OWNER',
      categoryCode: 'L3e',
      registrationDocumentId: zxmRegDoc.document.id,
      fromRegistrationReview: true,
      extractionStatus: 'extracted_confirmed'
    }, auth));

    await checked(await runtime.dispatchFetch(origin + `/api/fleet-web/v1/vehicles/${zxmId}/purchase`, {
      method: 'PUT',
      headers: { ...auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: 'seed-182-zxm-purch-3',
        expectedRevision: 1,
        purchaseCostCents: 225000,
        purchaseDate: '2023-05-12',
        purchaseNotes: 'Συνθετικό κόστος αγοράς'
      })
    }));

    const zxmInsPdf = await putSyntheticCompliancePdf([
      'ERGO INSURANCE', 'Plate: ZXM 218',
      `Start Date: ${addDaysIso(-170)}`, `End Date: ${addDaysIso(10)}`, 'Total: 72.00'
    ]);
    await apiFormPost('/api/fleet-web/v1/insurance', {
      operationId: 'seed-182-zxm-ins-04',
      machineId: zxmId,
      insurer: 'ERGO',
      policyNumber: 'POL-218-A',
      plateOnPolicy: 'ΖΧΜ 218',
      startDate: addDaysIso(-170),
      endDate: addDaysIso(10),
      costCents: 7200
    }, zxmInsPdf, 'ins-zxm218.pdf');

    // Future renewal for ZXM 218
    await apiFormPost('/api/fleet-web/v1/insurance', {
      operationId: 'seed-182-zxm-ins-05',
      machineId: zxmId,
      insurer: 'ERGO',
      policyNumber: 'POL-218-B',
      plateOnPolicy: 'ΖΧΜ 218',
      startDate: addDaysIso(11),
      endDate: addDaysIso(191),
      costCents: 7400
    }, zxmInsPdf, 'ins-zxm218-future.pdf');

    // XNT 606: expired insurance + gap before future policy + overdue KTEO!
    const xntInsPdf = await putSyntheticCompliancePdf([
      'ALLIANZ', 'Plate: XNT 606',
      `Start Date: ${addDaysIso(-200)}`, `End Date: ${addDaysIso(-4)}`, 'Total: 68.00'
    ]);
    await apiFormPost('/api/fleet-web/v1/insurance', {
      operationId: 'seed-182-xnt-ins-06',
      machineId: xntId,
      insurer: 'ALLIANZ',
      policyNumber: 'POL-606-EXP',
      plateOnPolicy: 'ΧΝΤ 606',
      startDate: addDaysIso(-200),
      endDate: addDaysIso(-4),
      costCents: 6800
    }, xntInsPdf, 'ins-xnt606.pdf');

    // ZXM 218: KTEO valid
    await checked(await runtime.dispatchFetch(origin + '/api/fleet-web/v1/kteo/requirement', {
      method: 'PUT',
      headers: { ...auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationId: 'seed-182-zxm-kreq-7', machineId: zxmId, requirementStatus: 'required', reason: '114cc' })
    }));
    const zxmKteoPdf = await putSyntheticCompliancePdf([
      'KTEO ATTIKHS', 'Plate: ZXM 218',
      `Inspection Date: ${addDaysIso(-180)}`, `Next Inspection: ${addDaysIso(185)}`, 'Total: 30.00'
    ]);
    await apiFormPost('/api/fleet-web/v1/kteo', {
      operationId: 'seed-182-zxm-kteo-8',
      machineId: zxmId,
      inspectionDate: addDaysIso(-180),
      nextDueDate: addDaysIso(185),
      stationName: 'ΚΤΕΟ Αττικής',
      certificateNumber: 'KT-218',
      plateOnDocument: 'ΖΧΜ 218',
      costCents: 3000
    }, zxmKteoPdf, 'kteo-zxm218.pdf');

    // XNT 606: KTEO overdue
    await checked(await runtime.dispatchFetch(origin + '/api/fleet-web/v1/kteo/requirement', {
      method: 'PUT',
      headers: { ...auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationId: 'seed-182-xnt-kreq-9', machineId: xntId, requirementStatus: 'required', reason: '125cc' })
    }));
    await apiFormPost('/api/fleet-web/v1/kteo', {
      operationId: 'seed-182-xnt-kteo-10',
      machineId: xntId,
      inspectionDate: addDaysIso(-400),
      nextDueDate: addDaysIso(-5),
      stationName: 'ΚΤΕΟ Πειραιά',
      certificateNumber: 'KT-606',
      plateOnDocument: 'ΧΝΤ 606',
      costCents: 3000
    }, zxmKteoPdf, 'kteo-xnt606.pdf');

    // EZK 941: KTEO not_required
    await checked(await runtime.dispatchFetch(origin + '/api/fleet-web/v1/kteo/requirement', {
      method: 'PUT',
      headers: { ...auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationId: 'seed-182-ezk-kreq-11', machineId: ezkId, requirementStatus: 'not_required', reason: 'Εξαίρεση < 50cc' })
    }));

    // RNE 302: active insurance expiring in 5 days (due_7d)
    await apiFormPost('/api/fleet-web/v1/insurance', {
      operationId: 'seed-182-rne-ins-12',
      machineId: rneId,
      insurer: 'INTERAMERICAN',
      policyNumber: 'POL-302',
      plateOnPolicy: 'ΡΝΕ 302',
      startDate: addDaysIso(-175),
      endDate: addDaysIso(5),
      costCents: 7500
    }, zxmInsPdf, 'ins-rne302.pdf');

    // Add initial odometer reading for ZXM 218 so ZXM 218 has measurable period distance!
    const zxmSnap = await (await runtime.dispatchFetch(origin + '/fleet-ui/api/sync/bike?view=history&id=' + zxmId, { headers: auth })).json();
    await checked(await setup('/fleet-ui/api/sync/bike', {
      bike: {
        ...zxmSnap.bike,
        history: [...zxmSnap.bike.history, {
          id: randomUUID(), type: 'check', km: 6200, date: addDaysIso(-120), notes: 'Αρχική μέτρηση περιόδου'
        }]
      }
    }, auth));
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
