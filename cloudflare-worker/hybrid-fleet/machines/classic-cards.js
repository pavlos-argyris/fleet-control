import { fleetCard } from '../../src/snapshot-store.js';
import { visibleReconciledInvoice } from '../invoices/invoice-identity.js';
import '../maintenance/maintenance-engine.js';
import { maintenanceConfigVersion, readAllBikeOverrides, readCentralSettings } from '../maintenance/maintenance-settings.js';
import { confirmedServiceWork } from '../maintenance/service-work.js';
import { fleetError } from '../shared/protocol.js';

const engine = globalThis.FleetMaintenanceEngine;

export const activeMachineWhere = "kind='machine' AND machine_id=record_id AND deleted=0";
export const fleetVersionQuery = 'SELECT COALESCE(MAX(cursor),0) AS version FROM fleet_mutations';

export async function fleetClassicCards(db, sinceVersion, sinceConfig = null) {
  const [stamp, configVersion] = await Promise.all([
    db.prepare(fleetVersionQuery).first(),
    maintenanceConfigVersion(db)
  ]);
  const version = stamp.version;
  if (String(version) === sinceVersion && (sinceConfig === null || sinceConfig === configVersion)) {
    return sinceConfig === null ? { unchanged: true, version } : { unchanged: true, version, configVersion };
  }

  const [collection, serviceRows, invoiceRows, central, overrides] = await Promise.all([
    db.prepare(`SELECT record_id,revision,data FROM fleet_records WHERE ${activeMachineWhere}
      ORDER BY machine_id LIMIT 41`).all(),
    db.prepare(`SELECT machine_id,record_id,
      json_extract(data,'$.date') AS date,
      json_extract(data,'$.km') AS km,
      json_extract(data,'$.tasks') AS tasks,
      json_extract(data,'$.oilChanged') AS oil_changed,
      json_extract(data,'$.majorService') AS major_service,
      json_extract(data,'$.serviceLifecycle') AS lifecycle
      FROM fleet_records WHERE kind='service' AND deleted=0 LIMIT 20001`).all(),
    db.prepare(`SELECT i.machine_id,i.service_id,i.record_id,
      json_extract(i.data,'$.sha256') AS sha256,
      json_extract(i.data,'$.reviewedAt') AS reviewed_at,
      json_extract(i.data,'$.lineItems') AS line_items
      FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
        AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
        AND ${visibleReconciledInvoice} LIMIT 20001`).all(),
    readCentralSettings(db),
    readAllBikeOverrides(db)
  ]);
  if (collection.results.length > 40) throw fleetError(409, 'fleet_machine_limit');

  const invoicesByService = new Map();
  for (const inv of invoiceRows.results) {
    const key = inv.machine_id + ':' + inv.service_id;
    let list = invoicesByService.get(key);
    if (!list) {
      list = [];
      invoicesByService.set(key, list);
    }
    const lineItems = inv.line_items ? JSON.parse(inv.line_items) : [];
    list.push({
      id: inv.record_id,
      equivalents: [],
      conflict: false,
      invoice: { sha256: inv.sha256 || '', reviewedAt: inv.reviewed_at || '', lineItems }
    });
  }

  const historyByMachine = new Map();
  for (const s of serviceRows.results) {
    let list = historyByMachine.get(s.machine_id);
    if (!list) {
      list = [];
      historyByMachine.set(s.machine_id, list);
    }
    const serviceLifecycle = s.lifecycle ? JSON.parse(s.lifecycle) : null;
    const tasks = s.tasks ? JSON.parse(s.tasks) : [];
    const entry = {
      id: s.record_id,
      type: 'service',
      date: s.date || '',
      km: s.km,
      tasks,
      oilChanged: Boolean(s.oil_changed),
      majorService: Boolean(s.major_service),
      ...(serviceLifecycle ? { serviceLifecycle, workshopPhase: serviceLifecycle.phase || '' } : {})
    };
    if (serviceLifecycle) {
      const invs = invoicesByService.get(s.machine_id + ':' + s.record_id) || [];
      entry.confirmedWork = confirmedServiceWork(entry, invs);
      if (serviceLifecycle.completion || invs.length) entry.lifecycle = 'completed';
      else entry.lifecycle = serviceLifecycle.phase || null;
    }
    list.push(entry);
  }

  const todayAthens = engine.athensToday();
  const bikes = collection.results.map(row => {
    const raw = JSON.parse(row.data);
    const bikeId = row.record_id;
    const history = historyByMachine.get(bikeId) || [];
    const bikeOverride = overrides[bikeId] || { revision: 0, overrides: {}, localCategories: [] };
    const maintenanceSummary = engine.evaluateBikeSummary(
      { ...raw, id: bikeId, history },
      central.config,
      bikeOverride,
      todayAthens
    );
    return {
      ...fleetCard(raw),
      id: bikeId,
      cloudRevision: row.revision,
      maintenancePlans: raw.maintenancePlans,
      maintenanceOverride: bikeOverride,
      maintenanceSummary,
      workshopPhase: maintenanceSummary.workshopPhase
    };
  });

  return {
    view: 'cards',
    version,
    configVersion,
    centralSettings: central.config,
    centralSettingsRevision: central.revision,
    bikes
  };
}
