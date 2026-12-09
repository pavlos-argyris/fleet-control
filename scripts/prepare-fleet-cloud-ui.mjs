import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'cloudflare-worker/public');
const target = path.join(root, '.build/fleet-cloud-ui/fleet-ui');
const version = JSON.parse(readFileSync(path.join(root, 'release-config.json'), 'utf8')).web.version;
const directScripts = new Set([
  'backend-mode.js', 'client-ota.js', 'fleet-config.js', 'live-changes.js',
  'local-view-cache.js', 'primary-crypto.js', 'primary-pending.js',
  'primary-storage.js', 'primary-transport.js', 'shared-requests.js'
]);

function packageAsset(name) {
  const file = path.join(target, name);
  mkdirSync(path.dirname(file), { recursive: true });
  const canonical = name.startsWith(`assets/v${version}/`) ? name.split('/').at(-1) : name;
  copyFileSync(path.join(source, canonical), file);
}

const original = readFileSync(path.join(source, 'index.html'), 'utf8');
let page = original.replace(/^[ \t]*<script src="\.\/([^"]+)" defer><\/script>\r?\n/gm,
  (tag, url) => directScripts.has(url.split('?')[0].split('/').at(-1)) ? '' : tag);
page = page.replace(/^[ \t]*<link rel="manifest"[^>]+>\r?\n/m, '');
const refs = new Set([...page.matchAll(/(?:src|href)="\.\/([^"?#]+)([^"]*)"/g)].map(match => match[1]));
for (const name of refs) {
  if (!new RegExp(`^assets/v${version.replaceAll('.', '\\.')}\/[a-z0-9-]+\\.(css|js)$`).test(name) &&
      !/^vendor\/(jsQR|qrcode-generator)\.js$/.test(name) && name !== 'icons/icon-192.png') {
    throw new Error('Review the new Fleet UI dependency before exposing it: ' + name);
  }
  packageAsset(name);
}
// Apply only the Cloud transport hooks to the generated bundle. The shared
// source and versioned Direct release assets retain their published bytes.
const outputAssets = path.relative(root,path.join(target,'assets','v'+version)).split(path.sep).join('/');
execFileSync('git',['apply','--no-index','--directory='+outputAssets,
  path.join(root,'cloudflare-worker/hybrid-fleet/classic-app.patch')],{cwd:root,stdio:'inherit'});
const sharedApp = `<script src="./assets/v${version}/app.js" defer></script>`;
if (!page.includes(sharedApp) || !page.includes('<div class="app-shell">')) throw new Error('Original Fleet UI entry point changed');
page = page.replace('<div class="app-shell">', '<div class="app-shell is-hidden" id="cloudFleetShell">');
page = page.replace(sharedApp, '<script src="./cloud-access.js" defer></script>\n  ' + sharedApp);
page = page.replace(/(?:src|href)="\.\//g, match => match.replace('./', '/fleet-ui/'));
const buildId = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
if (!/^[0-9a-f]{40}$/.test(buildId)) throw new Error('Invalid Fleet Cloud UI build identity');
page = page.replace(/((?:src|href)="\/fleet-ui\/assets\/[^"?]+)(?=")/g, (_, url) => url + '?build=' + buildId);
writeFileSync(path.join(target, 'index.html'), page);
copyFileSync(path.join(root, 'cloudflare-worker/hybrid-fleet/classic-access.js'), path.join(target, 'cloud-access.js'));
console.log('Packaged the original Fleet markup and ' + refs.size + ' shared assets.');
