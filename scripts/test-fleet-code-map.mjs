import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./code-map.mjs', import.meta.url));

test('Fleet plans use the committed diff and fall back for ambiguous paths', () => {
  fs.mkdirSync('.build', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('.build/fleet-code-map-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file, content = '') => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=Fleet CI', '-c', 'user.email=fleet@example.invalid', 'commit', '-qm', 'Fixture');
    return git('rev-parse', 'HEAD');
  };
  const call = (...args) => execFileSync(process.execPath, ['scripts/code-map.mjs', ...args], { cwd: dir, encoding: 'utf8' });
  const plan = base => JSON.parse(call('--fleet-plan', base));
  const folder = 'cloudflare-worker/hybrid-fleet/';
  const backendTest = 'scripts/test-status.mjs';
  const browserTest = 'scripts/test-browser.mjs';
  try {
    git('init', '-q');
    write('scripts/code-map.mjs', fs.readFileSync(cli));
    write(backendTest, 'console.log("fixture test ran");');
    write(browserTest);
    write(folder + 'status/index.js');
    write(folder + 'ui/index.js');
    write(folder + 'shared/index.js');
    write('docs/CODE_MAP.json', JSON.stringify({
      schemaVersion: 1,
      fleetBrowserTests: [browserTest],
      modules: [
        { id:'fleet-status', title:'Status', fleetScoped:true, paths:[folder+'status/'], tests:[backendTest] },
        { id:'fleet-ui', title:'UI', fleetScoped:true, paths:[folder+'ui/'], tests:[browserTest] },
        { id:'hybrid-fleet', title:'Composition', paths:[folder+'shared/'], tests:[backendTest] }
      ]
    }));
    const base = commit();
    write('docs/NOTES.md', '# Notes\n');
    const docs = commit();
    assert.deepEqual(plan(base), { mode:'docs', tests:[], browser:false });
    write(folder + 'status/index.js', 'export const status = "updated";');
    assert.deepEqual(plan(docs), { mode:'docs', tests:[], browser:false });
    const backend = commit();
    assert.deepEqual(plan(docs), { mode:'scoped', tests:[backendTest], browser:false });
    assert.match(call('--module', 'fleet-status', '--run'), /fixture test ran/);

    write(folder + 'ui/index.js', 'export const view = "updated";');
    const ui = commit();
    assert.deepEqual(plan(docs), { mode:'scoped', tests:[browserTest, backendTest], browser:true });
    assert.deepEqual(plan(backend), { mode:'scoped', tests:[browserTest], browser:true });
    write(folder + 'shared/index.js', 'export const protocol = 1;');
    const shared = commit();
    assert.match(plan(ui).reason, /^shared or unmapped source:/);

    fs.renameSync(path.join(dir, folder + 'status/index.js'), path.join(dir, folder + 'status/renamed.js'));
    const renamed = commit();
    assert.deepEqual(plan(shared), { mode:'full', reason:'deleted, moved or changed file type', tests:[], browser:true });
    write('unknown.js');
    commit();
    assert.deepEqual(plan(renamed), { mode:'full', reason:'shared or unmapped source: unknown.js', tests:[], browser:true });
    git('checkout', '--quiet', '--detach', docs);
    assert.deepEqual(plan(ui), { mode:'full', reason:'base is not an available ancestor of HEAD', tests:[], browser:true });
    assert.equal(plan('a'.repeat(40)).mode, 'full');
    assert.equal(plan('main').mode, 'full');
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});
