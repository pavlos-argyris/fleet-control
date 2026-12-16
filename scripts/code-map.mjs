#!/usr/bin/env node
// Maintained human-reviewed ownership map. This CLI suggests targeted tests;
// it NEVER replaces required full source CI or controls publication.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mapFile = path.join(root, 'docs/CODE_MAP.json');
const inventory = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(Boolean);
const inventorySet = new Set(inventory);
const doc = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
const escapeRx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const matchers = new Map();
const expansions = new Map();

function matches(file, rule) {
  if (rule.endsWith('/')) return file.startsWith(rule);
  if (!rule.includes('*')) return file === rule;
  if (!matchers.has(rule)) {
    matchers.set(rule, new RegExp('^' + rule.split('*').map(escapeRx).join('.*') + '$'));
  }
  return matchers.get(rule).test(file);
}

function expand(rule) {
  if (!rule.endsWith('/') && !rule.includes('*')) return inventorySet.has(rule) ? [rule] : [];
  if (!expansions.has(rule)) expansions.set(rule, inventory.filter(file => matches(file, rule)));
  return expansions.get(rule);
}
function addTests(tests, module) {
  for (const rule of module.tests) {
    for (const file of expand(rule)) tests.add(file);
  }
}
function validate(quiet = false) {
  const errors = [], ids = new Set();
  if (doc.schemaVersion !== 1 || !Array.isArray(doc.modules) || !doc.modules.length) {
    throw Error('Invalid code-map schema');
  }
  for (const mod of doc.modules) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(mod.id || '') || ids.has(mod.id)) {
      errors.push('Duplicate or invalid module id: ' + mod.id);
    }
    ids.add(mod.id);
    if (!mod.title || !mod.paths?.length || !mod.tests?.length) errors.push('Incomplete map: ' + mod.id);
    for (const rule of [...(mod.paths || []), ...(mod.tests || [])]) {
      if (rule.startsWith('/') || rule.includes('..') || rule.includes('\\') || !expand(rule).length)
        errors.push(mod.id + ': stale or unsafe mapping ' + rule);
    }
    for (const rule of mod.tests || []) {
      if (!rule.startsWith('scripts/test-')) errors.push(mod.id + ': test is not a test script: ' + rule);
      if (mod.fleetScoped && expand(rule).some(file => !file.endsWith('.mjs')))
        errors.push(mod.id + ': scoped Fleet tests must be Node scripts: ' + rule);
    }
    for (const file of mod.entryPoints || []) {
      if (!inventorySet.has(file) || !mod.paths.some(rule => matches(file, rule))) {
        errors.push(mod.id + ': missing or unmapped entry point ' + file);
      }
    }
    for (const file of mod.docs || []) if (!inventorySet.has(file)) errors.push(mod.id + ': missing guide ' + file);
  }
  for (const file of doc.fleetBrowserTests || []) {
    if (!doc.modules.some(mod => mod.fleetScoped && mod.tests.some(rule => matches(file, rule))) ||
        !inventorySet.has(file)) errors.push('Unknown Fleet browser test ' + file);
  }
  for (const mod of doc.modules) {
    for (const rel of mod.related || []) if (rel === mod.id || !ids.has(rel))
      errors.push(mod.id + ': invalid related module ' + rel);
  }
  if (errors.length) throw Error('Code map validation failed:\n' + errors.map(s => ' - ' + s).join('\n'));
  if (!quiet) console.log('PASS code map: ' + doc.modules.length + ' modules, source patterns and test references verified.');
}

const args = process.argv.slice(2);
validate(args[0] === '--fleet-plan');

function fleetPlan(base) {
  const full = reason => ({mode:'full', reason, tests:[], browser:true});
  if (!/^[0-9a-f]{40}$/.test(base || '')) return full('missing or invalid base SHA');
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', base, 'HEAD'],
      {cwd:root, stdio:['ignore','pipe','pipe']});
  } catch {
    return full('base is not an available ancestor of HEAD');
  }
  let diff;
  try {
    diff = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', base, 'HEAD', '--'],
      {cwd:root, encoding:'utf8', stdio:['ignore','pipe','pipe']}).split('\0');
  } catch {
    return full('base tree or diff unavailable');
  }
  const tests = new Set();
  const scoped = doc.modules.filter(mod => mod.fleetScoped);
  const shared = doc.modules.filter(mod => !mod.fleetScoped);
  for (let i = 0; i < diff.length - 1; i += 2) {
    const status = diff[i], file = diff[i+1];
    if (!['A','M'].includes(status) || !file) return full('deleted, moved or changed file type');
    if (file.endsWith('.md') && (file === 'PROJECT_MAP.md' || file === 'AGENTS.md' ||
        file.startsWith('docs/') || file.startsWith('cloudflare-worker/hybrid-fleet/'))) continue;
    const affected = scoped.filter(mod => mod.paths.some(rule => matches(file, rule)));
    if (!affected.length || shared.some(mod => mod.paths.some(rule => matches(file, rule))))
      return full('shared or unmapped source: ' + file);
    for (const mod of affected) addTests(tests, mod);
  }
  const selected = [...tests].sort();
  const browser = doc.fleetBrowserTests
    ? selected.some(file => doc.fleetBrowserTests.includes(file))
    : selected.length > 0;
  return {mode:tests.size ? 'scoped' : 'docs', tests:selected, browser};
}

if (args.length === 2 && ['--fleet-check','--fleet-plan'].includes(args[0])) {
  const plan = fleetPlan(args[1]);
  if (args[0] === '--fleet-plan') console.log(JSON.stringify(plan));
  else if (plan.mode === 'full') {
    console.log('Fleet test selection uses check-all.sh (' + plan.reason + ').');
    execFileSync('bash', ['scripts/check-all.sh'], {cwd:root, stdio:'inherit'});
  } else {
    console.log('Fleet test selection: ' + (plan.tests.join(', ') || 'documentation only'));
    runTests(plan.tests);
  }
  process.exit(0);
}

if (!args.length || (args.length === 1 && args[0] === '--check')) process.exit(0);
if (args[0] === '--module' && (args.length === 2 || (args.length === 3 && args[2] === '--run'))) {
  const module = doc.modules.find(mod => mod.id === args[1]);
  if (!module) throw Error('Unknown module: ' + args[1]);
  if (args[2] === '--run' && !module.fleetScoped) throw Error('Choose a scoped Fleet module for --run.');
  const tests = new Set();
  printModule(module, tests);
  if (args[2] === '--run') runTests([...tests].sort());
  else printTests(tests);
  process.exit(0);
}
let changed;
if (args.length === 2 && args[0] === '--base') {
  const base = args[1];
  if (!/^[A-Za-z0-9_./-]+$/.test(base) || base.startsWith('-')) throw Error('Unsafe base ref');
  changed = execFileSync('git', ['diff', '--name-only', '-z', base + '...HEAD'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean);
} else if (args[0] === '--paths' && args.length > 1) {
  changed = args.slice(1);
} else {
  throw Error('Usage: node scripts/code-map.mjs [--check | --module ID [--run] | --base origin/main | --paths PATH ... | --fleet-plan SHA | --fleet-check SHA]');
}
if (!changed.length) { console.log('No changed paths.'); process.exit(0); }
const affected = doc.modules.filter(mod => changed.some(file => mod.paths.some(rule => matches(file, rule))));
const unknown = changed.filter(file => !affected.some(mod => mod.paths.some(rule => matches(file, rule))));
console.log('Changed paths: ' + changed.length + ' | relevant map sections: ' + affected.length);
const tests = new Set();
for (const mod of affected) printModule(mod, tests);
printTests(tests);
if (unknown.length) console.log('\nUNMAPPED paths (inspect and update docs/CODE_MAP.json if business logic changed):\n' +
  unknown.map(s => '  ' + s).join('\n'));
console.log('\nRequired before merge/release: full check.yml and exact-source publish verification, regardless of suggestions.');

function printModule(mod, tests) {
  console.log('\n[' + mod.id + '] ' + mod.title);
  addTests(tests, mod);
  const paths = mod.entryPoints || mod.paths;
  console.log((mod.entryPoints ? 'Entry points:' : 'Source paths:') + '\n' + paths.map(file => '  ' + file).join('\n'));
  if (mod.related?.length) console.log('Also inspect interfaces: ' + mod.related.join(', '));
  for (const guide of mod.docs || []) console.log('Guide: ' + guide);
}
function printTests(tests) {
  if (tests.size) console.log('\nSuggested targeted tests (run in a suitable prepared environment):\n' +
    [...tests].sort().map(file => '  node ' + file).join('\n'));
}

function runTests(tests) {
  for (const file of tests) {
    const started = performance.now();
    console.log('Running ' + file);
    try {
      execFileSync(process.execPath, [file], {cwd:root, stdio:'inherit'});
    } finally {
      console.log(file + ': ' + ((performance.now() - started) / 1000).toFixed(2) + ' s');
    }
  }
}
