import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const modelsDir = join(rootDir, 'public', 'models');
const wasmSrcDir = join(rootDir, 'node_modules', '@mediapipe', 'tasks-audio', 'wasm');

const YAMNET_URL =
  'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite';

const WASM_FILES = [
  'audio_wasm_internal.js',
  'audio_wasm_internal.wasm',
  'audio_wasm_nosimd_internal.js',
  'audio_wasm_nosimd_internal.wasm',
];

mkdirSync(modelsDir, { recursive: true });

for (const file of WASM_FILES) {
  const src = join(wasmSrcDir, file);
  const dst = join(modelsDir, file);
  if (!existsSync(src)) {
    throw new Error(`Missing MediaPipe WASM asset: ${src}. Run pnpm install first.`);
  }
  copyFileSync(src, dst);
  console.log(`Synced ${file} (${(statSync(dst).size / 1024 / 1024).toFixed(2)} MB)`);
}

const yamnetPath = join(modelsDir, 'yamnet.tflite');
if (!existsSync(yamnetPath) || statSync(yamnetPath).size < 1_000_000) {
  console.log(`Downloading YAMNet TFLite model from ${YAMNET_URL}...`);
  const res = await fetch(YAMNET_URL);
  if (!res.ok) {
    throw new Error(`Failed to download yamnet.tflite: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(yamnetPath, buf);
}

const head = readFileSync(yamnetPath).subarray(4, 8).toString('ascii');
if (head !== 'TFL3') {
  throw new Error(`Invalid TFLite header in ${yamnetPath}: expected "TFL3", got "${head}"`);
}

console.log(
  `Verified yamnet.tflite (${(statSync(yamnetPath).size / 1024 / 1024).toFixed(2)} MB, header=${head})`,
);
