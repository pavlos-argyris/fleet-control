import { fleetError } from '../shared/protocol.js';

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
export const DOCUMENT_CATEGORIES = new Set(['registration', 'insurance', 'kteo', 'purchase', 'other']);
export const SOURCE_MODULES = new Set(['folder', 'insurance', 'kteo']);
export const SHA256_PATTERN = /^[a-f0-9]{64}$/;
export const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const asciiDecoder = new TextDecoder('latin1');

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeBoundedText(value, maxLength, fieldName = 'invalid_document_input') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw fleetError(400, fieldName);
  const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (cleaned.length > maxLength) throw fleetError(400, fieldName);
  return cleaned;
}

export function requireCategory(value) {
  if (typeof value !== 'string' || !DOCUMENT_CATEGORIES.has(value)) {
    throw fleetError(400, 'invalid_document_category');
  }
  return value;
}

export function sanitizeFilename(name, fallback = 'document.pdf') {
  const raw = typeof name === 'string' ? name : '';
  const base = raw
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let safe = base || fallback;
  if (!safe.toLowerCase().endsWith('.pdf')) safe += '.pdf';
  if (safe.length > 180) {
    safe = safe.slice(0, 176).trimEnd() + '.pdf';
  }
  return safe || fallback;
}

export function contentDispositionHeader(disposition, filename) {
  const safeName = sanitizeFilename(filename);
  const asciiFallback = safeName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .trim() || 'document.pdf';
  const encoded = encodeURIComponent(safeName).replace(/['()*!]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  const mode = disposition === 'inline' ? 'inline' : 'attachment';
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function validatePdfBytes(bytes) {
  if (!(bytes instanceof Uint8Array)) throw fleetError(400, 'invalid_pdf_payload');
  if (bytes.byteLength < 8 || bytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw fleetError(bytes.byteLength > MAX_DOCUMENT_BYTES ? 413 : 422, 'invalid_document_size');
  }
  const head = asciiDecoder.decode(bytes.subarray(0, 5));
  if (head !== '%PDF-') throw fleetError(422, 'invalid_pdf_signature');
  const tailStart = Math.max(0, bytes.byteLength - 2048);
  const tail = asciiDecoder.decode(bytes.subarray(tailStart));
  if (!tail.includes('%%EOF')) throw fleetError(422, 'invalid_pdf_eof');
  return bytes;
}

export async function computeSha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyPdfDigest(bytes, expectedSha256) {
  const actual = await computeSha256Hex(bytes);
  if (expectedSha256 !== undefined && expectedSha256 !== null && expectedSha256 !== '') {
    const normalized = String(expectedSha256).trim().toLowerCase();
    if (!SHA256_PATTERN.test(normalized)) throw fleetError(400, 'invalid_document_sha256');
    if (normalized !== actual) throw fleetError(422, 'document_digest_mismatch');
  }
  return actual;
}

export async function parseMultipartPdfUpload(request) {
  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw fleetError(415, 'multipart_form_required');
  }
  const declaredLen = Number(request.headers.get('Content-Length') || 0);
  if (declaredLen > MAX_DOCUMENT_BYTES + 262144) {
    throw fleetError(413, 'invalid_document_size');
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    throw fleetError(400, 'invalid_multipart_payload');
  }
  const fields = {};
  let fileEntry = null;
  for (const [key, value] of form.entries()) {
    if (key === 'file' && typeof value !== 'string') {
      fileEntry = value;
    } else if (typeof value === 'string' && key.length <= 64 && value.length <= 65536) {
      fields[key] = value;
    }
  }
  if (!fileEntry) throw fleetError(400, 'missing_pdf_file');
  const fileType = (fileEntry.type || '').toLowerCase();
  if (fileType && fileType !== 'application/pdf' && fileType !== 'application/octet-stream') {
    throw fleetError(415, 'unsupported_document_type');
  }
  if (fileEntry.size > MAX_DOCUMENT_BYTES) throw fleetError(413, 'invalid_document_size');
  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  validatePdfBytes(bytes);
  return {
    bytes,
    filename: sanitizeFilename(fileEntry.name || fields.originalFilename || 'document.pdf'),
    fields
  };
}
