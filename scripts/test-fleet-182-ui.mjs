import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../cloudflare-worker/package.json', import.meta.url));
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const shotRoot = process.env.FLEET_SCREENSHOT_DIR;
const axe = process.env.FLEET_AXE_SCRIPT && await readFile(process.env.FLEET_AXE_SCRIPT, 'utf8');
const server = spawn(process.execPath, ['scripts/preview-fleet-cloud-ui.mjs'], {
  env: { FLEET_PREVIEW_LIFECYCLE: '1', ...process.env, FLEET_PREVIEW_PORT: '0', FLEET_PREVIEW_ORIGIN: '', FLEET_PREVIEW_SCREENSHOTS: '' },
  stdio: ['ignore', 'pipe', 'inherit']
});

async function createTempPdfBuffer(lines) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([595, 842]);
  let y = 780;
  for (const ln of lines) {
    p.drawText(ln, { x: 48, y, size: 12, font });
    y -= 20;
  }
  return Buffer.from(await doc.save());
}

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
  const page = await context.newPage();
  const runtimeErrors = [];
  page.on('pageerror', error => { console.error('PAGEERROR:', error.message); runtimeErrors.push(error.message); });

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
      return { clientWidth, scrollWidth };
    });
    assert.equal(overflow, null, `horizontal overflow (${label}): ${JSON.stringify(overflow)}`);
  }

  // 1. Login & Verify Home has zero #182 clutter + bottom nav remains 5 items
  await page.goto(url + '/fleet-ui/');
  await visible('#unlockDialog');
  await page.locator('#unlockPin').fill('6289');
  await button('Σύνδεση').press('Enter');
  await page.locator('#bikeList .bike-card').first().waitFor();
  assert.equal(await page.locator('#sbBottomNav [data-sb-route]').count(), 5);
  assert.equal(await page.locator('#sbSidebar [data-sb-route="folder"]').count(), 1);
  assert.equal(await page.locator('#sbSidebar [data-sb-route="obligations"]').count(), 1);
  assert.equal(await page.locator('#sbSidebar', { hasText: 'Κατάσταση συστήματος' }).count(), 0, '#157 must not appear');

  // Verify /fleet-ui/sw.js is served cleanly with HTTP 200
  const swCheck = await page.evaluate(async () => (await fetch('/fleet-ui/sw.js')).status);
  assert.equal(swCheck, 200, 'Push-only /fleet-ui/sw.js must be served');

  // 2. Per-Bike Έγγραφα -> Ασφάλεια (active + future), ΚΤΕΟ, Φάκελος (5 categories + Registration Review)
  await page.locator('#bikeList .bike-card', { hasText: 'ΖΧΜ 218' }).click();
  await visible('#detailView');
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="documents"]').click();
  await visible('#sbBikeDocSubTabs');
  await page.locator('#sbBikeDocBody .sb-status-pill.ok').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbBikeDocBody').textContent(), /Ενεργή ασφάλεια/);
  assert.match(await page.locator('#sbBikeDocBody').textContent(), /Προγραμματισμένη ανανέωση/);
  assert.match(await page.locator('#sbBikeDocBody').textContent(), /ERGO/);
  await screenshot('G1-desktop-bike-insurance');

  // Switch to ΚΤΕΟ
  await page.locator('#sbBikeDocSubTabs [data-sb-doc-sub="kteo"]').click();
  await page.locator('#sbBikeDocBody .sb-status-pill.ok').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbBikeDocBody').textContent(), /Σε ισχύ/);
  assert.match(await page.locator('#sbBikeDocBody').textContent(), /ΚΤΕΟ Αττικής/);
  await screenshot('G2-desktop-bike-kteo');

  // Switch to Φάκελος & test Registration Review + mismatch warning on ΜΚΡ 415
  await page.locator('#sbBikeDocSubTabs [data-sb-doc-sub="folder"]').click();
  await page.locator('[data-sb-folder-cat="registration"]').waitFor({ state: 'visible' });
  const folderText = await page.locator('#sbBikeDocBody').textContent();
  assert.match(folderText, /JYA98765432100218/);
  assert.match(folderText, /Καταχωρισμένη/);
  assert.match(folderText, /1 έγγραφα/);
  await screenshot('G3-desktop-bike-folder');

  // Test uploading a registration PDF with a mismatching plate on ΜΚΡ 415
  await page.locator('#detailBackButton').click();
  await page.locator('#bikeList .bike-card', { hasText: 'ΜΚΡ 415' }).click();
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="documents"]').click();
  await page.locator('#sbBikeDocSubTabs [data-sb-doc-sub="folder"]').click();
  await page.locator('#sbRegEditProfileBtn').click();
  await visible('#sbNextRegDialog[open]');
  const mismatchPdf = await createTempPdfBuffer([
    '(A) Registration: ZXM 218',
    '(D.1) Make: HONDA',
    '(D.3) Model: ASTREA GRAND',
    '(E) VIN: MLH99999999999415'
  ]);
  await page.locator('#sbRegFile').setInputFiles({ name: 'adeia-mismatch.pdf', mimeType: 'application/pdf', buffer: mismatchPdf });
  await page.locator('#sbRegWarnings .sb-banner-danger').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbRegWarnings').textContent(), /δεν ταιριάζει/);
  await screenshot('G4-desktop-registration-review-mismatch');
  await page.locator('#sbRegCancelBtn').click();

  // 3. Per-Bike Οικονομικά tab (ΖΧΜ 218: operating costs + separate purchase cost + expense click-through)
  await page.locator('#detailBackButton').click();
  await page.locator('#bikeList .bike-card', { hasText: 'ΖΧΜ 218' }).click();
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="financials"]').click();
  await page.locator('#sbBikeFinancials .sb-fin-hero-amount').waitFor({ state: 'visible' });
  const bfText = await page.locator('#sbBikeFinancials').textContent();
  assert.match(bfText, /Συνολικό καταγεγραμμένο λειτουργικό κόστος/);
  assert.match(bfText, /Κόστος αγοράς \(χωριστά\)/);
  assert.match(bfText, /2\.250,00 €/);
  await screenshot('G5-desktop-bike-financials');

  // 4. Central Ψηφιακός φάκελος στόλου
  await sidebarNav('Ψηφιακός φάκελος στόλου').click();
  await visible('#sbFolderHubView');
  await page.locator('#sbFolderHubView .sb-comp-table tbody tr').first().waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbFolderHubView').textContent(), /Εξαίρεση|Δεν απαιτείται/);
  await audit('Central Digital Folder');
  await screenshot('G6-desktop-central-folder');

  // 5. Central Υποχρεώσεις στόλου
  await sidebarNav('Υποχρεώσεις στόλου').click();
  await visible('#sbObligationsView');
  await page.locator('#sbObligationsView .sb-ob-chips').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbObligationsView').textContent(), /Εκπρόθεσμα/);
  assert.match(await page.locator('#sbObligationsView').textContent(), /Δωρεάν Web Push/);
  await audit('Central Obligations');
  await screenshot('G7-desktop-obligations');

  // 6. Central Οικονομικά στόλου & Σύγκριση στόλου
  await sidebarNav('Οικονομικά στόλου').click();
  await visible('#sbFinancialsView');
  await page.locator('#sbFinancialsView .sb-fin-hero-amount').waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbFinancialsView').textContent(), /Ανάλυση εξόδων/);
  assert.match(await page.locator('#sbFinancialsView').textContent(), /Εξέλιξη μηνιαίων εξόδων/);
  await audit('Central Fleet Financials');
  await screenshot('G8-desktop-fleet-financials');

  await page.locator('#sbOpenCompareBtn').click();
  await visible('#sbComparisonView');
  await page.locator('#sbComparisonView [data-sb-cmp-bike]').first().waitFor({ state: 'visible' });
  assert.match(await page.locator('#sbComparisonView').textContent(), /Σύγκριση στόλου/);
  assert.match(await page.locator('#sbComparisonView').textContent(), /Μη διαθέσιμος δείκτης/);
  await audit('Fleet Comparison');
  await screenshot('G9-desktop-fleet-comparison');

  // Switch comparison scope & metric
  await page.locator('[data-sb-cmp-scope="maintenance"]').click();
  await page.locator('[data-sb-cmp-sort="total_cost"]').click();
  await page.locator('#sbComparisonView [data-sb-cmp-bike]').first().waitFor({ state: 'visible' });

  // 7. Responsive overflow matrix across all widths (320, 360, 390, 414, 430, 768, 1280, 1920)
  for (const width of [320, 360, 390, 414, 430, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 860 });
    await delay(50);
    await assertNoOverflow('comparison ' + width);
  }

  // Mobile 390px screenshots of #182 views
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#sbBottomNav [data-sb-route="fleet"]').click();
  await page.locator('#bikeList .bike-card', { hasText: 'ΖΧΜ 218' }).click();
  await page.locator('.ui-bike-tabs [data-ui-bike-tab="documents"]').click();
  await page.locator('#sbBikeDocSubTabs [data-sb-doc-sub="insurance"]').click();
  await page.locator('#sbBikeDocBody .sb-status-pill.ok').waitFor({ state: 'visible' });
  await assertNoOverflow('mobile 390 bike insurance');
  await screenshot('G10-mobile-390-bike-insurance');

  await page.locator('#sbBottomNav [data-sb-route="menu"]').click();
  await visible('#sbMenuDialog[open]');
  await page.locator('#sbMenuDialog [data-sb-route="folder"]').click();
  await visible('#sbFolderHubView');
  await page.locator('#sbFolderHubView .sb-comp-table tbody tr').first().waitFor({ state: 'visible' });
  await assertNoOverflow('mobile 390 central folder');
  await screenshot('G11-mobile-390-central-folder');

  await page.locator('#sbBottomNav [data-sb-route="menu"]').click();
  await visible('#sbMenuDialog[open]');
  await page.locator('#sbMenuDialog [data-sb-route="obligations"]').click();
  await visible('#sbObligationsView');
  await page.locator('#sbObligationsView .sb-ob-chips').waitFor({ state: 'visible' });
  await assertNoOverflow('mobile 390 obligations');
  await screenshot('G12-mobile-390-obligations');

  await page.locator('#sbBottomNav [data-sb-route="menu"]').click();
  await visible('#sbMenuDialog[open]');
  await page.locator('#sbMenuDialog [data-sb-route="cost"]').click();
  await visible('#sbFinancialsView');
  await page.locator('#sbFinancialsView .sb-fin-hero-amount').waitFor({ state: 'visible' });
  await assertNoOverflow('mobile 390 financials');
  await screenshot('G13-mobile-390-financials');

  assert.deepEqual(runtimeErrors, []);
  console.log('PASS test-fleet-182-ui.mjs: All Issue #182 desktop & mobile (320-1920px) UI, PDF/OCR flows, folder completeness, obligations/Web Push, financials & comparison checks passed.');
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
}
