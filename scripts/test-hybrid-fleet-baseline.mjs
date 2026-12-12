import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { recordIdentity } from '../cloudflare-worker/hybrid-fleet/sync/baseline-projection.js';
import { BASELINE_CHUNK_BYTES } from '../cloudflare-worker/hybrid-fleet/sync/baseline.js';
import { INITIAL_TRANSFER_HOST } from '../cloudflare-worker/hybrid-fleet/sync/initial-transfer.js';
import { sha256 } from '../cloudflare-worker/hybrid-fleet/shared/protocol.js';
import { invoiceText } from './fixtures/invoice-layout.mjs';

const require=createRequire(new URL('../cloudflare-worker/package.json',import.meta.url));
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {build}=require('esbuild');
const {JSDOM}=require('jsdom');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-baseline-'));
const api='/api/fleet-sync/v1', fixtureOrigin='https://fleet-baseline-fixture.invalid';
let origin=fixtureOrigin;
const initialCursor=7;
const rw='fixture-baseline-writer.'+'W'.repeat(43), ro='fixture-baseline-reader.'+'R'.repeat(43);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hashChain=items=>items.reduce((chain,hash)=>digest(chain+':'+hash),'0'.repeat(64));
const fileBytes=Buffer.from('Synthetic private photo bytes', 'utf8'), fileSha=digest(fileBytes);
const machineId='Μηχανή / 21',otherId='42',serviceId='712389',deletedId='old-service';
const secondServiceId='second-service';
// Regression: Android history trash uses a machine-scoped recordId within its payload.
const trashEntryId='11111111-2222-4333-8444-555555555555';
const trashMachineId='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const trashRow={kind:'history-trash',machineId:trashMachineId,recordId:'trash-event',
  data:{entry:{id:trashEntryId,type:'check'},recordId:trashMachineId+':'+trashEntryId}};
assert.equal(recordIdentity(trashRow,false).details.serviceId,trashEntryId);
assert.equal(recordIdentity({...trashRow,data:{...trashRow.data,recordId:trashEntryId}},false).details.serviceId,trashEntryId);
for(const bad of ['another-machine:'+trashEntryId,trashMachineId+':another-entry','',trashMachineId+':'+trashEntryId+':extra']) {
  assert.throws(()=>recordIdentity({...trashRow,data:{...trashRow.data,recordId:bad}},false),error=>error.code==='invalid_baseline_record');
}

const invoiceOrigin='https://invoice.fixture.invalid/';
const fileKey='service-documents/fixture/original.jpg';
const confirmedKey='service-documents/fixture/confirmed.pdf';
const confirmedBytes=Buffer.from('%PDF-1.4\nSynthetic historically confirmed invoice\n%%EOF');
const archivedKey='service-documents/fixture/archived.pdf';
const archivedBytes=Buffer.from('%PDF-1.4\nSynthetic confirmed invoice from archived vehicle\n%%EOF');
const foreignKey='service-documents/fixture/other-original.jpg';
const foreignBytes=Buffer.from('Original photo from a different synthetic service');
const packages=[[fileKey,fileBytes,'image/jpeg'],[confirmedKey,confirmedBytes,'application/pdf'],
  [archivedKey,archivedBytes,'application/pdf'],[foreignKey,foreignBytes,'image/jpeg']];
const confirmed=key=>({id:key===confirmedKey?'confirmed-original-id':'archived-original-id',key,name:key.split('/').at(-1),
  contentType:'application/pdf',qrUrl:'https://invoice.fixture.invalid/'+(key===confirmedKey?'paid':'archive-paid'),
  ocr:{confirmedAt:'2026-11-25T08:00:00Z',supplier:'Ελεγμένος προμηθευτής',invoiceNumber:'INV-OLD',
    invoiceDate:'2026-11-25',totalAmount:'67,94',netAmount:'54,79',vatAmount:'13,15',plate:'ΑΒΤ 001'}});
const snapshot={kind:'snapshot',version:19,updatedAt:'2026-11-24T10:00:00Z'};
const machine={kind:'machine',machineId,data:{id:machineId,name:'ΑΒΤ 001',historyDeletedIds:[deletedId],notes:'δοκιμή '.repeat(8200)}};
const serviceLifecycle={phase:'received',sentOn:'2026-11-23',receivedOn:'2026-11-24',
  requestedWork:['Λάδια','Έλεγχος φρένων'],manualFields:{km:true,notes:true},
  completion:{source:'invoice',invoiceId:'confirmed-original-id',documentId:'confirmed-original-id'},
  workCorrections:{'confirmed-original-id:line:0':{label:'Χειροκίνητη διόρθωση'},'confirmed-original-id:line:1':{exclude:true}}};
const service={kind:'history',machineId,recordId:serviceId,data:{id:serviceId,type:'service',km:16550,date:'2026-11-24',
  notes:'Αλλαγή λαδιών',tasks:['Λάδια','Έλεγχος φρένων'],cost:'52,20',serviceLifecycle,attachments:[{key:fileKey,renderJobId:'legacy-job'},
    confirmed(confirmedKey)],invoiceData:{qrJobId:'legacy-job',qrUrl:invoiceOrigin+'123',qrProcessingStatus:'error'}}};
const historyOnly={kind:'history',machineId,recordId:secondServiceId,data:{id:secondServiceId,type:'service',km:9050,date:'2026-11-18',
  notes:'Προϋπάρχουσα σημείωση',tasks:['Μηχανικός έλεγχος'],invoiceData:{qrJobId:'missing-operation',qrUrl:invoiceOrigin+'history-only',
    qrProcessingStatus:'error',targetedOperationId:'history-original-selection'}}};
const legacy=(id,input,type='service_document_render')=>({kind:'invoice-job',recordId:id,
  data:{type,status:'error',input:{bikeId:machineId,entryId:serviceId,...input}}});
const records=[snapshot,machine,{kind:'machine',machineId:otherId,data:{id:42,name:'Μηχανή Β'}},
  {kind:'machine-registry',machineId,data:{name:'Μηχανή Α',odometer:16550,status:'available'}},
  service,historyOnly,{...service,machineId:otherId,data:{...service.data,notes:'Άλλο σέρβις',invoiceData:null,attachments:[]}},
  {...service,recordId:deletedId,data:{...service.data,id:deletedId,invoiceData:null,attachments:[]}},
  {kind:'machine-archive',machineId:otherId,data:{machine:{id:42,name:'Μηχανή Β'},active:true}},
  {kind:'archived-history',machineId:otherId,recordId:serviceId,data:{...service.data,invoiceData:null,
    attachments:[confirmed(archivedKey),{id:'foreign-original',key:foreignKey}]}},
  legacy('legacy-job',{documentKey:fileKey,qrUrl:invoiceOrigin+'123'}),
  legacy('archived-job',{bikeId:otherId,qrUrl:invoiceOrigin+'archive-unconfirmed'}),
  legacy('unverified-file',{documentKey:'service-documents/unverified.jpg',qrUrl:invoiceOrigin+'not-fetched'}),
  legacy('foreign-file',{documentKey:foreignKey,qrUrl:invoiceOrigin+'foreign-source'}),
  legacy('previously-confirmed',{qrUrl:invoiceOrigin+'paid'}),
  legacy('previously-archived',{qrUrl:invoiceOrigin+'archive-paid'}),
  legacy('old-batch',{batchId:'persisted-direct-batch'},'service_document_reprocess_batch'),
  {kind:'invoice-draft',recordId:'manual-draft',data:{status:'error',draft:{qrUrl:invoiceOrigin+'ambiguous-draft'}}},
  ...packages.map(([key,bytes,type])=>({kind:'document',recordId:key,data:{name:key.split('/').at(-1),
    contentType:type,size:bytes.length,sha256:digest(bytes)}}))];
const encodeRows=rows=>Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n','utf8');
const scoped=encodeRows(records);
let runtime,db,epoch;const readJobs=[];

async function start(enabled,workspace='state',overrides={}) {
  runtime=new Miniflare(convertV4MiniflareOptions({
    modules:true,script:fs.readFileSync(path.join(dir,'worker.mjs'),'utf8'),compatibilityDate:'2026-09-05',
    d1Databases:{FLEET_DB:'fleet-baseline-fixture'},r2Buckets:['FLEET_DOCUMENTS'],
    resourcePersistencePath:path.join(dir,workspace),
    bindings:{FLEET_REHEARSAL_ENABLED:'1',FLEET_BASELINE_TRANSFER:enabled?'1':'0',FLEET_SOURCE_DELTA_TRANSFER:'1',FLEET_INVOICE_PROCESSING:'1',
      FLEET_INVOICE_HOSTS:'invoice.fixture.invalid',...overrides},
    serviceBindings:{FLEET_INVOICE_READER:async request=>{
      const {qrUrl}=await request.json();
      readJobs.push(qrUrl);
      const suffix=qrUrl.slice(invoiceOrigin.length),serial=['123','history-only','new'].indexOf(suffix);
      assert(serial!==-1,'only recoverable unconfirmed invoices may reach the reader');
      const rawText=invoiceText({number:'ΤΔΑ000034'+serial,plate:'ΗΤΡ 527',km:'12456',date:'25/11/2026'})
        .replace('999999999999999','99999999999999'+serial);
      const pdfBase64=Buffer.from('%PDF-1.4\nSynthetic converted QR invoice '+serial+'\n%%EOF').toString('base64');
      return Response.json({rawText,pdfBase64});
    }}
  }));
  db=await runtime.getD1Database('FLEET_DB');
}
async function request(url,{method='GET',body,token=rw,sendEpoch=epoch,headers={}}={}) {
  const response=await runtime.dispatchFetch(origin+url,{method,body,
    headers:{...headers,...token&&{Authorization:'Bearer '+token},...sendEpoch&&{'X-Fleet-Epoch':sendEpoch}}});
  return {status:response.status,data:await response.json()};
}
async function post(url,value,overrides) {
  return request(api+url,{method:'POST',body:JSON.stringify(value),headers:{'Content-Type':'application/json'},...overrides});
}
function expect(reply,status) {
  assert.equal(reply.status,status,JSON.stringify(reply.data));
  return reply.data;
}
async function install() {
  for (const file of fs.readdirSync('cloudflare-worker/hybrid-fleet/migrations').sort()) {
    const sql=fs.readFileSync('cloudflare-worker/hybrid-fleet/migrations/'+file,'utf8').replace(/^--.*$/gm,'');
    const trigger=sql.indexOf('CREATE TRIGGER'),list=(trigger===-1?sql:sql.slice(0,trigger)).split(';').filter(s=>s.trim());
    if (trigger!==-1) list.push(sql.slice(trigger));
    await db.batch(list.map(s=>db.prepare(s)));
  }
  for(const [credential,scope] of [[rw,'sync-read-write'],[ro,'sync-read']]) {
    const [id,secret]=credential.split('.');
    await db.prepare('INSERT INTO fleet_sync_credentials(id,secret_sha256,scope,expires_at) VALUES(?,?,?,?)')
      .bind(id,await sha256(secret),scope,Date.now()+600000).run();
  }
  epoch=expect(await request(api+'/state'),200).epoch;
}
async function tick() {
  const outcome=await (await runtime.getWorker()).scheduled({cron:'* * * * *'});
  assert.equal(outcome.outcome,'ok');
}
const servicePath=(machine,service)=>api+'/baseline/service?'+new URLSearchParams({machineId:machine,serviceId:service});
const projection=async()=>expect(await request(api+'/baseline',{token:ro}),200).projection;
const working=async()=>expect(await request(api+'/baseline',{token:ro}),200).ledger;
const invoiceImport=async()=>expect(await request(api+'/baseline',{token:ro}),200).invoiceImport;

async function testBlocked(workspace,fixture,reason,retainedRows) {
  await runtime.dispose();
  await start(true,workspace);
  await install();
  const raw=encodeRows(fixture),chunks=[];
  for(let start=0;start<raw.length;start+=BASELINE_CHUNK_BYTES) chunks.push(raw.subarray(start,start+BASELINE_CHUNK_BYTES));
  expect(await post('/baseline/begin',{format:'fleet-baseline-v1',sourceSha256:sourceSha,dataBytes:raw.length,
    dataChain:hashChain(chunks.map(digest)),files:0,fileBytes:0,fileChain:hashChain([])}),200);
  for(const [ordinal,chunk] of chunks.entries()) {
    expect(await post('/baseline/records',{ordinal,sha256:digest(chunk),data:chunk.toString('base64')}),200);
  }
  expect(await post('/baseline/seal',{}),200);
  for(let page=0;page<6&&(await projection()).state!=='blocked';page++) await tick();
  assert.deepEqual(await projection(),{state:'blocked',reason,indexedRows:retainedRows});
  assert.equal(expect(await request(servicePath(machineId,serviceId),{token:ro}),409).error,'baseline_projection_unverified');
  assert.equal(expect(await request(api+'/baseline/page?ordinal=0',{token:ro}),200).sha256,digest(chunks[0]));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fleet_baseline_rows').first()).n,retainedRows);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fleet_records').first()).n,0);
}

async function runJava({lose,expectedUpload,archive='records.ndjson',files:documents=packages,after=initialCursor,through=0}={}) {
  const jar=path.resolve('vendor/json-java/json-20240303.jar');
  const child=spawn('java',['-cp',dir+path.delimiter+jar,'gr.argyrismitsos.fleetdirect.Fixture',
    path.join(dir,archive),epoch,sourceSha,String(after),String(through),...documents.flatMap(([,bytes,type])=>[bytes.toString('base64'),type])],
  {stdio:['pipe','pipe','inherit']});
  const completion=once(child,'exit');
  let uploads=0,pages=0,files=0,injected=false,marker='';
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (line.startsWith('RESULT ')) { marker=line; continue; }
      const call=JSON.parse(line);
      let reply;
      if (call.upload) {
        uploads++;
        const bytes=Buffer.from(call.upload,'base64');
        reply=await request(api+'/invoice-file?sha256='+call.sha,{method:'PUT',body:bytes,
          headers:{'Content-Type':call.type,'Content-Length':String(bytes.length)}});
      } else {
        if (call.path.endsWith('/records')) pages++;
        if (call.path.endsWith('/files')) files++;
        reply=await request(call.path,{method:'POST',body:JSON.stringify(call.payload),headers:{'Content-Type':'application/json'}});
      }
      if (!injected&&lose&&call.path?.endsWith(lose)&&reply.status===200) {
        injected=true;
        reply={status:503,data:{error:'synthetic lost durable acknowledgement'}};
      }
      child.stdin.write(JSON.stringify(reply)+'\n');
    }
  } finally {
    child.stdin.end();
    if (!marker&&child.exitCode===null) child.kill();
  }
  const [code]=await completion;
  assert.equal(code,lose?2:0);
  assert.equal(injected,Boolean(lose));
  if(expectedUpload!==undefined) assert.equal(uploads,expectedUpload);
  return {pages,files};
}

function changed(before,after) {
  const row=after??before,record=after&&JSON.stringify(after);
  return {key:[row.kind,row.machineId||'',row.recordId||''],beforeSha256:before&&digest(JSON.stringify(before)),
    sha256:record&&digest(record),record};
}

async function testSourceCatchUp() {
  const pathname='/source-delta/13',after=initialCursor,through=13;
  const deltaProgress=async()=>expect(await request(api+'/state',{token:ro}),200).sourceProgress;
  const shadow=(cursor,bike=machineId)=>api+'/source-delta/'+cursor+'/service?'+new URLSearchParams({machineId:bike,serviceId});
  const bytes=Buffer.from('%PDF-1.4\nSynthetic post-backup document\n%%EOF');
  const key='service-documents/fixture/after-backup.pdf',sha=digest(bytes);
  const file={kind:'document',recordId:key,data:{name:'after-backup.pdf',contentType:'application/pdf',size:bytes.length,sha256:sha}};
  const later={...service,data:{...service.data,notes:service.data.notes+' · νεότερη σημείωση',attachments:[...service.data.attachments,{key}]}};
  const old=records.find(row=>row.kind==='invoice-job'&&row.recordId==='legacy-job');
  const body=encodeRows([{kind:'source-checkpoint',afterCursor:after,sourceCursor:through},changed(service,later),
    changed(old,null),changed(null,file)]);
  fs.writeFileSync(path.join(dir,'changes.ndjson'),body);
  const args={archive:'changes.ndjson',files:[[key,bytes,'application/pdf']],after,through};
  expect(await post(pathname+'/begin',{}, {token:ro}),403);
  expect(await post(pathname+'/begin',{}, {sendEpoch:'wrong'}),409);
  assert.deepEqual(await runJava({...args,lose:'/seal',expectedUpload:1}),{pages:1,files:1});
  assert.deepEqual(await deltaProgress(),{cursor:through,state:'staged',indexedCursor:null,rows:0,reason:''});
  expect(await request(shadow(through),{token:ro}),409);
  await runtime.dispose();
  await start(true);
  assert.deepEqual(await runJava({...args,expectedUpload:0}),{pages:0,files:0});
  await Promise.all([tick(),tick()]);
  for(let i=0;i<4&&(await deltaProgress()).state!=='indexed';i++) await tick();
  assert.deepEqual(await deltaProgress(),{cursor:through,state:'indexed',indexedCursor:through,rows:3,reason:''});
  const stored=await db.prepare("SELECT data FROM fleet_source_delta_parts WHERE cursor=? AND stream='records' ORDER BY ordinal")
    .bind(through).all();
  assert.deepEqual(Buffer.concat(stored.results.map(row=>Buffer.from(row.data))),body);
  const indexed=await db.prepare('SELECT kind,machine_id,record_id,sha256 FROM fleet_source_projection_rows WHERE cursor=? ORDER BY ordinal')
    .bind(through).all();
  assert.deepEqual(indexed.results.map(row=>[row.kind,row.machine_id,row.record_id,row.sha256]),
    [['history',machineId,serviceId,digest(JSON.stringify(later))],['invoice-job','','legacy-job',null],['document','',key,digest(JSON.stringify(file))]]);
  const object=await (await runtime.getR2Bucket('FLEET_DOCUMENTS')).get('sha256/'+sha);
  assert.deepEqual(Buffer.from(await object.arrayBuffer()),bytes);
  assert.deepEqual(expect(await request(servicePath(machineId,serviceId),{token:ro}),200).service,service.data,
    'Staged changes leave the sealed recovery source available');
  assert.deepEqual(expect(await request(shadow(through),{token:ro}),200),{epoch,cursor:through,machineId,serviceId,
    service:later.data,recordSha256:digest(JSON.stringify(later))});
  assert.deepEqual(later.data.serviceLifecycle,serviceLifecycle);
  expect(await request(shadow(through),{token:''}),401);
  expect(await request(shadow(through,otherId),{token:ro}),404);
  const invalid=encodeRows([{kind:'source-checkpoint',afterCursor:through,sourceCursor:17},changed(service,{...later,data:{...later.data,km:9}})]);
  fs.writeFileSync(path.join(dir,'conflict.ndjson'),invalid);
  await runJava({archive:'conflict.ndjson',files:[],after:through,through:17,expectedUpload:0});
  await tick();
  assert.deepEqual(await deltaProgress(),{cursor:17,state:'blocked',indexedCursor:through,rows:0,reason:'source_delta_record_conflict'});
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fleet_source_projection_rows WHERE cursor=17').first()).n,0);
  expect(await request(shadow(17),{token:ro}),409);
  assert.equal(expect(await request(shadow(through),{token:ro}),200).recordSha256,digest(JSON.stringify(later)));
}

async function testRegularInitialTransfer() {
  const workerOrigin='https://'+INITIAL_TRANSFER_HOST;
  const android=fs.readFileSync('unified-android/src/gr/argyrismitsos/fleetdirect/FleetCloudSetup.java','utf8');
  assert(android.includes('BASE = "'+workerOrigin+'"'));
  const activeMachine={...machine,data:{id:machineId,name:'ΑΒΤ 001',currentKm:9050}};
  const fixture=[snapshot,activeMachine,historyOnly,records.find(row=>row.recordId==='legacy-job'),
    records.find(row=>row.recordId===fileKey)];
  const raw=encodeRows(fixture),dataSha=digest(raw);
  const deltaCapacity=8192;
  const bindings={FLEET_REHEARSAL_ENABLED:'0',FLEET_INITIAL_TRANSFER:'1',
    FLEET_INITIAL_TRANSFER_RECORD_BYTES:String(raw.length+deltaCapacity),FLEET_INITIAL_TRANSFER_MEDIA_BYTES:String(fileBytes.length)};
  await runtime.dispose();
  await start(true,'regular-initial-transfer',{...bindings,FLEET_INITIAL_TRANSFER_MEDIA_BYTES:'0'});
  origin=workerOrigin;
  const setup='/api/fleet-web/v1/setup-info';
  const web='/api/fleet-web/v1';
  expect(await request(setup,{token:''}),404);
  await runtime.dispose();
  await start(true,'regular-initial-transfer',bindings);
  await install();
  assert.deepEqual(expect(await request(setup,{token:''}),200),
    {protocol:1,mode:'initial-transfer',setupPath:'/fleet-cloud/setup',enrollmentAvailable:false});
  assert.equal((await runtime.dispatchFetch(fixtureOrigin+setup)).status,404);
  expect(await request(api+'/state',{token:''}),401);
  expect(await request(web+'/machines',{token:''}),404);
  assert.equal(expect(await request(api+'/state'),200).mode,'initial-transfer');
  for (const path of ['/mutations','/invoice-jobs','/invoice-stage']) {
    assert.equal(expect(await post(path,{}),409).error,'initial_transfer_only');
  }
  const upload=(sha,bytes,overrides)=>request(api+'/invoice-file?sha256='+sha,{
    method:'PUT',body:bytes,headers:{'Content-Type':'image/jpeg','Content-Length':String(bytes.length)},...overrides});
  const manifest={format:'fleet-baseline-v1',sourceSha256:sourceSha,sourceCursor:initialCursor,dataBytes:raw.length,
    dataChain:hashChain([dataSha]),files:1,fileBytes:fileBytes.length,fileChain:hashChain([digest(fileSha+':'+fileBytes.length)])};
  const {sourceCursor,...missingCursor}=manifest;
  expect(await post('/baseline/begin',missingCursor),400);
  assert.equal(expect(await post('/baseline/begin',{...manifest,fileBytes:fileBytes.length+1}),409).error,'initial_transfer_capacity');
  assert.equal(expect(await post('/baseline/begin',{...manifest,dataBytes:raw.length+deltaCapacity+1}),409).error,'initial_transfer_capacity');
  assert.equal(expect(await upload(fileSha,fileBytes),409).error,'initial_transfer_media_not_admitted');
  expect(await post('/baseline/begin',manifest),200);
  expect(await upload(fileSha,fileBytes,{token:ro}),403);
  expect(await upload(fileSha,Buffer.alloc(fileBytes.length)),422);
  assert.equal(expect(await upload(fileSha,fileBytes),200).replayed,false);
  assert.equal(expect(await upload(fileSha,fileBytes),200).replayed,true);
  const extra=Buffer.from('x'),extraSha=digest(extra);
  assert.equal(expect(await upload(extraSha,extra),409).error,'initial_transfer_media_not_admitted');
  const bucket=await runtime.getR2Bucket('FLEET_DOCUMENTS');
  assert.equal(await bucket.head('sha256/'+extraSha),null);
  assert.equal((await db.prepare('SELECT bytes FROM fleet_initial_media_usage WHERE id=1').first()).bytes,fileBytes.length);
  expect(await post('/baseline/records',{ordinal:0,sha256:dataSha,data:raw.toString('base64')}),200);
  expect(await post('/baseline/files',{ordinal:0,sha256:fileSha,size:fileBytes.length}),200);
  expect(await post('/baseline/seal',{}),200);
  const reads=readJobs.length;
  for (let page=0;page<8;page++) await tick();
  assert.equal((await projection()).state,'verified');
  assert.equal((await working()).state,'ready');
  assert.deepEqual(expect(await request(servicePath(machineId,secondServiceId),{token:ro}),200).service,historyOnly.data);
  async function stageSource(after,through,entries,capacityCheck=false) {
    const path='/source-delta/'+through;
    const delta=encodeRows([{kind:'source-checkpoint',afterCursor:after,sourceCursor:through},...entries]);
    const deltaSha=digest(delta);
    const change={format:'fleet-source-delta-v1',sourceSha256:sourceSha,afterCursor:after,sourceCursor:through,
      dataBytes:delta.length,dataChain:hashChain([deltaSha]),files:0,fileBytes:0,fileChain:hashChain([])};
    if (capacityCheck) {
      assert.equal(expect(await post(path+'/begin',{...change,dataBytes:deltaCapacity+1}),409).error,'initial_transfer_capacity');
    }
    expect(await post(path+'/begin',change),200);
    expect(await post(path+'/records',{ordinal:0,sha256:deltaSha,data:delta.toString('base64')}),200);
    expect(await post(path+'/seal',{}),200);
  }
  const source=async()=>expect(await request(api+'/state',{token:ro}),200).sourceProgress;
  const ledger=cursor=>db.prepare('SELECT state,next_row,reason FROM fleet_source_ledger WHERE cursor=?').bind(cursor).first();
  const workingRecord=(kind,id)=>db.prepare('SELECT data,revision FROM fleet_records WHERE kind=? AND machine_id=? AND record_id=?')
    .bind(kind,machineId,id).first();
  const previous=9;
  const updatedMachine={...activeMachine,data:{...activeMachine.data,currentKm:9140}};
  const check={kind:'history',machineId,recordId:'verified-mileage',data:{id:'verified-mileage',type:'check',km:9140}};
  await stageSource(initialCursor,previous,[changed(activeMachine,updatedMachine),changed(null,check)],true);
  for (let page=0;page<4&&(await source()).state!=='indexed';page++) await tick();
  await tick();
  assert.equal(await ledger(previous),null,'Production apply is explicitly armed');
  assert.equal(JSON.parse((await workingRecord('machine',machineId)).data).currentKm,9050);
  assert.equal(await workingRecord('mileage',check.recordId),null);
  await runtime.dispose();
  const armed={...bindings,FLEET_SOURCE_LEDGER_APPLY:'1',FLEET_INITIAL_INVOICE_STAGE:'1'};
  await start(true,'regular-initial-transfer',{...armed,FLEET_INVOICE_HOSTS:''});
  await tick();
  assert.deepEqual(await ledger(previous),{state:'planning',next_row:2,reason:''});
  assert.equal(await workingRecord('mileage',check.recordId),null,'Planning does not change the replica');
  await runtime.dispose();
  await start(true,'regular-initial-transfer',{...armed,FLEET_INVOICE_HOSTS:''});
  await Promise.all([tick(),tick()]);
  assert.deepEqual(await ledger(previous),{state:'applied',next_row:2,reason:''});
  const liveMachine=await workingRecord('machine',machineId);
  assert.equal(JSON.parse(liveMachine.data).currentKm,9140);
  assert.equal(liveMachine.revision,2);
  assert.deepEqual(JSON.parse((await workingRecord('mileage',check.recordId)).data),check.data);
  const operations=await db.prepare("SELECT kind FROM fleet_mutations WHERE operation_id LIKE 'source:%' ORDER BY cursor").all();
  assert.deepEqual(operations.results.map(row=>row.kind),['machine','mileage']);
  await tick();
  assert.equal((await invoiceImport()).state,'waiting','Never seal a production import without a provider allowlist');

  await runtime.dispose();
  await start(true,'regular-initial-transfer',armed);
  for (let page=0;page<6&&(await invoiceImport())?.state!=='ready';page++) await tick();
  assert.equal((await invoiceImport()).state,'ready');
  const stagedJobs=await db.prepare('SELECT status,attempts,count(*) AS n FROM fleet_invoice_jobs GROUP BY status,attempts ORDER BY status').all();
  assert.deepEqual(stagedJobs.results,[{status:'queued',attempts:0,n:1},{status:'review',attempts:0,n:1}]);
  assert.equal(readJobs.length,reads,'Initial-transfer staging leaves both invoice states unchanged even when processing is configured');

  await runtime.dispose();
  const recovery='Z'.repeat(43),pin='1693',testPepper='synthetic_fleet_web_test_pepper_'.repeat(2);
  const handoffBindings={...armed,FLEET_INVOICE_HANDOFF_SCHEMA:'1',FLEET_PRODUCTION_INVOICE_HANDOFF:'1',
    FLEET_WEB_READ_ENABLED:'1',FLEET_WORKSPACE_SCHEMA:'1',FLEET_WORKSPACE_AUTHORITY:'1',
    FLEET_RECOVERY_CREDENTIAL_SHA256:digest(recovery),FLEET_PIN_PEPPER:testPepper};
  await start(true,'regular-initial-transfer',handoffBindings);
  const ownerRequest=(route,{cookie,body,csrf}={})=>runtime.dispatchFetch(origin+web+route,{
    method:body?'POST':'GET',headers:{...(cookie?{Cookie:cookie}:{}),
      ...(csrf?{'X-Fleet-CSRF':csrf}:{}),
      ...(body?{Origin:origin,'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const sessionCookie=response=>response.headers.getSetCookie().map(value=>value.split(';')[0])
    .filter(value=>!value.endsWith('=')).join('; ');
  assert.equal((await ownerRequest('/machines')).status,401);
  assert.equal((await request(web+'/machines')).status,401,'Sync credentials alone cannot access the PIN web routes');
  const enroll=await ownerRequest('/enroll',{body:{pin,recoveryCredential:recovery}});
  assert.equal(enroll.status,200);
  const login=await ownerRequest('/login',{body:{pin}});
  assert.equal(login.status,200);
  const cookie=sessionCookie(login);
  assert.equal(login.headers.getSetCookie().some(value=>/^__Host-fleetDevice=[A-Za-z0-9_-]{43};/.test(value)),false);
  const {csrf}=await login.json();
  const ownerGet=route=>ownerRequest(route,{cookie});
  const ownerPost=(route,body)=>ownerRequest(route,{cookie,csrf,body});
  assert.equal((await ownerPost('/changes',{})).status,409);
  const ownerRecords=await ownerGet('/machines');
  assert.equal(ownerRecords.status,200);
  assert.deepEqual((await ownerRecords.json()).rows.map(row=>[row.id,row.data.currentKm]),[[machineId,9140]]);
  const [shell,client]=await Promise.all(['/','/fleet-cloud/fleet.js'].map(asset=>runtime.dispatchFetch(origin+asset)));
  assert.equal(shell.status,200);
  assert.equal(client.status,200);
  assert.match(shell.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
  const dom=new JSDOM(await shell.text(),{url:origin,runScripts:'outside-only'});
  try {
    dom.window.fetch=(url,options)=>runtime.dispatchFetch(new URL(url,origin),{
      ...options,headers:{...options?.headers,Cookie:cookie}});
    const waitFor=async(selector)=>{
      for (let attempt=0;attempt<80;attempt++) {
        const found=dom.window.document.querySelector(selector);
        if (found) return found;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.fail('Timed out waiting for '+selector);
    };
    dom.window.eval(await client.text());
    (await waitFor('.machine')).click();
    assert.match((await waitFor('#history article h3')).textContent,/2026-11-18/);
    dom.window.document.getElementById('mileage').click();
    assert.match((await waitFor('#history article h3')).textContent,/9\.?140/);
  } finally {dom.window.close();}
  const target=new URLSearchParams({machineId,serviceId:serviceId});
  const history=await ownerGet('/history?'+new URLSearchParams({machineId,kind:'service'}));
  assert.deepEqual((await history.json()).rows.map(row=>row.id),[secondServiceId].sort());
  const file=await ownerGet('/document?'+new URLSearchParams({machineId,serviceId:secondServiceId,id:fileKey,source:'original'}));
  assert.equal(file.status,404,'An object retained for migration is private until it is linked to the requested service');
  assert.equal((await ownerGet('/document?'+target+'&id='+encodeURIComponent(fileKey)+'&source=original')).status,404,
    'A former service that is absent from the working ledger cannot expose media');
  const handoffPath='/invoice-handoff';
  const {phase,...offer}=expect(await request(api+'/state'),200).invoiceHandoff;
  assert.equal(phase,'offer');
  assert.equal(offer.sourceCursor,previous);
  assert.equal(expect(await request(api+'/state',{token:ro}),200).invoiceHandoff,undefined);
  await tick();
  assert.equal(readJobs.length,reads,'Cloud must wait until the Android queue is held at the verified cursor');
  expect(await post(handoffPath,{...offer,action:'hold'},{token:ro}),403);
  expect(await post(handoffPath,{...offer,action:'hold',sourceCursor:previous-1}),409);
  const hold={...offer,action:'hold'};
  const owned=expect(await post(handoffPath,hold),200);
  assert.equal(owned.phase,'processing');
  assert.equal(owned.remaining,1);
  expect(await post('/source-delta/13/begin',{}),409);
  expect(await post(handoffPath,{...offer,action:'finish',cursor:0,applied:0}),409);
  await runtime.dispose();
  await start(true,'regular-initial-transfer',handoffBindings);
  assert.deepEqual(expect(await post(handoffPath,hold),200),owned,'Lost response and restart keep the durable hold');
  await tick();
  const delivery=expect(await request(api+'/state'),200).invoiceHandoff;
  assert.equal(delivery.phase,'delivering');
  assert.equal(delivery.completed,1);
  assert.equal(readJobs.length,reads+1);
  expect(await post(handoffPath,{...offer,action:'finish',cursor:delivery.cursor-1,applied:1}),409);
  expect(await post(handoffPath,{...offer,action:'finish',cursor:delivery.cursor,applied:0}),409);
  const finish={...offer,action:'finish',cursor:delivery.cursor,applied:1};
  const finished=expect(await post(handoffPath,finish),200);
  assert.equal(finished.phase,'finished');
  assert.deepEqual(expect(await post(handoffPath,finish),200),finished,'Android can recover a lost release receipt');

  const recovered=await db.prepare("SELECT data FROM fleet_records WHERE kind='invoice' AND service_id=?").bind(secondServiceId).first();
  const fiscal=JSON.parse(recovered.data);
  const newTarget=new URLSearchParams({machineId,serviceId:secondServiceId});
  const invoices=await ownerGet('/invoices?'+newTarget);
  assert.equal(invoices.status,200);
  const [cloudInvoice]= (await invoices.json()).rows;
  assert.equal(cloudInvoice.data.invoiceNumber,fiscal.invoiceNumber);
  assert.equal(cloudInvoice.data.qrUrl,undefined);
  const pdf=await ownerGet('/document?'+newTarget+'&id='+encodeURIComponent(cloudInvoice.id)+'&source=invoice');
  assert.equal(pdf.status,200);
  assert.equal(pdf.headers.get('X-Fleet-Sha256'),fiscal.sha256);
  assert.equal(digest(Buffer.from(await pdf.arrayBuffer())),fiscal.sha256);
  const archiveKey='service-documents/fleet-cloud/'+fiscal.sha256+'.pdf';
  const {supplier,invoiceNumber,invoiceDate,mark,netAmount,vatAmount,totalAmount,qrUrl}=fiscal;
  const receipt={supplier,invoiceNumber,invoiceDate,mark:mark??'',netAmount,vatAmount,totalAmount,qrUrl,
    source:'fleet-cloud',confirmedAt:'2026-11-30T12:05:00Z',reviewDocumentKey:archiveKey};
  const echoed={...historyOnly,data:{...historyOnly.data,invoiceData:{...receipt,qrProcessingStatus:'completed'},
    attachments:[{key:archiveKey,size:fiscal.size,contentType:'application/pdf',qrUrl:fiscal.qrUrl,ocr:receipt}]}};
  const echo=12;
  await stageSource(previous,echo,[changed(historyOnly,echoed)]);
  for (let page=0;page<7&&(await ledger(echo))?.state!=='applied';page++) await tick();
  assert.equal((await ledger(echo)).state,'applied','An exact Android replay of a Cloud invoice adds no duplicate mutation');
  assert.equal((await db.prepare("SELECT count(*) AS n FROM fleet_mutations WHERE operation_id GLOB 'invoice:*'").first()).n,1);

  const authority=expect(await request(api+'/state'),200).fleetAuthority;
  assert.equal(authority.phase,'offer');
  assert.equal(authority.sourceCursor,echo);
  const accept={...authority,action:'hold'};
  expect(await post('/ownership',{...accept,journalCursor:authority.journalCursor-1}),409);
  expect(await post('/ownership',accept,{token:ro}),403);
  assert.equal(expect(await post('/ownership',accept),200).phase,'cloud');
  assert.equal(expect(await post('/ownership',accept),200).phase,'cloud');
  assert.deepEqual(await (await ownerGet('/status')).json(),{canEdit:true});
  const workspaceMachine='de22ec31-a5e1-4aae-ac6e-1ca42576d367',workspaceService='05abec97-96e4-4cdc-b7f0-582b723e2a76';
  const create={operationId:'7f53895e-9f8c-4054-b083-46eb6b380b9b',kind:'machine',revision:0,
    machineId:workspaceMachine,recordId:workspaceMachine,data:{name:'ΤΣΤ 001',intervalKm:1000}};
  assert.equal((await ownerRequest('/changes',{cookie,body:create})).status,403);
  async function save(change) {
    const reply=await ownerPost('/changes',change),data=await reply.json();
    assert.equal(reply.status,200,JSON.stringify(data));
    return data;
  }
  assert.equal((await save(create)).replayed,false);
  assert.equal((await save(create)).replayed,true);
  assert.equal((await ownerPost('/changes',{...create,data:{name:'ΤΣΤ 002'}})).status,409);
  const serviceChange={operationId:'9a2866fa-adb4-40bb-8227-2e6cf107b7a5',kind:'service',
    revision:0,machineId:workspaceMachine,recordId:workspaceService,data:{date:'2026-11-30',km:1500,oilChanged:true,majorService:true}};
  assert.equal((await save(serviceChange)).records.length,2);
  const currentMachine=await (await ownerGet('/machine?'+new URLSearchParams({machineId:workspaceMachine}))).json();
  assert.equal(currentMachine.data.nextServiceKm,2500);
  assert.equal(currentMachine.data.nextMajorServiceKm,11500);
  const workspacePage=expect(await request(api+'/delta?cursor='+authority.journalCursor),200);
  assert.deepEqual(workspacePage.changes.map(row=>[row.kind,row.revision,row.before?.currentKm??null]),
    [['machine',1,null],['service',1,null],['machine',2,0]]);
  expect(await post('/ownership',{...accept,action:'report',appliedCursor:workspacePage.nextCursor+1}),409);
  assert.equal(expect(await post('/ownership',{...accept,action:'report',appliedCursor:workspacePage.nextCursor}),200).appliedCursor,
    workspacePage.nextCursor);
  const stale={...serviceChange,operationId:'8d8f448d-2721-45b0-a7f3-cbe6b2fa6276',data:{notes:'stale'}};
  assert.equal((await ownerPost('/changes',stale)).status,400);
  const scan={operationId:'533f9eb6-62ea-4184-8e58-8ad5572d1afc',machineId:workspaceMachine,
    serviceId:workspaceService,qrValue:invoiceOrigin+'new'};
  const queued=await ownerPost('/scan',scan);
  assert.equal(queued.status,200);
  assert.equal((await queued.json()).jobs[0].status,'queued');
  const replay=await ownerPost('/scan',{...scan,operationId:'177b45bc-56e3-469f-b33a-a18cf9aa310e'});
  assert.equal((await replay.json()).jobs[0].operationId,scan.operationId);
  await runtime.dispose();
  await start(true,'regular-initial-transfer',handoffBindings);
  await tick();
  const newInvoice=await db.prepare('SELECT status,service_id FROM fleet_invoice_jobs WHERE operation_id=?').bind(scan.operationId).first();
  assert.deepEqual(newInvoice,{status:'completed',service_id:workspaceService},'Cloud completes the targeted invoice without an Android request');

  const through=13,path='/source-delta/'+through;
  const later={...echoed,data:{...echoed.data,notes:'Ενημερωμένη σημείωση'}};
  await stageSource(echo,through,[changed(updatedMachine,{...updatedMachine,data:{...updatedMachine.data,currentKm:9250}}),
    changed(echoed,later)]);
  for (let page=0;page<4&&(await source()).state!=='indexed';page++) await tick();
  assert.deepEqual(await source(),{cursor:through,state:'indexed',indexedCursor:through,rows:2,reason:''});
  await tick();
  assert.deepEqual(await ledger(through),{state:'blocked',next_row:0,reason:'source_ledger_unsupported_change'});
  assert.equal((await ownerGet('/machines')).status,200,'A source discrepancy cannot stop the Cloud-owned workspace');
  assert.deepEqual(await workingRecord('machine',machineId),liveMachine);
  const shadow=api+path+'/service?'+new URLSearchParams({machineId,serviceId:secondServiceId});
  assert.deepEqual(expect(await request(shadow,{token:ro}),200).service,later.data);
  assert.deepEqual(expect(await request(servicePath(machineId,secondServiceId),{token:ro}),200).service,historyOnly.data);
  assert.equal(readJobs.length,reads+2);
}

const sourceSha=digest('synthetic verified backup');
try {
  await build({entryPoints:['cloudflare-worker/hybrid-fleet/worker.js'],outfile:path.join(dir,'worker.mjs'),bundle:true,format:'esm',platform:'neutral'});
  await start(false);
  await install();
  expect(await request(api+'/baseline'),404);
  await runtime.dispose();
  await start(true);
  assert.equal(expect(await request(api+'/state'),200).baselineVersion,1);
  assert.equal(expect(await request(api+'/state'),200).sourceDeltaVersion,1);
  assert.equal(expect(await request(api+'/state'),200).baselineProgress,null);
  expect(await request(api+'/baseline',{token:''}),401);
  expect(await request(api+'/baseline',{sendEpoch:'changed'}),409);
  assert.equal(expect(await request(api+'/baseline'),200).phase,'empty');
  expect(await post('/baseline/begin',{}, {token:ro}),403);
  expect(await post('/baseline/begin',{format:'payroll-export'}),400);
  expect(await request(api+'/baseline/page?ordinal=0'),404);

  fs.writeFileSync(path.join(dir,'records.ndjson'),scoped);
  fs.writeFileSync(path.join(dir,'Base64.java'),[
    'package android.util; public final class Base64 {',
    'public static final int NO_WRAP=2;',
    'public static String encodeToString(byte[] bytes,int flags){return java.util.Base64.getEncoder().encodeToString(bytes);}}'
  ].join('\n'));
  fs.writeFileSync(path.join(dir,'Fixture.java'),[
    'package gr.argyrismitsos.fleetdirect;',
    'import org.json.JSONObject; import java.io.*; import java.nio.charset.StandardCharsets;',
    'public class Fixture {',
    '  public static void main(String[] args) throws Exception {',
    '    BufferedReader replies=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));',
    '    FleetCloudBaseline.Transport fixture=new FleetCloudBaseline.Transport(){',
    '      private JSONObject relay(JSONObject request)throws Exception{',
    '        System.out.println(request); System.out.flush();',
    '        JSONObject reply=new JSONObject(replies.readLine());',
    '        if(reply.getInt("status")!=200)throw new IOException("injected network response");',
    '        return reply.getJSONObject("data");',
    '      }',
    '      public JSONObject send(String path,JSONObject body)throws Exception {',
    '        return relay(new JSONObject().put("path",path).put("payload",body));',
    '      }',
    '      public JSONObject putFile(String sha,String type,long size,InputStream input)throws Exception {',
    '        return relay(new JSONObject().put("sha",sha).put("type",type).put("size",size)',
    '          .put("upload",java.util.Base64.getEncoder().encodeToString(input.readAllBytes())));',
    '      }',
    '    };',
    '    java.util.List<FleetCloudBaseline.Document> docs=new java.util.ArrayList<>();',
    '    long after=Long.parseLong(args[3]),through=Long.parseLong(args[4]);',
    '    for(int n=5;n<args.length;n+=2) {',
    '      byte[] bytes=java.util.Base64.getDecoder().decode(args[n]);',
    '      docs.add(new FleetCloudBaseline.Document(FleetCloudBaseline.digest(bytes),args[n+1],bytes.length,()->new ByteArrayInputStream(bytes)));',
    '    }',
    '    try {',
    '      if(through==0) FleetCloudBaseline.stage(args[1],args[2],after,new File(args[0]),docs,fixture);',
    '      else FleetCloudBaseline.stageDelta(args[1],args[2],after,through,new File(args[0]),docs,fixture);',
    '      System.out.println("RESULT staged");',
    '    } catch(IOException error){System.out.println("RESULT interrupted");System.exit(2);}',
    '  }',
    '}'
  ].join('\n'));
  const compiler=path.join(process.env.FLEET_ANDROID_TOOLCHAIN_ROOT||'.android-toolchain','usr/share/java/eclipse-jdt-core-3.32.0.jar');
  const compilerExists=fs.existsSync(compiler);
  execFileSync(compilerExists?'java':'javac',[...compilerExists?['-jar',compiler,'-proc:none','-source','8','-target','8','-nowarn']:[],
    '-cp',path.resolve('vendor/json-java/json-20240303.jar'),'-d',dir,
    path.join(dir,'Base64.java'),path.join(dir,'Fixture.java'),
    'unified-android/src/gr/argyrismitsos/fleetdirect/FleetCloudBaseline.java'],{stdio:'inherit'});

  const expectedHashes=[];
  for (let i=0;i<scoped.length;i+=BASELINE_CHUNK_BYTES) expectedHashes.push(digest(scoped.subarray(i,i+BASELINE_CHUNK_BYTES)));
  const fileChain=hashChain(packages.map(([,bytes])=>digest(digest(bytes)+':'+bytes.length)));
  expect(await post('/baseline/begin',{format:'fleet-baseline-v1',sourceSha256:sourceSha,dataBytes:scoped.length,
    dataChain:hashChain(expectedHashes),files:packages.length,fileBytes:packages.reduce((size,[,bytes])=>size+bytes.length,0),fileChain,sourceCursor:initialCursor}),200);
  expect(await post('/baseline/files',{ordinal:0,size:fileBytes.length,sha256:fileSha}),409,'file must already exist');
  assert.deepEqual(await runJava({lose:'/records',expectedUpload:packages.length}),{pages:1,files:packages.length});
  const interrupted=expect(await request(api+'/baseline'),200);
  assert.equal(interrupted.phase,'copying');
  assert.equal(interrupted.records.next,1);
  assert.equal(interrupted.files.next,packages.length);
  await tick();
  assert.equal((await projection()).state,'waiting','unsealed bytes cannot be indexed');
  expect(await post('/baseline/seal',{}),409);
  expect(await request(api+'/baseline/page?ordinal=0'),404);
  expect(await post('/baseline/begin',{...interrupted.manifest,sourceSha256:'f'.repeat(64)}),409);
  const first=scoped.subarray(0,BASELINE_CHUNK_BYTES);
  expect(await post('/baseline/records',{ordinal:4,sha256:digest(first),data:first.toString('base64')}),409);
  expect(await post('/baseline/records',{ordinal:0,sha256:'f'.repeat(64),data:first.toString('base64')}),422);
  const different=Buffer.alloc(BASELINE_CHUNK_BYTES,'e');
  expect(await post('/baseline/records',{ordinal:0,sha256:digest(different),data:different.toString('base64')}),409);
  assert.deepEqual(expect(await post('/baseline/records',{ordinal:0,sha256:digest(first),data:first.toString('base64')}),200),interrupted.records);
  await runtime.dispose();
  await start(true);
  const resumed=await runJava({expectedUpload:0});
  const state=expect(await request(api+'/baseline',{token:ro}),200);
  assert.equal(state.phase,'staged');
  assert.equal(resumed.pages,state.records.next-1);
  assert.equal(resumed.files,0);
  assert.deepEqual(await runJava({expectedUpload:0}),{pages:0,files:0});
  const restored=[];
  for(let index=0;index<state.records.next;index++){
    const page=expect(await request(api+'/baseline/page?ordinal='+index,{token:ro}),200);
    assert.equal(page.ordinal,index);
    const bytes=Buffer.from(page.data,'base64');
    assert.equal(digest(bytes),page.sha256);
    restored.push(bytes);
  }
  assert.deepEqual(Buffer.concat(restored),scoped);
  assert.equal(state.manifest.dataChain,hashChain(restored.map(digest)));
  assert.equal(state.manifest.fileChain,fileChain);
  const file=await (await runtime.getR2Bucket('FLEET_DOCUMENTS')).get('sha256/'+fileSha);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),fileBytes);
  const target=servicePath(machineId,serviceId);
  const job={operationId:'fixture-legacy-invoice',machineId,serviceId,qrValue:'https://invoice.fixture.invalid/123',
    sourceKey:fileKey,sourceSha256:fileSha,source:'legacy-operation',sourceId:'legacy-job',explicitId:''};
  expect(await request(target,{token:''}),401);
  expect(await request(target,{sendEpoch:'superseded',token:ro}),409);
  assert.equal(expect(await request(target,{token:ro}),409).error,'baseline_projection_unverified');
  assert.equal(expect(await post('/invoice-jobs',{jobs:[job]}),409).error,'baseline_projection_unverified');
  await tick();
  const partial=await projection();
  assert.equal(partial.state,'indexing');
  assert(partial.indexedRows>0&&partial.indexedRows<records.length);
  await runtime.dispose();
  await start(true);
  assert.deepEqual(await projection(),partial,'projection checkpoint survives restart');
  for(let page=0;page<6&&(await projection()).state==='indexing';page++) await Promise.all([tick(),tick()]);
  assert.deepEqual(await projection(),{state:'verified',reason:'',indexedRows:records.length});
  const exact=expect(await request(target,{token:ro}),200);
  assert.equal(exact.recordSha256,digest(JSON.stringify(service)));
  assert.deepEqual(exact.service,service.data);
  expect(await request(servicePath(otherId,serviceId),{token:ro}),404);
  expect(await request(servicePath(machineId,deletedId),{token:ro}),404);
  expect(await request(servicePath(machineId+' ',serviceId),{token:ro}),400);
  const rows=await db.prepare('SELECT ordinal,digest FROM fleet_baseline_rows ORDER BY ordinal').all();
  assert.deepEqual(rows.results.map(row=>row.digest),records.map(row=>digest(JSON.stringify(row))));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fleet_records').first()).n,0,'indexing does not change the trial ledger');
  assert.equal(expect(await request(api+'/delta',{token:ro}),409).error,'baseline_working_ledger_unready');
  expect(await post('/mutations',{operations:[]}),409);
  await tick();
  const partialLedger=await working();
  assert.equal(partialLedger.state,'loading');
  assert.equal(partialLedger.seededRows,4);
  expect(await request(api+'/delta',{token:ro}),409);
  expect(await post('/invoice-jobs',{jobs:[job]}),409);
  await runtime.dispose();
  await start(true);
  assert.deepEqual(await working(),partialLedger);
  for(let page=0;page<5&&(await working()).state==='loading';page++) await tick();
  assert.deepEqual(await working(),{state:'ready',reason:'',seededRows:4});
  const initial=expect(await request(api+'/delta',{token:ro}),200);
  assert.deepEqual(initial.changes.map(change=>[change.kind,change.machineId,change.recordId]),
    [['machine',machineId,machineId],['service',machineId,serviceId],['invoice',machineId,'confirmed-original-id'],
      ['service',machineId,secondServiceId]]);
  const stagedService=initial.changes[1].data;
  assert.equal(stagedService.notes,service.data.notes);
  assert.deepEqual(stagedService.tasks,service.data.tasks);
  assert.equal(stagedService.date,service.data.date);
  assert.equal(stagedService.km,service.data.km);
  assert.deepEqual(stagedService.serviceLifecycle,serviceLifecycle);
  assert.equal(initial.changes[2].data.totalAmount,'67,94');
  assert.equal(initial.changes[2].data.sha256,digest(confirmedBytes));
  assert.equal(expect(await post('/invoice-jobs',{jobs:[job]}),409).error,'baseline_invoice_import_automatic');
  const manualId='fixture-new-targeted-scan';
  const manual={...job,source:'targeted-scan',sourceId:manualId,operationId:manualId,explicitId:manualId,sourceKey:'',sourceSha256:'',
    qrValue:invoiceOrigin+'new',serviceId:secondServiceId};
  expect(await post('/invoice-jobs',{jobs:[manual]}),409);
  assert.equal(expect(await post('/invoice-stage',{count:0,manifestHash:'0'.repeat(64)}),409).error,'baseline_invoice_import_automatic');
  await tick();
  const partialImport=await invoiceImport();
  assert.deepEqual(partialImport,{state:'loading',reason:'',jobCount:2});
  assert.equal(expect(await request(api+'/invoice-status'),200).counts.queued,2);
  // The job receipt survives even when the scheduler restarts before it records
  // the completed page. Replaying the same page must not insert another job.
  await db.prepare('UPDATE fleet_baseline_invoice_import SET next_row=0,job_count=0 WHERE id=1').run();
  await runtime.dispose();
  await start(true);
  await tick();
  assert.deepEqual(await invoiceImport(),partialImport);
  assert.equal(expect(await request(api+'/invoice-status'),200).counts.queued,2);
  await Promise.all([tick(),tick()]);
  assert.equal(readJobs.length,0,'the concurrent import pages must still be sealed before any reader starts');
  for(let page=0;page<9&&(await invoiceImport()).state==='loading';page++) await tick();
  assert.deepEqual(await invoiceImport(),{state:'ready',reason:'',jobCount:9});
  assert.equal(readJobs.length,0,'unsealed jobs remain idle');
  const queued=expect(await request(api+'/invoice-status'),200);
  assert.deepEqual(queued.counts,{already_confirmed:1,queued:2,review:6});
  const reason=queued.review.map(item=>item.reason).sort();
  assert.deepEqual(reason,['invoice_attached_elsewhere','legacy_batch_needs_review','original_attachment_target_conflict','original_attachment_unverified',
    'original_service_not_verified','original_service_not_verified']);
  expect(await post('/invoice-jobs',{jobs:[manual]}),200);
  await tick();
  assert.deepEqual(readJobs,[manual.qrValue],'a new scan takes priority on the next scheduled lease');
  await tick();
  await tick();
  assert.deepEqual(readJobs.toSorted(),[job.qrValue,invoiceOrigin+'history-only',manual.qrValue].toSorted());
  const status=expect(await request(api+'/invoice-status'),200);
  assert.deepEqual(status.counts,{already_confirmed:1,completed:3,review:6});
  const overview=expect(await request(api+'/state',{token:ro}),200).baselineProgress;
  assert.deepEqual(overview.invoices,status.counts);
  assert.deepEqual(overview.invoiceImport,{state:'ready',reason:'',jobCount:9});
  assert(!JSON.stringify(overview).includes(invoiceOrigin)&&!JSON.stringify(overview).includes(machineId),
    'The installation status reports aggregate progress and leaves receipt and target details private');
  const updated=expect(await request(api+'/delta?cursor='+initial.nextCursor,{token:ro}),200).changes;
  assert.equal(updated.length,3);
  for (const invoice of updated) {
    assert.equal(invoice.kind,'invoice');
    assert.match(invoice.operationId,/^invoice:[a-f0-9]{64}$/);
    assert.equal(invoice.machineId,machineId);
    assert.equal(invoice.serviceId,invoice.data.qrUrl===job.qrValue?serviceId:secondServiceId);
    assert.equal(invoice.data.legacySource,invoice.data.qrUrl===manual.qrValue?'targeted-scan':
      invoice.data.qrUrl===job.qrValue?'legacy-operation':'service-history');
    if(invoice.data.qrUrl===job.qrValue){
      assert.equal(invoice.data.targetedOperationId,'');
      assert.equal(invoice.data.linkAuthority,'verified-original-qr-link');
    }else assert.equal(invoice.data.linkAuthority,undefined);
    assert.equal(invoice.data.plate,'HTP-527');
    assert.equal(invoice.data.invoiceDate,'2026-11-25');
    assert.equal(invoice.data.odometerKm,'12456');
    assert.equal(invoice.data.totalAmount,'124,00');
    const updatedFile=await (await runtime.getR2Bucket('FLEET_DOCUMENTS')).get('sha256/'+invoice.data.sha256);
    assert.equal(digest(Buffer.from(await updatedFile.arrayBuffer())),invoice.data.sha256);
  }
  const document=sha=>api+'/invoice-document?sha256='+sha;
  expect(await request(document(digest(confirmedBytes)),{token:''}),401);
  expect(await request(document(digest(confirmedBytes)),{sendEpoch:'old',token:ro}),409);
  expect(await request(document(digest(archivedBytes)),{token:ro}),404);
  const replicaDownload=async sha=>{
    const result=await runtime.dispatchFetch(origin+document(sha),{headers:{Authorization:'Bearer '+ro,'X-Fleet-Epoch':epoch}});
    assert.equal(result.status,200);
    assert.equal(result.headers.get('X-Fleet-Sha256'),sha);
    assert.equal(result.headers.get('Cache-Control'),'no-store');
    const bytes=Buffer.from(await result.arrayBuffer());
    assert.equal(result.headers.get('X-Fleet-Size'),String(bytes.length));
    assert.equal(digest(bytes),sha);
    return bytes;
  };
  assert.deepEqual(await replicaDownload(digest(confirmedBytes)),confirmedBytes);
  assert.deepEqual(await replicaDownload(fileSha),fileBytes,'an original photograph may be replayed with its invoice');
  const existing=initial.changes[2];
  const removed={operationId:'fixture-replica-tombstone',kind:'invoice',machineId,recordId:existing.recordId,
    serviceId,expectedRevision:1,deleted:true,data:null};
  assert.equal(expect(await post('/mutations',{operations:[removed]}),200).operations[0].status,'committed');
  assert.deepEqual(await replicaDownload(digest(confirmedBytes)),confirmedBytes,'a previous verified page remains restorable');
  await testSourceCatchUp();
  const compactMachine={...machine,data:{id:machineId,name:'Μηχανή Α'}};
  await testBlocked('missing-document',[snapshot,compactMachine,service],'baseline_document_missing',3);
  await testBlocked('duplicate-record',[snapshot,compactMachine,compactMachine],'baseline_duplicate_record',0);
  await testBlocked('duplicate-after-progress',[snapshot,machine,compactMachine],'baseline_duplicate_record',2);
  await testBlocked('missing-parent',[snapshot,{...service,data:{...service.data,attachments:[]}}],'baseline_parent_missing',2);
  await testBlocked('missing-file-proof',[snapshot,records.at(-1)],'baseline_document_proof_mismatch',0);
  await testRegularInitialTransfer();
  console.log('PASS actual Android transfer with Workerd/D1/R2: lost ACK, restart, verified baseline and source deltas, retained conflicts, exact service scope, preserved original invoice and recovered QR.');
} finally {
  if(runtime) await runtime.dispose();
  fs.rmSync(dir,{recursive:true,force:true});
}
