import { ensureFleetNextSchema } from '../database/schema-fleet-next.js';
import { fleetWebWriteGrant } from '../auth/pin.js';
import { requireFleetWorkspaceWrite, verifiedFleetWebRead } from '../auth/web-access.js';
import { normalizeBoundedText } from '../documents/folder-validation.js';
import { notificationsEnabled, webPushEnabled } from '../shared/features.js';
import { fleetError, readBody, validFleetRecordId } from '../shared/protocol.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { buildFleetObligations, reconcileAndDispatchNotifications } from './obligations-engine.js';
import { resolveVapidConfig } from './vapid-config.js';
import { base64UrlDecode } from './web-push.js';

const obligationsPrefix = '/api/fleet-web/v1/obligations';
const notificationsPrefix = '/api/fleet-web/v1/notifications';
const VALID_STATUSES = new Set(['pending', 'sent', 'delivery_unavailable', 'delivery_failed', 'acknowledged', 'cancelled']);

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw fleetError(400, 'invalid_fleet_target');
  }
}

function serializeNotificationRow(row) {
  return {
    id: row.id,
    dedupKey: row.dedup_key,
    domain: row.domain,
    machineId: row.machine_id,
    machineName: row.machine_name,
    sourceRecordId: row.source_record_id || null,
    thresholdKind: row.threshold_kind,
    dueDate: row.due_date,
    triggerDate: row.trigger_date,
    status: row.status,
    deliveryChannel: row.delivery_channel,
    deepLink: row.deep_link,
    title: row.title,
    body: row.body,
    sentAt: row.sent_at || null,
    acknowledgedAt: row.acknowledged_at || null,
    cancelledAt: row.cancelled_at || null,
    cancelReason: row.cancel_reason || '',
    errorCode: row.error_code || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function routeFleetNotifications(request, env, respond) {
  const url = new URL(request.url);
  const isObligations = url.pathname === obligationsPrefix;
  const isNotifications = url.pathname === notificationsPrefix || url.pathname.startsWith(notificationsPrefix + '/');
  if (!isObligations && !isNotifications) return null;
  if (!notificationsEnabled(env)) return respond({ error: 'unavailable' }, 404);

  const db = env.FLEET_DB;
  await ensureFleetNextSchema(db);
  if (isObligations) {
    if (request.method !== 'GET') throw fleetError(405, 'method_not_allowed');
    await verifiedFleetWebRead(request, env);
    const domain = url.searchParams.get('domain') || '';
    const bucket = url.searchParams.get('bucket') || '';
    const machineId = url.searchParams.get('machineId') || '';
    if (domain && domain !== 'insurance' && domain !== 'kteo') throw fleetError(400, 'invalid_obligation_domain');
    if (machineId && !validFleetRecordId(machineId)) throw fleetError(400, 'invalid_fleet_target');
    return respond(await buildFleetObligations(db, env, new Date(), { domain, bucket, machineId }));
  }

  const tail = url.pathname === notificationsPrefix ? '' : url.pathname.slice(notificationsPrefix.length + 1);
  const parts = tail ? tail.split('/').map(decodeSegment) : [];

  if (request.method === 'GET') {
    await verifiedFleetWebRead(request, env);
    if (parts.length === 0) {
      const status = url.searchParams.get('status') || '';
      const domain = url.searchParams.get('domain') || '';
      const machineId = url.searchParams.get('machineId') || '';
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 50), 1), 100);
      if (status && !VALID_STATUSES.has(status)) throw fleetError(400, 'invalid_notification_status');
      if (domain && domain !== 'insurance' && domain !== 'kteo') throw fleetError(400, 'invalid_obligation_domain');
      if (machineId && !validFleetRecordId(machineId)) throw fleetError(400, 'invalid_fleet_target');

      const clauses = [];
      const binds = [];
      if (status) { clauses.push('status=?'); binds.push(status); }
      if (domain) { clauses.push('domain=?'); binds.push(domain); }
      if (machineId) { clauses.push('machine_id=?'); binds.push(machineId); }
      const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
      const { results } = await db.prepare(
        `SELECT * FROM fleet_notification_events ${where} ORDER BY trigger_date DESC, created_at DESC LIMIT ?`
      ).bind(...binds, limit).all();

      const subs = await db.prepare(
        `SELECT count(*) AS count FROM fleet_admin_push_subscriptions WHERE active=1 AND owner_scope='fleet-owner'`
      ).first();
      return respond({
        timezone: 'Europe/Athens',
        webPushEnabled: webPushEnabled(env),
        activePushSubscriptions: subs?.count ?? 0,
        notifications: results.map(serializeNotificationRow)
      });
    }
    if (parts.length === 1 && parts[0] === 'push-config') {
      const enabled = webPushEnabled(env);
      const vapid = enabled ? await resolveVapidConfig(env) : null;
      const { results } = await db.prepare(
        `SELECT id, endpoint, user_agent AS userAgent, active, last_success_at AS lastSuccessAt, last_error AS lastError, created_at AS createdAt
         FROM fleet_admin_push_subscriptions WHERE owner_scope='fleet-owner' ORDER BY created_at DESC LIMIT 20`
      ).all();
      return respond({
        adminOnly: true,
        webPushEnabled: Boolean(enabled && vapid),
        vapidPublicKey: vapid ? vapid.publicKey : null,
        vapidSource: vapid ? vapid.source : null,
        subscriptions: results.map(s => ({ ...s, active: Boolean(s.active) }))
      });
    }
    throw fleetError(404, 'unavailable');
  }

  if (request.method === 'POST' || request.method === 'DELETE') {
    const auth = await requireFleetWorkspaceWrite(request, env);

    if (request.method === 'POST' && parts.length === 1 && parts[0] === 'evaluate') {
      const body = await readBody(request).catch(() => ({}));
      const machineId = body?.machineId || '';
      if (machineId && !validFleetRecordId(machineId)) throw fleetError(400, 'invalid_fleet_target');
      return respond(await reconcileAndDispatchNotifications(env, { triggerSource: 'manual', machineId }));
    }

    if (request.method === 'POST' && parts.length === 2 && parts[1] === 'acknowledge') {
      const eventId = parts[0];
      if (!validFleetRecordId(eventId)) throw fleetError(400, 'invalid_fleet_target');
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const upd = await db.prepare(
        `UPDATE fleet_notification_events
         SET status='acknowledged', acknowledged_at=?, updated_at=?
         WHERE id=? AND status IN ('pending', 'sent', 'delivery_unavailable', 'delivery_failed')
           AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`
      ).bind(nowIso, nowIso, eventId, auth.sessionHash, nowMs).run();
      if (!upd.meta.changes) {
        const existing = await db.prepare('SELECT * FROM fleet_notification_events WHERE id=?').bind(eventId).first();
        if (!existing) throw fleetError(404, 'notification_not_found');
        if (existing.status === 'acknowledged') return respond({ acknowledged: true, notification: serializeNotificationRow(existing) });
        throw fleetError(409, 'notification_not_acknowledgeable');
      }
      const saved = await db.prepare('SELECT * FROM fleet_notification_events WHERE id=?').bind(eventId).first();
      return respond({ acknowledged: true, notification: serializeNotificationRow(saved) });
    }

    if (request.method === 'POST' && parts.length === 1 && parts[0] === 'push-subscriptions') {
      const body = await readBody(request);
      const endpoint = typeof body?.endpoint === 'string' ? body.endpoint.trim() : '';
      const p256dh = typeof body?.keys?.p256dh === 'string' ? body.keys.p256dh.trim() : '';
      const authSecret = typeof body?.keys?.auth === 'string' ? body.keys.auth.trim() : '';
      let parsedUrl;
      try {
        parsedUrl = new URL(endpoint);
      } catch {
        throw fleetError(400, 'invalid_push_endpoint');
      }
      if (parsedUrl.protocol !== 'https:' || endpoint.length > 2000) throw fleetError(400, 'invalid_push_endpoint');
      try {
        const pub = base64UrlDecode(p256dh);
        const sec = base64UrlDecode(authSecret);
        if (pub.byteLength !== 65 || pub[0] !== 0x04 || sec.byteLength < 16) throw new Error('bad_keys');
      } catch {
        throw fleetError(400, 'invalid_push_keys');
      }
      const userAgent = normalizeBoundedText(body?.userAgent || request.headers.get('User-Agent') || '', 240, 'invalid_user_agent');
      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      await db.prepare(
        `INSERT INTO fleet_admin_push_subscriptions(
           id, owner_scope, endpoint, p256dh, auth_secret, user_agent, active, last_error, created_at, updated_at
         )
         SELECT ?, 'fleet-owner', ?, ?, ?, ?, 1, '', ?, ?
         WHERE ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}
         ON CONFLICT(endpoint) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth_secret = excluded.auth_secret,
           user_agent = excluded.user_agent,
           active = 1,
           last_error = '',
           updated_at = excluded.updated_at`
      ).bind(id, endpoint, p256dh, authSecret, userAgent, nowIso, nowIso, auth.sessionHash, nowMs).run();
      const saved = await db.prepare(
        `SELECT id, owner_scope AS ownerScope, endpoint, active, created_at AS createdAt, updated_at AS updatedAt
         FROM fleet_admin_push_subscriptions WHERE endpoint=?`
      ).bind(endpoint).first();
      if (!saved) throw fleetError(409, 'fleet_ownership_not_verified');
      return respond({ subscribed: true, subscription: { ...saved, active: Boolean(saved.active) } }, 201);
    }

    if (request.method === 'DELETE' && parts.length === 2 && parts[0] === 'push-subscriptions') {
      const subId = parts[1];
      if (!validFleetRecordId(subId)) throw fleetError(400, 'invalid_fleet_target');
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const upd = await db.prepare(
        `UPDATE fleet_admin_push_subscriptions SET active=0, updated_at=?
         WHERE id=? AND owner_scope='fleet-owner' AND ${workspaceAuthoritySql} AND ${fleetWebWriteGrant}`
      ).bind(nowIso, subId, auth.sessionHash, nowMs).run();
      if (!upd.meta.changes) throw fleetError(404, 'push_subscription_not_found');
      return respond({ deactivated: true, id: subId });
    }

    throw fleetError(404, 'unavailable');
  }

  throw fleetError(405, 'method_not_allowed');
}
