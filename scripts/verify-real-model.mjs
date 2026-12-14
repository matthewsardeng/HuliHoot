import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

  // 3. Open Hoot Model Bench
  await cdp.send('Page.navigate', { url: PREVIEW_URL });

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
  console.log(`[verify] Real Model Initialized: ${loadLine}`);

  // 4. Trigger the 6-Case Real YAMNet Self-Test in the real browser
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
    throw new Error('Timed out waiting for 6-case YAMNet self-test results');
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
  if (swActivated) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await cdp.send('Page.reload', { ignoreCache: false });
    const offStart = Date.now();
    while (Date.now() - offStart < 20_000) {
      const text = await cdp.evalJson(`document.body?.innerText || ''`);
      if (text.includes('YAMNet WASM Ready')) {
        offlineReady = true;
        break;
      }
      await sleep(250);
    }
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }

  console.log('\n[verify] Privacy & PWA Checks:');
  console.log(`  External Network Requests: ${externalRequests.length} (expected 0)`);
  console.log(`  Local /models/ Requests:   ${modelRequests.length}`);
  console.log(`  Mobile 360px Overflow:     ${mobileOverflow} px`);
  console.log(`  Desktop 1280px Overflow:   ${desktopOverflow} px`);
  console.log(`  Service Worker Activated:  ${swActivated}`);
  console.log(`  Offline Reload YAMNet OK:  ${offlineReady}`);
  console.log(`  Console Errors:            ${consoleErrors.length}`);
  console.log(`  Page Exceptions:           ${pageExceptions.length}`);

  if (consoleErrors.length > 0) console.error('Console errors:', consoleErrors);
  if (pageExceptions.length > 0) console.error('Page exceptions:', pageExceptions);
  if (externalRequests.length > 0) console.error('External requests:', externalRequests);

  const allPassed = report.rows.every((r) => r.passed);
  const ok =
    allPassed &&
    externalRequests.length === 0 &&
    mobileOverflow <= 0 &&
    desktopOverflow <= 0 &&
    consoleErrors.length === 0 &&
    pageExceptions.length === 0 &&
    offlineReady;

  if (!ok) {
    console.error('\n[verify] VERDICT: NOT VERIFIED');
    process.exitCode = 1;
  } else {
    console.log('\n[verify] VERDICT: VERIFIED (Real MediaPipe YAMNet WASM + Offline PWA)');
  }
} finally {
  cdp?.close();
  if (browserProc && !browserProc.killed) browserProc.kill('SIGTERM');
  if (previewProc && !previewProc.killed) previewProc.kill('SIGTERM');
  rmSync(tempProfile, { recursive: true, force: true });
}
