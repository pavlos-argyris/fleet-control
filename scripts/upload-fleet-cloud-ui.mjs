import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, posix, sep } from 'node:path';

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const worker = 'fleet-control-fleet';
const tested = process.env.TESTED_SHA;
assert.match(tested ?? '', /^[0-9a-f]{40}$/);
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), tested);
assert.ok(/^[a-f0-9]{32}$/i.test(account ?? '') && process.env.CLOUDFLARE_API_TOKEN,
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
  const rawText = await response.text();
  let payload = null;
  try { payload = JSON.parse(rawText); } catch {}
  if (!response.ok || !payload?.success) {
    const codes = (payload?.errors || []).map(error => Number(error.code)).filter(Number.isFinite);
    throw new Error(`Cloudflare ${method} failed (HTTP ${response.status}; codes ${codes.join(',') || 'none'})`);
  }
  return payload.result;
}

const workerInfo = resource => request(`${script}/${resource}`);
// Capture the rollback target at run time, without publishing deployment IDs.
// Refuse an unexpected/in-progress release rather than replacing it.
const [baselineDeployments, baselineVersions] = await Promise.all([
  workerInfo('deployments'), workerInfo('versions')
]);
const baseline = baselineDeployments.deployments[0]?.versions;
assert.equal(baseline?.length, 1, 'Expected exactly one active production version');
assert.equal(baseline[0].percentage, 100, 'Expected a fully active production version');
const previous = baseline[0].version_id;
const previousLatest = baselineVersions.items[0]?.id;
assert.ok(previousLatest === previous, 'A separate unpublished candidate exists; review before release');
const baselineVersion = await workerInfo('versions/' + previous);
assert.ok(baselineVersion.annotations?.['workers/message']?.includes('#200'),
  'Unexpected production baseline; review the independent Fleet release before activation');
async function verifyRemoteVersion(expectedLatest = previousLatest) {
  const [deployments, versions] = await Promise.all([workerInfo('deployments'), workerInfo('versions')]);
  assert.ok(deployments.deployments[0].versions.length===1 && deployments.deployments[0].versions[0].version_id===previous && deployments.deployments[0].versions[0].percentage===100, 'Production version changed');
  assert.ok(versions.items[0]?.id === expectedLatest, 'Unexpected latest Worker version');
  assert.equal(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' }).split('\t')[0], tested);
}
const [settings, subdomain, version] = await Promise.all([
  workerInfo('settings'), workerInfo('subdomain'), workerInfo('versions/' + previous), verifyRemoteVersion()
]);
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
const dbBinding = bindings.get('FLEET_DB');
const database = dbBinding?.id || dbBinding?.database_id;
assert.ok(dbBinding?.type === 'd1' && typeof database === 'string' && database.length > 0);
const bucketBinding = bindings.get('FLEET_DOCUMENTS');
const bucket = bucketBinding?.bucket_name;
assert.ok(bucketBinding?.type === 'r2_bucket' && typeof bucket === 'string' && bucket.length > 0);
const readerBinding = bindings.get('FLEET_INVOICE_READER');
assert.ok(readerBinding?.type === 'service' && typeof readerBinding.service === 'string' && readerBinding.service.length > 0);
for (const name of ['FLEET_WORKSPACE_AUTHORITY', 'FLEET_WORKSPACE_SCHEMA', 'FLEET_WEB_READ_ENABLED', 'FLEET_INVOICE_PROCESSING']) {
  assert.ok(bindings.get(name)?.type === 'plain_text' && bindings.get(name).text === '1', `Production ${name} is inactive`);
}
const lifecycle = bindings.get('FLEET_SERVICE_LIFECYCLE');
assert.ok(lifecycle?.type === 'plain_text' && lifecycle.text === '1', 'Keep the active service lifecycle setting');
console.log('Active plain_text flags:', [...bindings.values()]
  .filter(b => b.type === 'plain_text' && (b.text === '0' || b.text === '1'))
  .map(b => `${b.name}=${b.text}`).sort().join(', '));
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
  annotations:{'workers/tag':'fleet-ui-' + tested,'workers/message':'#203 Fleet Cloud CSRF session recovery (#158)'},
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
console.log('Staged Fleet Worker version and confirmed unchanged bindings/runtime');

async function deployWorker(versionId, message) {
  return request(`${script}/deployments`, {
    method: 'POST',
    body: JSON.stringify({
      strategy: 'percentage',
      versions: [{ version_id: versionId, percentage: 100 }],
      annotations: { 'workers/message': message }
    })
  });
}

async function smokeTest() {
  const origin = 'https://fleet-control-fleet.pavlosargyris.workers.dev';
  const uiUrl = `${origin}/fleet-ui/?smoke=${tested}`;
  const accessUrl = `${origin}/fleet-ui/cloud-access.js?build=${tested}`;
  const sessionUrl = `${origin}/api/fleet-web/v1/session`;
  const folderUrl = `${origin}/api/fleet-web/v1/folder/completeness`;
  const insuranceUrl = `${origin}/api/fleet-web/v1/insurance/summary`;
  const kteoUrl = `${origin}/api/fleet-web/v1/kteo/summary`;
  const obligationsUrl = `${origin}/api/fleet-web/v1/obligations`;
  const financialsUrl = `${origin}/api/fleet-web/v1/financials/fleet`;
  const mergeUrl = `${origin}/fleet-ui/api/admin/service-merge`;
  const swUrl = `${origin}/fleet-ui/sw.js`;
  const syncUrl = `${origin}/fleet-ui/api/sync?paged=1&view=cards`;
  const historyUrl = `${origin}/fleet-ui/api/sync/bike?view=history&id=fixture`;
  const appAsset = Object.keys(manifest).find(asset => asset.endsWith('/app.js'));
  assert.ok(appAsset, 'Missing tested Cloud app asset');
  const appUrl = new URL(`${appAsset}?build=${tested}`,uiUrl);
  const stylesheet = Object.keys(manifest).find(asset => asset.endsWith('/premium-teal.css'));
  const scriptAsset = Object.keys(manifest).find(asset => asset.endsWith('/premium-teal.js'));
  const engineAsset = Object.keys(manifest).find(asset => asset.endsWith('/maintenance-engine.js'));
  const nextCssAsset = Object.keys(manifest).find(asset => asset.endsWith('/fleet-next-182.css'));
  const nextJsAsset = Object.keys(manifest).find(asset => asset.endsWith('/fleet-next-182.js'));
  assert.ok(stylesheet && scriptAsset && engineAsset && nextCssAsset && nextJsAsset && manifest['/fleet-ui/sw.js'], 'Missing tested #182 Fleet UI assets');
  const cssUrl = new URL(`${stylesheet}?build=${tested}`, uiUrl);
  const jsUrl = new URL(`${scriptAsset}?build=${tested}`, uiUrl);
  const engUrl = new URL(`${engineAsset}?build=${tested}`, uiUrl);
  const nextCssUrl = new URL(`${nextCssAsset}?build=${tested}`, uiUrl);
  const nextJsUrl = new URL(`${nextJsAsset}?build=${tested}`, uiUrl);
  let last = 'no response';
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const noStore = { redirect: 'manual', headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) };
      const [accessRes, uiRes, sessionRes, folderRes, insuranceRes, kteoRes, obligationsRes, financialsRes, mergeRes, swRes, cssRes, jsRes, engRes, nextCssRes, nextJsRes, appRes, syncRes, historyRes] = await Promise.all([
        fetch(accessUrl, noStore),
        fetch(uiUrl, noStore),
        fetch(sessionUrl, noStore),
        fetch(folderUrl, noStore),
        fetch(insuranceUrl, noStore),
        fetch(kteoUrl, noStore),
        fetch(obligationsUrl, noStore),
        fetch(financialsUrl, noStore),
        fetch(mergeUrl, noStore),
        fetch(swUrl, noStore),
        fetch(cssUrl, noStore),
        fetch(jsUrl, noStore),
        fetch(engUrl, noStore),
        fetch(nextCssUrl, noStore),
        fetch(nextJsUrl, noStore),
        fetch(appUrl, noStore),
        fetch(syncUrl, noStore),
        fetch(historyUrl, noStore)
      ]);
      const [accessJs, uiHtml, sessionPayload, folderPayload, insurancePayload, kteoPayload, obligationsPayload, financialsPayload, mergePayload, swJs, css, js, eng, nextCss, nextJs, appJs, syncPayload, historyPayload] = await Promise.all([
        accessRes.text(),
        uiRes.text(),
        sessionRes.json(),
        folderRes.json(),
        insuranceRes.json(),
        kteoRes.json(),
        obligationsRes.json(),
        financialsRes.json(),
        mergeRes.json(),
        swRes.text(),
        cssRes.text(),
        jsRes.text(),
        engRes.text(),
        nextCssRes.text(),
        nextJsRes.text(),
        appRes.text(),
        syncRes.json(),
        historyRes.json()
      ]);
      if (
        accessRes.status === 200 && accessJs.includes('fetch: fleetFetch') && accessJs.includes('csrf_required') &&
        uiRes.status === 200 && uiHtml.includes('cloud-access.js?build=' + tested) &&
        uiHtml.includes('data-fleet-theme="light"') &&
        uiHtml.includes('content="#E8ECF0"') &&
        uiHtml.includes(`?build=${tested}`) &&
        swRes.status === 200 && swJs.includes('notificationclick') && !swJs.includes("addEventListener('fetch'") &&
        cssRes.status === 200 && css.includes('--sb-major-bg: #DCE8F5') && css.includes('--sb-confirmed: #43856B') && css.includes('.sb-invoice-vbar') && css.includes('.sb-confirmed-icon') &&
        jsRes.status === 200 && js.includes('sbHomeNumericSearch') && js.includes('sbWorkshopSendDialog') && js.includes('sbBikeHistoryMode') && js.includes('sbServiceTabs') && js.includes('sbMergeServiceDialog') && js.includes('sbHubInvUnconfCount') &&
        engRes.status === 200 && eng.includes('FleetMaintenanceEngine') && eng.includes('resolveCategoryAnchor') && eng.includes('isInitialServiceEntry') &&
        nextCssRes.status === 200 && nextCss.includes('.sb-fin-hero') &&
        nextJsRes.status === 200 && nextJs.includes('sbFolderHubView') &&
        appRes.status === 200 && appJs.includes('Το Fleet Cloudflare επέστρεψε μη έγκυρη απόκριση') &&
        appJs.includes('redirect: "error"') && appJs.includes('FleetCloudAccess?.fetch') &&
        syncRes.status === 401 && syncPayload.error === 'session_required' &&
        historyRes.status === 401 && historyPayload.error === 'session_required' &&
        sessionRes.status === 401 && sessionPayload.error === 'session_required' &&
        folderRes.status === 401 && folderPayload.error === 'session_required' &&
        insuranceRes.status === 401 && insurancePayload.error === 'session_required' &&
        kteoRes.status === 401 && kteoPayload.error === 'session_required' &&
        obligationsRes.status === 401 && obligationsPayload.error === 'session_required' &&
        financialsRes.status === 401 && financialsPayload.error === 'session_required' &&
        mergeRes.status === 401 && mergePayload.error === 'session_required'
      ) {
        return;
      }
      last = `UI ${uiRes.status} build=${uiHtml.includes(`?build=${tested}`)} seenBuild=${/build=([0-9a-f]{8})/.exec(uiHtml)?.[1] || 'none'} jsOk=${js.includes('sbMergeServiceDialog') && js.includes('sbHubInvUnconfCount')} SW ${swRes.status} CSS ${cssRes.status} JS ${jsRes.status} ENG ${engRes.status} NEXT ${nextCssRes.status}/${nextJsRes.status} retryApp ${appRes.status} sync ${syncRes.status}/${historyRes.status} auth ${sessionRes.status}/${folderRes.status}/${insuranceRes.status}/${kteoRes.status}/${obligationsRes.status}/${financialsRes.status}/${mergeRes.status}(${financialsPayload?.error || ''})`;
    } catch (error) {
      last = String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error('Production smoke test failed: ' + last);
}

await verifyRemoteVersion(uploaded.id);
let activation;
try {
  activation = await deployWorker(uploaded.id, 'Activate #203 Fleet Cloud CSRF session recovery (#158)');
  const after = await workerInfo('deployments');
  assert.ok(after.deployments[0].versions.length===1 && after.deployments[0].versions[0].version_id===uploaded.id && after.deployments[0].versions[0].percentage===100, 'Candidate is not fully active');
  await smokeTest();
} catch (error) {
  console.error('Activation/smoke failure:', error);
  if (activation) {
    const active = (await workerInfo('deployments')).deployments[0];
    assert.ok(active.id === activation.id, 'Production changed after activation. Review the current deployment before rollback.');
    console.error('Rolling back to the verified previous active Worker version');
    await deployWorker(previous, 'Automatic rollback after failed #203 Fleet Cloud smoke check');
  }
  throw error;
}
console.log('Active Fleet Worker version verified; rollback version retained.');

