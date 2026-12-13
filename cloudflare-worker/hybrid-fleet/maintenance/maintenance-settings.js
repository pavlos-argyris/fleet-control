import '../database/schema-0024.js';
import { ensureSchema0024 } from '../database/schema-0024.js';
import './maintenance-engine.js';
import { stableReviewJson } from '../../src/invoice-review-store.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { fleetError, validFleetRecordId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';

const engine = globalThis.FleetMaintenanceEngine;

export async function readCentralSettings(db) {
  await ensureSchema0024(db);
  try {
    const row = await db.prepare(
      'SELECT revision, config, updated_at, updated_by FROM fleet_central_settings WHERE id=1'
    ).first();
    if (!row) {
      return {
        revision: 0,
        config: engine.normalizeCentralConfig(engine.DEFAULT_CENTRAL_CONFIG),
        updatedAt: '',
        updatedBy: ''
      };
    }
    return {
      revision: Number(row.revision) || 1,
      config: engine.normalizeCentralConfig(JSON.parse(row.config)),
      updatedAt: row.updated_at || '',
      updatedBy: row.updated_by || ''
    };
  } catch {
    return {
      revision: 0,
      config: engine.normalizeCentralConfig(engine.DEFAULT_CENTRAL_CONFIG),
      updatedAt: '',
      updatedBy: ''
    };
  }
}

export async function readCentralSettingsAudit(db, limit = 25) {
  await ensureSchema0024(db);
  try {
    const { results } = await db.prepare(
      `SELECT id, revision, before_config, after_config, reason, actor, created_at
       FROM fleet_central_settings_audit ORDER BY id DESC LIMIT ?`
    ).bind(Math.max(1, Math.min(100, Number(limit) || 25))).all();
    return results.map(r => ({
      id: r.id,
      revision: r.revision,
      beforeConfig: r.before_config ? JSON.parse(r.before_config) : null,
      afterConfig: JSON.parse(r.after_config),
      reason: r.reason || '',
      actor: r.actor || '',
      createdAt: r.created_at
    }));
  } catch {
    return [];
  }
}

export async function readAllBikeOverrides(db) {
  await ensureSchema0024(db);
  try {
    const { results } = await db.prepare(
      'SELECT machine_id, revision, config, updated_at FROM fleet_bike_maintenance_overrides'
    ).all();
    const map = Object.create(null);
    for (const row of results) {
      const parsed = JSON.parse(row.config);
      map[row.machine_id] = {
        revision: Number(row.revision) || 1,
        overrides: parsed.overrides || {},
        localCategories: Array.isArray(parsed.localCategories) ? parsed.localCategories : [],
        updatedAt: row.updated_at || ''
      };
    }
    return map;
  } catch {
    return Object.create(null);
  }
}

export async function readBikeOverride(db, machineId) {
  if (!validFleetRecordId(machineId)) throw fleetError(400, 'invalid_fleet_target');
  await ensureSchema0024(db);
  try {
    const row = await db.prepare(
      'SELECT revision, config, updated_at FROM fleet_bike_maintenance_overrides WHERE machine_id=?'
    ).bind(machineId).first();
    if (!row) return { revision: 0, overrides: {}, localCategories: [], updatedAt: '' };
    const parsed = JSON.parse(row.config);
    return {
      revision: Number(row.revision) || 1,
      overrides: parsed.overrides || {},
      localCategories: Array.isArray(parsed.localCategories) ? parsed.localCategories : [],
      updatedAt: row.updated_at || ''
    };
  } catch {
    return { revision: 0, overrides: {}, localCategories: [], updatedAt: '' };
  }
}

export async function maintenanceConfigVersion(db) {
  await ensureSchema0024(db);
  try {
    const [central, ov] = await db.batch([
      db.prepare('SELECT COALESCE(MAX(revision), 0) AS rev FROM fleet_central_settings'),
      db.prepare('SELECT COALESCE(MAX(revision), 0) AS rev, COUNT(*) AS cnt FROM fleet_bike_maintenance_overrides')
    ]);
    return `${central.results[0]?.rev ?? 0}:${ov.results[0]?.rev ?? 0}:${ov.results[0]?.cnt ?? 0}`;
  } catch {
    return '0:0:0';
  }
}

export async function saveCentralSettings(db, auth, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fleetError(400, 'invalid_maintenance_settings');
  }
  const expectedRevision = input.expectedRevision ?? 0;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw fleetError(400, 'invalid_maintenance_settings');
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
  const checked = engine.validateCentralConfig(input.config);
  if (!checked.ok) {
    throw fleetError(400, 'invalid_maintenance_settings');
  }

  const current = await readCentralSettings(db);
  if (current.revision !== expectedRevision) {
    throw fleetError(409, 'maintenance_settings_changed');
  }
  const serialized = stableReviewJson(checked.config);
  const currentSerialized = stableReviewJson(current.config);
  if (current.revision > 0 && serialized === currentSerialized) {
    return { saved: true, unchanged: true, ...current, gapsByCategory: checked.gapsByCategory };
  }

  const nextRevision = current.revision + 1;
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const beforeJson = current.revision > 0 ? currentSerialized : null;
  const actor = 'Fleet';

  const [written] = await db.batch([
    current.revision === 0
      ? db.prepare(
          `INSERT INTO fleet_central_settings(id, revision, config, updated_at, updated_by)
           SELECT 1, ?, ?, ?, ?
           WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
             AND NOT EXISTS (SELECT 1 FROM fleet_central_settings WHERE id=1)
           ON CONFLICT(id) DO NOTHING`
        ).bind(nextRevision, serialized, now, actor, auth.sessionHash, nowMs)
      : db.prepare(
          `UPDATE fleet_central_settings
           SET revision=?, config=?, updated_at=?, updated_by=?
           WHERE id=1 AND revision=?
             AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`
        ).bind(nextRevision, serialized, now, actor, expectedRevision, auth.sessionHash, nowMs),
    db.prepare(
      `INSERT INTO fleet_central_settings_audit(revision, before_config, after_config, reason, actor, created_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM fleet_central_settings WHERE id=1 AND revision=?)`
    ).bind(nextRevision, beforeJson, serialized, reason, actor, now, nextRevision)
  ]);

  if (!written.meta.changes) {
    throw fleetError(409, 'maintenance_settings_changed');
  }
  const updated = await readCentralSettings(db);
  return { saved: true, ...updated, gapsByCategory: checked.gapsByCategory };
}

export async function saveBikeMaintenanceOverride(db, auth, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fleetError(400, 'invalid_maintenance_settings');
  }
  const bikeId = input.bikeId;
  if (!validFleetRecordId(bikeId)) throw fleetError(400, 'invalid_fleet_target');
  const expectedRevision = input.expectedRevision ?? 0;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw fleetError(400, 'invalid_maintenance_settings');
  }

  const machine = await db.prepare(
    "SELECT 1 AS found FROM fleet_records WHERE kind='machine' AND machine_id=? AND record_id=? AND deleted=0"
  ).bind(bikeId, bikeId).first();
  if (!machine) throw fleetError(404, 'fleet_machine_missing');

  const central = await readCentralSettings(db);
  const current = await readBikeOverride(db, bikeId);
  if (current.revision !== expectedRevision) {
    throw fleetError(409, 'maintenance_settings_changed');
  }

  const candidate = input.resetToCentral === true
    ? { overrides: {}, localCategories: current.localCategories }
    : { overrides: input.overrides ?? current.overrides, localCategories: input.localCategories ?? current.localCategories };
  const checked = engine.validateBikeOverride(candidate, central.config);
  if (!checked.ok) {
    throw fleetError(400, 'invalid_maintenance_settings');
  }

  const serialized = stableReviewJson(checked.override);
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const nextRevision = current.revision + 1;

  const [written] = await db.batch([
    current.revision === 0
      ? db.prepare(
          `INSERT INTO fleet_bike_maintenance_overrides(machine_id, revision, config, updated_at)
           SELECT ?, ?, ?, ?
           WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
             AND NOT EXISTS (SELECT 1 FROM fleet_bike_maintenance_overrides WHERE machine_id=?)
           ON CONFLICT(machine_id) DO NOTHING`
        ).bind(bikeId, nextRevision, serialized, now, auth.sessionHash, nowMs, bikeId)
      : db.prepare(
          `UPDATE fleet_bike_maintenance_overrides
           SET revision=?, config=?, updated_at=?
           WHERE machine_id=? AND revision=?
             AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`
        ).bind(nextRevision, serialized, now, bikeId, expectedRevision, auth.sessionHash, nowMs)
  ]);

  if (!written.meta.changes) {
    throw fleetError(409, 'maintenance_settings_changed');
  }
  const updated = await readBikeOverride(db, bikeId);
  return { saved: true, bikeId, ...updated };
}
