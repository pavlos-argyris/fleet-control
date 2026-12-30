import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root=process.cwd();
const version=JSON.parse(fs.readFileSync('release-config.json','utf8')).web.version;
const base='cloudflare-worker/public/assets/v'+version+'/app.js';
const patch='cloudflare-worker/hybrid-fleet/ui/classic-app.patch';
const dir=fs.mkdtempSync(path.join(root,'.fleet-retry-test-'));
try {
  fs.copyFileSync(base,path.join(dir,'app.js'));
  execFileSync('git',['apply','--no-index','--directory='+path.relative(root,dir),patch]);
  const app=fs.readFileSync(path.join(dir,'app.js'),'utf8');
  const start=app.indexOf('  async function fetchReadWithRetry(');
  const end=app.indexOf('  async function syncNow()',start);
  assert.ok(start>=0&&end>start);
  const source=app.slice(start,end);
  async function run(responses, cloud=true) {
    let calls=0,seen=[];
    const sandbox={cloudSession:cloud,window:{},currentUser:null,
      fetch:async(url,init)=>{seen.push(init);const item=responses[Math.min(calls++,responses.length-1)];if(item instanceof Error)throw item;return new Response(item.body,{status:item.status,headers:item.headers});},
      setTimeout: fn=>fn()};
    vm.createContext(sandbox);
    const fn=vm.runInContext(source+'\nfetchReadWithRetry',sandbox);
    try {const response=await fn('https://fleet.invalid/api/sync',{headers:{}});return {calls,seen,response};}
    catch(error){return {calls,seen,error};}
  }
  const html={status:200,body:'<!DOCTYPE html><title>Error</title>',headers:{'Content-Type':'text/html','cf-ray':'fixture-ray'}};
  const json={status:200,body:'{"bikes":[]}',headers:{'Content-Type':'application/json; charset=utf-8'}};
  const ok=await run([html,json]);
  assert.equal(ok.calls,2);
  assert.equal(ok.seen[0].redirect,'error');
  assert.deepEqual(await ok.response.json(),{bikes:[]});
  const failed=await run([html]);
  assert.equal(failed.calls,3);
  assert.match(failed.error.message,/HTTP 200, Ray fixture-ray/);
  const edge=await run([{...html,status:522},json]);
  assert.equal(edge.calls,2);
  assert.equal(edge.response.status,200);
  const auth=await run([{...json,status:401,body:'{"error":"session_required"}'}]);
  assert.equal(auth.calls,1);
  assert.equal(auth.response.status,401);
  const direct=await run([html],false);
  assert.equal(direct.calls,1);
  assert.equal(direct.seen[0].redirect,undefined);
  const disconnected=await run([new Error('Network failed'),json]);
  assert.equal(disconnected.calls,2);
  console.log('PASS Cloud read retry: HTML, edge retry, session, network and Direct isolation');
} finally {fs.rmSync(dir,{recursive:true,force:true});}

const accessSource=fs.readFileSync('cloudflare-worker/hybrid-fleet/ui/classic-access.js','utf8');
const okJson=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const csrfRejected=()=>okJson({error:'csrf_required'},403);
async function accessFixture(write,refresh) {
  let sessionReads=0; const calls=[];
  const controls={classList:{remove(){}},addEventListener(){},removeEventListener(){}};
  const sandbox={window:{},document:{getElementById:()=>controls},location:{origin:'https://fleet.invalid'},
    URL,Headers,Response,FormData,Blob,URLSearchParams,
    fetch:async(input,init={})=>{
      const url=new URL(input,'https://fleet.invalid');
      if(url.pathname.endsWith('/session')){
        sessionReads++;
        return sessionReads===1?okJson({authenticated:true,scope:'fleet-owner',csrf:'old-fixture'}):refresh();
      }
      if(url.pathname.endsWith('/status'))return okJson({canEdit:true});
      const call={url:url.href,token:new Headers(init.headers).get('X-Fleet-CSRF'),body:init.body,redirect:init.redirect};
      calls.push(call);return write(call);
    }};
  vm.runInNewContext(accessSource,sandbox);
  await sandbox.window.FleetCloudAccess.ready;
  return {send:sandbox.window.FleetCloudAccess.fetch,calls,reads:()=>sessionReads};
}
const mutation='/fleet-ui/api/sync/bike';
const requestBody=JSON.stringify({service:{id:'fixture-service-operation',km:1234}});
const opts={method:'POST',headers:{'X-Fleet-CSRF':'old-fixture','Content-Type':'application/json'},body:requestBody};
const renew=()=>okJson({authenticated:true,scope:'fleet-owner',csrf:'new-fixture'});
let saved=0;
const rotated=await accessFixture(call=>call.token==='old-fixture'?csrfRejected():(saved++,okJson({saved:true})),renew);
assert.equal((await rotated.send(mutation,opts)).status,200);
assert.deepEqual(rotated.calls.map(c=>c.token),['old-fixture','new-fixture']);
assert.ok(rotated.calls.every(c=>c.body===requestBody&&c.redirect==='error'));
assert.equal(saved,1);
await rotated.send(mutation,opts);
assert.equal(rotated.calls.at(-1).token,'new-fixture');
assert.equal(rotated.reads(),2);
const expired=await accessFixture(csrfRejected,()=>okJson({error:'session_required'},401));
assert.equal((await expired.send(mutation,opts)).status,403);
assert.equal(expired.calls.length,1);
const same=await accessFixture(csrfRejected,()=>okJson({authenticated:true,scope:'fleet-owner',csrf:'old-fixture'}));
assert.equal((await same.send(mutation,opts)).status,403);
assert.equal(same.calls.length,1);
const persistent=await accessFixture(csrfRejected,renew);
assert.equal((await persistent.send(mutation,opts)).status,403);
assert.equal(persistent.calls.length,2);
const ambiguous=await accessFixture(()=>{throw Error('Network failed');},renew);
await assert.rejects(ambiguous.send(mutation,opts),/Network failed/);
assert.equal(ambiguous.calls.length,1);
assert.equal(ambiguous.reads(),1);
const other=await accessFixture(()=>okJson({error:'origin_required'},403),renew);
assert.equal((await other.send(mutation,opts)).status,403);
assert.equal(other.calls.length,1);
assert.equal(other.reads(),1);
await assert.rejects(other.send('https://outside.invalid/api',opts),/Μη έγκυρος προορισμός/);
assert.equal(other.calls.length,1);
const concurrent=await accessFixture(call=>call.token==='old-fixture'?csrfRejected():okJson({saved:true}),renew);
const results=await Promise.all([concurrent.send(mutation,opts),concurrent.send(mutation,opts)]);
assert.ok(results.every(r=>r.status===200));
assert.equal(concurrent.reads(),2);
assert.equal(concurrent.calls.length,4);
const serverError=await accessFixture(()=>okJson({error:'unavailable'},503),renew);
assert.equal((await serverError.send(mutation,opts)).status,503);
assert.equal(serverError.calls.length,1);
const form=new FormData();form.append('operationId','fixture-upload-operation');form.append('file',new Blob(['fixture']),'fixture.txt');
const formUpload=await accessFixture(call=>call.token==='old-fixture'?csrfRejected():okJson({saved:true}),renew);
assert.equal((await formUpload.send('/api/fleet-web/v1/documents',{method:'POST',body:form})).status,200);
assert.ok(formUpload.calls.every(c=>c.body===form));
const controller=new AbortController();
const cancelled=await accessFixture(()=>{controller.abort();return csrfRejected();},renew);
assert.equal((await cancelled.send(mutation,{...opts,signal:controller.signal})).status,403);
assert.equal(cancelled.calls.length,1);
assert.equal(cancelled.reads(),1);
console.log('PASS Cloud write CSRF: session rotation, stable payload, one retry, expired session, concurrent refresh and security isolation');
