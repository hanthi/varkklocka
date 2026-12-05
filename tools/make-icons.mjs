// Genererar appikonerna som PNG utan beroenden:  npm run icons
//
// Motiv: en klockring i grönt där den sista biten före kl. 12 är gul –
// förvarningen före nästa värk – och en visare som pekar in i den gula delen.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = fileURLToPath(new URL('../icons/', import.meta.url));

const BG = [11, 18, 32]; // #0b1220
const RING = [20, 170, 140]; // #14aa8c
const WARN = [245, 158, 11]; // #f59e0b
const HAND = [240, 243, 247];

const ICONS = [
  { file: 'icon-192.png', size: 192, rounded: true, scale: 1.12 },
  { file: 'icon-512.png', size: 512, rounded: true, scale: 1.12 },
  { file: 'maskable-192.png', size: 192, rounded: false, scale: 1 },
  { file: 'maskable-512.png', size: 512, rounded: false, scale: 1 },
  { file: 'apple-touch-icon.png', size: 180, rounded: false, scale: 1.08 },
  { file: 'favicon-32.png', size: 32, rounded: true, scale: 1.3 },
];

// ---------------------------------------------------------------------------
// Ritning (koordinater 0–1, kantutjämning genom översampling)
// ---------------------------------------------------------------------------

function inRoundedSquare(u, v, radius) {
  const qx = Math.max(Math.abs(u - 0.5) - (0.5 - radius), 0);
  const qy = Math.max(Math.abs(v - 0.5) - (0.5 - radius), 0);
  return Math.hypot(qx, qy) <= radius;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function makeSampler({ rounded, scale }) {
  const ringR = 0.29 * scale;
  const ringT = 0.075 * scale;
  const warnFrom = (300 * Math.PI) / 180; // 300°–360° är gult
  const handAngle = (-25 * Math.PI) / 180;
  const handLen = 0.2 * scale;
  const handW = 0.06 * scale;
  const dotR = 0.05 * scale;
  const hx = 0.5 + Math.sin(handAngle) * handLen;
  const hy = 0.5 - Math.cos(handAngle) * handLen;

  return (u, v) => {
    let color = null;
    if (!rounded || inRoundedSquare(u, v, 0.225)) color = BG;
    const dx = u - 0.5;
    const dy = v - 0.5;
    const d = Math.hypot(dx, dy);
    if (Math.abs(d - ringR) <= ringT / 2) {
      let angle = Math.atan2(dx, -dy); // 0 = kl. 12, medurs
      if (angle < 0) angle += 2 * Math.PI;
      color = angle >= warnFrom ? WARN : RING;
    }
    if (distToSegment(u, v, 0.5, 0.5, hx, hy) <= handW / 2 || d <= dotR) color = HAND;
    return color;
  };
}

function render(size, options) {
  const sample = makeSampler(options);
  const ss = size >= 64 ? 4 : 8;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let hits = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = sample((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size);
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            hits++;
          }
        }
      }
      const i = (py * size + px) * 4;
      if (hits) {
        rgba[i] = Math.round(r / hits);
        rgba[i + 1] = Math.round(g / hits);
        rgba[i + 2] = Math.round(b / hits);
      }
      rgba[i + 3] = Math.round((255 * hits) / (ss * ss));
    }
  }
  return rgba;
}

// ---------------------------------------------------------------------------
// PNG-kodning
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filtertyp 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bitdjup
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(OUT_DIR, { recursive: true });
for (const icon of ICONS) {
  const png = encodePng(icon.size, render(icon.size, icon));
  writeFileSync(join(OUT_DIR, icon.file), png);
  console.log(`icons/${icon.file}  ${icon.size}×${icon.size}  ${(png.length / 1024).toFixed(1)} kB`);
}
