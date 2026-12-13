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

console.log('PASS test-fleet-maintenance-engine.mjs');
