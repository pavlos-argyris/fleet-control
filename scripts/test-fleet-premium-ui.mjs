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
  env: { FLEET_PREVIEW_LIFECYCLE: '1', ...process.env, FLEET_PREVIEW_PORT: '0', FLEET_PREVIEW_ORIGIN: '', FLEET_PREVIEW_SCREENSHOTS: '' },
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

  // 1. Light-only lock screen & PIN unlock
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

  // 2. §2 Clean Home: no subtitle, no filter/sort/table controls, no permanent search, no alerts, clean Fleet Control & Τα μηχανάκια μου
  assert(await page.locator('#cloudFleetShell > .topbar').isHidden(), 'Topbar must be hidden');
  assert(await page.locator('#overviewMessage').isHidden(), '#overviewMessage subtitle must be hidden on Home');
  assert(await page.locator('#fleetAlert').isHidden(), '#fleetAlert must be hidden on Home');
  assert(await page.locator('#mileageCheckAlert').isHidden(), '#mileageCheckAlert must be hidden on Home');
  assert(await page.locator('#qrAttentionBanner').isHidden(), '#qrAttentionBanner must be hidden on Home');
  assert.equal(await page.locator('.sb-fleet-controls').count(), 0, 'Legacy filter/sort/view controls must be removed from Home');
  assert(await page.locator('#uiFleetSearch').isHidden(), 'Permanent search bar must be hidden');
  assert.equal((await page.locator('.list-heading.ui-fleet-heading h2').textContent()).trim(), 'Τα μηχανάκια μου');

  // 4 Slate Blue stat cards
  const overview = page.locator('.fleet-overview .overview-stat');
  assert.deepEqual(await overview.evaluateAll(cards => cards.map(c => [
    getComputedStyle(c).backgroundColor, Boolean(c.querySelector('.overview-stat-icon svg.sb-icon'))
  ])), [
    ['rgb(220, 232, 245)', true], ['rgb(221, 237, 230)', true],
    ['rgb(245, 231, 213)', true], ['rgb(244, 223, 223)', true]
  ]);

  // SVG perimeter stroke cards + alphabetical default sorting
  const zxmCard = page.locator('#bikeList .bike-card', { hasText: 'ΖΧΜ 218' });
  await zxmCard.locator('svg.sb-perimeter rect.sb-perim-fill').waitFor({ state: 'attached' });
  assert.equal(await zxmCard.locator('.sb-tile-state').count(), 0, 'Healthy tile omits redundant state pill');
  const firstPlates = await page.locator('#bikeList .bike-card h3').allTextContents();
  assert.deepEqual(firstPlates, firstPlates.slice().sort((a, b) => a.localeCompare(b, 'el', { numeric: true })), 'Default Home sort must be alphabetical');

  // §2.1 Purple '!' badge top-right INSIDE card for stale (ΧΝΤ 606, ΑΒΓ 0154) and unknown (ΜΡΥ 015), absent on fresh (ΖΧΜ 218)
  const xntCard = page.locator('#bikeList .bike-card', { hasText: 'ΧΝΤ 606' });
  const mpyCard = page.locator('#bikeList .bike-card', { hasText: 'ΜΡΥ 015' });
  await page.locator('#bikeList .bike-card .sb-mileage-stale-badge').first().waitFor({ state: 'visible' });
  assert.equal(await xntCard.locator('.sb-mileage-stale-badge').count(), 1);
  assert.equal(await mpyCard.locator('.sb-mileage-stale-badge').count(), 1);
  assert.equal(await zxmCard.locator('.sb-mileage-stale-badge').count(), 0);
  const badgeGeom = await mpyCard.evaluate(el => {
    const cr = el.getBoundingClientRect();
    const br = el.querySelector('.sb-mileage-stale-badge').getBoundingClientRect();
    return {
      inside: br.right <= cr.right && br.top >= cr.top,
      topRight: br.left > cr.left + cr.width / 2 && br.top < cr.top + cr.height / 2,
      bg: getComputedStyle(el.querySelector('.sb-mileage-stale-badge')).backgroundColor,
      color: getComputedStyle(el.querySelector('.sb-mileage-stale-badge')).color
    };
  });
  assert.equal(badgeGeom.inside && badgeGeom.topRight, true, 'Purple ! badge must sit top-right inside card');
  assert.equal(badgeGeom.bg, 'rgb(231, 225, 242)');
  assert.match(await mpyCard.locator('.sb-mileage-stale-badge').getAttribute('title'), /Δεν έχει καταχωριστεί/);
  await screenshot('A1-desktop-home');

  // §2.1 Numeric plate search (toggle, autofocus, leading zero substring '015', clear, close)
  await page.locator('#sbHomeSearchToggle').click();
  await visible('#sbHomeSearchWrap');
  assert.equal(await page.locator('#sbHomeNumericSearch').getAttribute('inputmode'), 'numeric');
  await page.locator('#sbHomeNumericSearch').fill('015');
  const matchedVisible = await page.locator('#bikeList .bike-card[data-sb-hidden="false"] h3').allTextContents();
  assert.deepEqual(matchedVisible.sort(), ['ΑΒΓ 0154', 'ΜΡΥ 015'], 'Leading-zero substring "015" must match both ΜΡΥ 015 and ΑΒΓ 0154');
  await screenshot('A2-desktop-home-search');
  await page.locator('#sbHomeSearchClear').click();
  assert.equal(await page.locator('#bikeList .bike-card[data-sb-hidden="false"]').count(), 11);
  await page.locator('#sbHomeNumericSearch').fill('999999');
  await visible('#uiFleetSearchEmpty');
  await page.locator('#sbHomeSearchClose').click();
  assert(await page.locator('#sbHomeSearchWrap').isHidden());
  assert.equal(await page.locator('#bikeList .bike-card[data-sb-hidden="false"]').count(), 11);

  // 3. §3 Invoices Nav Badge & Clean Hub parity
  const sideBadge = page.locator('#sbSidebar [data-sb-route="invoices"] [data-sb-invoice-badge]');
  await sideBadge.waitFor({ state: 'visible' });
  assert.equal((await sideBadge.textContent()).trim(), '1', 'Nav badge must show exact reviewCount = 1 (excluding processing job)');
  await sidebarNav('Τιμολόγια').click();
  await visible('#sbInvoicesDialog[open]');
  assert.equal((await page.locator('#sbHubInvReviewCount').textContent()).trim(), '1');
  assert.equal((await page.locator('#sbHubInvProcCount').textContent()).trim(), '1');
  assert.equal((await page.locator('#sbHubInvDismissedCount').textContent()).trim(), '1');
  await screenshot('C1-invoices-hub');

  // Open «Τιμολόγια προς έλεγχο» & verify conflict resolution actions (§8)
  await page.locator('#sbInvReviewBtn').click();
  await visible('dialog.followup-dialog[open]');
  await page.waitForFunction(() => document.querySelectorAll('.followup-dialog .followup-card').length >= 1);
  assert.equal(await page.locator('.followup-dialog .followup-card').count(), 1);
  await visible('.followup-dialog [data-followup-action="check-existing"]');
  await visible('.followup-dialog [data-followup-action="manual-link"]');
  await visible('.followup-dialog [data-followup-action="dismiss"]');
  await screenshot('C2-invoices-review-conflict');
  await page.keyboard.press('Escape');

  // Open «Σε επεξεργασία»
  await sidebarNav('Τιμολόγια').click();
  await page.locator('#sbInvProcBtn').click();
  await visible('dialog.followup-dialog[open]');
  await page.waitForFunction(() => document.querySelectorAll('.followup-dialog .followup-card').length === 1);
  await screenshot('C3-invoices-processing');
  await page.keyboard.press('Escape');

  // Open «Ιστορικό τιμολογίων»
  await sidebarNav('Τιμολόγια').click();
  await page.locator('#sbInvHistoryBtn').click();
  await visible('#sbInvoiceHistoryDialog[open]');
  await page.locator('#sbInvHistList .sb-invhist-card').first().waitFor({ state: 'visible' });
  await screenshot('C4-invoices-history');
  await page.locator('#sbInvHistCloseBtn').click();

  // 4. §4 & §5 & §7 Detail, Maintenance Tab, Vertical Invoice Bar (0, 1+QR, 1-noQR, 2 PDFs) & Confirmed Oil Duplicate Hiding
  // Open ΜΡΥ 015 (1 service with 1 PDF + QR + oilChanged + mixed transferredNotes, 1 service with 0 attachments)
  await mpyCard.click();
  await visible('#detailView');
  await visible('#sbSendWorkshopButton');
  assert.equal((await page.locator('#sbSendWorkshopButton').textContent()).trim(), 'Προς συνεργείο');

  // Check Συντήρηση tab uses FleetMaintenanceEngine
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="maintenance"]').click();
  await page.locator('#sbMaintList .sb-maint-card').first().waitFor({ state: 'visible' });
  assert(await page.locator('#sbMaintList [data-maint-id="oil"]').isVisible());
  assert(await page.locator('#sbMaintList [data-maint-id="major"]').isVisible());
  assert.equal(await page.locator('#sbMaintList [data-maint-id="filter"]').count(), 0, 'Legacy default filter must not appear by default');
  await screenshot('B2-desktop-maintenance-tab');

  // Check per-bike maintenance modal (§5.1)
  await page.locator('#sbEditPlansBtn').click();
  await visible('#sbBikeMaintenanceModal[open]');
  await screenshot('D2-bike-maintenance-override');
  await page.locator('#sbBmCancelBtn').click();

  // Check Ιστορικό tab on ΜΡΥ 015
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').click();
  await page.locator('#detailHistory .history-entry').first().waitFor({ state: 'visible' });
  const mpyEntries = page.locator('#detailHistory .history-entry');
  const firstMpyEntry = mpyEntries.nth(0);
  const secondMpyEntry = mpyEntries.nth(1);
  // 1st entry: has doc bar + View + Download + QR + More; NO filename on card; NO duplicate 'Νέος κύκλος λαδιών'; ONLY unconfirmed transferred note shown
  await firstMpyEntry.locator('.sb-history-body.has-docs .sb-invoice-vbar').waitFor();
  assert.equal(await firstMpyEntry.locator('.sb-vbar-btn').count(), 4);
  assert.equal(await firstMpyEntry.locator('.oil-reset-badge').count(), 0, 'Must hide redundant Νέος κύκλος λαδιών when oil change confirmed');
  assert.doesNotMatch(await firstMpyEntry.textContent(), /ΤΔΑ-00105\.pdf/, 'Normal history card must show zero filenames');
  const sentBoxText = await firstMpyEntry.locator('.sb-sent-unconfirmed').textContent();
  assert.match(sentBoxText, /Έλεγχος πίσω δισκόπλακας/);
  assert.doesNotMatch(sentBoxText, /Αλλαγή λαδιών/, 'Confirmed transferred note must be hidden');
  // #183: verify unified work & spare parts rendered directly on history card with green checks, duplicate folding & canonical supplier!
  const firstMpyText = await firstMpyEntry.textContent();
  for (const expectedItem of ['Εργασίες και ανταλλακτικά', 'Μεγάλο service', 'Έλεγχος φρένων', 'Φίλτρο λαδιού', 'Σιαγώνες φρένων', 'Μπουζί NGK C7HSA', 'Ελαστικό 2.50–17', 'Ελαστικό 2.75–17', 'Αεροθάλαμος', 'Κάλυμμα μαρσπιέ οδηγού']) {
    assert(firstMpyText.includes(expectedItem), 'Missing confirmed invoice item on history card: ' + expectedItem);
  }
  assert.equal(await firstMpyEntry.locator('.pt-confirmed-work li .sb-confirmed-icon').count(), 10, 'All 10 unique folded items (9 invoice + Έλεγχος φρένων) must render with green check icon');
  assert.equal(await firstMpyEntry.locator('.pt-confirmed-work li').filter({ hasText: 'Αλλαγή λαδιών' }).count(), 1, 'Oil change + engine oil line must fold into ONE row');
  assert.match(firstMpyText, /Προμηθευτής:\s*YAMAHA ΝΟΥΛΑΣ Ο\.Ε\./);
  assert.doesNotMatch(firstMpyText, /ΣΥΝΘΕΤΙΚΟΣ ΠΕΛΑΤΗΣ/, 'Recipient name must NEVER display as supplier');

  // Check 44x44 touch targets on vertical bar + More menu options
  for (const box of await firstMpyEntry.locator('.sb-vbar-btn').evaluateAll(els => els.map(el => {
    const r = el.getBoundingClientRect();
    return { act: el.dataset.sbVbar, w: r.width, h: r.height, disp: getComputedStyle(el).display };
  }))) {
    assert(box.w >= 44 && box.h >= 44, `Vbar button < 44x44: ${JSON.stringify(box)}`);
  }
  await firstMpyEntry.locator('[data-sb-vbar="more"]').click();
  await visible('#sbInvoiceMoreDialog[open]');
  assert.equal(await page.locator('#sbInvoiceMoreDialog [role="menuitem"]').count(), 2);
  await page.locator('#sbMoreOcrBtn').click();
  await visible('#sbOcrViewerDialog[open]');
  assert.match(await page.locator('#sbOcrViewerBody').textContent(), /YAMAHA ΝΟΥΛΑΣ Ο\.Ε\./);
  await page.locator('#sbOcrViewerCloseBtn').click();

  // 2nd entry (0 attachments): 100% full width, zero .sb-invoice-vbar!
  assert.equal(await secondMpyEntry.locator('.sb-invoice-vbar').count(), 0, '0-attachment card must have NO vertical invoice bar');
  assert.equal(await secondMpyEntry.locator('.has-docs').count(), 0);
  await screenshot('B3-desktop-history-vbar');

  // Check ΑΒΓ 0154: 2-doc card opens selector, and 1-doc WITHOUT qrUrl hides QR button!
  await page.locator('#detailBackButton').click();
  await card.waitFor();
  await page.locator('#bikeList .bike-card', { hasText: 'ΑΒΓ 0154' }).click();
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').click();
  const abgMulti = page.locator('#detailHistory .history-entry').nth(0);
  const abgNoQr = page.locator('#detailHistory .history-entry').nth(1);
  assert.equal(await abgMulti.locator('.sb-vbar-count').textContent(), '2');
  assert.equal(await abgNoQr.locator('[data-sb-vbar="qr"]').count(), 0, 'Service without qrUrl must omit QR button from vertical bar');
  assert.equal(await abgNoQr.locator('.sb-vbar-btn').count(), 3);
  assert.match(await abgMulti.textContent(), /ΜΟΤΟ ΚΕΝΤΡΟ ΑΘΗΝΩΝ/, 'Genuine non-Noulas workshop must remain untouched');
  const abgOlderText = await abgNoQr.textContent();
  assert.match(abgOlderText, /Φίλτρο αέρα/);
  assert.match(abgOlderText, /Μπουζί NGK CR7HSA/);
  await abgMulti.locator('[data-sb-vbar="view"]').click();
  await visible('#sbDocSelectDialog[open]');
  assert.equal(await page.locator('#sbDocSelectList button').count(), 2);
  await page.locator('#sbDocSelectClose').click();
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="summary"]').click();
  await visible('#detailMaintenanceButton');
  await page.locator('#detailMaintenanceButton').click();
  await visible('#sbBikeMaintenanceModal[open]');
  await page.locator('#sbBmCancelBtn').click();
  await page.locator('#sbBikeMaintenanceModal').waitFor({ state: 'hidden' });

  // 5. §5 Central Maintenance Settings modal + tier validation
  await page.locator('#detailBackButton').click();
  await card.waitFor();
  await page.locator('#sbSidebar [data-sb-action="settings"]').click();
  await visible('#sbSettingsDialog[open]');
  await page.locator('#sbOpenCentralMaintBtn').click();
  await visible('#sbCentralMaintenanceDialog[open]');
  await page.locator('#sbCmAddCategoryBtn').click();
  await screenshot('D1-central-maintenance-settings');
  await page.locator('#sbCmSaveBtn').click();
  await page.locator('#sbCentralMaintenanceDialog').waitFor({ state: 'hidden' });

  // 6. §6 & §7 «Προς συνεργείο» on ΖΧΜ 218 with automatic nextServiceNotes transfer + Pending actions + Cancel send restoration
  await zxmCard.click();
  await visible('#sbSendWorkshopButton');
  await page.locator('#sbSendWorkshopButton').click();
  await visible('#sbWorkshopSendDialog[open]');
  assert.match(await page.locator('#sbWsNotesPreview').textContent(), /Έλεγχος πίσω τακάκια/);
  assert.match(await page.locator('#sbWsNotesPreview').textContent(), /Ρύθμιση ρελαντί/);
  await screenshot('E1-workshop-send-modal');
  await page.locator('#sbWsSubmitBtn').click();
  await page.locator('#sbWorkshopSendDialog').waitFor({ state: 'hidden' });
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').click();
  await page.locator('#detailHistory [data-sb-lifecycle-panel] [data-sb-lifecycle-receive]').first().waitFor({ state: 'visible' });
  await page.locator('#detailHistory [data-sb-lifecycle-panel] [data-sb-lifecycle-attach]').first().waitFor({ state: 'visible' });
  await page.locator('#detailHistory [data-sb-lifecycle-panel] [data-sb-lifecycle-complete]').first().waitFor({ state: 'visible' });
  await page.locator('#detailHistory [data-sb-lifecycle-cancel]').first().waitFor({ state: 'visible' });
  await screenshot('E2-workshop-pending-card');

  // Cancel send & verify pending notes restored
  await page.locator('#detailHistory [data-sb-lifecycle-cancel]').first().click();
  await visible('#sbCancelSendDialog[open]');
  await page.locator('#sbCancelConfirmBtn').click();
  await page.locator('#sbCancelSendDialog').waitFor({ state: 'hidden' });
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="summary"]').click();
  assert.match(await page.locator('#nextServiceList').textContent(), /Έλεγχος πίσω τακάκια/);
  await page.locator('#detailBackButton').click();
  await card.waitFor();

  // 7. Responsive width matrix (320, 360, 390, 414, 430, 768, 1280, 1920) & Mobile Screenshots
  for (const width of [320, 360, 390, 414, 430, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 860 });
    await delay(60);
    await assertNoOverflow('home ' + width);
    assert.equal(await page.locator('.fleet-overview').evaluate(el =>
      getComputedStyle(el).gridTemplateColumns.split(' ').length), width < 768 ? 2 : 4);
    if (width < 768) {
      await visible('#sbBottomNav');
      await visible('#sbBottomNav [data-sb-route="invoices"] [data-sb-invoice-badge]');
      for (const tab of await page.locator('.sb-bottom-tab').all()) {
        const b = await tab.boundingBox();
        assert(b.height >= 44 && b.width >= 44, `bottom nav touch target at ${width}`);
      }
      if (width === 390) {
        await screenshot('A3-mobile-390-home');
      }
    } else {
      assert(await page.locator('#sbBottomNav').isHidden(), `bottom nav hidden on ${width}`);
    }
  }

  // Mobile detail & history overflow + screenshot at 390px and 320px
  for (const w of [390, 320]) {
    await page.setViewportSize({ width: w, height: 844 });
    await mpyCard.click();
    await visible('#detailView');
    await assertNoOverflow('mobile detail ' + w);
    await page.locator('.ui-bike-tabs [data-ui-bike-tab="maintenance"]').click();
    await assertNoOverflow('mobile maintenance ' + w);
    await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').click();
    await assertNoOverflow('mobile history ' + w);
    if (w === 390) await screenshot('B4-mobile-390-history-vbar');
    await page.locator('#detailBackButton').click();
    await card.waitFor();
  }

  // 8. §2.1 Offline mileage check MUST NOT clear '!' badge until server confirmation succeeds!
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#sbBottomNav [data-sb-route="kilometers"]').click();
  await visible('#quickCheckView');
  await page.locator('#quickBikePicker').click();
  await visible('#bikePickerDialog[open]');
  await page.locator('#bikePickerList .picker-bike-option', { hasText: 'ΧΝΤ 606' }).click();
  await context.setOffline(true);
  await page.locator('#quickCurrentKm').fill('15325');
  await page.locator('#quickCheckForm button[type="submit"]').press('Enter');
  await page.locator('#quickMileageQueue').getByText('1 σε αναμονή αποστολής').waitFor();
  // Return Home offline & confirm '!' stays visible on ΧΝΤ 606
  await page.locator('#quickCheckBackButton').click();
  await card.waitFor();
  assert.equal(await xntCard.locator('.sb-mileage-stale-badge').count(), 1, 'Offline pending check must NOT clear stale ! badge before server confirm');
  const sentMileage = page.waitForResponse(response => response.url().endsWith('/api/sync/bike') &&
    response.request().method() === 'POST' && response.request().postDataJSON().mileage?.km === 15325);
  await context.setOffline(false);
  assert.equal((await sentMileage).status(), 200);
  await page.waitForFunction(() => {
    const c = Array.from(document.querySelectorAll('#bikeList .bike-card')).find(el => el.textContent.includes('ΧΝΤ 606'));
    return c && !c.querySelector('.sb-mileage-stale-badge');
  });

  // 9. #183 Per-Bike Parts History (ΡΝΕ 302: 13.450 -> 21.800 -> 30.192, avg 8.371) & Central Service -> Ανταλλακτικά & Comparison
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('#sbSidebar [data-sb-route="fleet"]').click();
  await card.waitFor();
  await page.locator('#bikeList .bike-card', { hasText: 'ΡΝΕ 302' }).click();
  await visible('#detailView');
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').click();
  await visible('#sbBikeHistoryMode');
  await page.locator('#sbBikeHistoryMode [data-sb-bh-mode="parts"]').click();
  await visible('#sbBikePartsPanel');
  await page.locator('#sbBpSearch').fill('σιαγώνες');
  await page.waitForFunction(() => (document.getElementById('sbBpMetrics')?.textContent || '').includes('8.371'));
  const bpMetrics = await page.locator('#sbBpMetrics').textContent();
  assert.match(bpMetrics, /8\.371 χλμ\./);
  assert.match(bpMetrics, /2\.308 χλμ\./);
  assert.match(await page.locator('#sbBpTimeline').textContent(), /8\.392 χλμ\. από προηγούμενη αλλαγή/);
  await screenshot('F1-desktop-bike-parts-history');
  await page.locator('#sbBpTimeline [data-sb-bp-service]').first().click();
  await visible('#sbBikePartsReturnBanner');
  await page.locator('#detailHistory .history-entry.sb-entry-highlight').waitFor({ state: 'visible' });
  await page.locator('#sbBpBackToPartsBtn').click();
  await visible('#sbBikePartsPanel');
  assert.equal(await page.locator('#sbBpSearch').inputValue(), 'σιαγώνες');

  // Central Service Hub -> Ανταλλακτικά (no new bottom nav items)
  assert.equal(await page.locator('#sbBottomNav [data-sb-route]').count(), 5);
  await page.locator('#sbSidebar [data-sb-route="service"]').click();
  await visible('#sbServiceHub');
  await page.locator('#sbServiceTabs [data-sb-svc-tab="parts"]').click();
  await visible('#sbFleetPartsPanel');
  await page.locator('#sbFpSearch').fill('σιαγώνες');
  await page.waitForFunction(() => {
    const res = document.getElementById('sbFpResults')?.textContent || '';
    const cats = document.getElementById('sbFpCats')?.textContent || '';
    return res.includes('ΡΝΕ 302') && !res.includes('Αλλαγή λαδιών') && cats.includes('Όλα (4)');
  });
  await screenshot('F2-desktop-fleet-parts-history');
  await page.locator('#sbFpMode [data-sb-fp-mode="compare"]').click();
  await page.waitForFunction(() => (document.getElementById('sbFpResults')?.textContent || '').includes('Μέσος όρος στόλου'));
  const cmpText = await page.locator('#sbFpResults').textContent();
  assert.match(cmpText, /8\.371 χλμ\./);
  assert.match(cmpText, /Ανεπαρκές ιστορικό/);
  await screenshot('F3-desktop-fleet-parts-compare');
  await page.locator('#sbFpCompareControls [data-sb-fp-sort="avg_asc"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#sbFpResults .sb-compare-card').length >= 2);

  // Mobile 390px verification for #183 Service -> Ανταλλακτικά & Per-bike Parts
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflow('mobile fleet parts 390');
  await screenshot('F4-mobile-390-fleet-parts');
  await page.locator('#sbBottomNav [data-sb-route="fleet"]').click();
  await card.waitFor();
  await page.locator('#bikeList .bike-card', { hasText: 'ΡΝΕ 302' }).click();
  await visible('#detailView');
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="history"]').click();
  await page.locator('#sbBikeHistoryMode [data-sb-bh-mode="parts"]').click();
  await page.locator('#sbBpTimeline [data-sb-bp-service]').first().waitFor({ state: 'visible' });
  await assertNoOverflow('mobile bike parts 390');
  await screenshot('F5-mobile-390-bike-parts');

  // 10. #189 Calendar expiry overriding positive km + purple stale mileage independence
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('#detailBackButton').click();
  await delay(100);
  if (await page.locator('#detailView').isVisible()) {
    await page.locator('#detailBackButton').click();
  }
  await card.waitFor();
  const mpyBeforeOverride = await mpyCard.getAttribute('data-status');
  assert.equal(mpyBeforeOverride, 'ok', 'ΜΡΥ 015 must start healthy before day-limit override');
  await page.evaluate(async () => {
    const bike = window.FleetSlateData.getBikes().find(b => b.name === 'ΜΡΥ 015');
    if (!bike) throw new Error('ΜΡΥ 015 missing');
    const rev = Number(bike.maintenanceOverride?.revision || 0);
    await window.FleetFollowupAdapter.api('/api/admin/maintenance-settings/bike', {
      method: 'POST',
      body: {
        bikeId: bike.id,
        expectedRevision: rev,
        overrides: {
          oil: { mode: 'custom', tiers: [{ fromKm: 0, toKm: null, everyKm: 5000, everyDays: 1, warnKm: 300, warnDays: 1 }] }
        },
        localCategories: []
      }
    });
    await window.FleetSlateData.syncNow(true);
  });
  await page.waitForFunction(() => {
    const el = Array.from(document.querySelectorAll('#bikeList .bike-card')).find(c => c.textContent.includes('ΜΡΥ 015'));
    return el && el.getAttribute('data-status') === 'overdue';
  });
  assert.match(await mpyCard.locator('.sb-tile-remaining').textContent(), /Εκπρόθεσμο\s+\d+\s+ημ\./);
  assert.equal(await mpyCard.locator('.sb-mileage-stale-badge').count(), 1, 'Purple stale badge must stay independent when overdue by days');

  await mpyCard.click();
  await visible('#detailView');
  assert.match(await page.locator('#detailRemaining').textContent(), /Πέρασε\s+\d+\s+ημ\./);
  assert.equal((await page.locator('#sbSummaryRingUnit').textContent()).trim(), 'ημ.');
  await visible('#sbDetailStatusReason');
  const reasonText = await page.locator('#sbDetailStatusReason').textContent();
  assert.match(reasonText, /ημερολογιακό όριο/);
  assert.match(reasonText, /υπόλοιπο\s+[\d.]+\s+χλμ\./);

  await page.locator('.ui-bike-tabs [data-ui-bike-tab="maintenance"]').click();
  await page.locator('#sbMaintList [data-maint-id="oil"]').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbMaintList [data-maint-id="oil"]').textContent(), /Ημερολογιακό όριο:/);

  await page.evaluate(async () => {
    const bike = window.FleetSlateData.getBikes().find(b => b.name === 'ΜΡΥ 015');
    await window.FleetFollowupAdapter.api('/api/admin/maintenance-settings/bike', {
      method: 'POST',
      body: { bikeId: bike.id, expectedRevision: Number(bike.maintenanceOverride?.revision || 1), resetToCentral: true }
    });
    await window.FleetSlateData.syncNow(true);
  });
  await page.locator('#detailBackButton').click();
  await card.waitFor();
  await page.waitForFunction(() => {
    const el = Array.from(document.querySelectorAll('#bikeList .bike-card')).find(c => c.textContent.includes('ΜΡΥ 015'));
    return el && el.getAttribute('data-status') === 'ok';
  });

  // Ensure zero runtime errors
  assert.deepEqual(runtimeErrors, []);
  console.log('PASS test-fleet-premium-ui.mjs: All Issue #180 & #183 UI, invoice items, supplier normalization, parts history, lifecycle, maintenance, invoice resolution, responsive (320-1920), and offline-check checks passed.');
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
}
