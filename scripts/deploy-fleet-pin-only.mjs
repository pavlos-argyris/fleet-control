import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const repo = 'pavlos-argyris/fleet-control';
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const githubToken = process.env.GITHUB_TOKEN;
const sourceCommit = process.env.SOURCE_COMMIT;
const expectedAccount = 'ac2dce0054add79c1f2c8b96c6b74609';
const worker = 'fleet-control-fleet';
const database = '0d4dae88-f169-4199-814a-0416ea5b3647';
const bucket = 'fleet-control-fleet-documents';
const reader = 'fleet-control-invoice-reader-rehearsal-v2';
const markerPath = '.github/fleet-pin-deploy-request.json';
const api = 'https://api.cloudflare.com/client/v4';
const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

assert.match(sourceCommit || '', /^[0-9a-f]{40}$/);
assert.equal(account, expectedAccount, 'Unexpected Cloudflare account');
assert.ok(token && githubToken, 'Missing deployment credentials');

const changed = execFileSync('git', ['diff', '--name-only', 'HEAD^', 'HEAD'], { encoding: 'utf8' })
  .trim().split(/\r?\n/).filter(Boolean);
if (!changed.includes(markerPath)) {
  console.log('No one-time production deployment request in this commit; skipping.');
  process.exit(0);
}
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), sourceCommit);
assert.equal(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' }).split('\t')[0],
  sourceCommit, 'A newer main commit exists; refusing stale deployment');
const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
assert.equal(marker.schemaVersion, 1);
assert.equal(marker.pullRequest, 142);
assert.equal(marker.mergedCommit, '37dc01281c3adf44d2a0de91f755a2bea00b1fb4');
if (marker.status === 'completed') {
  console.log('The one-time production deployment is already complete; refusing to run it again.');
  process.exit(0);
}

const prResponse = await fetch('https://api.github.com/repos/' + repo + '/pulls/142', {
  headers: { Authorization: 'Bearer ' + githubToken, Accept: 'application/vnd.github+json' }
});
assert.equal(prResponse.ok, true, 'Could not verify merged implementation PR');
const pr = await prResponse.json();
assert.equal(pr.merged, true);
assert.equal(pr.merge_commit_sha, marker.mergedCommit);

async function waitForSuccessfulSourceCI() {
  const deadline = Date.now() + 55 * 60 * 1000;
  while (Date.now() < deadline) {
    const response = await fetch('https://api.github.com/repos/' + repo +
      '/actions/runs?head_sha=' + sourceCommit + '&event=push&per_page=100', {
      headers: { Authorization: 'Bearer ' + githubToken, Accept: 'application/vnd.github+json' }
    });
    assert.equal(response.ok, true, 'Could not verify source CI status');
    const payload = await response.json();
    const run = (payload.workflow_runs || []).find(item =>
      item.name === 'Check saved source' && item.head_sha === sourceCommit && item.event === 'push');
    if (run?.status === 'completed') {
      assert.equal(run.conclusion, 'success', 'Full source CI did not pass for this exact production source commit');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 30000));
  }
  throw new Error('Timed out waiting for successful full source CI on the exact production source commit');
}
await waitForSuccessfulSourceCI();
assert.equal(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' }).split('\t')[0],
  sourceCommit, 'A newer main commit appeared while waiting for source CI');

async function cf(method, path, body) {
  const response = await fetch(api + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  const payload = await response.json();
  if (!response.ok || payload.success !== true) {
    throw new Error(method + ' ' + path + ' failed: ' + JSON.stringify(payload.errors || payload));
  }
  return payload.result;
}
async function d1(sql, params = []) {
  const result = await cf('POST', '/accounts/' + account + '/d1/database/' + database + '/query', { sql, params });
  const statements = Array.isArray(result) ? result : [result];
  for (const statement of statements) {
    if (statement.success !== true) throw new Error('D1 query failed: ' + JSON.stringify(statement));
  }
  return statements.flatMap(statement => statement.results || []);
}
const one = async sql => (await d1(sql))[0] || null;
const summary = message => {
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n', { flag: 'a' });
};
const sqlValue = value => value === null ? 'NULL' : "'" + String(value).replaceAll("'", "''") + "'";

const settings = await cf('GET', '/accounts/' + account + '/workers/scripts/' + worker + '/settings');
const deployments = await cf('GET', '/accounts/' + account + '/workers/scripts/' + worker + '/deployments');
const subdomain = await cf('GET', '/accounts/' + account + '/workers/scripts/' + worker + '/subdomain');
assert.equal(subdomain.enabled, true);
assert.equal(subdomain.previews_enabled, false);
const active = deployments.deployments?.[0]?.versions?.filter(item => item.percentage === 100) || [];
assert.equal(active.length, 1, 'Expected one active production Worker version');
const previousVersion = active[0].version_id;

const currentBindings = new Map((settings.bindings || []).map(binding => [binding.name, binding]));
assert.equal(currentBindings.get('FLEET_DB')?.type, 'd1');
assert.equal(currentBindings.get('FLEET_DB')?.database_id, database);
assert.equal(currentBindings.get('FLEET_DOCUMENTS')?.type, 'r2_bucket');
assert.equal(currentBindings.get('FLEET_DOCUMENTS')?.bucket_name, bucket);
assert.equal(currentBindings.get('FLEET_INVOICE_READER')?.type, 'service');
assert.equal(currentBindings.get('FLEET_INVOICE_READER')?.service, reader);
for (const name of ['FLEET_PIN_PEPPER', 'FLEET_RECOVERY_CREDENTIAL_SHA256']) {
  assert.equal(currentBindings.get(name)?.type, 'secret_text', 'Missing production secret ' + name);
}
for (const name of [
  'FLEET_INITIAL_TRANSFER', 'FLEET_BASELINE_TRANSFER', 'FLEET_SOURCE_DELTA_TRANSFER',
  'FLEET_SOURCE_LEDGER_APPLY', 'FLEET_WEB_READ_ENABLED', 'FLEET_CLASSIC_UI',
  'FLEET_WORKSPACE_AUTHORITY', 'FLEET_WORKSPACE_SCHEMA', 'FLEET_WORKSPACE_DOCUMENTS',
  'FLEET_WORKSPACE_MAINTENANCE', 'FLEET_INVOICE_PROCESSING'
]) assert.equal(currentBindings.get(name)?.type, 'plain_text', 'Missing production setting ' + name);
assert.equal(currentBindings.get('FLEET_INITIAL_TRANSFER').text, '1');
assert.equal(currentBindings.get('FLEET_SOURCE_LEDGER_APPLY').text, '1');
assert.equal(currentBindings.get('FLEET_WEB_READ_ENABLED').text, '1');

const example = JSON.parse(readFileSync('cloudflare-worker/wrangler.hybrid-transfer.example.jsonc', 'utf8'));
const service = currentBindings.get('FLEET_INVOICE_READER');
const config = {
  name: worker,
  main: '../cloudflare-worker/hybrid-fleet/worker.js',
  compatibility_date: settings.compatibility_date,
  compatibility_flags: settings.compatibility_flags || [],
  workers_dev: true,
  preview_urls: false,
  keep_vars: true,
  assets: { ...example.assets, directory: './fleet-cloud-ui' },
  vars: { FLEET_CLASSIC_UI: '1', FLEET_WORKSPACE_MAINTENANCE: '1', FLEET_WORKSPACE_DOCUMENTS: '1' },
  d1_databases: [{ binding: 'FLEET_DB', database_name: worker, database_id: database }],
  r2_buckets: [{ binding: 'FLEET_DOCUMENTS', bucket_name: bucket }],
  services: [{ binding: service.name, service: service.service, environment: service.environment }]
};
writeFileSync('.build/fleet-cloud-worker-pin.json', JSON.stringify(config, null, 2) + '\n');

const beforeVersions = await cf('GET', '/accounts/' + account + '/workers/scripts/' + worker + '/versions?per_page=100');
const beforeIds = new Set((beforeVersions.items || []).map(version => version.id));
const tag = 'fleet-pin-only-' + sourceCommit;
execFileSync('npx', [
  '--no-install', 'wrangler', 'versions', 'upload', '--config', '../.build/fleet-cloud-worker-pin.json',
  '--keep-vars', '--strict', '--tag', tag, '--message', '#142 PIN-only Fleet Web login ' + sourceCommit
], { cwd: 'cloudflare-worker', stdio: 'inherit' });

const afterVersions = await cf('GET', '/accounts/' + account + '/workers/scripts/' + worker + '/versions?per_page=100');
const uploaded = (afterVersions.items || []).filter(version =>
  !beforeIds.has(version.id) || version.annotations?.['workers/tag'] === tag);
assert.equal(uploaded.length, 1, 'Could not identify exactly one new Worker version');
const newVersionId = uploaded[0].id;
const version = await cf('GET', '/accounts/' + account + '/workers/scripts/' + worker + '/versions/' + newVersionId);
const versionBindings = new Map((version.resources?.bindings || []).map(binding => [binding.name, binding]));
for (const [name, old] of currentBindings) {
  const next = versionBindings.get(name);
  assert.ok(next, 'Uploaded Worker version lost binding ' + name);
  assert.equal(next.type, old.type, 'Uploaded Worker version changed binding type ' + name);
  for (const field of ['text', 'database_id', 'bucket_name', 'service', 'environment']) {
    if (old[field] !== undefined) assert.equal(next[field], old[field], 'Changed binding ' + name + '.' + field);
  }
}
assert.deepEqual((version.resources?.script?.handlers || []).slice().sort(), ['fetch', 'scheduled']);
console.log('Verified uploaded Worker version and all production bindings, including secret bindings.');

const oldColumns = await d1('PRAGMA table_info(fleet_web_sessions)');
const oldNames = oldColumns.map(column => column.name);
const alreadyMigrated = oldNames.includes('owner_generation') && !oldNames.includes('device_hash') &&
  !(await one("SELECT name FROM sqlite_master WHERE type='table' AND name='fleet_trusted_devices'"));
let oldDevices = [], oldSessions = [], oldGeneration = null, beforeCounts = null, bookmark = null;

if (!alreadyMigrated) {
  assert.ok(oldNames.includes('device_hash'), 'Unexpected Web session schema; refusing migration');
  assert.ok(await one("SELECT name FROM sqlite_master WHERE type='table' AND name='fleet_trusted_devices'"));
  oldDevices = await d1('SELECT device_hash,owner_generation,expires_at,revoked_at FROM fleet_trusted_devices');
  oldSessions = await d1('SELECT session_hash,device_hash,expires_at FROM fleet_web_sessions');
  oldGeneration = (await one('SELECT generation FROM fleet_pin_owner WHERE id=1'))?.generation || null;
  beforeCounts = {
    sync: (await one('SELECT count(*) AS n FROM fleet_sync_credentials')).n,
    records: (await one('SELECT count(*) AS n FROM fleet_records')).n,
    mutations: (await one('SELECT count(*) AS n FROM fleet_mutations')).n
  };
  const backup = await cf('POST', '/accounts/' + account + '/d1/database/' + database + '/export', {
    output_format: 'polling', dump_options: { compatibility: 'd1' }
  });
  assert.equal(backup.status, 'complete', 'Production D1 backup export did not complete');
  bookmark = backup.at_bookmark;
  assert.ok(backup.result?.filename && bookmark, 'Missing D1 backup metadata');
  summary('## Fleet PIN-only deployment backup\n- D1 export: ' + backup.result.filename +
    '\n- D1 recovery bookmark: ' + bookmark);
  const migration = readFileSync('cloudflare-worker/hybrid-fleet/migrations/0017_web_pin_sessions.sql', 'utf8');
  await d1(migration);
  console.log('Applied D1 migration 0017 after completed production export.');
} else {
  console.log('D1 already has the PIN-only schema; migration skipped.');
}

const newColumns = await d1('PRAGMA table_info(fleet_web_sessions)');
assert.deepEqual(newColumns.map(column => column.name), ['session_hash', 'owner_generation', 'expires_at']);
assert.equal(await one("SELECT name FROM sqlite_master WHERE type='table' AND name='fleet_trusted_devices'"), null);
if (beforeCounts) {
  const after = {
    sync: (await one('SELECT count(*) AS n FROM fleet_sync_credentials')).n,
    records: (await one('SELECT count(*) AS n FROM fleet_records')).n,
    mutations: (await one('SELECT count(*) AS n FROM fleet_mutations')).n
  };
  assert.deepEqual(after, beforeCounts, 'Migration changed fleet records or Android sync credentials');
  assert.equal((await one('SELECT generation FROM fleet_pin_owner WHERE id=1'))?.generation, oldGeneration);
}



async function deploy(versionId, message) {
  return cf('POST', '/accounts/' + account + '/workers/scripts/' + worker + '/deployments', {
    strategy: 'percentage',
    versions: [{ version_id: versionId, percentage: 100 }],
    annotations: { 'workers/message': message, 'workers/triggered_by': 'deployment' }
  });
}
async function rollbackSchema() {
  const sessions = await one("SELECT name FROM sqlite_master WHERE type='table' AND name='fleet_web_sessions'");
  if (sessions) await d1('DROP TABLE fleet_web_sessions');
  const legacy = await one("SELECT name FROM sqlite_master WHERE type='table' AND name='fleet_web_sessions_legacy'");
  if (legacy) await d1('DROP TABLE fleet_web_sessions_legacy');
  await d1('CREATE TABLE IF NOT EXISTS fleet_trusted_devices (device_hash TEXT PRIMARY KEY NOT NULL, owner_generation TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER)');
  await d1('CREATE TABLE fleet_web_sessions (session_hash TEXT PRIMARY KEY NOT NULL, device_hash TEXT NOT NULL REFERENCES fleet_trusted_devices(device_hash), expires_at INTEGER NOT NULL)');
  await d1('CREATE INDEX fleet_sessions_device ON fleet_web_sessions(device_hash)');
  for (const row of oldDevices) {
    await d1('INSERT INTO fleet_trusted_devices(device_hash,owner_generation,expires_at,revoked_at) VALUES (' +
      [row.device_hash,row.owner_generation,row.expires_at,row.revoked_at].map(sqlValue).join(',') + ')');
  }
  for (const row of oldSessions) {
    await d1('INSERT INTO fleet_web_sessions(session_hash,device_hash,expires_at) VALUES (' +
      [row.session_hash,row.device_hash,row.expires_at].map(sqlValue).join(',') + ')');
  }
}
async function smoke() {
  const url = 'https://fleet-control-fleet.pavlosargyris.workers.dev/api/fleet-web/v1/session';
  let last = 'no response';
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const response = await fetch(url, { headers: { 'Cache-Control': 'no-store' }, signal: AbortSignal.timeout(15000) });
      const payload = await response.json();
      if (response.status === 401 && payload.error === 'session_required') return;
      last = 'HTTP ' + response.status + ' ' + JSON.stringify(payload);
    } catch (error) { last = String(error); }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('PIN-session smoke test failed: ' + last);
}

try {
  await deploy(newVersionId, '#142 PIN-only Fleet Web sessions ' + sourceCommit);
  await smoke();
} catch (error) {
  console.error('Deployment smoke test failed; attempting rollback.');
  try {
    await deploy(previousVersion, '#142 rollback after failed PIN-only smoke test');
    if (!alreadyMigrated) await rollbackSchema();
    console.error('Previous Worker and original Web-session schema restored.');
  } catch (rollbackError) {
    console.error('AUTOMATIC ROLLBACK FAILED: ' + String(rollbackError));
  }
  throw error;
}

summary('## Fleet PIN-only production deployment completed\n- Worker: ' + worker +
  '\n- Deployed version: ' + newVersionId + '\n- Previous version retained: ' + previousVersion +
  '\n- D1 migration: 0017_web_pin_sessions.sql' +
  (bookmark ? '\n- D1 recovery bookmark: ' + bookmark : '\n- D1 schema was already current.'));
console.log('Production Worker is serving the PIN-only Fleet Web session flow.');
