import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
import worker,{FleetEvents,DIRECT_ORIGIN,FLEET_ORIGIN} from '../cloudflare-worker/src/redirect.js';
const poison=new Proxy({},{get(){throw Error('Retired cloud binding accessed');}});
const old=globalThis.fetch;globalThis.fetch=()=>{throw Error('Redirect must not make a subrequest');};
try{
 for(const [path,destination] of [
  ['/','/fleet','/fleet/','/fleet.html','/fleet-cloud','/fleet-cloud/','/fleet-ui','/fleet-ui/','/fleet-ui/index.html'].map(path=>[path,FLEET_ORIGIN]),
  ['/direct','/portal.html','/api/private','/fleet-extra'].map(path=>[path,DIRECT_ORIGIN])
 ].flat()){
  for(const method of ['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']){
   const request=new Request('https://fleet-control.pavlosargyris.workers.dev'+path+'?token=private-fixture&redirect=https://wrong.invalid',{method,headers:{Authorization:'Bearer private-fixture',Cookie:'fc_auth=private-fixture'}});
   const result=await worker.fetch(request,poison,poison);assert.equal(result.status,['GET','HEAD'].includes(method)?302:410);
   assert.equal(result.headers.get('location'),['GET','HEAD'].includes(method)?destination+'/':null);
   assert.equal(result.headers.get('set-cookie'),null);assert.equal(result.headers.get('cache-control'),'no-store');assert.equal(result.headers.get('referrer-policy'),'no-referrer');
   assert.ok(!(await result.text()).includes('private-fixture'));
  }
 }
 // A retired PWA must be able to update/unregister without touching
 // pending local storage or fetching any business data.
 const origin='https://fleet-control.pavlosargyris.workers.dev';
 const sw=await worker.fetch(new Request(origin+'/service-worker.js'),poison,poison);
 assert.equal(sw.status,200);assert.match(sw.headers.get('content-type'),/javascript/);
 assert.equal(sw.headers.get('location'),null);assert.equal(sw.headers.get('cache-control'),'no-store');
 const events={};let waiting=false,unregistered=false;
 vm.runInNewContext(await sw.text(),{self:{addEventListener:(name,fn)=>{events[name]=fn;},skipWaiting:async()=>{waiting=true;},registration:{unregister:async()=>{unregistered=true;}}}});
 for(const name of ['install','activate']){let done;events[name]({waitUntil:value=>{done=value;}});await done;}
 assert.ok(waiting&&unregistered);assert.equal(events.fetch,undefined);
 for(const path of ['/api/sync','/api/sync/bike','/fleet-ui/api/sync']){
  const reply=await worker.fetch(new Request(origin+path+'?private=fixture',{headers:{Authorization:'Bearer private-fixture'}}),poison,poison);
  assert.equal(reply.status,410);assert.equal(reply.headers.get('location'),null);
  const data=await reply.json();assert.equal(data.code,'fleet_origin_retired');assert.equal(data.fleetOrigin,FLEET_ORIGIN);
  assert.ok(!JSON.stringify(data).includes('private-fixture'));
 }
 const retired=new FleetEvents(poison,poison);await retired.alarm();assert.equal((await retired.fetch()).status,410);let closed=false;retired.webSocketMessage({close(code){closed=code===1000;}});assert.ok(closed);
 const config=JSON.parse(fs.readFileSync('cloudflare-worker/wrangler.example.jsonc','utf8'));
 assert.equal(config.main,'src/redirect.js');for(const key of ['assets','d1_databases','r2_buckets','durable_objects','ai'])assert.equal(config[key],undefined);
 assert.deepEqual(config.triggers,{crons:[]},'empty array removes old schedules; omission would retain them');
 assert.deepEqual(config.migrations,[{tag:'fleet-events-v1',new_sqlite_classes:['FleetEvents']}],'existing namespace identity/history is retained without deletion migration');
 console.log('PASS redirect-only Worker: independent Fleet and Direct routes, stripped query, retired writes, no credentials/subrequests/binding/storage/alarm work and no deletion migration');
}finally{globalThis.fetch=old;}

