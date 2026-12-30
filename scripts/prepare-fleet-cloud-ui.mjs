import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { premiumApp, premiumFollowup, premiumOperations, premiumPage, premiumServiceModel } from '../cloudflare-worker/hybrid-fleet/ui/premium-build.mjs';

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
for (const patch of ['classic-app.patch','classic-followup.patch']) {
  execFileSync('git',['apply','--no-index','--directory='+outputAssets,
    path.join(root,'cloudflare-worker/hybrid-fleet/ui',patch)],{cwd:root,stdio:'inherit'});
}

// Apply the Cloud-only follow-up adapter hooks using exact source anchors.
// Keeping this separate from the large contextual diff avoids brittle line offsets.
const cloudAppPath = path.join(target,'assets','v'+version,'app.js');
let cloudApp = readFileSync(cloudAppPath,'utf8');
const oldApi = "    api:async(path,options)=>{options=options||{};const response=await fetch(apiBase+path,{method:options.method||'GET',headers:{...requestHeaders(!!options.body),...options.headers},body:options.body?JSON.stringify(options.body):undefined,cache:'no-store',signal:options.signal});const data=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(data.error||'Δεν ολοκληρώθηκε η ενέργεια.'),{status:response.status,code:data.code,rayId:response.headers.get('cf-ray')||''});return data;},";
const newApi = "    api:async(path,options)=>{options=options||{};if(cloudSession&&path==='/api/snapshot')return {bikes:await loadFleetRecords()};const response=await fetch(apiBase+path,{method:options.method||'GET',headers:{...requestHeaders(!!options.body),...options.headers},body:options.body?JSON.stringify(options.body):undefined,cache:'no-store',signal:options.signal});const data=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(data.error||'Δεν ολοκληρώθηκε η ενέργεια.'),{status:response.status,code:data.code,rayId:response.headers.get('cf-ray')||''});return data;},";
const oldRetry = "    retry:async record=>{const data=await window.FleetFollowupAdapter.api(record.key&&record.error?'/api/admin/service-documents/reprocess':'/api/admin/service-documents/restart',{method:'POST',body:record.key&&record.error?{key:record.key}:{jobId:record.jobId||record.invoiceData?.qrJobId||'',bikeId:record.bikeId,entryId:record.entryId,qrUrl:record.qrUrl}});showToast('Η νέα προσπάθεια καταχωρήθηκε.');return data;}";
const newRetry = "    cloudQueue:Boolean(cloudSession),\n    scanQr:callback=>{window.FleetCloudQrCapture=callback;return openQrScanner('cloud-invoice');},\n    retry:async record=>{const data=await window.FleetFollowupAdapter.api(record.key&&record.error?'/api/admin/service-documents/reprocess':'/api/admin/service-documents/restart',{method:'POST',body:record.key&&record.error?{key:record.key}:{jobId:record.jobId||record.invoiceData?.qrJobId||'',bikeId:record.bikeId,entryId:record.entryId,qrUrl:record.qrUrl||record.invoiceData?.qrUrl||''}});if(!record.silent)showToast('Η νέα προσπάθεια καταχωρήθηκε.');return data;}";
const scannerContext = 'qrScannerContext = context === "history" ? "history" : "service";';
const scannerValue = '        setInvoiceQrStatus(qrScannerContext, value);';
const manualPicker = '  function openManualInvoicePicker() {';
for (const [label,oldValue] of [['api',oldApi],['retry',oldRetry],['scanner context',scannerContext],['scanner result',scannerValue],['scanner fallback',manualPicker]]) {
 if (cloudApp.split(oldValue).length!==2) throw new Error('Expected exactly one app.js '+label+' anchor');
}
const fetchAnchor = '  const STORAGE_KEY = "moto-service-tracker-v1";';
if (cloudApp.split(fetchAnchor).length !== 2) throw new Error('Expected exactly one Cloud fetch anchor');
cloudApp=cloudApp.replace(fetchAnchor, '  const fetch = window.FleetCloudAccess?.fetch || window.fetch.bind(window);\n' + fetchAnchor)
  .replace(oldApi,newApi).replace(oldRetry,newRetry)
  .replace(scannerContext,'qrScannerContext = context === "cloud-invoice" ? context : context === "history" ? "history" : "service";')
  .replace(scannerValue,`        if(qrScannerContext === 'cloud-invoice') {
          const captured=window.FleetCloudQrCapture;
          stopQrScanner(true);
          captured?.(value);
          return;
        }
${scannerValue}`)
  .replace(manualPicker,manualPicker+"\n    if(qrScannerContext==='cloud-invoice'){stopQrScanner(true);return;}");
writeFileSync(cloudAppPath,premiumApp(cloudApp));
const cloudServiceModel = path.join(target,'assets','v'+version,'service-model.js');
writeFileSync(cloudServiceModel,premiumServiceModel(readFileSync(cloudServiceModel,'utf8')));
const cloudFollowup = path.join(target,'assets','v'+version,'service-followup.js');
writeFileSync(cloudFollowup,premiumFollowup(readFileSync(cloudFollowup,'utf8')));
const cloudOperations = path.join(target,'assets','v'+version,'fleet-operations.js');
writeFileSync(cloudOperations,premiumOperations(readFileSync(cloudOperations,'utf8')));
const sharedApp = `<script src="./assets/v${version}/app.js" defer></script>`;
if (!page.includes(sharedApp) || !page.includes('<div class="app-shell">')) throw new Error('Original Fleet UI entry point changed');
page = page.replace('<div class="app-shell">', '<div class="app-shell is-hidden" id="cloudFleetShell">');
page = page.replace(sharedApp, '<script src="./cloud-access.js" defer></script>\n  ' + sharedApp);
page = premiumPage(page, version);
for (const asset of ['premium-teal.css', 'premium-teal.js', 'fleet-next-182.css', 'fleet-next-182.js']) {
  copyFileSync(path.join(root, 'cloudflare-worker/hybrid-fleet/ui', asset), path.join(target, 'assets', 'v'+version, asset));
}
copyFileSync(path.join(root, 'cloudflare-worker/hybrid-fleet/ui/sw.js'), path.join(target, 'sw.js'));
copyFileSync(
  path.join(root, 'cloudflare-worker/hybrid-fleet/maintenance/maintenance-engine.js'),
  path.join(target, 'assets', 'v' + version, 'maintenance-engine.js')
);
page = page.replace(/(?:src|href)="\.\//g, match => match.replace('./', '/fleet-ui/'));
const buildId = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
if (!/^[0-9a-f]{40}$/.test(buildId)) throw new Error('Invalid Fleet Cloud UI build identity');
page = page.replace(/((?:src|href)="\/fleet-ui\/assets\/[^"?]+)(?=")/g, (_, url) => url + '?build=' + buildId);
page = page.replace('src="/fleet-ui/cloud-access.js"', 'src="/fleet-ui/cloud-access.js?build=' + buildId + '"');
writeFileSync(path.join(target, 'index.html'), page);
copyFileSync(path.join(root, 'cloudflare-worker/hybrid-fleet/ui/classic-access.js'), path.join(target, 'cloud-access.js'));
console.log('Packaged the original Fleet markup and ' + refs.size + ' shared assets.');
