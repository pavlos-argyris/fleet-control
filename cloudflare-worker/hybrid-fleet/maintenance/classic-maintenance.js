import { newServiceLifecycleEntry } from './service-lifecycle.js';
import '../../public/service-model.js';
import '../../public/fleet-operations-model.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';
import { applyFleetWorkspacePlan, fleetWorkspaceEvent } from '../database/workspace-write.js';
import { fleetHistoryMetrics } from '../mileage/history-metrics.js';

const operations = globalThis.FleetOperationsModel;
const serviceModel = globalThis.FleetServiceModel;
const same = (left, right) => stableReviewJson(left) === stableReviewJson(right);
const appointmentActions = new Set(['create','edit','cancel','complete','send']);
const appointmentFields = new Set(['id','action','bikeId','expectedUpdatedAt','expectedBikeUpdatedAt',
  'date','tasks','notes','km','oilChanged','majorService','confirm']);
const invalidAppointment = () => fleetError(400,'invalid_service_appointment');
const changedAppointment = () => fleetError(409,'service_appointment_changed');

export function nextServiceNoteChange(saved, proposed, service) {
  const before = operations.nextServiceNotes(saved);
  const after = operations.nextServiceNotes(proposed);
  const invalid = () => fleetError(400, 'invalid_service_notes');
  if (!Array.isArray(proposed) || !same(proposed, after) ||
      after.length > 500 || after.filter(note => note.status === 'pending').length > 50) throw invalid();
  const previous = new Map(before.map(note => [note.id, note]));
  const updatedIds = new Set(after.map(note => note.id));
  if (after.length - before.length > 20 || before.some(note => !updatedIds.has(note.id))) throw invalid();
  for (const note of after) {
    if (!validFleetRecordId(note.id)) throw invalid();
    const old = previous.get(note.id);
    if (!old) {
      if (note.status !== 'pending' || note.completedEntryId ||
          note.sourceEntryId !== (service?.id || '') || note.updatedAt !== note.createdAt) throw invalid();
      continue;
    }
    if (same(old, note)) continue;
    if (note.text !== old.text || note.createdAt !== old.createdAt || note.sourceEntryId !== old.sourceEntryId ||
        note.updatedAt <= old.updatedAt || note.status === old.status) throw invalid();
    if (note.status === 'completed') {
      if (old.status !== 'pending' || !service || note.completedEntryId !== service.id ||
          !service.tasks.includes(note.text)) throw invalid();
    } else if (note.completedEntryId || note.status === 'removed' && old.status !== 'pending') throw invalid();
  }
  return after;
}

export async function fleetClassicAppointments(db) {
  const rows = await db.prepare(`SELECT record_id AS id,json_extract(data,'$.name') AS name,
    json_extract(data,'$.serviceAppointments') AS appointments FROM fleet_records
    WHERE kind='machine' AND machine_id=record_id AND deleted=0 ORDER BY machine_id LIMIT 41`).all();
  if (rows.results.length > 40) throw fleetError(409,'fleet_machine_limit');
  return { bikes: rows.results.map(row => ({ id:row.id,name:row.name,appointments:operations.appointments(JSON.parse(row.appointments || '[]')) })) };
}

export function serviceAppointmentCommand(input) {
  if (!input || !appointmentActions.has(input.action) || !validFleetRecordId(input.bikeId) ||
      !validFleetRecordId(input.id) || Object.keys(input).some(field => !appointmentFields.has(field))) throw invalidAppointment();
  return input;
}

function scheduledServiceDetails(command) {
  const date = serviceModel.date(command.date);
  if (!date || date !== command.date || !Array.isArray(command.tasks) || command.tasks.length > 30 ||
      command.tasks.some(task => typeof task !== 'string' || !task.trim() || task.length > 120) ||
      command.notes !== undefined && (typeof command.notes !== 'string' || command.notes.length > 500)) throw invalidAppointment();
  const tasks = [...new Set(command.tasks.map(task => task.trim()))];
  if (!tasks.length) throw invalidAppointment();
  return { date, tasks, notes: command.notes?.trim() || '' };
}

export function planServiceAppointment(bike, command, now, newEntryId) {
  const { action, id, expectedUpdatedAt, expectedBikeUpdatedAt } = command;
  const appointments = operations.appointments(bike.serviceAppointments);
  const saved = appointments.find(value => value.id === id);
  if (action === 'create' && saved || ['complete','send'].includes(action) && saved?.status === 'completed') return null;
  if (action !== 'create' && (saved?.status !== 'planned' || saved.updatedAt !== expectedUpdatedAt)) throw changedAppointment();
  const at = new Date(Math.max(Date.parse(now), (Date.parse(saved?.updatedAt) || 0) + 1,
    (Date.parse(bike.updatedAt) || 0) + 1)).toISOString();
  let appointment, entry;
  if (action === 'cancel') {
    appointment = { ...saved, status:'cancelled', updatedAt:at, actor:'Fleet' };
  } else if (action === 'send') {
    if (expectedBikeUpdatedAt !== bike.updatedAt) throw changedAppointment();
    const date=serviceModel.date(command.date), {km}=command;
    if (!date || date!==command.date || !Number.isSafeInteger(km) || km<0 || km>2_000_000_000) throw invalidAppointment();
    entry={...newServiceLifecycleEntry(newEntryId,{date,km,requestedWork:saved.tasks,notes:saved.notes},at),appointmentId:id};
    appointment={...saved,status:'completed',completedEntryId:newEntryId,updatedAt:at,actor:'Fleet'};
  } else if (action === 'complete') {
    if (expectedBikeUpdatedAt !== bike.updatedAt) throw changedAppointment();
    const { date, tasks } = scheduledServiceDetails(command);
    const { km, oilChanged, majorService } = command;
    if (command.confirm !== true || !Number.isSafeInteger(km) || km < 0 || km > 2_000_000_000 ||
        typeof oilChanged !== 'boolean' || typeof majorService !== 'boolean') throw invalidAppointment();
    const labels = [['Αλλαγή λαδιών', oilChanged], ['Μεγάλο service', majorService]];
    const selected = [...labels.filter(([,active]) => active).map(([label]) => label),
      ...tasks.filter(task => !labels.some(([label]) => label === task))];
    if (!selected.length) throw invalidAppointment();
    entry = { id:newEntryId, type:'service', date, km, tasks:selected, notes:selected.join('\n'), workshop:'', cost:'',
      oilChanged, majorService, majorServiceMilestoneKm:majorService ? km : 0, appointmentId:id, createdAt:at, updatedAt:at };
    appointment = { ...saved, status:'completed', completedEntryId:newEntryId, updatedAt:at, actor:'Fleet' };
  } else {
    if (action === 'create' && (appointments.length >= 200 || appointments.filter(value => value.status === 'planned').length >= 50)) {
      throw fleetError(409,'fleet_appointment_limit');
    }
    appointment = { id, ...scheduledServiceDetails(command), status:'planned', updatedAt:at,
      createdAt:saved?.createdAt || at, actor:'Fleet', completedEntryId:'' };
  }
  return { at, appointment, entry,
    appointments:operations.appointments([appointment, ...appointments.filter(value => value.id !== id)]) };
}

export async function recordServiceAppointment(db,auth,command,key) {
  const { bikeId } = command;
  const op = { operationId:key, kind:'appointment', machineId:bikeId, command };
  await applyFleetWorkspacePlan(db,auth,op,async at => {
    const row = await db.prepare("SELECT revision,data FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0")
      .bind(bikeId,bikeId).first();
    if (!row) throw fleetError(404,'fleet_machine_missing');
    const bike = JSON.parse(row.data), plan = planServiceAppointment(bike,command,at,key);
    if (!plan) return [];
    let updated = { ...bike, serviceAppointments:plan.appointments, updatedAt:plan.at };
    const changes = [];
    if (plan.entry) {
      const { results } = await db.prepare("SELECT data FROM fleet_records WHERE kind IN ('mileage','service') AND machine_id=? AND deleted=0 LIMIT 500")
        .bind(bikeId).all();
      if (results.length >= 500) throw fleetError(409,'fleet_history_edit_limit');
      updated = fleetHistoryMetrics(updated,null,plan.entry,results);
      changes.push(fleetWorkspaceEvent({ kind:'service', machineId:bikeId, recordId:plan.entry.id },null,plan.entry));
    }
    changes.push(fleetWorkspaceEvent({ kind:'machine', machineId:bikeId, recordId:bikeId },row,updated));
    return changes;
  });
}

export async function verifiedServiceTarget(db,bikeId,entryId) {
  const row = await db.prepare(`SELECT (SELECT MAX(cursor) FROM fleet_mutations) AS version
    FROM fleet_records s JOIN fleet_records b ON b.machine_id=s.machine_id
    WHERE s.kind='service' AND s.machine_id=? AND s.record_id=? AND s.deleted=0
      AND b.kind='machine' AND b.record_id=b.machine_id AND b.deleted=0`).bind(bikeId, entryId).first();
  if (!row) throw fleetError(404, 'invoice_target_missing');
  return { bikeId, entryId, version: row.version };
}
