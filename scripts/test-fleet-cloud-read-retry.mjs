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
