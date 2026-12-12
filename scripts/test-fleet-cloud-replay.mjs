import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { workspaceDocumentKey, workspaceDocumentOperation } from '../cloudflare-worker/src/fleet-workspace-document.js';
import { restoreFleetCloudInvoice } from '../server-runtime/fleet-cloud-invoice.js';
import { restoreFleetWorkspaceChange } from '../server-runtime/fleet-cloud-workspace.js';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules:true,script:'export default {fetch:()=>new Response(null,{status:404})}',
  d1Databases:{DB:'android-fleet-compatibility-fixture'}
}));
const epoch='a'.repeat(32), date='2026-12-03', at=date+'T10:00:00.000Z';
const machineId='synthetic-machine',serviceId='existing-service',plannedServiceId=randomUUID();
const before={id:machineId,name:'Συνθετικό',currentKm:8000,intervalKm:1000,updatedAt:at};
const initial={...before,history:[{id:serviceId,type:'service',km:8000,date,attachments:[{key:'existing.pdf'}]}]};

async function response(result,status) {
  const data=await result.json();
  assert.equal(result.status,status,JSON.stringify(data));
  return data;
}

try {
  const DB=await runtime.getD1Database('DB'), objects=new Map();
  await DB.batch([
    DB.prepare('CREATE TABLE fleet_snapshot(id INTEGER PRIMARY KEY,data TEXT,source TEXT,version INTEGER,updated_at TEXT)'),
    DB.prepare("INSERT INTO fleet_snapshot VALUES(1,?,'android',0,'')").bind(JSON.stringify({bikes:[initial]})),
    DB.prepare('CREATE TABLE vehicle_archives(bike_id TEXT PRIMARY KEY,active INTEGER)'),
    DB.prepare('CREATE TABLE vehicle_registry(bike_id TEXT PRIMARY KEY,name TEXT,odometer INTEGER,status TEXT,version INTEGER,updated_at TEXT)'),
    DB.prepare('CREATE TABLE idempotency_keys(id TEXT PRIMARY KEY,user_id TEXT,action TEXT,response TEXT,created_at TEXT)'),
    DB.prepare('CREATE TABLE native_objects(key TEXT PRIMARY KEY,sha256 TEXT,content_type TEXT)'),
    DB.prepare('CREATE TABLE audit_log(id TEXT PRIMARY KEY,timestamp TEXT,user_id TEXT,user_name TEXT,role TEXT,action TEXT,object_type TEXT,object_id TEXT,old_value TEXT,new_value TEXT,reason TEXT,ip_address TEXT,device_id TEXT,admin_pin_used INTEGER)')
  ]);
  const env={DB,SERVICE_DOCS:{
    put:async (key,file,metadata)=>{
      assert.equal(metadata.customMetadata.bikeId,machineId);
      assert.equal(metadata.customMetadata.entryId,serviceId);
      objects.set(key,file.size);
      await DB.prepare('INSERT INTO native_objects VALUES(?,?,?)').bind(key,file.sha256,file.type).run();
    }
  }};
  const operation='workspace:'+randomUUID();
  const appointment={id:randomUUID(),date,status:'completed',tasks:['Συνθετικός έλεγχος'],completedEntryId:plannedServiceId};
  const note={id:randomUUID(),text:'Συνθετική σημείωση',status:'pending',createdAt:at,updatedAt:at};
  const serviceLifecycle={phase:'in_workshop',sentOn:date,receivedOn:'',requestedWork:['service'],manualFields:{km:true}};
  const service={serviceLifecycle,id:plannedServiceId,type:'service',km:8000,date,appointmentId:appointment.id,createdAt:at,updatedAt:at};
  const update=[
    {operationId:operation+':0',cursor:1,kind:'service',recordId:plannedServiceId,revision:1,before:null,data:service},
    {operationId:operation+':1',cursor:2,kind:'machine',recordId:machineId,revision:2,before,
      data:{...before,nextServiceNotes:[note],serviceAppointments:[appointment]}}
  ];
  for (const change of update) {
    const body=JSON.stringify({epoch,change:{...change,machineId,serviceId:'',deleted:false}});
    assert.equal((await response(await restoreFleetWorkspaceChange(env,body),200)).status,'applied');
    assert.equal((await response(await restoreFleetWorkspaceChange(env,body),200)).reused,true);
  }

  const received={...service,notes:'Επιβεβαιωμένη σημείωση',serviceLifecycle:{
    ...serviceLifecycle,phase:'received',receivedOn:'2026-12-04',manualFields:{km:true,notes:true}
  }};
  const receiptBody=JSON.stringify({epoch,change:{operationId:'workspace:'+randomUUID()+':0',cursor:3,
    machineId,kind:'service',recordId:plannedServiceId,serviceId:'',revision:2,deleted:false,before:service,data:received}});
  assert.equal((await response(await restoreFleetWorkspaceChange(env,receiptBody),200)).status,'applied');
  assert.equal((await response(await restoreFleetWorkspaceChange(env,receiptBody),200)).reused,true);
  const conflictingEdit=JSON.parse(receiptBody);
  conflictingEdit.change.operationId='workspace:'+randomUUID()+':0';
  conflictingEdit.change.data.notes='Αυτόματη αντικατάσταση';
  await response(await restoreFleetWorkspaceChange(env,JSON.stringify(conflictingEdit)),409);

  for (const [mime,bytes] of [
    ['application/pdf',Buffer.from('%PDF-1.4\nSynthetic fixture\n%%EOF')],
    ['image/jpeg',Buffer.from([255,216,255,224,0,4,0,0,255,217])]
  ]) {
    const sha256=createHash('sha256').update(bytes).digest('hex');
    const data={documentOnly:true,name:mime==='application/pdf'?'Συνθετικό.pdf':'Συνθετικό.jpg',
      contentType:mime,size:bytes.length,sha256,uploadedAt:at,uploadId:randomUUID()};
    const change={operationId:await workspaceDocumentOperation(machineId,serviceId,sha256),kind:'invoice',cursor:3+objects.size,
      machineId,serviceId,recordId:'document:'+sha256,revision:1,deleted:false,data};
    const file={__file:true,sha256,size:bytes.length,type:mime,slice:(start,end)=>new Blob([bytes.subarray(start,end)])};
    const body=JSON.stringify({epoch,change});
    const wrongTarget=JSON.stringify({epoch,change:{...change,serviceId:plannedServiceId}});
    await response(await restoreFleetCloudInvoice(env,wrongTarget,file),409);
    await response(await restoreFleetCloudInvoice(env,body,{...file,sha256:'f'.repeat(64)}),409);
    const saved=await response(await restoreFleetCloudInvoice(env,body,file),200);
    assert.deepEqual(saved.document,{key:workspaceDocumentKey(sha256,mime),bikeId:machineId,entryId:serviceId});
    assert.equal((await response(await restoreFleetCloudInvoice(env,body,file),200)).reused,true);
  }
  const {bikes:[bike]}=JSON.parse(await DB.prepare('SELECT data FROM fleet_snapshot WHERE id=1').first('data'));
  assert.deepEqual(bike.nextServiceNotes,[note]);
  assert.deepEqual(bike.serviceAppointments,[appointment]);
  assert.equal(bike.history.length,2);
  assert.deepEqual(bike.history.find(entry=>entry.id===plannedServiceId),received);
  const {attachments}=bike.history.find(entry=>entry.id===serviceId);
  assert.equal(attachments.length,3);
  assert.equal(attachments[0].key,'existing.pdf');
  assert.equal(objects.size,2);
  console.log('PASS Android Fleet replay: maintenance, one planned service and exact-target PDF/photo transfer, with prior files and idempotency preserved.');
} finally {
  await runtime.dispose();
}
