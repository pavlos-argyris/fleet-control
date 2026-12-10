import { fleetCard } from '../../src/snapshot-store.js';
import { fleetError } from '../shared/protocol.js';

export const activeMachineWhere = "kind='machine' AND machine_id=record_id AND deleted=0";
export const fleetVersionQuery = 'SELECT COALESCE(MAX(cursor),0) AS version FROM fleet_mutations';

export async function fleetClassicCards(db, sinceVersion) {
  const [stamp, collection] = await db.batch([
    db.prepare(fleetVersionQuery),
    db.prepare(`SELECT record_id,revision,data FROM fleet_records WHERE ${activeMachineWhere}
      AND (? IS NULL OR CAST((${fleetVersionQuery}) AS TEXT)<>?) ORDER BY machine_id LIMIT 41`).bind(sinceVersion,sinceVersion)
  ]);
  const { version } = stamp.results[0];
  if (String(version) === sinceVersion) return { unchanged: true, version };
  if (collection.results.length > 40) throw fleetError(409, 'fleet_machine_limit');
  const bikes = collection.results.map(row => ({
    ...fleetCard(JSON.parse(row.data)), id: row.record_id, cloudRevision: row.revision
  }));
  return { view: 'cards', version, bikes };
}
