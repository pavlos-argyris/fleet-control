import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../cloudflare-worker/package.json',import.meta.url));
const { chromium } = require('playwright');
const shotRoot = process.env.FLEET_SCREENSHOT_DIR;
const axe = process.env.FLEET_AXE_SCRIPT && await readFile(process.env.FLEET_AXE_SCRIPT,'utf8');
const server = spawn(process.execPath,['scripts/preview-fleet-cloud-ui.mjs'],{
  env:{...process.env,FLEET_PREVIEW_PORT:'0',FLEET_PREVIEW_ORIGIN:'',FLEET_PREVIEW_SCREENSHOTS:''},
  stdio:['ignore','pipe','inherit']
});
let output = '', browser;
server.stdout.on('data',chunk=>output+=chunk);
try {
  for (let wait=0;!output.includes('Synthetic Fleet Preview at port') && wait<240;wait++) {
    assert.equal(server.exitCode,null,output);
    await delay(100);
  }
  const port = /Synthetic Fleet Preview at port (\d+)/.exec(output)?.[1];
  assert.ok(port,output);
  const url = 'http://localhost:'+port;
  browser = await chromium.launch({executablePath:process.env.FLEET_CHROMIUM || undefined,args:['--no-sandbox']});
  const context = await browser.newContext({viewport:{width:1440,height:1050},locale:'el-GR',bypassCSP:Boolean(axe)});
  const page = await context.newPage();
  const runtimeErrors = [];
  page.on('pageerror',error=>runtimeErrors.push(error.message));
  const card = page.locator('#bikeList .bike-card').first();
  const visible = selector=>page.locator(selector).waitFor({state:'visible'});
  const button = name=>page.getByRole('button',{name,exact:true});
  const nav = name=>page.getByRole('navigation',{name:'Κύρια πλοήγηση Fleet'}).getByRole('button',{name,exact:true});
  async function audit(label) {
    if (!axe) return;
    await page.evaluate(axe);
    const violations = await page.evaluate(async ()=> (await window.axe.run({
      runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']
    })).violations.map(item=>({id:item.id,nodes:item.nodes.map(node=>[node.target,node.failureSummary])})));
    assert.deepEqual(violations,[],label);
  }
  async function screenshot(name) {
    if (!shotRoot) return;
    await mkdir(shotRoot,{recursive:true});
    await page.screenshot({path:path.join(shotRoot,name+'.png'),animations:'disabled'});
  }

  await page.goto(url+'/?theme=light');
  await visible('#unlockDialog');
  assert(await page.locator('#cloudFleetShell').isHidden());
  await audit('PIN dialog');
  await page.locator('#unlockPin').fill('6289');
  await button('Σύνδεση').press('Enter');
  await card.waitFor();
  await audit('light dashboard');
  await screenshot('desktop-light');

  const meter = page.getByRole('button',{name:'Άνοιγμα καρτέλας ΖΧΜ 218'}).locator('meter');
  assert.equal(await meter.getAttribute('max'),'1000');
  assert.equal(await meter.getAttribute('value'),'480');
  const collapse = button('Σύμπτυξη μενού');
  await collapse.press('Enter');
  assert.equal(await page.locator('html').getAttribute('data-fleet-sidebar'),'compact');
  await button('Ανάπτυξη μενού').press('Enter');
  await button('Πίνακας').press('Enter');
  await visible('table.pt-table');
  await page.getByRole('searchbox',{name:'Αναζήτηση στον στόλο'}).fill('ΖΧΜ');
  await page.locator('.pt-table tbody tr').first().waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.pt-table tbody tr').length===1);
  assert.match(await page.locator('.pt-table tbody').textContent(),/ΖΧΜ 218.*12\.480/);
  await page.getByRole('searchbox',{name:'Αναζήτηση στον στόλο'}).fill('');
  await button('ΖΧΜ 218').press('Enter');
  await visible('#detailView');
  await button('Ιστορικό').press('Enter');
  await visible('.pt-history-tasks');
  await page.locator('.pt-history-tasks summary').first().press('Enter');
  await page.locator('.pt-history-tasks li').first().waitFor({state:'visible'});
  await visible('.pt-history-manage summary');
  await audit('history');
  const {lifecycleMarkup,disabledMarkup,enabledMarkup,completedMarkup,legacyMarkup,ids,invoiceSources} = await page.evaluate(()=>{
    const escape = text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
    const entry = {id:'preview-service',cloudRevision:4,lifecycle:'received',workshopPhase:'received',
      sentOn:'2026-12-10',receivedOn:'2026-12-11',requestedWork:['Έλεγχος <φρένων>'],
      confirmedWork:[
        {id:'sample-confirmation',label:'Ρύθμιση αλυσίδας',manual:true,provenance:[{source:'manual'}]},
        {id:'sample-invoice:line:0',label:'Ρύθμιση αλυσίδας',provenance:[{source:'invoice',invoiceId:'sample-invoice',documentId:'sample-document',lineIndex:0}]},
        {id:'sample-invoice:line:1',label:'Ρύθμιση αλυσίδας',provenance:[{source:'invoice',invoiceId:'sample-invoice',documentId:'sample-document',lineIndex:1}]}
      ]};
    const inWorkshop = {...entry,lifecycle:'in_workshop',workshopPhase:'in_workshop',receivedOn:''};
    const lifecycleMarkup = window.FleetPremiumLifecycle(entry,escape);
    const rendered = new DOMParser().parseFromString(lifecycleMarkup,'text/html');
    return {
      lifecycleMarkup,
      ids:Array.from(rendered.querySelectorAll('.pt-confirmed-work > li'),item=>JSON.parse(item.dataset.confirmedWork)),
      invoiceSources:Array.from(rendered.querySelectorAll('[data-invoice-id]'),item=>[item.dataset.invoiceId,item.dataset.documentId,item.textContent]),
      disabledMarkup:window.FleetPremiumLifecycle(inWorkshop,escape,{bikeId:'preview-bike',canWrite:false}),
      enabledMarkup:window.FleetPremiumLifecycle(inWorkshop,escape,{bikeId:'preview-bike',canWrite:true}),
      completedMarkup:window.FleetPremiumLifecycle({...entry,lifecycle:'completed',invoiceRecordedAt:'2026-12-12T09:00:00Z'},escape),
      legacyMarkup:window.FleetPremiumLifecycle({lifecycle:null,workshopPhase:'',requestedWork:[],confirmedWork:[]},escape)
    };
  });
  assert.match(lifecycleMarkup,/Παραλαβή.*11\/12\/2026/);
  assert.match(lifecycleMarkup,/Ζητήθηκαν.*Έλεγχος &lt;φρένων&gt;.*Επιβεβαιωμένες εργασίες.*Ρύθμιση αλυσίδας/);
  assert.deepEqual(ids,[['sample-confirmation','sample-invoice:line:0','sample-invoice:line:1']]);
  assert.deepEqual(invoiceSources,[['sample-invoice','sample-document','Τιμολόγιο · γραμμή 1'],['sample-invoice','sample-document','Τιμολόγιο · γραμμή 2']]);
  assert.doesNotMatch(lifecycleMarkup,/Καταχώρηση τιμολογίου/);
  assert.doesNotMatch(disabledMarkup,/data-service-lifecycle/);
  assert.match(enabledMarkup,/data-service-lifecycle="receive".*data-entry-id="preview-service" data-revision="4"/);
  assert.match(completedMarkup,/Ολοκληρώθηκε.*Παραλαβή.*11\/12\/2026.*Καταχώρηση τιμολογίου.*12\/12\/2026/);
  assert.equal(legacyMarkup,'');
  await nav('Στόλος').press('Enter');
  await button('Κάρτες').press('Enter');

  await nav('Λήξεις').press('Enter');
  await page.getByRole('heading',{name:'Λήξεις και συντήρηση'}).waitFor();
  await nav('Στόλος').press('Enter');
  await nav('Μενού').press('Enter');
  await visible('.pt-dialog[open]');
  await page.keyboard.press('Escape');
  assert(!await page.locator('.pt-dialog').isVisible());

  const theme = page.getByRole('combobox',{name:'Εμφάνιση',exact:true});
  await theme.selectOption('dark');
  await page.waitForFunction(()=>localStorage.getItem('fleet-premium:theme')==='dark');
  // Use a clean URL in the same browser session to test the saved preference.
  // The original tab can still be settling Classic's back navigation.
  const savedThemePage = await context.newPage();
  try {
    await savedThemePage.goto(url);
    await savedThemePage.locator('html[data-fleet-theme="dark"]').waitFor({state:'attached'});
  } finally { await savedThemePage.close(); }
  assert.equal(await page.locator('html').getAttribute('data-fleet-theme'),'dark');
  for (const width of [320,375,414,768,1440]) {
    await page.setViewportSize({width,height:900});
    const overflow = await page.evaluate(()=>{
      const {clientWidth,scrollWidth} = document.documentElement;
      if (scrollWidth <= clientWidth) return null;
      const elements = Array.from(document.querySelectorAll('body *')).flatMap(element=>{
        const {left,right,width} = element.getBoundingClientRect();
        return width && right > clientWidth + 1 ? [[element.tagName,element.id,element.getAttribute('class'),left,right]] : [];
      });
      return {clientWidth,scrollWidth,elements:elements.slice(0,20)};
    });
    assert.equal(overflow,null,`horizontal overflow at ${width}: ${JSON.stringify(overflow)}`);
    for (const control of await page.locator('.pt-nav-button').all()) {
      const bounds = await control.boundingBox();
      assert(bounds.height>=44 && bounds.width>=44,`touch target at ${width}`);
    }
    if (width === 414) {
      await audit('dark mobile dashboard');
      await screenshot('mobile-dark');
    }
  }
  await theme.selectOption('auto');
  await page.emulateMedia({colorScheme:'dark'});
  assert.equal(await page.locator('html').evaluate(node=>getComputedStyle(node).colorScheme),'dark');
  await page.emulateMedia({colorScheme:'light'});
  assert.equal(await page.locator('html').evaluate(node=>getComputedStyle(node).colorScheme),'light');
  await page.setViewportSize({width:375,height:900});
  await screenshot('mobile-auto');

  await page.setViewportSize({width:1360,height:950});
  await nav('Service').press('Enter');
  await page.locator('#pt-preview-intake select option').first().waitFor({state:'attached'});
  await page.getByLabel('Ζητούμενες εργασίες').fill('Έλεγχος φρένων\nΡύθμιση αλυσίδας\nΈλεγχος φρένων');
  await page.locator('#pt-preview-intake button').press('Enter');
  await button('Παραλαβή μηχανής').waitFor();
  assert.equal(await page.locator('[data-preview-tasks] li').count(),2);
  await page.getByLabel('Επιβεβαιωμένες εργασίες').fill('Ρύθμιση αλυσίδας');
  await button('Παραλαβή μηχανής').press('Enter');
  await page.getByText('Παραλήφθηκε',{exact:true}).waitFor();
  assert(await page.locator('[data-preview-cost]').isHidden());
  await button('Σάρωση QR').press('Enter');
  await page.getByText(/Στην ουρά · καταχωρήθηκε/).waitFor();
  await page.getByText(/Επεξεργασία · ανάγνωση/).waitFor();
  await page.getByText(/Ολοκληρώθηκε · αποθηκεύτηκε/).waitFor();
  await page.getByLabel('Χειροκίνητη διόρθωση εργασιών').fill('Ρύθμιση αλυσίδας — ελέγχθηκε χειροκίνητα');
  await button('Αποθήκευση διόρθωσης').press('Enter');
  const manual = page.getByText('Ρύθμιση αλυσίδας — ελέγχθηκε χειροκίνητα',{exact:true});
  await manual.waitFor();
  await button('Σάρωση QR').press('Enter');
  await page.getByText(/Ήδη καταχωρημένο · μία εγγραφή/).waitFor();
  assert(await manual.isVisible());
  assert.match(await page.locator('[data-preview-cost]').textContent(),/124,00/);
  await audit('preview lifecycle');
  await screenshot('service-desktop');
  await page.getByLabel('Συνθετικό QR τιμολογίου').selectOption('unreadable');
  await button('Σάρωση QR').press('Enter');
  await page.getByText('Δεν αναγνωρίστηκε η μορφή της σελίδας του εκδότη.',{exact:true}).waitFor();
  if (process.env.FLEET_PREVIEW_LIFECYCLE === '1') {
    await nav('Στόλος').press('Enter');
    await page.locator('#bikeList .bike-card').filter({hasText:'ΜΚΡ 415'}).first().press('Enter');
    await button('Ιστορικό').press('Enter');
    const today = new Date().toISOString().slice(0,10);
    const send = page.locator('[data-service-lifecycle="send"]');
    await send.locator('..').locator('summary').click();
    await send.locator('[name="date"]').fill(today);
    await send.locator('[name="km"]').fill('8900');
    const saved = await Promise.all([
      page.waitForResponse(response=>response.url().endsWith('/api/admin/service-lifecycle')),
      button('Καταχώρηση αποστολής').click()
    ]);
    assert.equal(saved[0].status(),200);
    const receive = page.locator('[data-service-lifecycle="receive"]');
    await receive.locator('..').locator('summary').click();
    await receive.locator('[name="date"]').fill(today);
    await button('Καταχώρηση παραλαβής').click();
    await page.getByText('Παραλήφθηκε · αναμονή τιμολογίου',{exact:true}).waitFor();
  }
  assert.deepEqual(runtimeErrors,[]);
  console.log('PASS Premium Teal: PIN, five responsive widths, keyboard/menu, table search, theme preferences, Workerd QR lifecycle, duplicate cost and manual corrections.');
} finally {
  await browser?.close();
  if (server.exitCode===null) {
    server.kill('SIGTERM');
    await once(server,'exit');
  }
}
