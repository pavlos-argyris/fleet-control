import { base64UrlEncode } from './web-push.js';

const DEFAULT_SUBJECT = 'mailto:admin@fleet-control.local';

/**
 * Resolves VAPID configuration for admin-only Web Push without extra charges.
 * 1) Uses explicit Worker secrets/vars when provided (preserving strict env precedence).
 * 2) Otherwise lazily generates and persists one P-256 VAPID keypair in private D1 table `fleet_web_push_vapid`.
 */
export async function resolveVapidConfig(env) {
  const pub = env?.FLEET_VAPID_PUBLIC_KEY?.trim();
  const priv = env?.FLEET_VAPID_PRIVATE_KEY?.trim();
  const sub = env?.FLEET_VAPID_SUBJECT?.trim();
  if (pub && priv && sub) {
    return {
      publicKey: pub,
      privateKey: priv,
      subject: sub,
      source: 'env'
    };
  }

  const db = env?.FLEET_DB;
  if (!db || env?.FLEET_WEB_PUSH_AUTO_VAPID === '0') {
    return null;
  }

  const existing = await db.prepare(
    'SELECT public_key AS publicKey, private_jwk AS privateJwk, subject FROM fleet_web_push_vapid WHERE id=1'
  ).first();
  if (existing?.publicKey && existing?.privateJwk) {
    return {
      publicKey: existing.publicKey,
      privateKey: existing.privateJwk,
      subject: existing.subject || DEFAULT_SUBJECT,
      source: 'd1_auto'
    };
  }

  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwkPriv = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = base64UrlEncode(rawPub);
  const privateJwk = JSON.stringify(jwkPriv);
  const nowIso = new Date().toISOString();

  await db.prepare(
    `INSERT INTO fleet_web_push_vapid(id, public_key, private_jwk, subject, created_at)
     VALUES(1, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`
  ).bind(publicKey, privateJwk, DEFAULT_SUBJECT, nowIso).run();

  const saved = await db.prepare(
    'SELECT public_key AS publicKey, private_jwk AS privateJwk, subject FROM fleet_web_push_vapid WHERE id=1'
  ).first();
  if (!saved?.publicKey || !saved?.privateJwk) return null;

  return {
    publicKey: saved.publicKey,
    privateKey: saved.privateJwk,
    subject: saved.subject || DEFAULT_SUBJECT,
    source: 'd1_auto'
  };
}
