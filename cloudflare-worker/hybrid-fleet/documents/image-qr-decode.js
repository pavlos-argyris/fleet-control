import './jsqr-self-init.js';
import '../../public/vendor/jsQR.js';

const getJsQr = () => globalThis.jsQR || globalThis.window?.jsQR;

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 4096 * 4096;
const MAX_DIMENSION = 4096;

function readUint32BE(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readUint16BE(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

async function inflateZlib(rawBytes) {
  for (const format of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      writer.write(rawBytes);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // try next framing
    }
  }
  return null;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

async function decodePngRgba(bytes) {
  if (bytes.length < 33 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71 ||
      bytes[4] !== 13 || bytes[5] !== 10 || bytes[6] !== 26 || bytes[7] !== 10) {
    return null;
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null, transparency = null;
  const idatChunks = [];

  while (pos + 12 <= bytes.length) {
    const length = readUint32BE(bytes, pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;

    if (type === 'IHDR') {
      if (length !== 13) return null;
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filter = bytes[dataStart + 11];
      interlace = bytes[dataStart + 12];
      if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) return null;
      if (compression !== 0 || filter !== 0 || interlace !== 0) return null;
      if (![1, 2, 4, 8].includes(bitDepth) || ![0, 2, 3, 4, 6].includes(colorType)) return null;
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      transparency = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  if (!width || !height || !idatChunks.length) return null;
  const totalIdat = idatChunks.reduce((n, c) => n + c.length, 0);
  const compressed = new Uint8Array(totalIdat);
  let offset = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, offset);
    offset += chunk.length;
  }
  const raw = await inflateZlib(compressed);
  if (!raw) return null;

  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const bitsPerPixel = channels * bitDepth;
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  if (raw.length < height * (rowBytes + 1)) return null;

  const recon = new Uint8Array(height * rowBytes);
  for (let y = 0; y < height; y++) {
    const filterType = raw[y * (rowBytes + 1)];
    const srcStart = y * (rowBytes + 1) + 1;
    const dstStart = y * rowBytes;
    const prevStart = (y - 1) * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[srcStart + i];
      const a = i >= bpp ? recon[dstStart + i - bpp] : 0;
      const b = y > 0 ? recon[prevStart + i] : 0;
      const c = y > 0 && i >= bpp ? recon[prevStart + i - bpp] : 0;
      let val = x;
      if (filterType === 1) val = (x + a) & 0xff;
      else if (filterType === 2) val = (x + b) & 0xff;
      else if (filterType === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      recon[dstStart + i] = val;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const out = (y * width + x) * 4;
      if (colorType === 6 && bitDepth === 8) {
        const idx = rowOff + x * 4;
        rgba[out] = recon[idx];
        rgba[out + 1] = recon[idx + 1];
        rgba[out + 2] = recon[idx + 2];
        rgba[out + 3] = recon[idx + 3];
      } else if (colorType === 2 && bitDepth === 8) {
        const idx = rowOff + x * 3;
        rgba[out] = recon[idx];
        rgba[out + 1] = recon[idx + 1];
        rgba[out + 2] = recon[idx + 2];
        rgba[out + 3] = 255;
      } else if (colorType === 0) {
        let g = 0;
        if (bitDepth === 8) g = recon[rowOff + x];
        else {
          const bitIndex = x * bitDepth;
          const byteVal = recon[rowOff + (bitIndex >> 3)];
          const shift = 8 - bitDepth - (bitIndex & 7);
          const mask = (1 << bitDepth) - 1;
          g = Math.round((((byteVal >> shift) & mask) * 255) / mask);
        }
        rgba[out] = g;
        rgba[out + 1] = g;
        rgba[out + 2] = g;
        rgba[out + 3] = 255;
      } else if (colorType === 4 && bitDepth === 8) {
        const idx = rowOff + x * 2;
        rgba[out] = recon[idx];
        rgba[out + 1] = recon[idx];
        rgba[out + 2] = recon[idx];
        rgba[out + 3] = recon[idx + 1];
      } else if (colorType === 3 && palette) {
        let idxVal = 0;
        if (bitDepth === 8) idxVal = recon[rowOff + x];
        else {
          const bitIndex = x * bitDepth;
          const byteVal = recon[rowOff + (bitIndex >> 3)];
          const shift = 8 - bitDepth - (bitIndex & 7);
          idxVal = (byteVal >> shift) & ((1 << bitDepth) - 1);
        }
        const pIdx = idxVal * 3;
        rgba[out] = palette[pIdx] ?? 0;
        rgba[out + 1] = palette[pIdx + 1] ?? 0;
        rgba[out + 2] = palette[pIdx + 2] ?? 0;
        rgba[out + 3] = transparency && idxVal < transparency.length ? transparency[idxVal] : 255;
      } else {
        return null;
      }
    }
  }
  return { width, height, data: rgba };
}

// Pure-JS baseline & progressive-ready JPEG decoder (based on standard ISO/IEC 10918-1)
const DCT_ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63
]);

function buildHuffmanTable(codeLengths, values) {
  let k = 0;
  const code = [];
  let i, j, length = 16;
  while (length > 0 && !codeLengths[length - 1]) length--;
  code.push({ children: [], index: 0 });
  let p = code[0], q;
  for (i = 0; i < length; i++) {
    for (j = 0; j < codeLengths[i]; j++) {
      p = code.pop();
      p.children[p.index] = values[k];
      while (p.index > 0) {
        p = code.pop();
      }
      p.index++;
      code.push(p);
      while (code.length <= i) {
        code.push(q = { children: [], index: 0 });
        p.children[p.index] = q.children;
        p = q;
      }
      k++;
    }
    if (i + 1 < length) {
      code.push(q = { children: [], index: 0 });
      p.children[p.index] = q.children;
      p = q;
    }
  }
  return code[0].children;
}

const COS_TABLE = Float64Array.from({ length: 64 }, (_, i) => {
  const x = i >> 3;
  const u = i & 7;
  const cu = u === 0 ? Math.SQRT1_2 : 1;
  return cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
});

function idct8x8(zz, qt, out, outStride) {
  const tmp = new Float32Array(64);
  for (let i = 0; i < 8; i++) {
    const p0 = zz[i] * qt[i], p1 = zz[8 + i] * qt[8 + i], p2 = zz[16 + i] * qt[16 + i], p3 = zz[24 + i] * qt[24 + i];
    const p4 = zz[32 + i] * qt[32 + i], p5 = zz[40 + i] * qt[40 + i], p6 = zz[48 + i] * qt[48 + i], p7 = zz[56 + i] * qt[56 + i];
    if (!p1 && !p2 && !p3 && !p4 && !p5 && !p6 && !p7) {
      const dc = p0 * Math.SQRT1_2 * 0.5;
      tmp[i] = tmp[8 + i] = tmp[16 + i] = tmp[24 + i] = tmp[32 + i] = tmp[40 + i] = tmp[48 + i] = tmp[56 + i] = dc;
      continue;
    }
    const vals = [p0, p1, p2, p3, p4, p5, p6, p7];
    for (let y = 0; y < 8; y++) {
      const row = y * 8;
      let sum = 0;
      for (let u = 0; u < 8; u++) sum += vals[u] * COS_TABLE[row + u];
      tmp[row + i] = sum * 0.5;
    }
  }
  for (let y = 0; y < 8; y++) {
    const rowOff = y * 8;
    for (let x = 0; x < 8; x++) {
      const xRow = x * 8;
      let sum = 0;
      for (let v = 0; v < 8; v++) sum += tmp[rowOff + v] * COS_TABLE[xRow + v];
      const val = Math.round(sum * 0.5 + 128);
      out[y * outStride + x] = val < 0 ? 0 : val > 255 ? 255 : val;
    }
  }
}

function decodeJpegRgba(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  const quantTables = new Array(4);
  const huffmanDC = new Array(4);
  const huffmanAC = new Array(4);
  let frame = null;
  let restartInterval = 0;

  while (offset + 2 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0xd9) break; // EOI
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (offset + 2 > bytes.length) break;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) break;
    const segEnd = offset + segLen;
    let p = offset + 2;

    if (marker === 0xdb) { // DQT
      while (p < segEnd) {
        const info = bytes[p++];
        const prec = info >> 4;
        const id = info & 0x0f;
        const table = new Int32Array(64);
        if (prec === 0) {
          for (let i = 0; i < 64; i++) table[DCT_ZIGZAG[i]] = bytes[p++];
        } else {
          for (let i = 0; i < 64; i++) { table[DCT_ZIGZAG[i]] = readUint16BE(bytes, p); p += 2; }
        }
        quantTables[id] = table;
      }
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) { // SOF0, SOF1, SOF2
      const progressive = marker === 0xc2;
      const precision = bytes[p++];
      const height = readUint16BE(bytes, p); p += 2;
      const width = readUint16BE(bytes, p); p += 2;
      const numComponents = bytes[p++];
      if (precision !== 8 || !width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
        return null;
      }
      if (![1, 3].includes(numComponents)) return null;
      const components = [];
      let maxH = 1, maxV = 1;
      for (let i = 0; i < numComponents; i++) {
        const id = bytes[p++];
        const hv = bytes[p++];
        const h = hv >> 4, v = hv & 0x0f;
        const qId = bytes[p++];
        if (!h || !v || h > 4 || v > 4) return null;
        if (h > maxH) maxH = h;
        if (v > maxV) maxV = v;
        components.push({ id, h, v, qId });
      }
      frame = { progressive, width, height, maxH, maxV, components };
      for (const comp of components) {
        comp.blocksPerLine = Math.ceil((Math.ceil(width / 8) * comp.h) / maxH);
        comp.blocksPerColumn = Math.ceil((Math.ceil(height / 8) * comp.v) / maxV);
        comp.coeffs = progressive ? new Int16Array(comp.blocksPerLine * comp.blocksPerColumn * 64) : null;
      }
    } else if (marker === 0xc4) { // DHT
      while (p < segEnd) {
        const info = bytes[p++];
        const cls = info >> 4;
        const id = info & 0x0f;
        const lengths = bytes.subarray(p, p + 16);
        p += 16;
        let count = 0;
        for (let i = 0; i < 16; i++) count += lengths[i];
        const values = bytes.subarray(p, p + count);
        p += count;
        const tree = buildHuffmanTable(lengths, values);
        if (cls === 0) huffmanDC[id] = tree;
        else huffmanAC[id] = tree;
      }
    } else if (marker === 0xdd) { // DRI
      restartInterval = readUint16BE(bytes, p);
    } else if (marker === 0xda) { // SOS
      if (!frame) return null;
      const numScan = bytes[p++];
      const scanComps = [];
      for (let i = 0; i < numScan; i++) {
        const cid = bytes[p++];
        const tdTa = bytes[p++];
        const comp = frame.components.find(c => c.id === cid);
        if (!comp) return null;
        comp.dcTable = huffmanDC[tdTa >> 4];
        comp.acTable = huffmanAC[tdTa & 0x0f];
        scanComps.push(comp);
      }
      const ss = bytes[p++];
      const se = bytes[p++];
      const ahAl = bytes[p++];
      const ah = ahAl >> 4, al = ahAl & 0x0f;

      let scanPos = segEnd;
      let bitsData = 0, bitsCount = 0;
      const readBit = () => {
        if (bitsCount > 0) {
          bitsCount--;
          return (bitsData >> bitsCount) & 1;
        }
        if (scanPos >= bytes.length) return null;
        let b = bytes[scanPos++];
        if (b === 0xff) {
          const next = bytes[scanPos++];
          if (next !== 0x00) {
            if (next >= 0xd0 && next <= 0xd7) {
              // restart marker reached cleanly
            } else {
              scanPos -= 2;
              return null;
            }
          }
        }
        bitsCount = 7;
        bitsData = b;
        return (bitsData >> 7) & 1;
      };
      const readHuffman = tree => {
        let node = tree;
        while (Array.isArray(node)) {
          const bit = readBit();
          if (bit === null) return null;
          node = node[bit];
        }
        return node;
      };
      const receive = len => {
        let n = 0;
        for (let i = 0; i < len; i++) {
          const b = readBit();
          if (b === null) return null;
          n = (n << 1) | b;
        }
        return n;
      };
      const receiveAndExtend = len => {
        if (len === 0) return 0;
        const n = receive(len);
        if (n === null) return null;
        return n >= (1 << (len - 1)) ? n : n + ((-1 << len) + 1);
      };

      const resetDc = () => {
        for (const c of scanComps) c.pred = 0;
      };
      resetDc();

      if (!frame.progressive) {
        const mcusPerLine = Math.ceil(frame.width / (8 * frame.maxH));
        const mcusPerCol = Math.ceil(frame.height / (8 * frame.maxV));
        for (const comp of frame.components) {
          comp.pixels = new Uint8Array(mcusPerLine * comp.h * 8 * mcusPerCol * comp.v * 8);
          comp.stride = mcusPerLine * comp.h * 8;
        }
        let mcuCount = 0;
        const block = new Int32Array(64);
        for (let mcuY = 0; mcuY < mcusPerCol; mcuY++) {
          for (let mcuX = 0; mcuX < mcusPerLine; mcuX++) {
            if (restartInterval && mcuCount > 0 && mcuCount % restartInterval === 0) {
              bitsCount = 0;
              while (scanPos < bytes.length && bytes[scanPos] === 0xff && bytes[scanPos + 1] >= 0xd0 && bytes[scanPos + 1] <= 0xd7) {
                scanPos += 2;
              }
              resetDc();
            }
            for (const comp of scanComps) {
              const qt = quantTables[comp.qId];
              if (!qt || !comp.dcTable || !comp.acTable) return null;
              for (let v = 0; v < comp.v; v++) {
                for (let h = 0; h < comp.h; h++) {
                  block.fill(0);
                  const t = readHuffman(comp.dcTable);
                  if (t === null) break;
                  const diff = receiveAndExtend(t);
                  if (diff === null) break;
                  comp.pred += diff;
                  block[0] = comp.pred;
                  let k = 1;
                  while (k < 64) {
                    const rs = readHuffman(comp.acTable);
                    if (rs === null) break;
                    if (rs === 0) break;
                    const r = rs >> 4;
                    const s = rs & 0x0f;
                    if (s === 0) {
                      if (r === 15) k += 16;
                      else break;
                    } else {
                      k += r;
                      if (k < 64) {
                        const val = receiveAndExtend(s);
                        if (val === null) break;
                        block[DCT_ZIGZAG[k]] = val;
                      }
                      k++;
                    }
                  }
                  const bx = (mcuX * comp.h + h) * 8;
                  const by = (mcuY * comp.v + v) * 8;
                  idct8x8(block, qt, comp.pixels.subarray(by * comp.stride + bx), comp.stride);
                }
              }
            }
            mcuCount++;
          }
        }
        offset = scanPos;
        continue;
      } else {
        // Progressive scan
        let eobRun = 0;
        const mcusPerLine = Math.ceil(frame.width / (8 * frame.maxH));
        const mcusPerCol = Math.ceil(frame.height / (8 * frame.maxV));
        const isInterleaved = numScan > 1;
        const maxX = isInterleaved ? mcusPerLine : Math.ceil((frame.width * scanComps[0].h) / (frame.maxH * 8));
        const maxY = isInterleaved ? mcusPerCol : Math.ceil((frame.height * scanComps[0].v) / (frame.maxV * 8));
        let mcuCount = 0;
        for (let y = 0; y < maxY; y++) {
          for (let x = 0; x < maxX; x++) {
            if (restartInterval && mcuCount > 0 && mcuCount % restartInterval === 0) {
              bitsCount = 0;
              eobRun = 0;
              resetDc();
            }
            for (const comp of scanComps) {
              const hLoop = isInterleaved ? comp.h : 1;
              const vLoop = isInterleaved ? comp.v : 1;
              for (let v = 0; v < vLoop; v++) {
                for (let h = 0; h < hLoop; h++) {
                  const bx = isInterleaved ? x * comp.h + h : x;
                  const by = isInterleaved ? y * comp.v + v : y;
                  const cOffset = (by * comp.blocksPerLine + bx) * 64;
                  if (ss === 0 && se === 0) {
                    if (ah === 0) {
                      const t = readHuffman(comp.dcTable);
                      if (t === null) break;
                      const diff = receiveAndExtend(t);
                      if (diff === null) break;
                      comp.pred += diff;
                      comp.coeffs[cOffset] = comp.pred << al;
                    } else {
                      const bit = readBit();
                      if (bit) comp.coeffs[cOffset] |= 1 << al;
                    }
                  } else if (ah === 0) {
                    if (eobRun > 0) { eobRun--; continue; }
                    let k = ss;
                    while (k <= se) {
                      const rs = readHuffman(comp.acTable);
                      if (rs === null) { k = se + 1; break; }
                      const r = rs >> 4, s = rs & 0x0f;
                      if (s === 0) {
                        if (r < 15) {
                          const extra = r > 0 ? receive(r) : 0;
                          eobRun = (1 << r) + (extra || 0) - 1;
                          break;
                        }
                        k += 16;
                      } else {
                        k += r;
                        if (k <= se) {
                          const val = receiveAndExtend(s);
                          if (val !== null) comp.coeffs[cOffset + DCT_ZIGZAG[k]] = val << al;
                        }
                        k++;
                      }
                    }
                  } else {
                    // Progressive AC refinement
                    let k = ss;
                    const bitPos = 1 << al;
                    const refineSign = val => val > 0 ? bitPos : -bitPos;
                    if (eobRun === 0) {
                      while (k <= se) {
                        const rs = readHuffman(comp.acTable);
                        if (rs === null) { k = se + 1; break; }
                        let r = rs >> 4;
                        const s = rs & 0x0f;
                        let newVal = 0;
                        if (s === 0) {
                          if (r < 15) {
                            const extra = r > 0 ? receive(r) : 0;
                            eobRun = (1 << r) + (extra || 0);
                            break;
                          }
                        } else {
                          const b = readBit();
                          newVal = b ? bitPos : -bitPos;
                        }
                        while (k <= se) {
                          const z = DCT_ZIGZAG[k];
                          if (comp.coeffs[cOffset + z] !== 0) {
                            if (readBit()) {
                              if ((comp.coeffs[cOffset + z] & bitPos) === 0) comp.coeffs[cOffset + z] += refineSign(comp.coeffs[cOffset + z]);
                            }
                          } else {
                            if (r === 0) {
                              if (s) comp.coeffs[cOffset + z] = newVal;
                              k++;
                              break;
                            }
                            r--;
                          }
                          k++;
                        }
                      }
                    }
                    if (eobRun > 0) {
                      while (k <= se) {
                        const z = DCT_ZIGZAG[k];
                        if (comp.coeffs[cOffset + z] !== 0 && readBit()) {
                          if ((comp.coeffs[cOffset + z] & bitPos) === 0) comp.coeffs[cOffset + z] += refineSign(comp.coeffs[cOffset + z]);
                        }
                        k++;
                      }
                      eobRun--;
                    }
                  }
                }
              }
            }
            mcuCount++;
          }
        }
        offset = scanPos;
        continue;
      }
    }
    offset = segEnd;
  }

  if (!frame) return null;
  if (frame.progressive) {
    const mcusPerLine = Math.ceil(frame.width / (8 * frame.maxH));
    const mcusPerCol = Math.ceil(frame.height / (8 * frame.maxV));
    for (const comp of frame.components) {
      const qt = quantTables[comp.qId];
      if (!qt || !comp.coeffs) return null;
      comp.stride = mcusPerLine * comp.h * 8;
      comp.pixels = new Uint8Array(comp.stride * mcusPerCol * comp.v * 8);
      const block = new Int32Array(64);
      for (let by = 0; by < comp.blocksPerColumn; by++) {
        for (let bx = 0; bx < comp.blocksPerLine; bx++) {
          const cOff = (by * comp.blocksPerLine + bx) * 64;
          for (let i = 0; i < 64; i++) block[i] = comp.coeffs[cOff + i];
          idct8x8(block, qt, comp.pixels.subarray((by * 8) * comp.stride + bx * 8), comp.stride);
        }
      }
    }
  }

  const rgba = new Uint8ClampedArray(frame.width * frame.height * 4);
  const c0 = frame.components[0];
  if (!c0?.pixels) return null;
  if (frame.components.length === 1) {
    for (let y = 0; y < frame.height; y++) {
      const sy = Math.floor((y * c0.v) / frame.maxV);
      for (let x = 0; x < frame.width; x++) {
        const sx = Math.floor((x * c0.h) / frame.maxH);
        const g = c0.pixels[sy * c0.stride + sx];
        const out = (y * frame.width + x) * 4;
        rgba[out] = g;
        rgba[out + 1] = g;
        rgba[out + 2] = g;
        rgba[out + 3] = 255;
      }
    }
    return { width: frame.width, height: frame.height, data: rgba };
  }

  const c1 = frame.components[1], c2 = frame.components[2];
  if (!c1?.pixels || !c2?.pixels) return null;
  for (let y = 0; y < frame.height; y++) {
    const sy0 = Math.floor((y * c0.v) / frame.maxV);
    const sy1 = Math.floor((y * c1.v) / frame.maxV);
    const sy2 = Math.floor((y * c2.v) / frame.maxV);
    for (let x = 0; x < frame.width; x++) {
      const sx0 = Math.floor((x * c0.h) / frame.maxH);
      const sx1 = Math.floor((x * c1.h) / frame.maxH);
      const sx2 = Math.floor((x * c2.h) / frame.maxH);
      const Y = c0.pixels[sy0 * c0.stride + sx0];
      const Cb = c1.pixels[sy1 * c1.stride + sx1] - 128;
      const Cr = c2.pixels[sy2 * c2.stride + sx2] - 128;
      const out = (y * frame.width + x) * 4;
      const r = Math.round(Y + 1.402 * Cr);
      const g = Math.round(Y - 0.344136 * Cb - 0.714136 * Cr);
      const b = Math.round(Y + 1.772 * Cb);
      rgba[out] = r < 0 ? 0 : r > 255 ? 255 : r;
      rgba[out + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      rgba[out + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      rgba[out + 3] = 255;
    }
  }
  return { width: frame.width, height: frame.height, data: rgba };
}

function downscaleRgba(img, maxSide = 1400) {
  const { width, height, data } = img;
  if (Math.max(width, height) <= maxSide) return img;
  const scale = maxSide / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      const src = (sy * width + sx) * 4;
      const dst = (y * w + x) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width: w, height: h, data: out };
}

function runJsQrCandidates(img) {
  if (!img || !img.width || !img.height || !img.data) return '';
  const attempts = [img];
  if (Math.max(img.width, img.height) > 1400) {
    attempts.push(downscaleRgba(img, 1400));
  }
  if (Math.max(img.width, img.height) > 800) {
    attempts.push(downscaleRgba(img, 800));
  }
  for (const cand of attempts) {
    try {
      const fn = getJsQr();
      if (typeof fn !== 'function') return '';
      const hit = fn(cand.data, cand.width, cand.height, { inversionAttempts: 'attemptBoth' });
      const val = String(hit?.data || '').trim();
      if (val) return val;
    } catch {
      // ignore failed attempt
    }
  }
  return '';
}

/**
 * Safely decodes a QR value from PNG or JPEG image bytes without mutating the source buffer.
 */
export async function decodeQrFromImageBytes(bytes, contentType = '') {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_IMAGE_BYTES) {
    return { ok: false, qrValue: '', reason: 'image_too_large_or_empty' };
  }
  try {
    let img = null;
    const isPng = contentType === 'image/png' || (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71);
    const isJpeg = contentType === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8);
    if (isPng) img = await decodePngRgba(bytes);
    else if (isJpeg) img = decodeJpegRgba(bytes);
    else return { ok: false, qrValue: '', reason: 'unsupported_image_type' };

    if (!img) return { ok: false, qrValue: '', reason: 'image_decode_failed' };
    const qrValue = runJsQrCandidates(img);
    if (!qrValue) return { ok: false, qrValue: '', reason: 'no_qr_found' };
    return { ok: true, qrValue, reason: '' };
  } catch {
    return { ok: false, qrValue: '', reason: 'image_decode_failed' };
  }
}
