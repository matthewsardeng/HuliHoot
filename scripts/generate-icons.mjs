import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const iconsDir = resolve(__dirname, '..', 'public', 'icons');
mkdirSync(iconsDir, { recursive: true });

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

function drawIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const scale = maskable ? 0.72 : 0.86;
  const outerR = (size / 2) * scale;
  const midR = outerR * 0.68;
  const innerR = outerR * 0.3;
  const ringW = Math.max(4, size * 0.055);
  const cornerR = maskable ? 0 : size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 247;
      let g = 246;
      let b = 242;
      let a = 255;

      // Rounded square mask for non-maskable icons
      if (!maskable && cornerR > 0) {
        const dx = Math.max(cornerR - x, x - (size - 1 - cornerR), 0);
        const dy = Math.max(cornerR - y, y - (size - 1 - cornerR), 0);
        const cornerDist = Math.hypot(dx, dy);
        if (cornerDist > cornerR + 0.75) {
          a = 0;
        }
      }

      if (a > 0) {
        const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        // Outer charcoal instrument ring
        if (Math.abs(dist - outerR * 0.88) <= ringW / 2) {
          r = 23;
          g = 23;
          b = 23;
        }
        // Middle warm taupe precision ring
        else if (Math.abs(dist - midR) <= ringW * 0.38) {
          r = 120;
          g = 113;
          b = 108;
        }
        // Center Braun signal amber pulse dot
        else if (dist <= innerR) {
          r = 217;
          g = 119;
          b = 6;
        }
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
  return encodePng(size, size, rgba);
}

writeFileSync(join(iconsDir, 'icon-192.png'), drawIcon(192, false));
writeFileSync(join(iconsDir, 'icon-512.png'), drawIcon(512, false));
writeFileSync(join(iconsDir, 'icon-maskable.png'), drawIcon(512, true));

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#F7F6F2"/>
  <circle cx="32" cy="32" r="22" fill="none" stroke="#171717" stroke-width="3.5"/>
  <circle cx="32" cy="32" r="15" fill="none" stroke="#78716C" stroke-width="2"/>
  <circle cx="32" cy="32" r="7.5" fill="#D97706"/>
</svg>
`;
writeFileSync(join(iconsDir, 'favicon.svg'), svg);
console.log('Generated PWA PNG icons and favicon.svg in public/icons/');
