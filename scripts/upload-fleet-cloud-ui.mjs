import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, posix, sep } from 'node:path';

const account = 'ac2dce0054add79c1f2c8b96c6b74609';
const worker = 'fleet-control-fleet';
const previous = '92fff5c9-763c-4be1-be92-fc9cd124503d';
const database = '0d4dae88-f169-4199-814a-0416ea5b3647';
const bucket = 'fleet-control-fleet-documents';
const reader = 'fleet-control-invoice-reader-rehearsal-v2';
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
  const rawText = await response.text();
  let payload = null;
  try { payload = JSON.parse(rawText); } catch {}
  if (!response.ok || !payload?.success) {
    const detail = payload?.errors ? JSON.stringify(payload.errors) : rawText.slice(0, 500);
    throw new Error(`Cloudflare ${method} ${path} failed (HTTP ${response.status}): ${detail}`);
  }
  return payload.result;
}

const workerInfo = resource => request(`${script}/${resource}`);
async function verifyRemoteVersion(expectedLatest = previous) {
  const [deployments, versions] = await Promise.all([workerInfo('deployments'), workerInfo('versions')]);
  assert.deepEqual(deployments.deployments[0].versions, [{ version_id: previous, percentage: 100 }]);
  assert.equal(versions.items[0]?.id, expectedLatest, 'Unexpected latest Worker version');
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
  annotations:{'workers/tag':'fleet-ui-' + tested,'workers/message':'#180 Slate Blue Home, Maintenance & Invoices (#158)'},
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
console.log(`Staged Fleet Worker Version ID: ${uploaded.id}`);

async function d1Query(sql, params = []) {
  const result = await request(`/accounts/${account}/d1/database/${database}/query`, {
    method: 'POST',
    body: JSON.stringify({ sql, params })
  });
  const statements = Array.isArray(result) ? result : [result];
  for (const statement of statements) {
    assert.equal(statement.success, true, 'D1 query failed: ' + JSON.stringify(statement));
  }
  return statements.flatMap(statement => statement.results || []);
}

async function applyMigration0024IfNeeded() {
  const tables = ['fleet_central_settings', 'fleet_central_settings_audit', 'fleet_bike_maintenance_overrides', 'fleet_invoice_resolution_audit', 'fleet_invoice_dismissed'];
  const existing = await d1Query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('fleet_central_settings','fleet_central_settings_audit','fleet_bike_maintenance_overrides','fleet_invoice_resolution_audit','fleet_invoice_dismissed')");
  if (existing.length === tables.length) {
    console.log('D1 migration 0024 tables already present; skipping.');
    return;
  }
  const countTable = async t => Number((await d1Query(`SELECT count(*) AS n FROM ${t}`))[0]?.n ?? 0);
  const tracked = ['fleet_sync_credentials', 'fleet_records', 'fleet_mutations', 'fleet_invoice_jobs', 'fleet_pin_owner'];
  const beforeCounts = {};
  for (const t of tracked) beforeCounts[t] = await countTable(t);

  let backup = await request(`/accounts/${account}/d1/database/${database}/export`, {
    method: 'POST',
    body: JSON.stringify({ output_format: 'polling', dump_options: { compatibility: 'd1' } })
  });
  for (let i = 0; i < 40 && backup.status === 'active'; i++) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    backup = await request(`/accounts/${account}/d1/database/${database}/export`, {
      method: 'POST',
      body: JSON.stringify({ output_format: 'polling', current_bookmark: backup.at_bookmark })
    });
  }
  assert.equal(backup.status, 'complete', 'Production D1 pre-migration backup export did not complete');
  if (process.env.GITHUB_STEP_SUMMARY && backup.result?.filename) {
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, `## Issue #180 D1 Backup\n- Export: ${backup.result.filename}\n- Bookmark: ${backup.at_bookmark || ''}\n`, { flag: 'a' });
  }
  const sql = readFileSync('cloudflare-worker/hybrid-fleet/migrations/0024_fleet_maintenance_and_invoice_resolution.sql', 'utf8')
    .replace(/^--.*$/gm, '');
  await d1Query(sql);
  const verify = await d1Query("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('fleet_central_settings','fleet_central_settings_audit','fleet_bike_maintenance_overrides','fleet_invoice_resolution_audit','fleet_invoice_dismissed')");
  assert.equal(verify.length, tables.length, 'D1 migration 0024 verification failed');
  const afterCounts = {};
  for (const t of tracked) afterCounts[t] = await countTable(t);
  assert.deepEqual(afterCounts, beforeCounts, 'Migration 0024 unexpectedly altered existing production table row counts');
  console.log('Applied D1 migration 0024 cleanly after verified D1 backup export.');
}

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
  const uiUrl = 'https://fleet-control-fleet.pavlosargyris.workers.dev/fleet-ui/';
  const sessionUrl = 'https://fleet-control-fleet.pavlosargyris.workers.dev/api/fleet-web/v1/session';
  const stylesheet = Object.keys(manifest).find(asset => asset.endsWith('/premium-teal.css'));
  const scriptAsset = Object.keys(manifest).find(asset => asset.endsWith('/premium-teal.js'));
  const engineAsset = Object.keys(manifest).find(asset => asset.endsWith('/maintenance-engine.js'));
  assert.ok(stylesheet && scriptAsset && engineAsset, 'Missing tested #180 Fleet UI assets');
  const cssUrl = new URL(`${stylesheet}?build=${tested}`, uiUrl);
  const jsUrl = new URL(`${scriptAsset}?build=${tested}`, uiUrl);
  const engUrl = new URL(`${engineAsset}?build=${tested}`, uiUrl);
  let last = 'no response';
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const [uiRes, sessionRes, cssRes, jsRes, engRes] = await Promise.all([
        fetch(uiUrl, { headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) }),
        fetch(sessionUrl, { headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) }),
        fetch(cssUrl, { headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) }),
        fetch(jsUrl, { headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) }),
        fetch(engUrl, { headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) })
      ]);
      const [uiHtml, sessionPayload, css, js, eng] = await Promise.all([uiRes.text(), sessionRes.json(), cssRes.text(), jsRes.text(), engRes.text()]);
      if (
        uiRes.status === 200 &&
        uiHtml.includes('data-fleet-theme="light"') &&
        uiHtml.includes('content="#E8ECF0"') &&
        uiHtml.includes(`?build=${tested}`) &&
        cssRes.status === 200 && css.includes('--sb-major-bg: #DCE8F5') && css.includes('--sb-confirmed: #43856B') && css.includes('.sb-invoice-vbar') &&
        jsRes.status === 200 && js.includes('sbHomeNumericSearch') && js.includes('sbWorkshopSendDialog') &&
        engRes.status === 200 && eng.includes('FleetMaintenanceEngine') &&
        sessionRes.status === 401 &&
        sessionPayload.error === 'session_required'
      ) {
        return;
      }
      last = `UI ${uiRes.status} build=${uiHtml.includes(`?build=${tested}`)} CSS ${cssRes.status} JS ${jsRes.status} ENG ${engRes.status} session ${sessionRes.status} ${sessionPayload.error}`;
    } catch (error) {
      last = String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Production smoke test failed: ' + last);
}

await verifyRemoteVersion(uploaded.id);
await applyMigration0024IfNeeded();
let activation;
try {
  activation = await deployWorker(uploaded.id, 'Activate #180 Slate Blue Home, Maintenance & Invoices (#158)');
  const after = await workerInfo('deployments');
  assert.deepEqual(after.deployments[0].versions, [{ version_id: uploaded.id, percentage: 100 }]);
  await smokeTest();
} catch (error) {
  console.error('Activation/smoke failure:', error);
  if (activation) {
    const active = (await workerInfo('deployments')).deployments[0];
    assert.equal(active.id, activation.id, 'Production changed after activation. Review the current deployment before rollback.');
    console.error('Rolling back to previous active Worker version:', previous);
    await deployWorker(previous, 'Automatic rollback after failed Slate Blue Soft Color check');
  }
  throw error;
}
console.log(`Active Fleet Worker Version ID: ${uploaded.id}`);
console.log(`Rollback Fleet Worker Version ID: ${previous}`);
