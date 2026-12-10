import { fleetRecordId } from '../../src/snapshot-store.js';

const encoder = new TextEncoder();
export const MAX_BYTES = 192 * 1024;

export const validOperationId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{15,159}$/.test(value);
export const validFleetRecordId = value => typeof value === 'string' && !value.includes('\0') &&
  (Boolean(fleetRecordId(value)) || validOperationId(value));

export function fleetError(status, code) {
  return Object.assign(new Error(code), { status, code });
}

export async function sha256(value) {
  const bytes = await crypto.subtle.digest('SHA-256', typeof value==='string'?encoder.encode(value):value);
  return Array.from(new Uint8Array(bytes), number => number.toString(16).padStart(2, '0')).join('');
}

export async function readBody(request) {
  const size = Number(request.headers.get('Content-Length') || 0);
  if (!request.body || size > MAX_BYTES) throw fleetError(size > MAX_BYTES ? 413 : 400,'body_size');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let length=0, text='';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) throw fleetError(413,'body_size');
      text += decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw error.status ? error : fleetError(400,'invalid_json');
  }
}

export function requireClassicId(value) {
  if (!validFleetRecordId(value)) throw fleetError(400, 'invalid_fleet_target');
  return value;
}
