/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(size: number, rgba: Uint8Array): Buffer {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0;
    raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * stride + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function blendPixel(
  buf: Uint8Array,
  idx: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  const alpha = Math.max(0, Math.min(1, a));
  if (alpha <= 0) return;
  const dstA = buf[idx + 3]! / 255;
  const outA = alpha + dstA * (1 - alpha);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * alpha + buf[idx]! * dstA * (1 - alpha)) / outA);
  buf[idx + 1] = Math.round((g * alpha + buf[idx + 1]! * dstA * (1 - alpha)) / outA);
  buf[idx + 2] = Math.round((b * alpha + buf[idx + 2]! * dstA * (1 - alpha)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

/**
 * Renders the razor-sharp Bhaaratxa geometric emblem (obsidian rounded squircle,
 * crisp 1px metallic rim, dual-tone cobalt/emerald neural shield-hex mark).
 */
function renderBrandRgba(size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const half = size / 2;
  const aa = 1.15 / size;

  const hexPts: Array<[number, number]> = [];
  for (let i = 0; i < 6; i += 1) {
    const ang = (Math.PI / 3) * i - Math.PI / 2;
    hexPts.push([0.5 + 0.29 * Math.cos(ang), 0.5 + 0.29 * Math.sin(ang)]);
  }

  for (let y = 0; y < size; y += 1) {
    const ny = (y + 0.5) / size;
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5) / size;
      const idx = (y * size + x) * 4;

      // Squircle SDF inside [0..1]
      const qx = Math.abs(nx - 0.5) - 0.28;
      const qy = Math.abs(ny - 0.5) - 0.28;
      const boxDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 0.16;

      if (boxDist > aa) continue;
      const tileAlpha = Math.max(0, Math.min(1, 0.5 - boxDist / (aa * 2)));

      // Obsidian gradient background (#090B10 -> #111827)
      const grad = (nx * 0.4 + ny * 0.6);
      const bgR = 10 + Math.round(grad * 10);
      const bgG = 12 + Math.round(grad * 16);
      const bgB = 18 + Math.round(grad * 24);
      blendPixel(out, idx, bgR, bgG, bgB, tileAlpha);

      // Crisp metallic neutral outer border
      if (Math.abs(boxDist + 0.015) < 0.014) {
        const rimAlpha = Math.max(0, 1 - Math.abs(boxDist + 0.015) / 0.014) * tileAlpha * 0.65;
        blendPixel(out, idx, 148, 163, 184, rimAlpha);
      }

      // Outer cobalt/emerald hexagon outline
      let minHexDist = 1;
      for (let i = 0; i < 6; i += 1) {
        const [ax, ay] = hexPts[i]!;
        const [bx, by] = hexPts[(i + 1) % 6]!;
        minHexDist = Math.min(minHexDist, distToSegment(nx, ny, ax, ay, bx, by));
      }
      const hexStroke = 0.028 + aa * 0.5;
      if (minHexDist < hexStroke) {
        const edgeA = Math.max(0, Math.min(1, (hexStroke - minHexDist) / (aa * 1.4)));
        const mix = Math.max(0, Math.min(1, ny));
        const r = Math.round(59 * (1 - mix) + 16 * mix);
        const g = Math.round(130 * (1 - mix) + 185 * mix);
        const b = Math.round(246 * (1 - mix) + 129 * mix);
        blendPixel(out, idx, r, g, b, edgeA * tileAlpha);
      }

      // Crisp inner white geometric X / spark struts
      const d1 = distToSegment(nx, ny, 0.38, 0.38, 0.62, 0.62);
      const d2 = distToSegment(nx, ny, 0.62, 0.38, 0.38, 0.62);
      const coreDist = Math.min(d1, d2);
      const coreStroke = 0.026 + aa * 0.4;
      if (coreDist < coreStroke) {
        const coreA = Math.max(0, Math.min(1, (coreStroke - coreDist) / (aa * 1.3)));
        blendPixel(out, idx, 244, 244, 248, coreA * tileAlpha);
      }

      // Center emerald precision core dot
      const centerDist = Math.hypot(nx - 0.5, ny - 0.5);
      if (centerDist < 0.055 + aa) {
        const dotA = Math.max(0, Math.min(1, (0.055 - centerDist) / (aa * 1.2)));
        blendPixel(out, idx, 52, 211, 153, dotA * tileAlpha);
      }

      // Subtle unused pixel center clamping symmetry note
      void half;
    }
  }
  return out;
}

function buildIcoContainer(frames: Array<{ size: number; png: Buffer }>): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (.ico)
  header.writeUInt16LE(frames.length, 4);

  const dirEntries: Buffer[] = [];
  let offset = 6 + frames.length * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette colors
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}

function main(): void {
  const outDir = path.resolve(process.cwd(), 'build');
  fs.mkdirSync(outDir, { recursive: true });

  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = sizes.map((size) => ({
    size,
    png: encodeRgbaPng(size, renderBrandRgba(size)),
  }));

  const icoBuffer = buildIcoContainer(frames);
  const png256 = frames[frames.length - 1]!.png;

  fs.writeFileSync(path.join(outDir, 'icon.ico'), icoBuffer);
  fs.writeFileSync(path.join(outDir, 'icon.png'), png256);

  console.log(`Generated build/icon.ico (${icoBuffer.length} B, ${frames.length} sizes) and build/icon.png (${png256.length} B).`);
}

main();
