const encoder = new TextEncoder();

export function base64UrlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function base64UrlDecode(str) {
  if (typeof str !== 'string' || !str) throw new Error('invalid_base64url');
  const padded = str.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

async function importVapidPrivateKey(publicKeyB64u, privateKeyInput) {
  if (privateKeyInput && typeof privateKeyInput === 'object' && !Array.isArray(privateKeyInput)) {
    return crypto.subtle.importKey('jwk', privateKeyInput, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  const trimmed = String(privateKeyInput || '').trim();
  if (trimmed.startsWith('{')) {
    const jwk = JSON.parse(trimmed);
    return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  const rawPrivate = base64UrlDecode(trimmed);
  if (rawPrivate.byteLength === 32) {
    const pubBytes = base64UrlDecode(publicKeyB64u.trim());
    if (pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
      throw new Error('invalid_vapid_public_key');
    }
    const jwk = {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(pubBytes.subarray(1, 33)),
      y: base64UrlEncode(pubBytes.subarray(33, 65)),
      d: base64UrlEncode(rawPrivate)
    };
    return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  }
  return crypto.subtle.importKey('pkcs8', rawPrivate, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

export async function createVapidJwt(endpointOrigin, subject, publicKeyB64u, privateKeyInput, nowSec = Math.floor(Date.now() / 1000)) {
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = base64UrlEncode(encoder.encode(JSON.stringify({
    aud: endpointOrigin,
    exp: nowSec + 12 * 3600,
    sub: subject
  })));
  const unsigned = `${header}.${payload}`;
  const key = await importVapidPrivateKey(publicKeyB64u, privateKeyInput);
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(unsigned)
  ));
  return `${unsigned}.${base64UrlEncode(sig)}`;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.byteLength ? keyBytes : new Uint8Array(32),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdf(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const okm = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return okm.subarray(0, length);
}

// RFC 8291 Web Push Message Encryption (aes128gcm)
export async function encryptWebPushPayload(subscription, payloadObject) {
  const uaPublic = base64UrlDecode(subscription.p256dh);
  const authSecret = base64UrlDecode(subscription.authSecret);
  if (uaPublic.byteLength !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('invalid_subscription_p256dh');
  }
  if (authSecret.byteLength < 16) {
    throw new Error('invalid_subscription_auth');
  }

  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey },
    ephemeral.privateKey,
    256
  ));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyInfo = concatBytes(encoder.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, sharedSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);

  const plaintext = encoder.encode(JSON.stringify(payloadObject));
  const padded = concatBytes(plaintext, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    aesKey,
    padded
  ));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096, false);
  const idlen = new Uint8Array([asPublic.byteLength]);
  return concatBytes(salt, rs, idlen, asPublic, ciphertext);
}

export async function sendWebPushToSubscription(env, subscription, payloadObject, fetchImpl = fetch) {
  const endpointUrl = new URL(subscription.endpoint);
  if (endpointUrl.protocol !== 'https:') {
    return { ok: false, deactivated: true, code: 'invalid_push_endpoint', status: 400 };
  }
  const jwt = await createVapidJwt(
    endpointUrl.origin,
    env.FLEET_VAPID_SUBJECT.trim(),
    env.FLEET_VAPID_PUBLIC_KEY.trim(),
    env.FLEET_VAPID_PRIVATE_KEY.trim()
  );
  const body = await encryptWebPushPayload(subscription, payloadObject);

  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': `vapid t=${jwt}, k=${env.FLEET_VAPID_PUBLIC_KEY.trim()}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Urgency': 'high'
    },
    body
  });

  if (res.status >= 200 && res.status < 300) {
    return { ok: true, deactivated: false, code: '', status: res.status };
  }
  if (res.status === 404 || res.status === 410) {
    return { ok: false, deactivated: true, code: 'subscription_gone', status: res.status };
  }
  return { ok: false, deactivated: false, code: 'push_http_' + res.status, status: res.status };
}
