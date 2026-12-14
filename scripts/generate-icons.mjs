import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const iconsDir = resolve(__dirname, '..', 'public', 'icons');
mkdirSync(iconsDir, { recursive: true });

// Colors
const BG = [247, 246, 242]; // #F7F6F2
const INK = [22, 22, 22]; // #161616
const AMBER = [180, 83, 9]; // #B45309
const WHITE = [255, 255, 255]; // #FFFFFF

// Exact owl geometry matching src/ui/components/HootLogo.tsx (viewBox 0 0 48 48)
const BROW_SEGMENTS = [
  [8, 15, 16, 9.5],
  [16, 9.5, 24, 15],
  [24, 15, 32, 9.5],
  [32, 9.5, 40, 15],
];

const EYES = [
  { cx: 16.5, cy: 25, r: 7 },
  { cx: 31.5, cy: 25, r: 7 },
];

const BEAK_SEGMENTS = [
  [21.25, 33.5, 24, 37.5],
  [24, 37.5, 26.75, 33.5],
];

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  let t = lenSq > 0 ? (wx * vx + wy * vy) / lenSq : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function minDistSegments(px, py, segments) {
  let d = Infinity;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const dist = distSegment(px, py, s[0], s[1], s[2], s[3]);
    if (dist < d) d = dist;
  }
  return d;
}

function minDistEyes(px, py) {
  const d0 = Math.abs(Math.hypot(px - EYES[0].cx, py - EYES[0].cy) - EYES[0].r);
  const d1 = Math.abs(Math.hypot(px - EYES[1].cx, py - EYES[1].cy) - EYES[1].r);
  return d0 < d1 ? d0 : d1;
}

function insideRoundedRect(px, py, size, cornerR) {
  if (cornerR <= 0) return true;
  const minX = cornerR;
  const maxX = size - cornerR;
  const minY = cornerR;
  const maxY = size - cornerR;
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
  return dx * dx + dy * dy <= cornerR * cornerR;
}

/**
 * Renders a 4x4 supersampled (16 samples/pixel) anti-aliased Hoot owl mark PNG.
 */
function renderOwlPng({
  size,
  scale = 0.84,
  strokeWidth = 3.2,
  rounded = true,
  transparentBadge = false,
}) {
  const SS = 4;
  const invSS = 1 / SS;
  const totalSamples = SS * SS;
  const rgba = Buffer.alloc(size * size * 4);
  const cornerR = rounded && !transparentBadge ? size * 0.22 : 0;

  // Map pixel coordinates to 48x48 owl viewBox centered on the canvas
  // Owl visual center is (24, 23.5) in 48x48 space
  const artSize = size * scale;
  const halfSize = size / 2;
  const invArtToViewBox = 48 / artSize;
  const halfStroke = strokeWidth / 2;
  const beakHalfStroke = (strokeWidth * 1.05) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < SS; sy++) {
        const py = y + (sy + 0.5) * invSS;
        const vy = (py - halfSize) * invArtToViewBox + 23.5;

        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) * invSS;

          if (!transparentBadge && !insideRoundedRect(px, py, size, cornerR)) {
            continue;
          }

          const vx = (px - halfSize) * invArtToViewBox + 24;
          const dBrow = minDistSegments(vx, vy, BROW_SEGMENTS);
          const dEyes = minDistEyes(vx, vy);
          const dBeak = minDistSegments(vx, vy, BEAK_SEGMENTS);

          const onMainStroke = dBrow <= halfStroke || dEyes <= halfStroke;
          const onBeak = dBeak <= beakHalfStroke;

          if (transparentBadge) {
            if (onMainStroke || onBeak) {
              accR += WHITE[0];
              accG += WHITE[1];
              accB += WHITE[2];
              accA += 1;
            }
          } else {
            accA += 1;
            if (onBeak) {
              accR += AMBER[0];
              accG += AMBER[1];
              accB += AMBER[2];
            } else if (onMainStroke) {
              accR += INK[0];
              accG += INK[1];
              accB += INK[2];
            } else {
              accR += BG[0];
              accG += BG[1];
              accB += BG[2];
            }
          }
        }
      }

      const idx = (y * size + x) * 4;
      if (accA === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        // Straight alpha average over covered samples (prevents dark fringing)
        rgba[idx] = Math.round(accR / accA);
        rgba[idx + 1] = Math.round(accG / accA);
        rgba[idx + 2] = Math.round(accB / accA);
        rgba[idx + 3] = Math.round((accA / totalSamples) * 255);
      }
    }
  }

  return { png: encodePng(size, size, rgba), rgba };
}

// 1. Standard rounded square app icons
writeFileSync(
  join(iconsDir, 'icon-192.png'),
  renderOwlPng({ size: 192, scale: 0.84, strokeWidth: 3.3, rounded: true }).png
);
writeFileSync(
  join(iconsDir, 'icon-512.png'),
  renderOwlPng({ size: 512, scale: 0.84, strokeWidth: 3.2, rounded: true }).png
);

// 2. Maskable icon: full-bleed #F7F6F2 with owl centered strictly inside safe inner 58% zone
// Owl outer stroke span is ~35.2 / 48 = 0.733 of viewBox; scale 0.76 -> 55.7% of 512px
writeFileSync(
  join(iconsDir, 'icon-maskable.png'),
  renderOwlPng({ size: 512, scale: 0.76, strokeWidth: 3.2, rounded: false }).png
);

// 3. Apple touch icon: 180x180 full-bleed opaque #F7F6F2
writeFileSync(
  join(iconsDir, 'apple-touch-icon.png'),
  renderOwlPng({ size: 180, scale: 0.82, strokeWidth: 3.3, rounded: false }).png
);

// 4. Android monochrome notification badge: 96x96 pure white #FFFFFF owl on 100% transparent background
const badge = renderOwlPng({
  size: 96,
  scale: 0.9,
  strokeWidth: 4.2,
  rounded: false,
  transparentBadge: true,
});
writeFileSync(join(iconsDir, 'badge-96.png'), badge.png);

// Self-check badge-96.png invariants
const topLeftAlpha = badge.rgba[3];
let opaqueWhiteCount = 0;
let nonWhiteCoveredCount = 0;
for (let i = 0; i < badge.rgba.length; i += 4) {
  const a = badge.rgba[i + 3];
  if (a === 255 && badge.rgba[i] === 255 && badge.rgba[i + 1] === 255 && badge.rgba[i + 2] === 255) {
    opaqueWhiteCount++;
  }
  if (a > 0 && (badge.rgba[i] !== 255 || badge.rgba[i + 1] !== 255 || badge.rgba[i + 2] !== 255)) {
    nonWhiteCoveredCount++;
  }
}
if (topLeftAlpha !== 0 || opaqueWhiteCount === 0 || nonWhiteCoveredCount !== 0) {
  throw new Error(
    `badge-96.png failed transparency/white check: topLeftAlpha=${topLeftAlpha}, opaqueWhiteCount=${opaqueWhiteCount}, nonWhiteCoveredCount=${nonWhiteCoveredCount}`
  );
}

// 5. Favicons (16px, 32px, and clean SVG)
writeFileSync(
  join(iconsDir, 'favicon-16.png'),
  renderOwlPng({ size: 16, scale: 0.9, strokeWidth: 4.2, rounded: true }).png
);
writeFileSync(
  join(iconsDir, 'favicon-32.png'),
  renderOwlPng({ size: 32, scale: 0.88, strokeWidth: 3.6, rounded: true }).png
);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
  <rect width="48" height="48" rx="10.5" fill="#F7F6F2"/>
  <g fill="none" stroke="#161616" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M8 15 L16 9.5 L24 15 L32 9.5 L40 15"/>
    <circle cx="16.5" cy="25" r="7"/>
    <circle cx="31.5" cy="25" r="7"/>
  </g>
  <path d="M21.25 33.5 L24 37.5 L26.75 33.5" fill="none" stroke="#B45309" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
writeFileSync(join(iconsDir, 'favicon.svg'), svg, 'utf8');

console.log(
  `Generated 4x-supersampled Hoot owl icons in public/icons/ (badge-96 verified: topLeftAlpha=${topLeftAlpha}, opaqueWhitePixels=${opaqueWhiteCount})`
);
