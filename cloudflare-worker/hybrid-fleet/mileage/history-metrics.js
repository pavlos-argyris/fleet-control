import { majorTracking } from '../../src/fleet-major-tracking.js';

const rowData=row=>row?JSON.parse(row.data):null;

export function fleetHistoryMetrics(machine,old,entry,history) {
  const remaining=history.map(rowData);
  const max=values=>values.reduce((greatest,value)=>Number.isSafeInteger(value)&&value>greatest?value:greatest,0);
  const checks=remaining.filter(row=>row.type==='check'),service=remaining.filter(row=>row.type==='service');
  if (entry.type==='check') checks.push(entry);
  else service.push(entry);
  const baseCurrent=old?.km===machine.currentKm?0:machine.currentKm;
  const baseService=old?.oilChanged&&old.km===machine.lastServiceKm?0:machine.lastServiceKm;
  const lastServiceKm=max([baseService,...service.filter(row=>row.oilChanged).map(row=>row.km)]);
  const currentKm=max([baseCurrent,machine.odometerFloorKm,lastServiceKm,...checks.map(row=>row.km),...service.map(row=>row.km)]);
  const lastCheckedAt=[old?.type==='check'&&old.date===machine.lastCheckedAt?'':(machine.lastCheckedAt||''),
    ...checks.map(row=>row.date||'')].sort().at(-1);
  return {...machine,...majorTracking(service),currentKm,lastServiceKm,
    nextServiceKm:lastServiceKm+(machine.intervalKm||1000),lastCheckedAt};
}
