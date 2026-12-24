import assert from 'node:assert/strict';
import '../cloudflare-worker/hybrid-fleet/maintenance/maintenance-engine.js';

const E = globalThis.FleetMaintenanceEngine;
assert.ok(E, 'FleetMaintenanceEngine must register globally');

// 1. Built-in categories omit legacy defaults (filter, brakes, tyres, spark)
assert.deepEqual(
  E.BUILTIN_CATEGORIES.map(c => c.id),
  ['oil', 'major'],
  'Central defaults must keep ONLY oil and major'
);
for (const legacyId of ['filter', 'brakes', 'tyres', 'spark']) {
  assert(E.LEGACY_DEFAULT_IDS.has(legacyId));
}

// 2. Central tier validation: valid tiered config, overlap error, gap warning
const validCfg = E.validateCentralConfig({
  defaultHomeSort: 'priority',
  mileageCheckStaleDays: 7,
  categories: [
    {
      id: 'oil',
      name: 'Λάδια',
      builtIn: true,
      enabled: true,
      archived: false,
      tiers: [
        { fromKm: 0, toKm: 9999, everyKm: 1000, everyDays: 90, warnKm: 200, warnDays: 10 },
        { fromKm: 10000, toKm: 29999, everyKm: 2000, everyDays: 180, warnKm: 300, warnDays: 14 },
        { fromKm: 30000, toKm: null, everyKm: 3000, everyDays: 365, warnKm: 500, warnDays: 21 }
      ]
    },
    {
      id: 'major',
      name: 'Μεγάλο service',
      builtIn: true,
      enabled: true,
      archived: false,
      tiers: [{ fromKm: 0, toKm: null, everyKm: 10000, everyDays: 365, warnKm: 1000, warnDays: 30 }]
    },
    {
      id: 'custom-chain',
      name: 'Αλυσίδα',
      enabled: true,
      archived: false,
      tiers: [{ fromKm: 0, toKm: null, everyKm: 15000, everyDays: 0, warnKm: 1000, warnDays: 0 }]
    }
  ]
});
assert.equal(validCfg.ok, true, JSON.stringify(validCfg.errors));
assert.deepEqual(validCfg.gapsByCategory, {});

const overlap = E.validateTiers([
  { fromKm: 0, toKm: 10000, everyKm: 1000, everyDays: 0, warnKm: 200, warnDays: 0 },
  { fromKm: 10000, toKm: 20000, everyKm: 2000, everyDays: 0, warnKm: 200, warnDays: 0 }
]);
assert.equal(overlap.ok, false);
assert.match(overlap.errors[0], /Επικάλυψη/);

const gap = E.validateTiers([
  { fromKm: 0, toKm: 5000, everyKm: 1000, everyDays: 0, warnKm: 200, warnDays: 0 },
  { fromKm: 6000, toKm: null, everyKm: 2000, everyDays: 0, warnKm: 200, warnDays: 0 }
]);
assert.equal(gap.ok, true);
assert.deepEqual(gap.gaps, [{ fromKm: 5001, toKm: 5999 }]);

// 3. Oil-filter negative guard: "Φίλτρο λαδιού" / "oil filter" must NOT match oil change!
assert.equal(E.isOilTask('Φίλτρο λαδιού'), false);
assert.equal(E.isOilTask('Αλλαγή φίλτρου λαδιών'), false);
assert.equal(E.isOilTask('Oil filter replacement'), false);
assert.equal(E.isOilTask('Αλλαγή λαδιών 10W40'), true);
assert.equal(E.isOilTask('Λάδι κινητήρα Yamalube'), true);

// 4. Tier switch uses total km WITHOUT resetting distance since last confirmed work
const tierBike = {
  id: 'b-tier',
  name: 'ΜΤΡ 101',
  currentKm: 10200,
  lastServiceKm: 8500,
  intervalKm: 1000,
  lastCheckedAt: '2026-12-10',
  history: [
    { id: 's-1', type: 'service', km: 8500, date: '2026-11-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]
};
// Current total km = 10200 -> active tier is 10000..29999 (everyKm: 2000).
// Since last confirmed oil at 8500 km, distance traveled = 1700 -> remainingKm = 2000 - 1700 = 300 (<= warnKm 300 -> 'soon')
const evalTier = E.evaluateBikeSummary(tierBike, validCfg.config, null, '2026-12-12');
const oilItem = evalTier.items.find(i => i.id === 'oil');
assert.equal(oilItem.activeTier.fromKm, 10000);
assert.equal(oilItem.remainingKm, 300);
assert.equal(oilItem.status, 'soon');

// 5. Dual km/days threshold: whichever expires first wins
const dayExpiredBike = {
  id: 'b-days',
  name: 'ΑΒΓ 202',
  currentKm: 8600,
  lastServiceKm: 8500,
  intervalKm: 2000,
  lastCheckedAt: '2026-12-10',
  history: [
    { id: 's-days', type: 'service', km: 8500, date: '2025-11-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]
};
// Days since 2025-11-01 to 2026-12-12 = 406 > 90/180 -> overdue by days even though km is fine!
const evalDays = E.evaluateBikeSummary(dayExpiredBike, validCfg.config, null, '2026-12-12');
const oilDays = evalDays.items.find(i => i.id === 'oil');
assert.equal(oilDays.status, 'overdue');
assert(oilDays.remainingDays < 0);

// 6. Unknown history vs disabled (zero) + legacy non-zero preservation
const noHistoryBike = {
  id: 'b-unknown',
  name: 'ΝΕΑ 001',
  currentKm: 500,
  lastCheckedAt: '',
  maintenancePlans: [
    { id: 'filter', name: 'Φίλτρο αέρα', km: 0, days: 0 },
    { id: 'brakes', name: 'Τακάκια / φρένα', km: 6000, days: 0 }
  ],
  history: []
};
const evalUnknown = E.evaluateBikeSummary(noHistoryBike, validCfg.config, null, '2026-12-12');
assert.equal(evalUnknown.items.find(i => i.id === 'oil').status, 'unknown');
assert.equal(evalUnknown.items.some(i => i.id === 'filter'), false, 'Zero legacy default must NOT appear');
assert.equal(evalUnknown.items.some(i => i.id === 'brakes'), true, 'Existing non-zero legacy plan must be preserved');

// 7. Mileage check staleness (Europe/Athens dates): unknown & stale (>=7d) vs fresh
const athensNow = new Date('2026-12-12T12:00:00Z');
const staleRes = E.evaluateMileageCheck({ lastCheckedAt: '2026-12-01' }, validCfg.config, athensNow);
assert.equal(staleRes.stale, true);
assert.equal(staleRes.unknown, false);
const freshRes = E.evaluateMileageCheck({ lastCheckedAt: '2026-12-08' }, validCfg.config, athensNow);
assert.equal(freshRes.stale, false);
const unknownCheck = E.evaluateMileageCheck({ lastCheckedAt: '' }, validCfg.config, athensNow);
assert.equal(unknownCheck.stale, true);
assert.equal(unknownCheck.unknown, true);

// 8. Cancelled service does NOT count as confirmed oil history
const cancelledOilBike = {
  id: 'b-cancel',
  name: 'ΑΚΥ 999',
  currentKm: 9000,
  history: [
    {
      id: 's-canc', type: 'service', km: 9000, date: '2026-12-10',
      oilChanged: true, tasks: ['Αλλαγή λαδιών'],
      serviceLifecycle: { phase: 'cancelled' }
    }
  ]
};
const evalCancel = E.evaluateBikeSummary(cancelledOilBike, validCfg.config, null, '2026-12-12');
assert.equal(evalCancel.items.find(i => i.id === 'oil').status, 'unknown');

// 9. Bike sorting: alphabetical default vs priority sort
const sortedAlpha = E.sortBikes([tierBike, dayExpiredBike, noHistoryBike], 'alpha', validCfg.config, null, '2026-12-12');
assert.deepEqual(sortedAlpha.map(b => b.name), ['ΑΒΓ 202', 'ΜΤΡ 101', 'ΝΕΑ 001']);
const sortedPrio = E.sortBikes([noHistoryBike, tierBike, dayExpiredBike], 'priority', validCfg.config, null, '2026-12-12');
assert.equal(sortedPrio[0].name, 'ΑΒΓ 202', 'Overdue bike must rank first in priority mode');

// 10. Issue #189 Fixture A: real completed oil at 1066 (23/11) + initial baseline at 0 (25/11) -> +642, ok
const fixtureA = {
  id: 'syn-a',
  name: 'ΣΥΝ 001',
  currentKm: 2924,
  intervalKm: 2500,
  lastServiceKm: 1066,
  nextServiceKm: 3566,
  lastCheckedAt: '2026-12-10',
  history: [
    {
      id: 'fa-init',
      type: 'service',
      km: 0,
      date: '2026-11-25',
      oilChanged: true,
      notes: 'Αρχική ένδειξη αλλαγής λαδιών',
      tasks: ['Αρχική ένδειξη αλλαγής λαδιών'],
      createdAt: '2026-11-25T09:00:00Z'
    },
    {
      id: 'fa-real',
      type: 'service',
      km: 1066,
      date: '2026-11-23',
      oilChanged: true,
      tasks: ['Αλλαγή λαδιών'],
      serviceLifecycle: { phase: 'completed', completion: { source: 'manual', at: '2026-11-23T12:00:00Z' } },
      createdAt: '2026-11-23T12:00:00Z'
    }
  ]
};
const summaryFixtureNow = new Date('2026-12-14T10:00:00Z');
const evalA = E.evaluateBikeSummary(fixtureA, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14', summaryFixtureNow);
assert.equal(evalA.statusKey, 'ok');
assert.equal(evalA.remainingKm, 642);
assert.equal(evalA.needsReview, false);
assert.equal(evalA.items.find(i => i.id === 'oil').lastDate, '2026-11-23');
assert.equal(evalA.items.find(i => i.id === 'oil').lastKm, 1066);

// 11. Issue #189 Fixture B: oil at 91053 (08/10) vs oil at 87105 (09/10), stored cycle lastServiceKm=91053 -> +2000, ok, needsReview
const fixtureB = {
  id: 'syn-b',
  name: 'ΣΥΝ 002',
  currentKm: 91053,
  intervalKm: 2000,
  lastServiceKm: 91053,
  nextServiceKm: 93053,
  lastCheckedAt: '2026-12-10',
  history: [
    {
      id: 'fb-high',
      type: 'service',
      km: 91053,
      date: '2026-10-08',
      oilChanged: true,
      tasks: ['Αλλαγή λαδιών']
    },
    {
      id: 'fb-low',
      type: 'service',
      km: 87105,
      date: '2026-10-09',
      oilChanged: true,
      tasks: ['Αλλαγή λαδιών']
    }
  ]
};
const evalB = E.evaluateBikeSummary(fixtureB, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalB.statusKey, 'ok');
assert.equal(evalB.remainingKm, 2000);
assert.equal(evalB.needsReview, true);
assert.equal(evalB.reviewCode, 'chronology_km_date_mismatch');
assert.equal(evalB.items.find(i => i.id === 'oil').lastKm, 91053);
assert.equal(evalB.items.find(i => i.id === 'oil').lastDate, '2026-10-08');

// Acknowledged chronology conflict clears needsReview while honoring the acknowledged entry
const ackSigB = JSON.stringify(['fb-high', '2026-10-08', 91053, 'fb-low', '2026-10-09', 87105]);
const fixtureBAck = {
  ...fixtureB,
  history: [
    fixtureB.history[0],
    {
      ...fixtureB.history[1],
      kmAcknowledgments: [{ signature: ackSigB, reason: 'Διορθωμένη ημερομηνία τιμολογίου', at: '2026-10-10T10:00:00Z', actor: 'Owner' }]
    }
  ]
};
const evalBAck = E.evaluateBikeSummary(fixtureBAck, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalBAck.needsReview, false);
assert.equal(evalBAck.remainingKm, 2000);

// 12. Initial-only bike: km uses baseline km, day/dual rule does NOT fabricate date from baseline entry
const initialOnlyBike = {
  id: 'syn-init-only',
  name: 'ΣΥΝ 003',
  currentKm: 1200,
  intervalKm: 2000,
  lastServiceKm: 1000,
  nextServiceKm: 3000,
  lastCheckedAt: '2026-12-10',
  history: [
    {
      id: 'io-1',
      type: 'service',
      km: 1000,
      date: '2026-01-01',
      oilChanged: true,
      notes: 'Αρχική καταχώρηση',
      tasks: ['Αρχική ένδειξη αλλαγής λαδιών']
    }
  ]
};
const evalInitKmOnly = E.evaluateBikeSummary(initialOnlyBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalInitKmOnly.statusKey, 'ok');
assert.equal(evalInitKmOnly.remainingKm, 1800);
assert.equal(evalInitKmOnly.items.find(i => i.id === 'oil').lastDate, '');
assert.equal(evalInitKmOnly.items.find(i => i.id === 'oil').isBaseline, true);

const evalInitDual = E.evaluateBikeSummary(initialOnlyBike, validCfg.config, null, '2026-12-14');
const initOilDual = evalInitDual.items.find(i => i.id === 'oil');
assert.equal(initOilDual.lastDate, '', 'Baseline date must NEVER be used for day limits');
assert.equal(initOilDual.daysStatus, 'unknown');
assert.equal(initOilDual.status, 'unknown');
assert.equal(initOilDual.remainingKm, 800);

const evalInitOverdueKm = E.evaluateBikeSummary({ ...initialOnlyBike, currentKm: 3200 }, validCfg.config, null, '2026-12-14');
assert.equal(evalInitOverdueKm.statusKey, 'overdue', 'Overdue km on baseline must still be overdue even with unknown days');

// 13. Real confirmed oil service at 0 km works cleanly for BOTH km and days
const realZeroBike = {
  id: 'syn-zero-real',
  name: 'ΣΥΝ 004',
  currentKm: 1100,
  intervalKm: 2000,
  lastServiceKm: 0,
  nextServiceKm: 2000,
  lastCheckedAt: '2026-12-10',
  history: [
    {
      id: 'rz-1',
      type: 'service',
      km: 0,
      date: '2026-11-20',
      oilChanged: true,
      notes: 'Πρώτη πραγματική αλλαγή λαδιών στο συνεργείο',
      tasks: ['Αλλαγή λαδιών']
    }
  ]
};
const evalRealZero = E.evaluateBikeSummary(realZeroBike, validCfg.config, null, '2026-12-14');
const zeroOil = evalRealZero.items.find(i => i.id === 'oil');
assert.equal(zeroOil.lastKm, 0);
assert.equal(zeroOil.lastDate, '2026-11-20');
assert.equal(zeroOil.isBaseline, false);
assert.equal(zeroOil.remainingKm, -100, 'Tier 0-9999 everyKm=1000 from 0 km -> overdue at 1100 km');
assert.equal(zeroOil.status, 'overdue');

// 14. Backdated service (older date & lower km, added later with newer createdAt) does NOT displace newer service
const backdatedBike = {
  id: 'syn-backdate',
  name: 'ΣΥΝ 005',
  currentKm: 5500,
  intervalKm: 2000,
  lastServiceKm: 5000,
  history: [
    { id: 'bd-new', type: 'service', km: 5000, date: '2026-11-10', oilChanged: true, tasks: ['Αλλαγή λαδιών'], createdAt: '2026-11-10T10:00:00Z' },
    { id: 'bd-old', type: 'service', km: 3000, date: '2026-09-10', oilChanged: true, tasks: ['Αλλαγή λαδιών'], createdAt: '2026-12-01T10:00:00Z' }
  ]
};
const evalBackdate = E.evaluateBikeSummary(backdatedBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalBackdate.remainingKm, 1500);
assert.equal(evalBackdate.needsReview, false);
assert.equal(evalBackdate.items.find(i => i.id === 'oil').lastDate, '2026-11-10');

// 15. Same-date services pick higher km cleanly without false conflict
const sameDateBike = {
  id: 'syn-samedate',
  name: 'ΣΥΝ 006',
  currentKm: 9200,
  intervalKm: 2000,
  history: [
    { id: 'sd-1', type: 'service', km: 7000, date: '2026-11-15', oilChanged: true, tasks: ['Αλλαγή λαδιών'], createdAt: '2026-11-15T09:00:00Z' },
    { id: 'sd-2', type: 'service', km: 9000, date: '2026-11-15', oilChanged: true, tasks: ['Αλλαγή λαδιών'], createdAt: '2026-11-15T17:00:00Z' }
  ]
};
const evalSameDate = E.evaluateBikeSummary(sameDateBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalSameDate.remainingKm, 1800);
assert.equal(evalSameDate.needsReview, false);

// 16. Corrected / manual oilChanged=false / deleted service reflected immediately
const correctedBike = {
  id: 'syn-corr',
  name: 'ΣΥΝ 007',
  currentKm: 4200,
  intervalKm: 2000,
  lastServiceKm: 2000,
  history: [
    { id: 'cr-1', type: 'service', km: 2000, date: '2026-10-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    {
      id: 'cr-2', type: 'service', km: 4100, date: '2026-12-01',
      oilChanged: false, tasks: ['Αλλαγή λαδιών'],
      serviceLifecycle: { phase: 'completed', manualFields: { oilChanged: true } }
    }
  ]
};
const evalCorr = E.evaluateBikeSummary(correctedBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalCorr.items.find(i => i.id === 'oil').lastKm, 2000, 'Manual oilChanged=false must NOT advance oil anchor');
assert.equal(evalCorr.statusKey, 'overdue');
assert.equal(evalCorr.remainingKm, -200);

// 17. Odometer reset scenarios (valid post-reset, stale high currentKm mismatch, currentKm < lastKm, huge unmarked drop)
const resetValidBike = {
  id: 'syn-reset-ok',
  name: 'ΣΥΝ 008',
  currentKm: 1200,
  intervalKm: 2000,
  history: [
    { id: 'rs-old', type: 'service', km: 95000, date: '2026-08-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    { id: 'rs-new', type: 'service', km: 500, date: '2026-09-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'], notes: 'Αλλαγή κοντέρ στα 0' }
  ]
};
const evalResetOk = E.evaluateBikeSummary(resetValidBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalResetOk.statusKey, 'ok');
assert.equal(evalResetOk.remainingKm, 1300);
assert.equal(evalResetOk.needsReview, false);
assert.equal(evalResetOk.items.find(i => i.id === 'oil').odometerReset, true);

const resetStaleCurrentBike = { ...resetValidBike, id: 'syn-reset-stale', currentKm: 95200 };
const evalResetStale = E.evaluateBikeSummary(resetStaleCurrentBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalResetStale.statusKey, 'unknown');
assert.equal(evalResetStale.statusLabel, 'Προς έλεγχο');
assert.equal(evalResetStale.needsReview, true);
assert.equal(evalResetStale.reviewCode, 'odometer_reset_mismatch');

const belowLastBike = {
  id: 'syn-below',
  name: 'ΣΥΝ 009',
  currentKm: 12000,
  intervalKm: 2000,
  history: [{ id: 'bl-1', type: 'service', km: 15000, date: '2026-11-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }]
};
const evalBelow = E.evaluateBikeSummary(belowLastBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalBelow.statusKey, 'unknown');
assert.equal(evalBelow.statusLabel, 'Προς έλεγχο');
assert.equal(evalBelow.needsReview, true);
assert.equal(evalBelow.reviewCode, 'odometer_below_last_service');

const unmarkedHugeDropBike = {
  id: 'syn-drop',
  name: 'ΣΥΝ 010',
  currentKm: 80000,
  intervalKm: 2000,
  history: [
    { id: 'dr-1', type: 'service', km: 79000, date: '2026-10-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    { id: 'dr-2', type: 'service', km: 1200, date: '2026-11-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]
};
const evalDrop = E.evaluateBikeSummary(unmarkedHugeDropBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalDrop.statusKey, 'unknown');
assert.equal(evalDrop.statusLabel, 'Προς έλεγχο');
assert.equal(evalDrop.needsReview, true);
assert.equal(evalDrop.reviewCode, 'unresolved_km_date_conflict');

// 18. Unconfirmed lifecycle entries (planned, in_workshop, received without completion) never count as confirmed
const pendingBike = {
  id: 'syn-pending',
  name: 'ΣΥΝ 011',
  currentKm: 7000,
  intervalKm: 2000,
  history: [
    { id: 'pd-old', type: 'service', km: 5000, date: '2026-09-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    { id: 'pd-ws', type: 'service', km: 7000, date: '2026-12-12', oilChanged: true, tasks: ['Αλλαγή λαδιών'], serviceLifecycle: { phase: 'in_workshop' } },
    { id: 'pd-rec', type: 'service', km: 7000, date: '2026-12-13', oilChanged: true, tasks: ['Αλλαγή λαδιών'], serviceLifecycle: { phase: 'received' } }
  ]
};
const evalPending = E.evaluateBikeSummary(pendingBike, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
assert.equal(evalPending.items.find(i => i.id === 'oil').lastKm, 5000);
assert.equal(evalPending.statusKey, 'overdue');

// 19. Major service preserved WITHOUT central major tiers (both history and legacy card milestone), and respects disabled override
const legacyMajorCardOnly = {
  id: 'syn-major-card',
  name: 'ΣΥΝ 012',
  currentKm: 29600,
  intervalKm: 2500,
  lastServiceKm: 28000,
  hasMajorService: true,
  lastMajorServiceKm: 20000,
  nextMajorServiceKm: 30000,
  majorServiceTargetKm: 30000,
  history: [
    { id: 'mj-oil', type: 'service', km: 28000, date: '2026-11-20', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]
};
const evalMajorPreserved = E.evaluateBikeSummary(legacyMajorCardOnly, E.DEFAULT_CENTRAL_CONFIG, null, '2026-12-14');
const majorPreserved = evalMajorPreserved.items.find(i => i.id === 'major');
assert.equal(majorPreserved.lastKm, 20000);
assert.equal(majorPreserved.dueKm, 30000);
assert.equal(majorPreserved.remainingKm, 400);
assert.equal(majorPreserved.status, 'soon');
assert.equal(evalMajorPreserved.primaryCategoryId, 'major');
assert.equal(evalMajorPreserved.statusKey, 'soon');

const evalMajorDisabled = E.evaluateBikeSummary(
  legacyMajorCardOnly,
  E.DEFAULT_CENTRAL_CONFIG,
  { overrides: { major: { mode: 'disabled', tiers: [] } }, localCategories: [] },
  '2026-12-14'
);
assert.equal(evalMajorDisabled.items.find(i => i.id === 'major').status, 'no_limit');
assert.equal(evalMajorDisabled.primaryCategoryId, 'oil');

// 20. Day-only category & Day+Km calendar expiry precedence over positive km
const dayOnlyAndDualCfg = E.validateCentralConfig({
  defaultHomeSort: 'priority',
  mileageCheckStaleDays: 7,
  categories: [
    { id: 'oil', name: 'Λάδια', builtIn: true, enabled: true, archived: false, tiers: [{ fromKm: 0, toKm: null, everyKm: 2000, everyDays: 90, warnKm: 300, warnDays: 10 }] },
    { id: 'major', name: 'Μεγάλο service', builtIn: true, enabled: true, archived: false, tiers: [] },
    { id: 'annual', name: 'Ετήσιος έλεγχος', enabled: true, archived: false, tiers: [{ fromKm: 0, toKm: null, everyKm: 0, everyDays: 180, warnKm: 0, warnDays: 14 }] }
  ]
}).config;
const calExpiredBike = {
  id: 'syn-cal',
  name: 'ΣΥΝ 013',
  currentKm: 5200,
  lastCheckedAt: '2026-12-12',
  history: [
    { id: 'cal-oil', type: 'service', km: 5000, date: '2026-08-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] },
    { id: 'cal-ann', type: 'service', km: 4000, date: '2026-09-01', tasks: ['Ετήσιος έλεγχος'] }
  ]
};
const evalCal = E.evaluateBikeSummary(calExpiredBike, dayOnlyAndDualCfg, null, '2026-12-14');
assert.equal(evalCal.statusKey, 'overdue');
assert.equal(evalCal.primaryTriggerReason, 'days');
assert.equal(evalCal.remainingKm, 1800, 'Positive km balance remains visible while days caused expiry');
assert(evalCal.remainingDays < 0);

// Day-soon with positive km must NOT be falsely promoted to 'urgent' by DEFAULT_URGENT_KM
const calSoonBike = {
  id: 'syn-cal-soon',
  name: 'ΣΥΝ 014',
  currentKm: 5150,
  lastCheckedAt: '2026-12-12',
  history: [
    { id: 'cs-oil', type: 'service', km: 5000, date: '2026-09-20', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]
};
// 2026-09-20 to 2026-12-14 = 85 days -> remainingDays = 5 (<= warnDays 10 -> soon by days), remainingKm = 1850
const evalCalSoon = E.evaluateBikeSummary(calSoonBike, dayOnlyAndDualCfg, null, '2026-12-14');
assert.equal(evalCalSoon.statusKey, 'soon');
assert.equal(evalCalSoon.primaryTriggerReason, 'days');

// 21. Card vs full history parity + summarizeFleet counts + stale mileage independence
const cardFromFixtureA = {
  id: fixtureA.id,
  name: fixtureA.name,
  currentKm: fixtureA.currentKm,
  intervalKm: fixtureA.intervalKm,
  lastServiceKm: fixtureA.lastServiceKm,
  nextServiceKm: fixtureA.nextServiceKm,
  lastCheckedAt: fixtureA.lastCheckedAt,
  maintenanceSummary: evalA
};
const cardSummaryFleet = E.summarizeFleet(
  [cardFromFixtureA, fixtureB, correctedBike, legacyMajorCardOnly, resetStaleCurrentBike],
  E.DEFAULT_CENTRAL_CONFIG,
  null,
  '2026-12-14',
  summaryFixtureNow
);
const fullSummaryFleet = E.summarizeFleet(
  [fixtureA, fixtureB, correctedBike, legacyMajorCardOnly, resetStaleCurrentBike],
  E.DEFAULT_CENTRAL_CONFIG,
  null,
  '2026-12-14',
  summaryFixtureNow
);
assert.deepEqual(cardSummaryFleet, fullSummaryFleet, 'Card summary and full history fleet counts must match');
assert.equal(fullSummaryFleet.total, 5);
assert.equal(fullSummaryFleet.okCount, 2);
assert.equal(fullSummaryFleet.attentionCount, 1);
assert.equal(fullSummaryFleet.overdueCount, 1);
assert.equal(fullSummaryFleet.unknownCount, 1);
assert.equal(fullSummaryFleet.reviewCount, 2);
assert.equal(fullSummaryFleet.staleMileageCount, 3, 'Stale mileage count stays independent from service status');

// 22. Priority sort ranks day-overdue/day-soon bikes by remainingDays when both are triggered by days
const calOverdueMore = {
  ...calExpiredBike,
  id: 'syn-cal-more',
  name: 'ΣΥΝ 015',
  history: [
    { id: 'cal-oil-2', type: 'service', km: 5150, date: '2026-07-01', oilChanged: true, tasks: ['Αλλαγή λαδιών'] }
  ]
};
const prioDays = E.sortBikes([calExpiredBike, calOverdueMore], 'priority', dayOnlyAndDualCfg, null, '2026-12-14');
assert.equal(prioDays[0].id, 'syn-cal-more', 'More overdue in days must rank first when both are day-triggered');

console.log('PASS test-fleet-maintenance-engine.mjs');
