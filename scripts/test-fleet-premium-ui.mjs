import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { chromium } = require('playwright');
const shotRoot = process.env.FLEET_SCREENSHOT_DIR;
const axe = process.env.FLEET_AXE_SCRIPT && await readFile(process.env.FLEET_AXE_SCRIPT, 'utf8');
const server = spawn(process.execPath, ['scripts/preview-fleet-cloud-ui.mjs'], {
  env: { ...process.env, FLEET_PREVIEW_PORT: '0', FLEET_PREVIEW_ORIGIN: '', FLEET_PREVIEW_SCREENSHOTS: '' },
  stdio: ['ignore', 'pipe', 'inherit']
});
let output = '', browser;
server.stdout.on('data', chunk => output += chunk);
try {
  for (let wait = 0; !output.includes('Synthetic Fleet Preview at port') && wait < 240; wait++) {
    assert.equal(server.exitCode, null, output);
    await delay(100);
  }
  const port = /Synthetic Fleet Preview at port (\d+)/.exec(output)?.[1];
  assert.ok(port, output);
  const url = 'http://localhost:' + port;
  browser = await chromium.launch({ executablePath: process.env.FLEET_CHROMIUM || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'el-GR', bypassCSP: Boolean(axe) });
  await context.addInitScript(() => {
    try { localStorage.setItem('fleet-cloud-theme', 'dark'); } catch {}
  });
  const page = await context.newPage();
  const runtimeErrors = [];
  page.on('pageerror', error => { console.error('PAGEERROR:', error.message); runtimeErrors.push(error.message); });
  page.on('console', msg => { if (msg.type() === 'error') console.error('CONSOLE ERROR:', msg.text()); });
  const card = page.locator('#bikeList .bike-card').first();
  const visible = selector => page.locator(selector).waitFor({ state: 'visible' });
  const button = name => page.getByRole('button', { name, exact: true });
  const sidebarNav = name => page.locator('#sbSidebar [data-sb-route]').filter({ hasText: name }).first();

  async function audit(label) {
    if (!axe) return;
    await page.evaluate(axe);
    const violations = await page.evaluate(async () => (await window.axe.run({
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
    })).violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => [node.target, node.failureSummary]) })));
    assert.deepEqual(violations, [], label);
  }
  async function screenshot(name) {
    if (!shotRoot) return;
    await mkdir(shotRoot, { recursive: true });
    await page.screenshot({ path: path.join(shotRoot, name + '.png'), animations: 'disabled' });
  }
  async function assertNoOverflow(label) {
    const overflow = await page.evaluate(() => {
      const { clientWidth, scrollWidth } = document.documentElement;
      if (scrollWidth <= clientWidth) return null;
      const elements = Array.from(document.querySelectorAll('body *')).flatMap(element => {
        const { left, right, width } = element.getBoundingClientRect();
        return width && right > clientWidth + 1 ? [[element.tagName, element.id, element.getAttribute('class'), left, right]] : [];
      });
      return { clientWidth, scrollWidth, elements: elements.slice(0, 20) };
    });
    assert.equal(overflow, null, `horizontal overflow (${label}): ${JSON.stringify(overflow)}`);
  }

  await page.goto(url + '/?theme=dark');
  await visible('#unlockDialog');
  assert(await page.locator('#cloudFleetShell').isHidden());
  assert.equal(await page.locator('html').getAttribute('data-fleet-theme'), 'light', 'Light-only UI must ignore dark preference');
  assert.equal(await page.locator('.pt-theme-control').count(), 0, 'Theme switcher must be removed');
  await audit('PIN dialog');
  await page.locator('#unlockPin').fill('6289');
  await button('Σύνδεση').press('Enter');
  await card.waitFor();
  await audit('light dashboard');

  // Verify topbar hidden, planned-service UI removed, Slate Blue palette, SVG perimeter tiles & default alphabetical order
  assert(await page.locator('#cloudFleetShell > .topbar').isHidden(), 'Topbar must be hidden');
  assert.equal(await page.locator('[data-open-operations="plans"]').count(), 0, 'Planned-services launcher must be removed');
  const zxmCard = page.getByRole('button', { name: 'Άνοιγμα καρτέλας ΖΧΜ 218' });
  await zxmCard.locator('svg.sb-perimeter rect.sb-perim-fill').waitFor({ state: 'attached' });
  assert.equal(await zxmCard.getAttribute('data-sb-pct'), '48');
  assert.equal(await zxmCard.locator('.sb-tile-state').count(), 0, 'Healthy tile must omit redundant badge');
  const beforePseudo = await zxmCard.evaluate(el => getComputedStyle(el, '::before').content);
  assert(beforePseudo === 'none' || beforePseudo === '', `Leaked ::before pseudo-element on tile: ${beforePseudo}`);
  const overview = page.locator('.fleet-overview .overview-stat');
  assert.deepEqual(await overview.evaluateAll(cards => cards.map(card => [
    getComputedStyle(card).backgroundColor, Boolean(card.querySelector('.overview-stat-icon svg.sb-icon'))
  ])), [
    ['rgb(220, 232, 245)', true], ['rgb(221, 237, 230)', true],
    ['rgb(245, 231, 213)', true], ['rgb(244, 223, 223)', true]
  ]);
  await visible('#homeView .fleet-page-intro .sb-home-brand-icon');
  await visible('#homeView #overviewMessage');
  await visible('#mileageCheckAlert .sb-mileage-arrow');
  assert.match(await page.locator('#mileageCheckAlertText').textContent(), /ΧΝΤ 606/);
  assert.equal(await page.locator('#mileageCheckAlert').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(231, 225, 242)');
  assert.equal(await page.locator('#uiFleetSearch').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
  assert.deepEqual(await overview.first().evaluate(box => {
    const number = box.querySelector('strong').getBoundingClientRect();
    const icon = box.querySelector('svg').getBoundingClientRect();
    const label = box.querySelector('small').getBoundingClientRect();
    return [number.left < icon.left, number.bottom <= label.top + 1];
  }), [true, true]);
  const homeTiles = page.locator('#bikeList .bike-card');
  for (const [status, bg, stroke] of [
    ['ok', '241, 248, 244', '67, 133, 107'],
    ['soon', '252, 245, 234', '197, 139, 66'],
    ['urgent', '253, 241, 241', '180, 83, 83'],
    ['overdue', '253, 241, 241', '180, 83, 83']
  ]) {
    const tile = homeTiles.and(page.locator(`[data-status="${status}"]`)).first();
    assert.equal(await tile.evaluate(el => getComputedStyle(el).backgroundColor), `rgb(${bg})`);
    assert.equal(await tile.locator('.sb-perim-fill').evaluate(el => getComputedStyle(el).stroke), `rgb(${stroke})`);
    assert.equal(await tile.locator('.sb-perim-fill').getAttribute('rx'), '11');
    assert(await tile.locator('svg.sb-tile-icon').isVisible());
  }
  assert.equal(await page.locator('[data-sb-view="tiles"]').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(220, 232, 245)');
  for (const [name, expected] of [['Κανονικά', ['ok']], ['Πλησιάζει', ['soon']], ['Άμεσα', ['overdue', 'urgent']]]) {
    const filter = button(name);
    await filter.press('Enter');
    assert.equal(await filter.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await homeTiles.evaluateAll(cards =>
      [...new Set(cards.filter(card => card.dataset.sbHidden === 'false').map(card => card.dataset.status))].sort()), expected);
  }
  await button('Όλα').press('Enter');
  assert.equal(await zxmCard.locator('.sb-perim-fill').getAttribute('stroke-dasharray'), '48 100');
  assert.equal(await zxmCard.evaluate(el => getComputedStyle(el).borderLeftWidth), '0px');
  await zxmCard.evaluate(el => {
    window.fleetTileMutations = 0;
    new MutationObserver(records => window.fleetTileMutations += records.length)
      .observe(el.closest('#bikeList'), { childList: true, subtree: true, attributes: true });
  });
  const tileMutations = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const count = window.fleetTileMutations;
    await new Promise(resolve => setTimeout(resolve, 200));
    return window.fleetTileMutations - count;
  });
  assert.equal(tileMutations, 0, 'Tiles must settle without recurring DOM mutations');
  const firstPlates = await page.locator('#bikeList .bike-card h3').allTextContents();
  const sortedPlates = firstPlates.slice().sort((a, b) => a.localeCompare(b, 'el', { numeric: true }));
  assert.deepEqual(firstPlates, sortedPlates, 'Tiles must default to alphabetical sorting');
  await page.evaluate(() => window.scrollTo(0, 0));
  await screenshot('01-desktop-tiles');

  // Desktop sidebar collapse + restore & sync indicator
  await visible('#sbSyncMirror');
  await page.locator('#sbCollapseToggle').press('Enter');
  assert.equal(await page.locator('html').getAttribute('data-sb-collapsed'), 'true');
  await page.locator('#sbCollapseToggle').press('Enter');
  assert.equal(await page.locator('html').getAttribute('data-sb-collapsed'), 'false');

  // List/table view & search
  await button('Λίστα').press('Enter');
  await visible('#sbFleetTableWrap table.sb-table');
  await page.getByRole('searchbox', { name: 'Αναζήτηση στον στόλο' }).fill('ΖΧΜ');
  await page.waitForFunction(() => document.querySelectorAll('#sbFleetTableBody tr[data-bike-row]').length === 1);
  assert.match(await page.locator('#sbFleetTableBody').textContent(), /ΖΧΜ 218.*12\.480/s);
  await page.getByRole('searchbox', { name: 'Αναζήτηση στον στόλο' }).fill('');
  await button('Πλέγμα').press('Enter');

  // Machine Detail (Summary, Ring, 2x2 Actions, Visible Last Service & Notes, ⋮ Menu, Maintenance Tab, History)
  await zxmCard.press('Enter');
  await visible('#detailView');
  await visible('#sbDetailRing');
  await visible('#sbDetailMenuButton');
  assert(await page.locator('#detailArchiveButton').isHidden(), 'Delete button must move out of summary into ⋮ menu');
  assert.equal(await page.locator('#detailStatusCard').evaluate(el => getComputedStyle(el).backgroundImage), 'none');
  assert.equal(await page.locator('#sbSummaryRingFill').getAttribute('stroke-dasharray'), '48 100');
  assert.equal(await page.locator('#sbSummaryRingFill').evaluate(el => getComputedStyle(el).stroke), 'rgb(54, 118, 93)');
  assert.deepEqual(await page.locator('.detail-actions button:visible').evaluateAll(actions => actions.map(action => [
    getComputedStyle(action).backgroundColor, Boolean(action.querySelector('svg.sb-icon')),
    action.getBoundingClientRect().height >= 44
  ])), [
    ['rgb(220, 232, 245)', true, true], ['rgb(221, 237, 230)', true, true],
    ['rgb(231, 225, 242)', true, true], ['rgb(245, 231, 213)', true, true]
  ]);
  await screenshot('05-desktop-detail-summary');

  // Check ⋮ menu shows Delete
  await page.locator('#sbDetailMenuButton').press('Enter');
  await visible('#sbDetailManageDialog[open]');
  await visible('#sbDetailDeleteRow');
  await page.keyboard.press('Escape');

  // Check Συντήρηση tab works cleanly
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="maintenance"]').press('Enter');
  await visible('#sbBikeMaintenance');
  await visible('#sbMaintList');

  // Check Ιστορικό tab shows visible bullets WITHOUT collapsible .pt-history-tasks
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').press('Enter');
  await visible('#detailHistory .history-entry');
  assert.equal(await page.locator('.pt-history-tasks').count(), 0, 'History tasks must not be collapsed behind details');
  await page.locator('#detailHistory .service-task-list li').first().waitFor({ state: 'visible' });
  const oilHeader = page.locator('[data-history-category="oil"] .sb-history-header').first();
  await page.locator('[data-history-filter="all"]').press('Enter');
  const mileageHeader = page.locator('[data-history-category="mileage"] .sb-history-header').first();
  assert.match(await oilHeader.textContent(), /Αλλαγή λαδιών.*38[.,]50/s);
  assert.match(await mileageHeader.textContent(), /Έλεγχος χιλιομέτρων/);
  assert.equal(await oilHeader.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(221, 237, 230)');
  assert.equal(await mileageHeader.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(231, 225, 242)');
  assert.equal(await oilHeader.locator('time[datetime]').count(), 1);
  for (const actBtn of await page.locator('#detailHistory [data-edit-history], #detailHistory .document-button, #detailHistory .document-download-button').all()) {
    const b = await actBtn.boundingBox();
    assert(b && b.height >= 44 && b.width >= 44, `History action touch target < 44px: ${JSON.stringify(b)}`);
  }
  await screenshot('07-desktop-detail-history');
  await audit('history');

  // Verify FleetPremiumLifecycle contract & uncollapsed bullets
  const { lifecycleMarkup, disabledMarkup, enabledMarkup, completedMarkup, legacyMarkup, ids, invoiceSources } = await page.evaluate(() => {
    const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
    const entry = {
      id: 'preview-service', cloudRevision: 4, lifecycle: 'received', workshopPhase: 'received',
      sentOn: '2026-12-10', receivedOn: '2026-12-11', requestedWork: ['Έλεγχος <φρένων>'],
      confirmedWork: [
        { id: 'sample-confirmation', label: 'Ρύθμιση αλυσίδας', manual: true, provenance: [{ source: 'manual' }] },
        { id: 'sample-invoice:line:0', label: 'Ρύθμιση αλυσίδας', provenance: [{ source: 'invoice', invoiceId: 'sample-invoice', documentId: 'sample-document', lineIndex: 0 }] },
        { id: 'sample-invoice:line:1', label: 'Ρύθμιση αλυσίδας', provenance: [{ source: 'invoice', invoiceId: 'sample-invoice', documentId: 'sample-document', lineIndex: 1 }] }
      ]
    };
    const inWorkshop = { ...entry, lifecycle: 'in_workshop', workshopPhase: 'in_workshop', receivedOn: '' };
    const lifecycleMarkup = window.FleetPremiumLifecycle(entry, escape);
    const rendered = new DOMParser().parseFromString(lifecycleMarkup, 'text/html');
    return {
      lifecycleMarkup,
      ids: Array.from(rendered.querySelectorAll('.pt-confirmed-work > li'), item => JSON.parse(item.dataset.confirmedWork)),
      invoiceSources: Array.from(rendered.querySelectorAll('[data-invoice-id]'), item => [item.dataset.invoiceId, item.dataset.documentId, item.textContent]),
      disabledMarkup: window.FleetPremiumLifecycle(inWorkshop, escape, { bikeId: 'preview-bike', canWrite: false }),
      enabledMarkup: window.FleetPremiumLifecycle(inWorkshop, escape, { bikeId: 'preview-bike', canWrite: true }),
      completedMarkup: window.FleetPremiumLifecycle({ ...entry, lifecycle: 'completed', invoiceRecordedAt: '2026-12-12T09:00:00Z' }, escape),
      legacyMarkup: window.FleetPremiumLifecycle({ lifecycle: null, workshopPhase: '', requestedWork: [], confirmedWork: [] }, escape)
    };
  });
  assert.doesNotMatch(lifecycleMarkup, /<details class="pt-history-tasks">/);
  assert.match(lifecycleMarkup, /sb-confirmed-icon/);
  assert.match(lifecycleMarkup, /Παραλαβή.*11\/12\/2026/);
  assert.match(lifecycleMarkup, /Επιβεβαιωμένες εργασίες.*Ρύθμιση αλυσίδας.*Ζητήθηκαν.*Έλεγχος &lt;φρένων&gt;/);
  assert.deepEqual(ids, [['sample-confirmation', 'sample-invoice:line:0', 'sample-invoice:line:1']]);
  assert.deepEqual(invoiceSources, [['sample-invoice', 'sample-document', 'Τιμολόγιο · γραμμή 1'], ['sample-invoice', 'sample-document', 'Τιμολόγιο · γραμμή 2']]);
  assert.doesNotMatch(lifecycleMarkup, /Καταχώρηση τιμολογίου/);
  assert.doesNotMatch(disabledMarkup, /data-service-lifecycle/);
  assert.match(enabledMarkup, /data-service-lifecycle="receive".*data-entry-id="preview-service" data-revision="4"/);
  assert.match(completedMarkup, /Ολοκληρώθηκε.*Παραλαβή.*11\/12\/2026.*Καταχώρηση τιμολογίου.*12\/12\/2026/);
  assert.equal(legacyMarkup, '');

  // Regression check: FleetOperations.open('plans') must NEVER throw null .checked error
  await page.evaluate(async () => {
    window.FleetOperations.open('plans');
    await new Promise(r => setTimeout(r, 80));
    window.FleetOperations.reset();
  });
  assert.deepEqual(runtimeErrors, [], 'FleetOperations planned-service open triggered runtime error');

  // Test Detail Mobile screenshots (390px)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="summary"]').press('Enter');
  await assertNoOverflow('mobile detail summary 390');
  await screenshot('06-mobile-detail-summary');
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').press('Enter');
  await page.locator('[data-history-filter="service"]').press('Enter');
  await assertNoOverflow('mobile detail history 390');
  await screenshot('08-mobile-detail-history');

  // Back Home & Responsive Width Matrix (320, 360, 390, 430, 768, 1280, 1920)
  await page.locator('#detailBackButton').press('Enter');
  await card.waitFor();
  for (const width of [320, 360, 390, 430, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 860 });
    await delay(60);
    await assertNoOverflow('home ' + width);
    assert.equal(await page.locator('.fleet-overview').evaluate(el =>
      getComputedStyle(el).gridTemplateColumns.split(' ').length), width < 768 ? 2 : 4);
    await page.waitForFunction(() => {
      const tile = document.querySelector('#bikeList .bike-card');
      const svg = tile.querySelector('.sb-perimeter');
      return Math.abs(svg.viewBox.baseVal.width - tile.getBoundingClientRect().width) <= 1;
    });
    if (width < 768) {
      await visible('#sbBottomNav');
      assert.deepEqual(await page.locator('.sb-bottom-label').allTextContents(), ['Στόλος', 'Χλμ.', 'Service', 'Τιμολόγια', 'Μενού']);
      assert.equal(await page.locator('.sb-bottom-tab.active').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(220, 232, 245)');
      for (const tab of await page.locator('.sb-bottom-tab').all()) {
        const bounds = await tab.boundingBox();
        assert(bounds.height >= 44 && bounds.width >= 44, `bottom nav touch target at ${width}`);
      }
      if (width === 390) {
        await page.evaluate(() => window.scrollTo(0, 0));
        const firstTileBox = await card.boundingBox();
        assert(firstTileBox && firstTileBox.y < 590, `First mobile tile should be above the fold (y=${firstTileBox?.y})`);
        await screenshot('02-mobile-tiles-nav');
      }
    } else {
      assert(await page.locator('#sbBottomNav').isHidden(), `bottom nav hidden on ${width}`);
    }
  }

  // Mobile Menu Dialog (Mockup 02) & Service Hub (Mockup 09) & Full-Screen Bike Picker (Mockup 08) at 390px
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#sbBottomNav [data-sb-route="menu"]').press('Enter');
  await visible('#sbMenuDialog[open]');
  await assertNoOverflow('mobile menu');
  await screenshot('03-mobile-main-menu');
  await page.keyboard.press('Escape');

  await page.locator('#sbBottomNav [data-sb-route="kilometers"]').press('Enter');
  await visible('#quickCheckView');
  assert.equal(await page.locator('#quickCurrentKm').getAttribute('inputmode'), 'numeric');
  await page.locator('#quickBikePicker').press('Enter');
  await visible('#bikePickerDialog[open]');
  const pickerBox = await page.locator('#bikePickerDialog').boundingBox();
  assert(pickerBox && pickerBox.width >= 388 && pickerBox.height >= 830, `bikePickerDialog must fill mobile screen: ${JSON.stringify(pickerBox)}`);
  const lastPickerOpt = page.locator('#bikePickerList .picker-bike-option').last();
  await lastPickerOpt.scrollIntoViewIfNeeded();
  assert(await lastPickerOpt.isVisible(), 'Last bike option in mobile picker must scroll cleanly into view');
  await screenshot('04-mobile-bike-picker');
  // Simulate virtual keyboard shrinking viewport height
  await page.setViewportSize({ width: 390, height: 480 });
  await delay(60);
  await lastPickerOpt.scrollIntoViewIfNeeded();
  assert(await lastPickerOpt.isVisible(), 'Last bike must remain reachable with virtual keyboard height');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#bikePickerList .picker-bike-option').first().click();
  await visible('#quickCurrentKm');
  await page.locator('#quickCheckBackButton').press('Enter');

  // Test Service Hub 3 cards & clear zero-state hint when empty
  await page.evaluate(() => {
    document.querySelectorAll('#app > .view').forEach(v => v.classList.add('is-hidden'));
    document.getElementById('sbServiceHub').classList.remove('is-hidden');
  });
  await visible('#sbServiceHub');
  assert.equal(await page.locator('#sbServiceHub .sb-hub-card').count(), 3);
  assert.match(await page.locator('#sbServiceHub [data-sb-hub="workshop"] small').textContent(), /Κανένα μηχανάκι στο συνεργείο/);
  await screenshot('09-mobile-service-hub');
  await page.locator('#sbBottomNav [data-sb-route="fleet"]').click();
  await card.waitFor();

  // Desktop Preview Lifecycle / QR tests
  await page.setViewportSize({ width: 1280, height: 900 });
  await sidebarNav('Service').press('Enter');
  await page.locator('#pt-preview-intake select option').first().waitFor({ state: 'attached' });
  await page.getByLabel('Ζητούμενες εργασίες').fill('Έλεγχος φρένων\nΡύθμιση αλυσίδας\nΈλεγχος φρένων');
  await page.locator('#pt-preview-intake button').press('Enter');
  await button('Παραλαβή μηχανής').waitFor();
  assert.equal(await page.locator('[data-preview-tasks] li').count(), 2);
  await page.getByLabel('Επιβεβαιωμένες εργασίες').fill('Ρύθμιση αλυσίδας');
  await button('Παραλαβή μηχανής').press('Enter');
  await page.getByText('Παραλήφθηκε', { exact: true }).waitFor();
  assert(await page.locator('[data-preview-cost]').isHidden());
  await button('Σάρωση QR').press('Enter');
  await page.getByText(/Στην ουρά · καταχωρήθηκε/).waitFor();
  await page.getByText(/Επεξεργασία · ανάγνωση/).waitFor();
  await page.getByText(/Ολοκληρώθηκε · αποθηκεύτηκε/).waitFor();
  await page.getByLabel('Χειροκίνητη διόρθωση εργασιών').fill('Ρύθμιση αλυσίδας — ελέγχθηκε χειροκίνητα');
  await button('Αποθήκευση διόρθωσης').press('Enter');
  const manual = page.getByText('Ρύθμιση αλυσίδας — ελέγχθηκε χειροκίνητα', { exact: true });
  await manual.waitFor();
  await button('Σάρωση QR').press('Enter');
  await page.getByText(/Ήδη καταχωρημένο · μία εγγραφή/).waitFor();
  assert(await manual.isVisible());
  assert.match(await page.locator('[data-preview-cost]').textContent(), /124,00/);
  await audit('preview lifecycle');
  await screenshot('10-service-desktop-lifecycle');
  await page.getByLabel('Συνθετικό QR τιμολογίου').selectOption('unreadable');
  await button('Σάρωση QR').press('Enter');
  await page.getByText('Δεν αναγνωρίστηκε η μορφή της σελίδας του εκδότη.', { exact: true }).waitFor();

  if (process.env.FLEET_PREVIEW_LIFECYCLE === '1') {
    await sidebarNav('Μηχανάκια').press('Enter');
    await page.locator('#bikeList .bike-card').filter({ hasText: 'ΜΚΡ 415' }).first().press('Enter');
    await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').press('Enter');
    const today = new Date().toISOString().slice(0, 10);
    const send = page.locator('[data-service-lifecycle="send"]');
    await send.locator('[name="date"]').fill(today);
    await send.locator('[name="km"]').fill('8900');
    const saved = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/admin/service-lifecycle')),
      button('Καταχώρηση αποστολής').click()
    ]);
    assert.equal(saved[0].status(), 200);
    const receive = page.locator('[data-service-lifecycle="receive"]');
    await receive.locator('[name="date"]').fill(today);
    await button('Καταχώρηση παραλαβής').click();
    await page.getByText('Παραλήφθηκε · αναμονή τιμολογίου', { exact: true }).waitFor();
  }
  // The actual Cloud mileage queue accepts input offline and flushes once connected.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#sbBottomNav [data-sb-route="kilometers"]').press('Enter');
  await visible('#quickCheckView');
  await page.locator('#quickBikePicker').press('Enter');
  await page.locator('#bikePickerList .picker-bike-option').filter({ hasText: 'ΖΧΜ 218' }).click();
  await context.setOffline(true);
  await page.locator('#quickCurrentKm').fill('12481');
  await page.locator('#quickCheckForm button[type="submit"]').press('Enter');
  await page.locator('#quickMileageQueue').getByText('1 σε αναμονή αποστολής').waitFor();
  const sentMileage = page.waitForResponse(response => response.url().endsWith('/api/sync/bike') &&
    response.request().method() === 'POST' && response.request().postDataJSON().mileage?.km === 12481);
  await context.setOffline(false);
  assert.equal((await sentMileage).status(), 200);
  await page.locator('#quickMileageQueue').waitFor({ state: 'hidden' });
  assert.deepEqual(runtimeErrors, []);
  console.log('PASS Slate Blue Soft Color: PIN, 7 responsive widths (320–1920), pastel cards and actions, idle DOM, perimeter SVGs, full-screen picker, status ring, visible work, offline mileage retry and Workerd QR lifecycle.');
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
}
