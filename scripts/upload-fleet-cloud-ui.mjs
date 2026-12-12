import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const account = 'ac2dce0054add79c1f2c8b96c6b74609';
const worker = 'fleet-control-fleet';
const previous = '697fecf8-f46d-42a6-9324-10ad43f240cc';
const database = '0d4dae88-f169-4199-814a-0416ea5b3647';
const bucket = 'fleet-control-fleet-documents';
const reader = 'fleet-control-invoice-reader-rehearsal-v2';
const tested = process.env.TESTED_SHA;
assert.match(tested ?? '', /^[0-9a-f]{40}$/);
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), tested);
assert.ok(process.env.CLOUDFLARE_ACCOUNT_ID === account && process.env.CLOUDFLARE_API_TOKEN,
  'Expected the existing production Cloudflare account credentials');

async function workerInfo(resource) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${worker}/${resource}`, {
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`Could not read Worker ${resource} (HTTP ${response.status})`);
  const payload = await response.json();
  assert.equal(payload.success, true);
  return payload.result;
}

const [settings, deployments, subdomain] = await Promise.all([
  workerInfo('settings'), workerInfo('deployments'), workerInfo('subdomain')
]);
assert.deepEqual(deployments.deployments[0].versions, [{ version_id: previous, percentage: 100 }]);
assert.equal(subdomain.enabled, true);
assert.equal(subdomain.previews_enabled, false);
const bindings = new Map(settings.bindings.map(binding => [binding.name, binding]));
assert.ok(bindings.get('FLEET_DB')?.type === 'd1' && bindings.get('FLEET_DB').id === database);
assert.ok(bindings.get('FLEET_DOCUMENTS')?.type === 'r2_bucket' && bindings.get('FLEET_DOCUMENTS').bucket_name === bucket);
assert.ok(bindings.get('FLEET_INVOICE_READER')?.type === 'service' && bindings.get('FLEET_INVOICE_READER').service === reader);
for (const name of ['FLEET_WORKSPACE_AUTHORITY', 'FLEET_WORKSPACE_SCHEMA', 'FLEET_WEB_READ_ENABLED', 'FLEET_INVOICE_PROCESSING']) {
  assert.ok(bindings.get(name)?.type === 'plain_text' && bindings.get(name).text === '1', `Production ${name} is inactive`);
}
const lifecycle = bindings.get('FLEET_SERVICE_LIFECYCLE');
assert.ok(!lifecycle || lifecycle.type === 'plain_text' && lifecycle.text === '0', 'Service lifecycle writes must be closed before rollout');
const service = bindings.get('FLEET_INVOICE_READER');
const example = JSON.parse(readFileSync('cloudflare-worker/wrangler.hybrid-transfer.example.jsonc', 'utf8'));
const config = {
  name: worker,
  main: '../cloudflare-worker/hybrid-fleet/worker.js',
  compatibility_date: settings.compatibility_date,
  compatibility_flags: settings.compatibility_flags,
  workers_dev: true,
  preview_urls: false,
  keep_vars: true,
  assets: { ...example.assets, directory: './fleet-cloud-ui' },
  vars: {
    FLEET_CLASSIC_UI: '1',
    FLEET_SERVICE_LIFECYCLE: '0',
    FLEET_WORKSPACE_MAINTENANCE: '1',
    FLEET_WORKSPACE_DOCUMENTS: '1'
  },
  d1_databases: [{ binding: 'FLEET_DB', database_name: worker, database_id: database }],
  r2_buckets: [{ binding: 'FLEET_DOCUMENTS', bucket_name: bucket }],
  services: [{ binding: service.name, service: service.service, environment: service.environment }]
};
const configPath = '../.build/fleet-cloud-ui-upload.json';
writeFileSync('.build/fleet-cloud-ui-upload.json', JSON.stringify(config));
const wrangler = ['--no-install', 'wrangler', 'versions', 'upload', '--config', configPath, '--keep-vars'];
execFileSync('npx', [...wrangler, '--dry-run'], { cwd: 'cloudflare-worker', stdio: 'inherit' });
assert.equal(execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' }).split('\t')[0], tested);
execFileSync('npx', [...wrangler, '--strict', '--tag', 'fleet-ui-' + tested, '--message', 'Fleet Next Premium Teal with lifecycle writes closed'],
  { cwd: 'cloudflare-worker', stdio: 'inherit' });
