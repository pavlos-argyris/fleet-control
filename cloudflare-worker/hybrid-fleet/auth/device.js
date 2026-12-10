import { fleetError, sha256 } from '../shared/protocol.js';

export async function authorizeSync(request, db) {
  const match = /^Bearer ([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{43,128})$/.exec(request.headers.get('Authorization')||'');
  if (!match) throw fleetError(401,'sync_credential_required');
  const [,id,secret] = match;
  const hash=await sha256(secret), now=Date.now();
  const credential = await db.prepare(`SELECT scope FROM fleet_sync_credentials
    WHERE id=? AND secret_sha256=? AND revoked_at IS NULL AND expires_at>?`).bind(id,hash,now).first();
  if (!credential) throw fleetError(401,'sync_credential_invalid');
  return {...credential,id,hash};
}
