#!/usr/bin/env node
/**
 * Generate the PWA icons (a tuning-meter glyph) without any image libraries:
 * shapes are rasterized with 4×4 supersampling and written as RGBA PNGs.
 *
 *   node scripts/make-icons.mjs
 *
 * Outputs public/favicon.svg and public/icons/*.png.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'icons');
const BG = [0x28, 0x56, 0xd9];
const FG = [0xff, 0xff, 0xff];

// Glyph geometry in unit square coordinates (y down).
const C = { x: 0.5, y: 0.66 };
const ARC_R = 0.3;
const ARC_W = 0.065;
const ARC_FROM = (200 * Math.PI) / 180; // measured clockwise from +x, y down → upper arc
const ARC_TO = (340 * Math.PI) / 180;
const NEEDLE_ANGLE = (285 * Math.PI) / 180; // slightly right of straight up
const NEEDLE_LEN = 0.33;
const NEEDLE_W = 0.04;
const HUB_R = 0.065;
const TICK = { angle: (270 * Math.PI) / 180, r0: ARC_R + 0.06, r1: ARC_R + 0.11, w: 0.03 };

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inGlyph(x, y) {
  const dx = x - C.x;
  const dy = y - C.y;
  const r = Math.hypot(dx, dy);
  let a = Math.atan2(dy, dx);
  if (a < 0) a += 2 * Math.PI;
  if (Math.abs(r - ARC_R) <= ARC_W / 2 && a >= ARC_FROM && a <= ARC_TO) return true;
  // Round arc caps.
  for (const end of [ARC_FROM, ARC_TO]) {
    if (Math.hypot(x - (C.x + ARC_R * Math.cos(end)), y - (C.y + ARC_R * Math.sin(end))) <= ARC_W / 2) return true;
  }
  const nx = C.x + NEEDLE_LEN * Math.cos(NEEDLE_ANGLE);
  const ny = C.y + NEEDLE_LEN * Math.sin(NEEDLE_ANGLE);
  if (distToSegment(x, y, C.x, C.y, nx, ny) <= NEEDLE_W / 2) return true;
  if (r <= HUB_R) return true;
  const t0 = { x: C.x + TICK.r0 * Math.cos(TICK.angle), y: C.y + TICK.r0 * Math.sin(TICK.angle) };
  const t1 = { x: C.x + TICK.r1 * Math.cos(TICK.angle), y: C.y + TICK.r1 * Math.sin(TICK.angle) };
  return distToSegment(x, y, t0.x, t0.y, t1.x, t1.y) <= TICK.w / 2;
}

function inRoundedSquare(x, y, radius) {
  const qx = Math.abs(x - 0.5) - (0.5 - radius);
  const qy = Math.abs(y - 0.5) - (0.5 - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) <= radius;
}

/** @param {{ size: number, glyphScale: number, cornerRadius: number | null }} o */
function render({ size, glyphScale, cornerRadius }) {
  const SS = 4;
  const px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let bg = 0;
      let fg = 0;
      for (let sj = 0; sj < SS; sj++) {
        for (let si = 0; si < SS; si++) {
          const x = (i + (si + 0.5) / SS) / size;
          const y = (j + (sj + 0.5) / SS) / size;
          const inBg = cornerRadius === null || inRoundedSquare(x, y, cornerRadius);
          if (!inBg) continue;
          bg++;
          const gx = 0.5 + (x - 0.5) / glyphScale;
          const gy = 0.5 + (y - 0.5) / glyphScale;
          if (inGlyph(gx, gy)) fg++;
        }
      }
      const n = SS * SS;
      const alpha = bg / n;
      const f = bg ? fg / bg : 0;
      const o = (j * size + i) * 4;
      for (let c = 0; c < 3; c++) px[o + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
      px[o + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(size, size, px);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function svg() {
  const p = (r, a) => `${(C.x + r * Math.cos(a)) * 100} ${(C.y + r * Math.sin(a)) * 100}`;
  const f = (n) => Math.round(n * 1000) / 1000;
  const pt = (r, a) =>
    p(r, a)
      .split(' ')
      .map((n) => f(Number(n)))
      .join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="22" fill="#2856d9"/>
  <g fill="none" stroke="#fff" stroke-linecap="round">
    <path d="M${pt(ARC_R, ARC_FROM)} A${ARC_R * 100} ${ARC_R * 100} 0 0 1 ${pt(ARC_R, ARC_TO)}" stroke-width="${ARC_W * 100}"/>
    <path d="M${C.x * 100} ${C.y * 100} L${pt(NEEDLE_LEN, NEEDLE_ANGLE)}" stroke-width="${NEEDLE_W * 100}"/>
    <path d="M${pt(TICK.r0, TICK.angle)} L${pt(TICK.r1, TICK.angle)}" stroke-width="${TICK.w * 100}"/>
  </g>
  <circle cx="${C.x * 100}" cy="${C.y * 100}" r="${HUB_R * 100}" fill="#fff"/>
</svg>
`;
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'icon-192.png'), render({ size: 192, glyphScale: 1, cornerRadius: 0.22 }));
writeFileSync(join(OUT, 'icon-512.png'), render({ size: 512, glyphScale: 1, cornerRadius: 0.22 }));
// Maskable: full-bleed background, glyph inside the 80 % safe zone.
writeFileSync(join(OUT, 'icon-maskable-512.png'), render({ size: 512, glyphScale: 0.78, cornerRadius: null }));
// Apple touch icons are masked by iOS itself: full-bleed square.
writeFileSync(join(OUT, 'apple-touch-icon-180.png'), render({ size: 180, glyphScale: 0.9, cornerRadius: null }));
writeFileSync(join(ROOT, 'public', 'favicon.svg'), svg());
console.log(`Wrote icons to ${OUT} and public/favicon.svg`);
