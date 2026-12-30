import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { DIRECT_ORIGIN, FLEET_ORIGIN } from '../cloudflare-worker/src/redirect.js';

const tested=process.env.TESTED_SHA;
assert.match(tested??'',/^[a-f0-9]{40}$/);
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const verifyMain=()=>{
  assert.equal(git('rev-parse','HEAD'),tested,'Expected the exact tested source');
  assert.equal(git('ls-remote','origin','refs/heads/main').split('\t')[0],tested,'Main changed after CI');
};
verifyMain();
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
assert.ok(account && token,'An existing Cloudflare connection is required');
const worker='fleet-control', origin='https://fleet-control.pavlosargyris.workers.dev';
const script='/accounts/'+account+'/workers/scripts/'+worker;
async function api(resource,method='GET',body){
  const res=await fetch('https://api.cloudflare.com/client/v4'+script+'/'+resource,{
    method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)
  });
  const result=await res.json();
  if(!res.ok||!result.success)throw new Error('Legacy Worker API '+method+' failed (HTTP '+res.status+')');
  return result.result;
}
const current=async()=> (await api('deployments')).deployments[0];
const version=async id=>api('versions/'+id);
const bindingIdentity=v=>v.resources.bindings.map(b=>b.name+':'+b.type).sort();
const baseline=await current();
assert.equal(baseline.versions.length,1);
assert.equal(baseline.versions[0].percentage,100);
const previous=baseline.versions[0].version_id, old=await version(previous);
assert.ok((await api('versions')).items[0].id===previous,'A separate staged legacy version exists');
assert.equal(old.resources.script_runtime.migration_tag,'fleet-events-v1','Historical namespace migration identity changed');
assert.ok(old.resources.bindings.every(b=>['secret_text','secret_key'].includes(b.type)),
  'Unexpected business bindings on retired Worker');
async function smoke(){
  const req=path=>fetch(origin+path,{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(15000)});
  const [sw,sync,bike,home,fleet,direct]=await Promise.all([
    req('/service-worker.js'),req('/api/sync'),req('/api/sync/bike'),req('/'),req('/fleet-ui/'),req('/direct')
  ]);
  assert.equal(sw.status,200);assert.match(sw.headers.get('content-type')||'',/javascript/);
  assert.equal(sw.headers.get('cache-control'),'no-store');assert.equal(sw.headers.get('location'),null);
  const js=await sw.text();assert.match(js,/registration\.unregister/);assert.doesNotMatch(js,/caches\.delete|indexedDB|localStorage/);
  for(const response of [sync,bike]){
    assert.equal(response.status,410);assert.equal(response.headers.get('location'),null);
    const data=await response.json();assert.equal(data.code,'fleet_origin_retired');assert.equal(data.fleetOrigin,FLEET_ORIGIN);
  }
  for(const [response,destination] of [[home,FLEET_ORIGIN],[fleet,FLEET_ORIGIN],[direct,DIRECT_ORIGIN]]){
    assert.equal(response.status,302);assert.equal(response.headers.get('location'),destination+'/');
  }
}
let activation;
try{
  // Use the repository's existing Wrangler configuration/migration flow.
  execFileSync(process.execPath,['scripts/configure-worker.mjs'],{env:{...process.env,FLEET_WORKER_NAME:worker},stdio:'pipe'});
  assert.equal(JSON.parse(fs.readFileSync('cloudflare-worker/wrangler.jsonc','utf8')).name,worker);
  verifyMain();
  assert.ok((await current()).id===baseline.id,'Production changed before legacy publication');
  try{
    execFileSync('npx',['--no-install','wrangler','deploy'],{cwd:'cloudflare-worker',stdio:'pipe'});
  }catch{throw new Error('Legacy Wrangler deployment failed; verify production state before retrying');}
  activation=await current();
  assert.ok(activation.id!==baseline.id,'No new deployment returned');
  assert.equal(activation.versions.length,1);
  assert.equal(activation.versions[0].percentage,100);
  const candidate=await version(activation.versions[0].version_id);
  assert.deepEqual(bindingIdentity(candidate),bindingIdentity(old),'Legacy binding identity changed');
  assert.equal(candidate.resources.script_runtime.migration_tag,old.resources.script_runtime.migration_tag);
  assert.equal(candidate.resources.script_runtime.compatibility_date,old.resources.script_runtime.compatibility_date);
  let passed=false;
  for(let n=0;n<10&&!passed;n++){
    try {await smoke();passed=true;} catch {if(n<9)await new Promise(r=>setTimeout(r,2000));}
  }
  if(!passed)throw new Error('Legacy redirect smoke tests did not pass');
}catch(error){
  if(activation&&activation.id!==baseline.id){
    assert.ok((await current()).id===activation.id,'Production changed after activation; manual review required');
    await api('deployments','POST',{strategy:'percentage',versions:[{version_id:previous,percentage:100}],annotations:{'workers/message':'Rollback: #200 legacy redirect verification failed'}});
    assert.ok((await current()).versions[0].version_id===previous,'Rollback did not restore the expected version');
    console.error('Previous legacy Worker version restored.');
  }
  throw error;
}
console.log('Legacy redirect publication and smoke verification succeeded; rollback retained.');
