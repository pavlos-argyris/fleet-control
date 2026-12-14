import { exportInsuranceCosts } from '../insurance/insurance-status.js';
import { exportKteoCosts } from '../kteo/kteo-status.js';
import { visibleReconciledInvoice } from '../invoices/invoice-identity.js';
import { serializeVehicleProfile } from '../documents/vehicle-profile.js';
import { insuranceEnabled, kteoEnabled } from '../shared/features.js';
import { buildFleetComparison, computeFleetFinancials, resolveFinancialPeriod } from './financial-engine.js';

export async function loadFleetFinancialDataset(db, env) {
  const [machinesRes, recordsRes, invoicesRes, profilesRes, insCosts, kteoCosts] = await Promise.all([
    db.prepare(
      `SELECT record_id AS machineId, data
       FROM fleet_records
       WHERE kind='machine' AND machine_id=record_id AND deleted=0
       ORDER BY machine_id`
    ).all(),
    db.prepare(
      `SELECT record_id, machine_id, kind, data
       FROM fleet_records
       WHERE kind IN ('service', 'mileage') AND deleted=0`
    ).all(),
    db.prepare(
      `SELECT i.record_id, i.machine_id, i.service_id, i.data
       FROM fleet_records i
       WHERE i.kind='invoice' AND i.deleted=0 AND ${visibleReconciledInvoice}`
    ).all(),
    db.prepare('SELECT * FROM fleet_vehicle_profiles').all(),
    insuranceEnabled(env) ? exportInsuranceCosts(db) : Promise.resolve([]),
    kteoEnabled(env) ? exportKteoCosts(db) : Promise.resolve([])
  ]);

  const machines = machinesRes.results.map(m => {
    const parsed = JSON.parse(m.data);
    return {
      id: m.machineId,
      name: parsed.name || m.machineId,
      brand: parsed.brand || '',
      model: parsed.model || ''
    };
  });

  const servicesByMachine = new Map();
  const readingsByMachine = new Map();
  for (const r of recordsRes.results) {
    const d = JSON.parse(r.data);
    const entry = { ...d, id: r.record_id };
    if (r.kind === 'service') {
      if (!servicesByMachine.has(r.machine_id)) servicesByMachine.set(r.machine_id, []);
      servicesByMachine.get(r.machine_id).push(entry);
    }
    if (!readingsByMachine.has(r.machine_id)) readingsByMachine.set(r.machine_id, []);
    readingsByMachine.get(r.machine_id).push({ id: r.record_id, date: d.date, km: d.km });
  }

  const invoicesByMachine = new Map();
  for (const inv of invoicesRes.results) {
    if (!invoicesByMachine.has(inv.machine_id)) invoicesByMachine.set(inv.machine_id, new Map());
    const bySvc = invoicesByMachine.get(inv.machine_id);
    if (!bySvc.has(inv.service_id)) bySvc.set(inv.service_id, []);
    bySvc.get(inv.service_id).push(inv);
  }

  const profilesByMachine = new Map();
  for (const p of profilesRes.results) {
    profilesByMachine.set(p.machine_id, serializeVehicleProfile(p));
  }

  return {
    machines,
    servicesByMachine,
    invoicesByMachine,
    readingsByMachine,
    insuranceCosts: insCosts,
    kteoCosts,
    profilesByMachine
  };
}

export async function getFleetFinancialsReport(db, env, queryParams = {}, now = new Date()) {
  const periodInfo = resolveFinancialPeriod(queryParams, now);
  const dataset = await loadFleetFinancialDataset(db, env);
  return computeFleetFinancials({
    ...dataset,
    periodInfo,
    basis: queryParams.basis || 'gross',
    now
  });
}

export async function getMachineFinancialsReport(db, env, machineId, queryParams = {}, now = new Date()) {
  const fleetReport = await getFleetFinancialsReport(db, env, queryParams, now);
  const machine = fleetReport.machines.find(m => m.machineId === machineId);
  if (!machine) {
    const err = new Error('fleet_machine_missing');
    err.status = 404;
    err.code = 'fleet_machine_missing';
    throw err;
  }
  return {
    ...machine,
    allowedCategories: fleetReport.allowedCategories,
    unallocatedSharedInvoices: fleetReport.coverage.unallocatedSharedInvoices.filter(
      s => s.machineIds.includes(machineId)
    )
  };
}

export async function getFleetComparisonReport(db, env, queryParams = {}, now = new Date()) {
  const fleetReport = await getFleetFinancialsReport(db, env, queryParams, now);
  return buildFleetComparison(fleetReport, {
    scope: queryParams.scope || 'operating',
    sort: queryParams.sort || 'cost_per_1000km',
    dir: queryParams.dir || 'desc'
  });
}
