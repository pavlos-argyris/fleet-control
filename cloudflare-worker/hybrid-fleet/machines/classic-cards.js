import { fleetCard } from '../../src/snapshot-store.js';
import { visibleReconciledInvoice } from '../invoices/invoice-identity.js';
import '../maintenance/maintenance-engine.js';
import { maintenanceConfigVersion, readAllBikeOverrides, readCentralSettings } from '../maintenance/maintenance-settings.js';
import { confirmedServiceWork, distinctServiceInvoices, serviceInvoiceFacts } from '../maintenance/service-work.js';
import { fleetError } from '../shared/protocol.js';

const engine = globalThis.FleetMaintenanceEngine;

export const activeMachineWhere = "kind='machine' AND machine_id=record_id AND deleted=0";
export const fleetVersionQuery = 'SELECT COALESCE(MAX(cursor),0) AS version FROM fleet_mutations';

function safeJsonArray(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function fleetClassicCards(db, sinceVersion, sinceConfig = null) {
  const [stamp, configVersion] = await Promise.all([
    db.prepare(fleetVersionQuery).first(),
    maintenanceConfigVersion(db)
  ]);
  const version = stamp.version;
  if (String(version) === sinceVersion && (sinceConfig === null || sinceConfig === configVersion)) {
    return sinceConfig === null ? { unchanged: true, version } : { unchanged: true, version, configVersion };
  }

  const [collection, serviceRows, mileageResetRows, invoiceRows, central, overrides] = await Promise.all([
    db.prepare(`SELECT record_id,revision,data FROM fleet_records WHERE ${activeMachineWhere}
      ORDER BY machine_id LIMIT 41`).all(),
    db.prepare(`SELECT machine_id,record_id,
      json_extract(data,'$.date') AS date,
      json_extract(data,'$.km') AS km,
      json_extract(data,'$.notes') AS notes,
      json_extract(data,'$.tasks') AS tasks,
      json_extract(data,'$.oilChanged') AS oil_changed,
      json_extract(data,'$.majorService') AS major_service,
      json_extract(data,'$.majorServiceMilestoneKm') AS major_milestone_km,
      json_extract(data,'$.createdAt') AS created_at,
      json_extract(data,'$.kmAcknowledgments') AS km_acknowledgments,
      json_extract(data,'$.serviceLifecycle') AS lifecycle
      FROM fleet_records WHERE kind='service' AND deleted=0 LIMIT 20001`).all(),
    db.prepare(`SELECT machine_id,record_id,
      json_extract(data,'$.date') AS date,
      json_extract(data,'$.km') AS km,
      json_extract(data,'$.notes') AS notes,
      json_extract(data,'$.createdAt') AS created_at,
      json_extract(data,'$.kmAcknowledgments') AS km_acknowledgments
      FROM fleet_records WHERE kind='mileage' AND deleted=0
        AND (
          COALESCE(json_extract(data,'$.notes'),'')<>''
          OR (json_extract(data,'$.kmAcknowledgments') IS NOT NULL AND json_extract(data,'$.kmAcknowledgments')<>'[]')
        )
      LIMIT 5001`).all(),
    db.prepare(`SELECT i.machine_id,i.service_id,i.record_id,
      json_extract(i.data,'$.sha256') AS sha256,
      json_extract(i.data,'$.reviewedAt') AS reviewed_at,
      json_extract(i.data,'$.lineItems') AS line_items,
      json_extract(i.data,'$.supplier') AS supplier,
      json_extract(i.data,'$.invoiceNumber') AS invoice_number,
      json_extract(i.data,'$.invoiceDate') AS invoice_date,
      json_extract(i.data,'$.plate') AS plate,
      json_extract(i.data,'$.odometerKm') AS odometer_km,
      json_extract(i.data,'$.netAmount') AS net_amount,
      json_extract(i.data,'$.vatAmount') AS vat_amount,
      json_extract(i.data,'$.totalAmount') AS total_amount,
      json_extract(i.data,'$.documentOnly') AS document_only,
      json_extract(i.data,'$.comments') AS comments
      FROM fleet_records i WHERE i.kind='invoice' AND i.deleted=0
        AND COALESCE(json_extract(i.data,'$.documentOnly'),0)=0
        AND COALESCE(json_extract(i.data,'$.reviewedAt'),'')<>''
        AND ${visibleReconciledInvoice} LIMIT 20001`).all(),
    readCentralSettings(db),
    readAllBikeOverrides(db)
  ]);
  if (collection.results.length > 40) throw fleetError(409, 'fleet_machine_limit');

  const rawInvoicesByService = new Map();
  for (const inv of invoiceRows.results) {
    const key = inv.machine_id + ':' + inv.service_id;
    let list = rawInvoicesByService.get(key);
    if (!list) {
      list = [];
      rawInvoicesByService.set(key, list);
    }
    const compactInvoice = {
      sha256: inv.sha256 || '',
      reviewedAt: inv.reviewed_at || '',
      lineItems: safeJsonArray(inv.line_items),
      supplier: inv.supplier ?? null,
      invoiceNumber: inv.invoice_number ?? null,
      invoiceDate: inv.invoice_date ?? null,
      plate: inv.plate ?? null,
      odometerKm: inv.odometer_km ?? null,
      netAmount: inv.net_amount ?? null,
      vatAmount: inv.vat_amount ?? null,
      totalAmount: inv.total_amount ?? null,
      documentOnly: Boolean(inv.document_only),
      comments: inv.comments ?? null
    };
    list.push({ record_id: inv.record_id, data: JSON.stringify(compactInvoice) });
  }

  const historyByMachine = new Map();
  for (const s of serviceRows.results) {
    let list = historyByMachine.get(s.machine_id);
    if (!list) {
      list = [];
      historyByMachine.set(s.machine_id, list);
    }
    const serviceLifecycle = s.lifecycle ? JSON.parse(s.lifecycle) : null;
    const tasks = safeJsonArray(s.tasks);
    const kmAcknowledgments = safeJsonArray(s.km_acknowledgments);
    const entry = {
      id: s.record_id,
      type: 'service',
      date: s.date || '',
      km: s.km,
      notes: s.notes || '',
      tasks,
      oilChanged: Boolean(s.oil_changed),
      majorService: Boolean(s.major_service),
      ...(Number.isFinite(Number(s.major_milestone_km)) ? { majorServiceMilestoneKm: Number(s.major_milestone_km) } : {}),
      ...(s.created_at ? { createdAt: s.created_at } : {}),
      ...(kmAcknowledgments.length ? { kmAcknowledgments } : {}),
      ...(serviceLifecycle ? { serviceLifecycle, workshopPhase: serviceLifecycle.phase || '' } : {})
    };
    const invRows = rawInvoicesByService.get(s.machine_id + ':' + s.record_id) || [];
    const distinctInvoices = invRows.length ? distinctServiceInvoices(invRows) : [];
    entry.confirmedWork = confirmedServiceWork(entry, distinctInvoices);
    if (serviceLifecycle) {
      const { documents } = serviceInvoiceFacts(distinctInvoices);
      const verifiedDocuments = documents.filter(invoice => !invoice.reviewRequired);
      const invoiceRecordedAt = verifiedDocuments.map(invoice => invoice.recordedAt).sort()[0] || '';
      const saved = serviceLifecycle.completion;
      const verifiedCompletion = saved?.source === 'manual' || (saved?.source === 'invoice' && verifiedDocuments.some(invoice =>
        invoice.invoiceId === saved.invoiceId || invoice.relatedInvoiceIds?.includes(saved.invoiceId)));
      const completion = verifiedCompletion ? saved : (invoiceRecordedAt ? { source: 'invoice', at: invoiceRecordedAt } : null);
      if (completion) entry.completion = completion;
      entry.manualFields = serviceLifecycle.manualFields || {};
      entry.lifecycle = serviceLifecycle.phase === 'cancelled'
        ? 'cancelled'
        : (completion ? 'completed' : (serviceLifecycle.phase || null));
    }
    list.push(entry);
  }

  for (const m of mileageResetRows.results) {
    let list = historyByMachine.get(m.machine_id);
    if (!list) {
      list = [];
      historyByMachine.set(m.machine_id, list);
    }
    const kmAcknowledgments = safeJsonArray(m.km_acknowledgments);
    list.push({
      id: m.record_id,
      type: 'check',
      date: m.date || '',
      km: m.km,
      notes: m.notes || '',
      ...(m.created_at ? { createdAt: m.created_at } : {}),
      ...(kmAcknowledgments.length ? { kmAcknowledgments } : {})
    });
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
