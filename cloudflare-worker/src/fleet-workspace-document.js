import { stableReviewJson } from './invoice-review-store.js';

const extensions = new Map([
  ['application/pdf','pdf'],['image/jpeg','jpg'],['image/png','png'],['image/webp','webp'],
  ['image/heic','heic'],['image/heif','heif']
]);
const heifBrands = new Set(['heic','heix','hevc','hevx','mif1','msf1']);
export const MAX_WORKSPACE_DOCUMENT_BYTES = 15 * 1024 * 1024;
export const workspaceDocumentType = type => extensions.has(type);
export const workspaceDocumentKey = (sha,type) => 'service-documents/fleet-cloud/original/'+sha+'.'+extensions.get(type);

export async function workspaceDocumentOperation(machineId,serviceId,sha) {
  const identity=stableReviewJson(['workspace-original',machineId,serviceId,sha]);
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
  return 'invoice:'+Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function workspaceDocumentSignature(bytes,type) {
  const text=(from,to)=>String.fromCharCode(...bytes.slice(from,to));
  if (type==='application/pdf') return text(0,5)==='%PDF-';
  if (type==='image/jpeg') return bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
  if (type==='image/png') return text(0,8)==='\x89PNG\r\n\x1a\n';
  if (type==='image/webp') return text(0,4)==='RIFF'&&text(8,12)==='WEBP';
  return ['image/heic','image/heif'].includes(type)&&text(4,8)==='ftyp'&&heifBrands.has(text(8,12));
}
