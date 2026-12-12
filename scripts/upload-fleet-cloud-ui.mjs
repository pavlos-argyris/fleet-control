import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, posix, sep } from 'node:path';

const account = 'ac2dce0054add79c1f2c8b96c6b74609';
const worker = 'fleet-control-fleet';
const previous = 'a601cafd-b1c4-488f-83a0-2eeb9bbce835';
const database = '0d4dae88-f169-4199-814a-0416ea5b3647';
const bucket = 'fleet-control-fleet-documents';
const reader = 'fleet-control-invoice-reader-rehearsal-v2';
const previousReader = '61333cb2-2b73-4757-ab15-fc85f487f497';
const tested = process.env.TESTED_SHA;
assert.match(tested ?? '', /^[0-9a-f]{40}$/);
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), tested);
assert.ok(process.env.CLOUDFLARE_ACCOUNT_ID === account && process.env.CLOUDFLARE_API_TOKEN,
  'Expected the existing production Cloudflare account credentials');

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { hash } = createRequire(require.resolve('wrangler/package.json'))('blake3-wasm');
const root = `/accounts/${account}/workers`;
const script = `${root}/scripts/${worker}`;

async function request(path, { method = 'GET', body, token = process.env.CLOUDFLARE_API_TOKEN } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (typeof body === 'string') headers['Content-Type'] = 'application/json';
  const response = await fetch('https://api.cloudflare.com/client/v4' + path, {
    method, headers, body,
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`Cloudflare ${method} ${path} failed (HTTP ${response.status})`);
  const payload = await response.json();
  if (!payload.success) throw new Error(`Cloudflare rejected ${method} ${path}`);
  return payload.result;
}

const workerInfo = resource => request(`${script}/${resource}`);
const readerScript = `${root}/scripts/${reader}`;
const readerInfo = resource => request(`${readerScript}/${resource}`);
async function verifyRemoteVersion() {
  const [deployments, versions] = await Promise.all([workerInfo('deployments'), workerInfo('versions')]);
  assert.deepEqual(deployments.deployments[0].versions, [{ version_id: previous, percentage: 100 }]);
  assert.equal(versions.items[0]?.id, previous, 'A different Worker version was uploaded');
  assert.equal(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' }).split('\t')[0], tested);
}
const [settings, subdomain, version] = await Promise.all([
  workerInfo('settings'), workerInfo('subdomain'), workerInfo('versions/' + previous), verifyRemoteVersion()
]);
const readerPaths=['subdomain','deployments','versions','versions/'+previousReader];
const [readerSubdomain, readerDeployments, readerVersions, readerVersion] = await Promise.all(readerPaths.map(readerInfo));
const readerAllTraffic = [{version_id:previousReader,percentage:100}];
assert.equal(readerSubdomain.enabled,false);
assert.equal(readerSubdomain.previews_enabled ?? false,false);
assert.deepEqual(readerDeployments.deployments[0].versions,readerAllTraffic);
assert.equal(readerVersions.items[0]?.id,previousReader);
const readerBundle=readFileSync('.build/reader-deploy/reader.mjs');
const readerManifest=JSON.parse(readFileSync('.build/reader-deploy/manifest.json','utf8'));
assert.equal(readerManifest.format,'fleet-invoice-reader-bundle-v1');
assert.equal(readerManifest.commit,tested);
assert.equal(readerManifest.privateOnly,true);
assert.equal(readerManifest.bytes,readerBundle.length);
assert.equal(readerManifest.sha256,createHash('sha256').update(readerBundle).digest('hex'));
const readerRuntime=readerVersion.resources.script_runtime;
assert.equal(readerRuntime.compatibility_date,readerManifest.compatibilityDate);
const readerBindings=readerVersion.resources.bindings;
assert.deepEqual(readerBindings.map(b=>b.name).sort(),['FLEET_BROWSER','FLEET_BROWSER_RENDER_ENABLED','FLEET_DOCUMENTS']);
assert.ok(readerBindings.some(b=>b.name==='FLEET_BROWSER'&&b.type==='browser'&&b.version===2));
assert.ok(readerBindings.some(b=>b.name==='FLEET_BROWSER_RENDER_ENABLED'&&b.type==='plain_text'&&b.text==='1'));
assert.ok(readerBindings.some(b=>b.name==='FLEET_DOCUMENTS'&&b.type==='r2_bucket'&&b.bucket_name===bucket));
assert.equal(subdomain.enabled, true);
assert.equal(subdomain.previews_enabled, false);
const runtime = version.resources.script_runtime;
assert.equal(runtime.compatibility_date, settings.compatibility_date);
const bindingIdentity = binding => [binding.name, binding.type, binding.id || binding.database_id,
  binding.bucket_name, binding.service, binding.environment, binding.type === 'plain_text' ? binding.text : undefined];
const identities = bindings => bindings.map(bindingIdentity).sort((a,b) => a[0].localeCompare(b[0]));
const sameBindings = (a,b) => JSON.stringify(identities(a)) === JSON.stringify(identities(b));
assert.ok(sameBindings(settings.bindings, version.resources.bindings), 'The active Worker configuration changed');
const bindings = new Map(settings.bindings.map(binding => [binding.name, binding]));
assert.ok(bindings.get('FLEET_DB')?.type === 'd1' && bindings.get('FLEET_DB').id === database);
assert.ok(bindings.get('FLEET_DOCUMENTS')?.type === 'r2_bucket' && bindings.get('FLEET_DOCUMENTS').bucket_name === bucket);
assert.ok(bindings.get('FLEET_INVOICE_READER')?.type === 'service' && bindings.get('FLEET_INVOICE_READER').service === reader);
for (const name of ['FLEET_WORKSPACE_AUTHORITY', 'FLEET_WORKSPACE_SCHEMA', 'FLEET_WEB_READ_ENABLED', 'FLEET_INVOICE_PROCESSING']) {
  assert.ok(bindings.get(name)?.type === 'plain_text' && bindings.get(name).text === '1', `Production ${name} is inactive`);
}
const lifecycle = bindings.get('FLEET_SERVICE_LIFECYCLE');
assert.ok(lifecycle?.type === 'plain_text' && lifecycle.text === '1', 'Keep the active service lifecycle setting');
const versionBindings = version.resources.bindings.filter(binding => binding.type !== 'secret_text').map(binding => {
  const { name, type, text, service, environment, bucket_name, id, database_id } = binding;
  assert.ok(['plain_text','service','d1','r2_bucket','assets'].includes(type), 'An unsupported binding requires review');
  return { name, type, text, service, environment, bucket_name, id:id || database_id };
});
const service = bindings.get('FLEET_INVOICE_READER');
const example = JSON.parse(readFileSync('cloudflare-worker/wrangler.hybrid-transfer.example.jsonc', 'utf8'));
const { html_handling, not_found_handling, run_worker_first } = example.assets;
assert.deepEqual(runtime.assets.raw_run_worker_first, run_worker_first);
assert.equal(runtime.assets.html_handling, html_handling);
assert.equal(runtime.assets.not_found_handling, not_found_handling);
assert.equal(runtime.assets.base_path, '/');
assert.equal(runtime.assets.serve_directly, true);
const config = {
  name: worker,
  main: '../cloudflare-worker/hybrid-fleet/worker.js',
  compatibility_date: settings.compatibility_date,
  compatibility_flags: settings.compatibility_flags,
  workers_dev: true,
  preview_urls: false,
  keep_vars: true,
  assets: { ...example.assets, directory: './fleet-cloud-ui' },
  vars: { FLEET_SERVICE_LIFECYCLE: '0' },
  d1_databases: [{ binding: 'FLEET_DB', database_name: worker, database_id: database }],
  r2_buckets: [{ binding: 'FLEET_DOCUMENTS', bucket_name: bucket }],
  services: [{ binding: service.name, service: service.service, environment: service.environment }]
};
const configPath = '../.build/fleet-cloud-ui-upload.json';
writeFileSync('.build/fleet-cloud-ui-upload.json', JSON.stringify(config));
execFileSync('npx', ['--no-install', 'wrangler', 'versions', 'upload', '--config', configPath, '--strict', '--dry-run',
  '--outdir', '../.build/fleet-cloud-ui-worker'], { cwd: 'cloudflare-worker', stdio: 'inherit' });

const assetDir = '.build/fleet-cloud-ui';
const contentTypes = { '.js':'application/javascript', '.css':'text/css', '.html':'text/html', '.png':'image/png' };
const manifest = {}, content = new Map();
for (const file of globSync('fleet-ui/**/*', { cwd: assetDir }).sort()) {
  const full = `${assetDir}/${file}`;
  const info = lstatSync(full);
  if (info.isDirectory()) continue;
  const extension = extname(file), type = contentTypes[extension];
  assert.ok(info.isFile() && type, 'Unexpected file in the Cloud UI bundle');
  const data = readFileSync(full), base64 = data.toString('base64');
  const key = hash(base64 + extension.slice(1)).toString('hex').slice(0,32);
  manifest['/' + file.split(sep).join(posix.sep)] = { hash:key, size:data.length };
  content.set(key, { data, base64, type });
}
assert.ok(manifest['/fleet-ui/index.html'] && manifest['/fleet-ui/cloud-access.js']);
const session = await request(`${script}/assets-upload-session`, { method:'POST', body:JSON.stringify({manifest}) });
assert.ok(session.jwt && Array.isArray(session.buckets));
const files = session.buckets.flat();
const claims = JSON.parse(Buffer.from(session.jwt.split('.')[1], 'base64url').toString('utf8'));
let completion = files.length ? '' : session.jwt;
if (claims.wrangler_single_asset_uploads) {
  for (const key of files) {
    const asset = content.get(key);
    assert.ok(asset, 'Cloudflare requested an unknown asset');
    const result = await request(`${root}/assets/upload/${key}`, { method:'POST',
      body:new Blob([asset.data], {type:asset.type}), token:session.jwt });
    completion = result?.jwt || completion;
  }
} else {
  for (const bucket of session.buckets) {
    if (!bucket.length) continue;
    const form = new FormData();
    for (const key of bucket) {
      const asset = content.get(key);
      assert.ok(asset, 'Cloudflare requested an unknown asset');
      form.append(key, new Blob([asset.base64], {type:asset.type}), key);
    }
    const result = await request(`${root}/assets/upload?base64=true`, { method:'POST', body:form, token:session.jwt });
    completion = result?.jwt || completion;
  }
}
assert.ok(completion, 'Missing verified asset upload receipt');

const main = 'worker.js';
const metadata = { main_module:main, bindings:versionBindings, keep_bindings:['secret_text','secret_key'],
  compatibility_date:settings.compatibility_date, compatibility_flags:settings.compatibility_flags,
  annotations:{'workers/tag':'fleet-ui-' + tested,'workers/message':'Fleet invoice selection and retry reconciliation'},
  assets:{jwt:completion,config:{html_handling,not_found_handling,run_worker_first}} };
const form = new FormData();
form.append('metadata', new Blob([JSON.stringify(metadata)], {type:'application/json'}));
form.append(main, new Blob([readFileSync('.build/fleet-cloud-ui-worker/' + main)], {type:'application/javascript+module'}), main);
await verifyRemoteVersion();
const uploaded = await request(`${script}/versions`, {method:'POST',body:form});
const candidate = await workerInfo('versions/' + uploaded.id);
assert.equal(candidate.annotations['workers/tag'], metadata.annotations['workers/tag']);
assert.deepEqual(candidate.resources.script_runtime, runtime, 'The candidate changed Worker runtime settings');
assert.ok(sameBindings(candidate.resources.bindings,[...bindings.values()]), 'The candidate changed Worker bindings');
const after = await workerInfo('deployments');
assert.deepEqual(after.deployments[0].versions, [{ version_id: previous, percentage: 100 }]);
console.log(`Verified inactive Fleet Worker Version ID: ${uploaded.id}`);

const [latestReader, activeReader]=await Promise.all([readerInfo('versions'),readerInfo('deployments')]);
assert.equal(latestReader.items[0]?.id,previousReader);
assert.deepEqual(activeReader.deployments[0].versions,readerAllTraffic);
assert.equal(execFileSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'}).split('\t')[0],tested);
const readerMetadata={main_module:'reader.mjs',bindings:readerBindings,
  compatibility_date:readerRuntime.compatibility_date,
  annotations:{'workers/tag':'fleet-reader-'+tested,'workers/message':'Verify original PDFs and preserve unreadable originals'}};
const readerForm=new FormData();
readerForm.append('metadata',new Blob([JSON.stringify(readerMetadata)],{type:'application/json'}));
readerForm.append('reader.mjs',new Blob([readerBundle],{type:'application/javascript+module'}),'reader.mjs');
const uploadedReader=await request(`${readerScript}/versions`,{method:'POST',body:readerForm});
const [readerCandidate,readerActiveAfter]=await Promise.all([readerInfo('versions/'+uploadedReader.id),readerInfo('deployments')]);
assert.equal(readerCandidate.annotations['workers/tag'],readerMetadata.annotations['workers/tag']);
assert.deepEqual(readerCandidate.resources.script_runtime,readerRuntime);
assert.deepEqual(readerCandidate.resources.bindings,readerBindings);
assert.deepEqual(readerActiveAfter.deployments[0].versions,readerAllTraffic);
console.log(`Verified inactive Invoice Reader Version ID: ${uploadedReader.id}`);
