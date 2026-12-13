const MAX_EXTRACT_PDF_BYTES = 10 * 1024 * 1024;
const MAX_EXTRACTED_CHARS = 128000;
const latin1 = new TextDecoder('latin1');

const WIN1253_EXTRA = new Map([
  [0x80, '\u20AC'], [0xA1, '\u0385'], [0xA2, '\u0386'], [0xAA, '\u03AA'],
  [0xAF, '\u2015'], [0xB8, '\u0388'], [0xB9, '\u0389'], [0xBA, '\u038A'],
  [0xBC, '\u038C'], [0xBE, '\u038E'], [0xBF, '\u038F']
]);

function decodeSingleByteText(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xC0 && code <= 0xFF) {
      out += String.fromCharCode(code + 0x02D0);
    } else if (WIN1253_EXTRA.has(code)) {
      out += WIN1253_EXTRA.get(code);
    } else {
      out += str[i];
    }
  }
  return out;
}

function decodePdfLiteral(raw) {
  let bytes = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') bytes.push(10);
    else if (next === 'r') bytes.push(13);
    else if (next === 't') bytes.push(9);
    else if (next === 'b') bytes.push(8);
    else if (next === 'f') bytes.push(12);
    else if (next === '\r') {
      if (raw[i + 1] === '\n') i++;
    } else if (next === '\n') {
      // Escaped newline in PDF string literal continues line
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      bytes.push(next.charCodeAt(0) & 0xff);
    }
  }
  return decodePdfBytes(new Uint8Array(bytes));
}

function decodePdfHex(hexStr) {
  const clean = hexStr.replace(/\s+/g, '');
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean)) return '';
  const padded = clean.length % 2 === 1 ? clean + '0' : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return decodePdfBytes(bytes);
}

function decodePdfBytes(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (code !== 0) out += String.fromCharCode(code);
    }
    return out;
  }
  // If valid UTF-8 multi-byte sequences exist, prefer UTF-8
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return utf8;
  } catch {
    return decodeSingleByteText(latin1.decode(bytes));
  }
}

function extractTextFromContentStream(content) {
  const lines = [];
  let i = 0;
  const len = content.length;
  let currentLine = '';

  const flushLine = () => {
    const trimmed = currentLine.replace(/\s+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
    currentLine = '';
  };

  while (i < len) {
    const ch = content[i];
    if (ch === '(') {
      let depth = 1;
      let start = i + 1;
      i++;
      while (i < len && depth > 0) {
        if (content[i] === '\\') {
          i += 2;
          continue;
        }
        if (content[i] === '(') depth++;
        else if (content[i] === ')') depth--;
        i++;
      }
      const literal = content.slice(start, i - 1);
      // Check trailing operator within next 16 chars
      const lookahead = content.slice(i, i + 16);
      if (/^\s*(?:Tj|'|")/.test(lookahead) || /\s*\]\s*TJ/.test(lookahead)) {
        const decoded = decodePdfLiteral(literal);
        if (decoded) currentLine += (currentLine && !currentLine.endsWith(' ') ? ' ' : '') + decoded;
      } else {
        // Could be inside [...] TJ array
        const decoded = decodePdfLiteral(literal);
        if (decoded) currentLine += decoded;
      }
      continue;
    }
    if (ch === '<' && content[i + 1] !== '<') {
      const end = content.indexOf('>', i + 1);
      if (end !== -1 && end - i < 4096) {
        const decoded = decodePdfHex(content.slice(i + 1, end));
        if (decoded) currentLine += decoded;
        i = end + 1;
        continue;
      }
    }
    if (ch === 'T' && (content[i + 1] === 'd' || content[i + 1] === 'D' || content[i + 1] === '*')) {
      flushLine();
      i += 2;
      continue;
    }
    if (ch === 'E' && content[i + 1] === 'T' && (i === 0 || /\s/.test(content[i - 1])) && (i + 2 >= len || /\s/.test(content[i + 2]))) {
      flushLine();
      i += 2;
      continue;
    }
    if (ch === 'T' && content[i + 1] === 'J' && currentLine) {
      flushLine();
      i += 2;
      continue;
    }
    i++;
  }
  flushLine();
  return lines.join('\n');
}

async function inflateStreamBytes(rawBytes) {
  for (const format of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      writer.write(rawBytes);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // try next deflate framing
    }
  }
  return null;
}

/**
 * Extracts text from PDF bytes using only built-in Worker APIs (zero paid services).
 * Never fabricates text for image-only / scanned PDFs.
 */
export async function extractPdfTextFree(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > MAX_EXTRACT_PDF_BYTES) {
    return { ok: false, text: '', reason: 'pdf_text_unavailable_or_scanned', pageCount: 0, isImageOnly: false };
  }
  const raw = latin1.decode(bytes);
  if (!raw.startsWith('%PDF-')) {
    return { ok: false, text: '', reason: 'invalid_pdf_signature', pageCount: 0, isImageOnly: false };
  }

  const chunks = [];
  let cursor = 0;
  let totalChars = 0;
  let streamCount = 0;
  let hasImageXObject = /\/Subtype\s*\/Image\b/.test(raw);
  let detectedPages = (raw.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  const rawCountMatch = /\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/.exec(raw) || /\/Count\s+(\d+)/.exec(raw);
  let countHint = rawCountMatch ? Number(rawCountMatch[1]) : 0;

  while (cursor < raw.length && streamCount < 200 && totalChars < MAX_EXTRACTED_CHARS) {
    const streamMatchIdx = raw.indexOf('stream', cursor);
    if (streamMatchIdx === -1) break;
    // Check dictionary preceding stream
    const dictStart = Math.max(0, streamMatchIdx - 512);
    const dictSlice = raw.slice(dictStart, streamMatchIdx);
    let dataStart = streamMatchIdx + 6;
    if (raw[dataStart] === '\r' && raw[dataStart + 1] === '\n') dataStart += 2;
    else if (raw[dataStart] === '\n' || raw[dataStart] === '\r') dataStart += 1;
    else {
      cursor = streamMatchIdx + 6;
      continue;
    }
    const endIdx = raw.indexOf('endstream', dataStart);
    if (endIdx === -1) break;
    streamCount++;
    let bodyEnd = endIdx;
    if (raw[bodyEnd - 1] === '\n') bodyEnd--;
    if (raw[bodyEnd - 1] === '\r') bodyEnd--;

    const isImage = /\/Subtype\s*\/Image\b/.test(dictSlice);
    if (isImage) hasImageXObject = true;
    if (!isImage && bodyEnd > dataStart) {
      let streamText = '';
      if (/\/FlateDecode\b/.test(dictSlice)) {
        const inflated = await inflateStreamBytes(bytes.subarray(dataStart, bodyEnd));
        if (inflated && inflated.byteLength <= 4 * 1024 * 1024) {
          streamText = latin1.decode(inflated);
        }
      } else {
        streamText = raw.slice(dataStart, bodyEnd);
      }
      if (streamText) {
        if (/\/Subtype\s*\/Image\b/.test(streamText)) hasImageXObject = true;
        const pMatches = streamText.match(/\/Type\s*\/Page\b(?!s)/g);
        if (pMatches) detectedPages += pMatches.length;
        const cMatch = /\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/.exec(streamText);
        if (cMatch) countHint = Math.max(countHint, Number(cMatch[1]));
        if (streamText.includes('BT') || streamText.includes('Tj') || streamText.includes('TJ')) {
          const extracted = extractTextFromContentStream(streamText);
          if (extracted) {
            chunks.push(extracted);
            totalChars += extracted.length;
          }
        }
      }
    }
    cursor = endIdx + 9;
  }

  const pageCount = Math.max(countHint, detectedPages, 1);
  const combined = chunks.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_EXTRACTED_CHARS);
  if (!combined || combined.length < 3 || combined.includes('\ufffd')) {
    return {
      ok: false,
      text: '',
      reason: hasImageXObject ? 'image_only_pdf_needs_ocr' : 'pdf_text_unavailable_or_scanned',
      pageCount,
      isImageOnly: hasImageXObject
    };
  }
  return { ok: true, text: combined, reason: '', pageCount, isImageOnly: false };
}

export function inspectPdfStructure(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) {
    return { pageCount: 0, hasImageXObject: false, imageCount: 0 };
  }
  const raw = latin1.decode(bytes);
  const countMatch = /\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/.exec(raw) || /\/Count\s+(\d+)/.exec(raw);
  const pageMatches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  const imageMatches = raw.match(/\/Subtype\s*\/Image\b/g);
  const parsedCount = countMatch ? Number(countMatch[1]) : 0;
  return {
    pageCount: Math.max(parsedCount, pageMatches ? pageMatches.length : 0, 1),
    hasImageXObject: Boolean(imageMatches && imageMatches.length > 0),
    imageCount: imageMatches ? imageMatches.length : 0
  };
}

/**
 * Multi-stage zero-cost document text extraction:
 * 1) Built-in Worker PDF content stream decoder (text-layer PDFs, multi-page)
 * 2) Existing private FLEET_INVOICE_READER PDF.js service binding when sha256 is stored in R2
 * 3) Scanned/image-only detection with honest `image_only_pdf_needs_ocr` status (or caller-supplied ocrText)
 */
export async function extractDocumentText(env, bytes, { sha256 = '', ocrText = '' } = {}) {
  const suppliedOcr = typeof ocrText === 'string'
    ? ocrText.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, MAX_EXTRACTED_CHARS)
    : '';
  const local = await extractPdfTextFree(bytes);
  const pageCount = local.pageCount || inspectPdfStructure(bytes).pageCount;
  if (suppliedOcr.length >= 8) {
    return {
      ok: true,
      text: suppliedOcr,
      source: 'ocr_text',
      isImageOnly: false,
      pageCount,
      reason: ''
    };
  }

  if (local.ok && local.text.replace(/\s+/g, '').length >= 20) {
    return {
      ok: true,
      text: local.text,
      source: 'pdf_text',
      isImageOnly: false,
      pageCount,
      reason: ''
    };
  }

  if (env?.FLEET_INVOICE_READER && /^[a-f0-9]{64}$/i.test(sha256 || '')) {
    try {
      const readerRes = await env.FLEET_INVOICE_READER.fetch('https://fleet-invoice-reader.invalid/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qrUrl: '', sourceSha256: sha256.toLowerCase() })
      });
      if (readerRes.ok) {
        const readerJson = await readerRes.json().catch(() => null);
        const readerText = typeof readerJson?.rawText === 'string' ? readerJson.rawText.trim() : '';
        if (readerText.replace(/\s+/g, '').length >= 12) {
          return {
            ok: true,
            text: readerText.slice(0, MAX_EXTRACTED_CHARS),
            source: 'pdfjs_reader',
            isImageOnly: false,
            pageCount,
            reason: ''
          };
        }
      }
    } catch {
      // Fail closed and fall through to local / scanned result
    }
  }

  if (local.ok && local.text.trim().length > 0) {
    return {
      ok: true,
      text: local.text,
      source: 'pdf_text',
      isImageOnly: false,
      pageCount,
      reason: ''
    };
  }

  return {
    ok: false,
    text: '',
    source: local.isImageOnly ? 'image_only' : 'unreadable',
    isImageOnly: Boolean(local.isImageOnly),
    pageCount,
    reason: local.reason || 'pdf_text_unavailable_or_scanned'
  };
}
