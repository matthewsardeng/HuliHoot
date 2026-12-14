import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const projectRoot = resolve(__dirname, '..');
const distDir = join(projectRoot, 'dist');

if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist/ not found. Run `pnpm build` first.');
  process.exit(1);
}

const BROWSER_CANDIDATES = [
  process.env.HOOT_BROWSER,
  '/usr/bin/brave',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean);

const browserBin = BROWSER_CANDIDATES.find((p) => existsSync(p));
if (!browserBin) {
  console.error('No Chromium-based browser found for real WASM verification.');
  process.exit(1);
}

const PREVIEW_PORT = 4179;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function openDiagnosticsBench(client, timeoutMs = 10_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const opened = await client.evalJson(`(() => {
      const details = document.querySelector('details.hoot-disclosure');
      if (details) {
        if (!details.open) {
          const summary = details.querySelector('summary');
          if (summary) summary.click();
        }
        return Boolean(details.open);
      }
      const tuningBtn = document.querySelector('button[aria-label="Room tuning"]');
      if (tuningBtn) {
        tuningBtn.click();
      }
      return false;
    })()`);
    if (opened) return;
    await sleep(150);
  }
  throw new Error('Timed out opening Diagnostics inside Room tuning');
}

function writeMonoWav16(filePath, samples, sampleRate) {
  const numSamples = samples.length;
  const buf = Buffer.alloc(44 + numSamples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + numSamples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(numSamples * 2, 40);
  for (let i = 0; i < numSamples; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  writeFileSync(filePath, buf);
}

function make48kKnockWav(filePath) {
  const sr = 48000;
  const pcm = new Float32Array(sr * 3.0);
  let state = 303 >>> 0;
  const rng = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < pcm.length; i++) pcm[i] = (rng() * 2 - 1) * 0.0004;
  // Two crisp 42ms knocks spaced 280ms apart followed by >2s of silence
  for (const hitSec of [0.4, 0.68]) {
    const start = Math.floor(hitSec * sr);
    const len = Math.floor(0.042 * sr);
    let lp = 0;
    for (let k = 0; k < len && start + k < pcm.length; k++) {
      const dt = k / sr;
      const attack = Math.min(1, dt / 0.0012);
      const thud = Math.exp(-dt * 115);
      const click = Math.exp(-dt * 420);
      const n = rng() * 2 - 1;
      lp += 0.25 * (n - lp);
      pcm[start + k] +=
        ((0.6 * Math.sin(2 * Math.PI * 165 * dt) +
          0.3 * Math.sin(2 * Math.PI * 310 * dt) +
          0.55 * lp) *
          thud +
          n * 0.45 * click) *
        attack *
        0.85;
    }
  }
  writeMonoWav16(filePath, pcm, sr);
}

function make48kTypingWav(filePath) {
  const sr = 48000;
  const pcm = new Float32Array(sr * 2.4);
  let state = 707 >>> 0;
  const rng = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < pcm.length; i++) pcm[i] = (rng() * 2 - 1) * 0.0004;
  for (const hitSec of [0.3, 0.55, 0.8, 1.05, 1.32, 1.58]) {
    const start = Math.floor(hitSec * sr);
    const len = Math.floor(0.012 * sr);
    for (let k = 0; k < len && start + k < pcm.length; k++) {
      const dt = k / sr;
      const env = Math.min(1, dt / 0.0003) * Math.exp(-dt * 520);
      const n = rng() * 2 - 1;
      pcm[start + k] +=
        (0.58 * Math.sin(2 * Math.PI * 3400 * dt) +
          0.45 * Math.sin(2 * Math.PI * 5100 * dt) +
          0.35 * n) *
        env *
        0.55;
    }
  }
  writeMonoWav16(filePath, pcm, sr);
}

function make48kDoorbellWav(filePath) {
  const sr = 48000;
  const pcm = new Float32Array(sr * 2.4);
  for (const burst of [
    { startSec: 0.15, endSec: 0.95 },
    { startSec: 1.15, endSec: 2.0 },
  ]) {
    const start = Math.floor(burst.startSec * sr);
    const end = Math.min(pcm.length, Math.floor(burst.endSec * sr));
    for (let i = start; i < end; i++) {
      const dt = (i - start) / sr;
      const t = i / sr;
      const edge = Math.min(1, dt / 0.01) * Math.min(1, (burst.endSec - t) / 0.015);
      const warble = 0.55 + 0.45 * Math.sin(2 * Math.PI * 22 * t);
      const bell =
        0.52 * Math.sin(2 * Math.PI * 1380 * t) +
        0.38 * Math.sin(2 * Math.PI * 1790 * t) +
        0.25 * Math.sin(2 * Math.PI * 2840 * t) +
        0.18 * Math.sin(2 * Math.PI * 4120 * t);
      pcm[i] += bell * warble * edge * 0.58;
    }
  }
  writeMonoWav16(filePath, pcm, sr);
}

async function runLiveMicProbe({ browserBin, previewUrl, wavPath, profileDir, waitMs = 3600 }) {
  const proc = spawn(
    browserBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disable-component-update',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wavPath}`,
      '--autoplay-policy=no-user-gesture-required',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let client = null;
  try {
    const wsBrowserUrl = await new Promise((resolveWs, rejectWs) => {
      const timeout = setTimeout(() => rejectWs(new Error('Live mic CDP timeout')), 12_000);
      let stderrAcc = '';
      proc.stderr.on('data', (chunk) => {
        stderrAcc += chunk.toString();
        const match = stderrAcc.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timeout);
          resolveWs(match[1]);
        }
      });
      proc.on('exit', (code) => {
        clearTimeout(timeout);
        rejectWs(new Error(`Live mic browser exited (code ${code})`));
      });
    });

    const debugPort = new URL(wsBrowserUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    client = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    const errors = [];
    client.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = params.args.map((a) => a.value ?? a.description ?? '').join(' ');
        if (!text.startsWith('INFO: Created TensorFlow Lite')) errors.push(text);
      }
    });
    client.on('Runtime.exceptionThrown', (params) => {
      errors.push(params.exceptionDetails?.exception?.description || 'Exception');
    });

    await client.send('Page.navigate', { url: previewUrl });
    await openDiagnosticsBench(client);
    const start = Date.now();
    while (Date.now() - start < 20_000) {
      const text = await client.evalJson(`document.body?.innerText || ''`);
      if (text.includes('YAMNet WASM Ready')) break;
      await sleep(200);
    }

    await client.evalJson(`document.querySelector('[data-testid="arm-mic-btn"]').click()`);
    await sleep(waitMs);

    const armedResult = await client.evalJson(`(() => {
      const text = document.body.innerText;
      const armed = text.includes('Armed (Raw PCM, NS/AGC Off)');
      const logHeading = Array.from(document.querySelectorAll('h2')).find(h => h.textContent.includes('Live Evidence Log'));
      const logCard = logHeading?.closest('div')?.parentElement;
      const entries = logCard ? Array.from(logCard.querySelectorAll('p.font-semibold')).map(p => p.textContent.trim()) : [];
      return { armed, entries };
    })()`);

    // Exercise Hardware Kill-Switch (track.stop)
    await client.evalJson(`document.querySelector('[data-testid="arm-mic-btn"]').click()`);
    await sleep(300);
    const disarmedCleanly = await client.evalJson(
      `document.body.innerText.includes('Hard-Muted (OS Mic Off)')`,
    );

    return { ...armedResult, disarmedCleanly, errors };
  } finally {
    client?.close();
    if (!proc.killed) {
      proc.kill('SIGTERM');
      await new Promise((r) => {
        const t = setTimeout(r, 1500);
        proc.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
  }
}

async function waitForHttp(url, timeoutMs = 10_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolveOpen, rejectOpen) => {
      this.ws.addEventListener('open', resolveOpen, { once: true });
      this.ws.addEventListener('error', rejectOpen, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method) || [];
        for (const fn of handlers) fn(msg.params);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    const arr = this.listeners.get(method) || [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }

  async evalJson(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        `Page eval exception: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`,
      );
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

const tempProfile = mkdtempSync(join(tmpdir(), 'hoot-verify-'));
let previewProc = null;
let browserProc = null;
let cdp = null;

try {
  // 1. Boot real Vite production preview server
  previewProc = spawn(
    'node',
    [
      join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
      'preview',
      '--host',
      '127.0.0.1',
      '--port',
      String(PREVIEW_PORT),
      '--strictPort',
    ],
    { cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  await waitForHttp(PREVIEW_URL);
  console.log(`[verify] Preview server ready at ${PREVIEW_URL}`);

  // 2. Launch headless Brave with isolated temp profile & ephemeral CDP port
  browserProc = spawn(
    browserBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disable-component-update',
      '--remote-debugging-port=0',
      `--user-data-dir=${tempProfile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const wsBrowserUrl = await new Promise((resolveWs, rejectWs) => {
    const timeout = setTimeout(() => rejectWs(new Error('Timed out waiting for CDP URL')), 12_000);
    let stderrAcc = '';
    browserProc.stderr.on('data', (chunk) => {
      stderrAcc += chunk.toString();
      const match = stderrAcc.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timeout);
        resolveWs(match[1]);
      }
    });
    browserProc.on('exit', (code) => {
      clearTimeout(timeout);
      rejectWs(new Error(`Browser exited early (code ${code}): ${stderrAcc.slice(0, 400)}`));
    });
  });

  const debugPort = new URL(wsBrowserUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Could not find CDP page target');
  }

  cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  const externalRequests = [];
  const modelRequests = [];
  const consoleErrors = [];
  const pageExceptions = [];

  cdp.on('Network.requestWillBeSent', (params) => {
    const url = params.request.url;
    if (url.startsWith('http://') || url.startsWith('https://')) {
      const host = new URL(url).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') {
        externalRequests.push(url);
      }
      if (url.includes('/models/')) {
        modelRequests.push(url);
      }
    }
  });

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      // MediaPipe C++ Abseil logs XNNPACK delegate info to stderr
      if (text.startsWith('INFO: Created TensorFlow Lite')) return;
      consoleErrors.push(text);
    }
  });

  cdp.on('Runtime.exceptionThrown', (params) => {
    pageExceptions.push(params.exceptionDetails?.exception?.description || 'Unknown exception');
  });

  // 3. Open Hoot UI and expand Diagnostics -> ModelBench
  await cdp.send('Page.navigate', { url: PREVIEW_URL });
  await openDiagnosticsBench(cdp);

  // Wait for real MediaPipe YAMNet WASM model to finish loading
  const modelStart = Date.now();
  let modelReady = false;
  while (Date.now() - modelStart < 25_000) {
    const text = await cdp.evalJson(`document.body?.innerText || ''`);
    if (text.includes('YAMNet WASM Ready')) {
      modelReady = true;
      break;
    }
    if (text.includes('Model Load Failed')) {
      throw new Error(`YAMNet model failed to load in browser:\n${text.slice(0, 600)}`);
    }
    await sleep(200);
  }
  if (!modelReady) {
    throw new Error('Timed out waiting for YAMNet WASM Ready state');
  }

  const loadLine = await cdp.evalJson(`
    Array.from(document.querySelectorAll('p')).find(p => p.textContent.includes('yamnet.tflite'))?.textContent || ''
  `);
  const workerLine = await cdp.evalJson(`
    document.querySelector('[data-testid="worker-status"]')?.textContent || ''
  `);
  const workerActive = workerLine.includes('Web Worker (Off-Thread)');
  console.log(`[verify] Real Model Initialized: ${loadLine} | ${workerLine}`);

  // 4. Trigger the 8-Case Real YAMNet Self-Test in the real browser
  await cdp.evalJson(`document.querySelector('[data-testid="run-selftest-btn"]').click()`);

  const testStart = Date.now();
  let resultsRendered = false;
  while (Date.now() - testStart < 25_000) {
    const hasResults = await cdp.evalJson(
      `Boolean(document.querySelector('[data-testid="selftest-results"]'))`,
    );
    if (hasResults) {
      resultsRendered = true;
      break;
    }
    await sleep(200);
  }
  if (!resultsRendered) {
    throw new Error('Timed out waiting for 8-case YAMNet self-test results');
  }

  const report = await cdp.evalJson(`(() => {
    const score = document.querySelector('[data-testid="selftest-score"]')?.textContent || '';
    const latency = document.querySelector('[data-testid="selftest-latency"]')?.textContent || '';
    const rows = Array.from(document.querySelectorAll('[data-testid^="selftest-row-"]')).map(tr => {
      const cells = Array.from(tr.querySelectorAll('td')).map(td => td.textContent.trim());
      const passed = Boolean(tr.querySelector('[aria-label="Passed"]'));
      return { id: tr.getAttribute('data-testid'), passed, cells };
    });
    return { score, latency, rows };
  })()`);

  console.log(`\n[verify] ${report.score} | ${report.latency}`);
  for (const row of report.rows) {
    const badge = row.passed ? 'PASS' : 'FAIL';
    console.log(
      `  [${badge}] ${row.cells[0]} | expected="${row.cells[1]}" | got="${row.cells[2]}" | top="${row.cells[3]}" | snr="${row.cells[4]}" | ${row.cells[5]}`,
    );
  }

  // 4b. Verify .wav Audio File Upload Probe (AudioContext.decodeAudioData -> real YAMNet)
  const fileProbeOk = await cdp.evalJson(`(async () => {
    const sr = 16000;
    const samples = new Float32Array(sr * 1.6);
    let phase = 0;
    for (let i = 0; i < samples.length; i++) {
      const t = i / sr;
      let env = 0, freq = 1900;
      if (t > 0.2 && t < 0.7) { const p = (t - 0.2) / 0.5; env = Math.sin(Math.PI * p); freq = 1850 + 550 * p; }
      else if (t > 0.85 && t < 1.35) { const p = (t - 0.85) / 0.5; env = Math.sin(Math.PI * p); freq = 2350 - 300 * p; }
      phase += (2 * Math.PI * freq) / sr;
      samples[i] = Math.sin(phase) * env * 0.45;
    }
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE');
    w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.round(samples[i] * 32767), true);
    const input = document.querySelector('input[type="file"]');
    const dt = new DataTransfer();
    dt.items.add(new File([buf], 'whistle-probe.wav', { type: 'audio/wav' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 30; i++) {
      const el = document.querySelector('[data-testid="file-probe-result"]');
      if (el) return el.innerText.includes('attention') && el.innerText.includes('Whistling');
      await new Promise(r => setTimeout(r, 150));
    }
    return false;
  })()`);

  // 5. Check responsive layout overflow at Mobile (360px) and Desktop (1280px)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 800,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(150);
  const mobileOverflow = await cdp.evalJson(
    `document.documentElement.scrollWidth - document.documentElement.clientWidth`,
  );

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(150);
  const desktopOverflow = await cdp.evalJson(
    `document.documentElement.scrollWidth - document.documentElement.clientWidth`,
  );

  // 6. Wait briefly for Service Worker activation & test true Offline Mode reload
  const swActivated = await cdp.evalJson(`(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(r => setTimeout(() => r(null), 6000)),
    ]);
    return Boolean(reg && reg.active);
  })()`);

  let offlineReady = false;
  let offlineInferenceOk = false;
  if (swActivated) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await cdp.send('Page.reload', { ignoreCache: false });
    await openDiagnosticsBench(cdp);
    const offStart = Date.now();
    while (Date.now() - offStart < 20_000) {
      const text = await cdp.evalJson(`document.body?.innerText || ''`);
      if (text.includes('YAMNet WASM Ready')) {
        offlineReady = true;
        break;
      }
      await sleep(250);
    }
    if (offlineReady) {
      await cdp.evalJson(`document.querySelector('[data-testid="run-selftest-btn"]').click()`);
      const infStart = Date.now();
      while (Date.now() - infStart < 20_000) {
        const scoreText = await cdp.evalJson(
          `document.querySelector('[data-testid="selftest-score"]')?.textContent || ''`,
        );
        if (scoreText.includes('8 / 8')) {
          offlineInferenceOk = true;
          break;
        }
        await sleep(200);
      }
    }
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }

  // 7. Live Microphone Pipeline End-to-End (MicStreamManager + AudioWorklet + DspWindowTracker + Hard-Mute)
  const knockWav = join(tempProfile, 'live-knock-48k.wav');
  const ringWav = join(tempProfile, 'live-doorbell-48k.wav');
  const typingWav = join(tempProfile, 'live-typing-48k.wav');
  make48kKnockWav(knockWav);
  make48kDoorbellWav(ringWav);
  make48kTypingWav(typingWav);

  const liveKnock = await runLiveMicProbe({
    browserBin,
    previewUrl: PREVIEW_URL,
    wavPath: knockWav,
    profileDir: join(tempProfile, 'mic-knock-profile'),
    waitMs: 3800,
  });
  const liveRing = await runLiveMicProbe({
    browserBin,
    previewUrl: PREVIEW_URL,
    wavPath: ringWav,
    profileDir: join(tempProfile, 'mic-ring-profile'),
    waitMs: 3200,
  });
  const liveTyping = await runLiveMicProbe({
    browserBin,
    previewUrl: PREVIEW_URL,
    wavPath: typingWav,
    profileDir: join(tempProfile, 'mic-typing-profile'),
    waitMs: 3200,
  });

  const liveKnockOk =
    liveKnock.armed &&
    liveKnock.disarmedCleanly &&
    liveKnock.errors.length === 0 &&
    liveKnock.entries.includes('Door Knock');
  const liveRingOk =
    liveRing.armed &&
    liveRing.disarmedCleanly &&
    liveRing.errors.length === 0 &&
    liveRing.entries.includes('Doorbell & Ring') &&
    !liveRing.entries.includes('Alarm & Beep');
  const liveTypingOk =
    liveTyping.armed &&
    liveTyping.disarmedCleanly &&
    liveTyping.errors.length === 0 &&
    liveTyping.entries.length === 0;

  const avgLatencyMatch = report.latency.match(/([\d.]+)\s*ms/);
  const avgLatencyMs = avgLatencyMatch ? Number(avgLatencyMatch[1]) : Number.POSITIVE_INFINITY;
  const latencyBudgetOk = Number.isFinite(avgLatencyMs) && avgLatencyMs < 25;

  console.log('\n[verify] Privacy, Live Mic & PWA Checks:');
  console.log(`  External Network Requests: ${externalRequests.length} (expected 0)`);
  console.log(`  Local /models/ Requests:   ${modelRequests.length}`);
  console.log(`  Web Worker Active:         ${workerActive}`);
  console.log(`  Worker Avg Inference <25ms:${latencyBudgetOk} (${avgLatencyMs} ms)`);
  console.log(`  Audio File Probe (.wav):   ${fileProbeOk}`);
  console.log(`  Live Mic 48kHz Knock:      ${liveKnockOk} (entries=${JSON.stringify(liveKnock.entries)}, hardMute=${liveKnock.disarmedCleanly})`);
  console.log(`  Live Mic 48kHz Doorbell:   ${liveRingOk} (entries=${JSON.stringify(liveRing.entries)}, noFalseAlarm=${!liveRing.entries.includes('Alarm & Beep')})`);
  console.log(`  Live Mic 48kHz Typing:     ${liveTypingOk} (entries=${JSON.stringify(liveTyping.entries)}, hardMute=${liveTyping.disarmedCleanly})`);
  console.log(`  Mobile 360px Overflow:     ${mobileOverflow} px`);
  console.log(`  Desktop 1280px Overflow:   ${desktopOverflow} px`);
  console.log(`  Service Worker Activated:  ${swActivated}`);
  console.log(`  Offline Reload YAMNet OK:  ${offlineReady}`);
  console.log(`  Offline 8/8 Inference OK:  ${offlineInferenceOk}`);
  console.log(`  Console Errors:            ${consoleErrors.length}`);
  console.log(`  Page Exceptions:           ${pageExceptions.length}`);

  if (consoleErrors.length > 0) console.error('Console errors:', consoleErrors);
  if (pageExceptions.length > 0) console.error('Page exceptions:', pageExceptions);
  if (externalRequests.length > 0) console.error('External requests:', externalRequests);
  if (liveKnock.errors.length > 0) console.error('Live knock mic errors:', liveKnock.errors);
  if (liveRing.errors.length > 0) console.error('Live ring mic errors:', liveRing.errors);
  if (liveTyping.errors.length > 0) console.error('Live typing mic errors:', liveTyping.errors);

  const allPassed = report.rows.length === 8 && report.rows.every((r) => r.passed);
  const ok =
    allPassed &&
    workerActive &&
    latencyBudgetOk &&
    fileProbeOk &&
    liveKnockOk &&
    liveRingOk &&
    liveTypingOk &&
    externalRequests.length === 0 &&
    mobileOverflow <= 0 &&
    desktopOverflow <= 0 &&
    consoleErrors.length === 0 &&
    pageExceptions.length === 0 &&
    offlineReady &&
    offlineInferenceOk;

  if (!ok) {
    console.error('\n[verify] VERDICT: NOT VERIFIED');
    process.exitCode = 1;
  } else {
    console.log('\n[verify] VERDICT: VERIFIED (Real MediaPipe YAMNet WASM + Offline PWA)');
  }
} finally {
  cdp?.close();
  const waitExit = (proc) =>
    !proc || proc.killed || proc.exitCode !== null
      ? Promise.resolve()
      : new Promise((r) => {
          const t = setTimeout(r, 1500);
          proc.once('exit', () => {
            clearTimeout(t);
            r();
          });
          proc.kill('SIGTERM');
        });
  await Promise.all([waitExit(browserProc), waitExit(previewProc)]);
  rmSync(tempProfile, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
}
