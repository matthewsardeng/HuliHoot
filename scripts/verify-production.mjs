import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const projectRoot = resolve(__dirname, '..');
const distDir = join(projectRoot, 'dist');
const proofDir = join(projectRoot, '.tmp-verify');

if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist/index.html not found. Run pnpm build first.');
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
  console.error('No Chromium-based browser found for production verification.');
  process.exit(1);
}

const PREVIEW_PORT = 4181;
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
      // retry until preview server listens
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function pollUntil(fn, timeoutMs = 10_000, intervalMs = 120, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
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
      // ignore close errors during teardown
    }
  }
}

async function capturePng(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const outPath = join(proofDir, filename);
  writeFileSync(outPath, Buffer.from(data, 'base64'));
  return outPath;
}

async function dispatchKey(cdp, key, code, windowsVirtualKeyCode) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode: windowsVirtualKeyCode,
  });
}

async function getHorizontalOverflow(cdp) {
  return cdp.evalJson(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
}

async function runAntiSlopAudit(cdp, surfaceName) {
  return cdp.evalJson(`(() => {
    const gradientHits = [];
    const capsHits = [];
    const gradientRe = /(linear-gradient|radial-gradient|conic-gradient|repeating-)/i;
    const isVisible = (el) => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    for (const el of document.querySelectorAll('*')) {
      if (!isVisible(el)) continue;
      const bg = getComputedStyle(el).backgroundImage;
      if (bg && bg !== 'none' && gradientRe.test(bg)) {
        gradientHits.push({ surface: ${JSON.stringify(surfaceName)}, tag: el.tagName, bg: bg.slice(0, 80) });
      }
    }

    for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6, legend, summary')) {
      if (!isVisible(el)) continue;
      const style = getComputedStyle(el);
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      const asciiLetters = (text.match(/[A-Za-z]/g) || []).length;
      if (style.textTransform === 'uppercase') {
        capsHits.push({ surface: ${JSON.stringify(surfaceName)}, tag: el.tagName, text, reason: 'text-transform:uppercase' });
      } else if (asciiLetters >= 4 && text === text.toUpperCase()) {
        capsHits.push({ surface: ${JSON.stringify(surfaceName)}, tag: el.tagName, text, reason: 'all-caps-text' });
      }
    }

    return { gradientHits, capsHits };
  })()`);
}

async function openSheetByButton(cdp, ariaLabel) {
  const clicked = await cdp.evalJson(`(() => {
    const btn = document.querySelector('button[aria-label=${JSON.stringify(ariaLabel)}]');
    if (!btn) return false;
    btn.focus();
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Button not found: ${ariaLabel}`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('dialog.hoot-sheet[open]'))`),
    5_000,
    80,
    `${ariaLabel} sheet open`,
  );
  await sleep(360);
}

async function waitForSheetClosed(cdp) {
  await pollUntil(
    () => cdp.evalJson(`!document.querySelector('dialog.hoot-sheet[open]')`),
    5_000,
    80,
    'sheet close',
  );
}

async function openDiagnosticsAndRunSelfTest(cdp, timeoutMs = 25_000) {
  await pollUntil(
    () =>
      cdp.evalJson(`(() => {
        const details = document.querySelector('details.hoot-disclosure');
        if (details) {
          if (!details.open) {
            const summary = details.querySelector('summary');
            if (summary) summary.click();
          }
          return Boolean(details.open);
        }
        const btn = document.querySelector('button[aria-label="Room tuning"]');
        if (btn) btn.click();
        return false;
      })()`),
    10_000,
    120,
    'Diagnostics disclosure open',
  );

  await pollUntil(
    async () => {
      const text = await cdp.evalJson(`document.body?.innerText || ''`);
      if (text.includes('Model Load Failed')) {
        throw new Error(`YAMNet model failed to load: ${text.slice(0, 400)}`);
      }
      return text.includes('YAMNet WASM Ready');
    },
    timeoutMs,
    200,
    'YAMNet WASM Ready',
  );

  const workerStatus = await cdp.evalJson(
    `document.querySelector('[data-testid="worker-status"]')?.textContent?.trim() || ''`,
  );
  const clicked = await cdp.evalJson(`(() => {
    const btn = document.querySelector('[data-testid="run-selftest-btn"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error('run-selftest-btn not found');

  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('[data-testid="selftest-results"]'))`),
    timeoutMs,
    200,
    'selftest-results',
  );

  const report = await cdp.evalJson(`(() => {
    const score = document.querySelector('[data-testid="selftest-score"]')?.textContent?.trim() || '';
    const latency = document.querySelector('[data-testid="selftest-latency"]')?.textContent?.trim() || '';
    const rows = Array.from(document.querySelectorAll('[data-testid^="selftest-row-"]')).map((tr) => ({
      id: tr.getAttribute('data-testid'),
      passed: Boolean(tr.querySelector('[aria-label="Passed"]')),
    }));
    return { score, latency, rows };
  })()`);

  const latencyMatch = report.latency.match(/([\d.]+)\s*ms/);
  const avgLatencyMs = latencyMatch ? Number(latencyMatch[1]) : Number.POSITIVE_INFINITY;
  const passedCount = report.rows.filter((r) => r.passed).length;

  return {
    workerStatus,
    workerActive: workerStatus.includes('Web Worker (Off-Thread)'),
    score: report.score,
    latency: report.latency,
    avgLatencyMs,
    passedCount,
    totalCount: report.rows.length,
  };
}

function auditSupabaseMigration() {
  const migrationPath = join(projectRoot, 'supabase', 'migrations', '001_hoot_privacy_schema.sql');
  const sql = readFileSync(migrationPath, 'utf8');
  const normalized = sql.toLowerCase();
  const issues = [];

  const tables = ['user_preferences', 'alert_logs', 'custom_sound_vectors'];
  for (const table of tables) {
    if (!new RegExp(`alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security`, 'i').test(sql)) {
      issues.push(`Missing RLS enable for ${table}`);
    }
    if (!new RegExp(`revoke\\s+all\\s+on\\s+public\\.${table}\\s+from\\s+public\\s*,\\s*anon`, 'i').test(sql)) {
      issues.push(`Missing revoke from public, anon for ${table}`);
    }
    for (const op of ['select', 'insert', 'update', 'delete']) {
      const clause =
        op === 'insert'
          ? `with\\s+check\\s*\\(\\s*\\(\\s*select\\s+auth\\.uid\\(\\)\\s*\\)\\s*=\\s*user_id\\s*\\)`
          : `using\\s*\\(\\s*\\(\\s*select\\s+auth\\.uid\\(\\)\\s*\\)\\s*=\\s*user_id\\s*\\)`;
      const policyRe = new RegExp(
        `create\\s+policy\\s+"[^"]+"\\s+on\\s+public\\.${table}\\s+for\\s+${op}\\s+to\\s+authenticated\\s+${clause}`,
        'i',
      );
      if (!policyRe.test(sql)) {
        issues.push(`Missing ${op} authenticated policy for ${table}`);
      }
    }
  }

  if (!/check\s*\(\s*array_length\(\s*vector_32\s*,\s*1\s*\)\s*=\s*32\s*\)/i.test(sql)) {
    issues.push('Missing array_length(vector_32, 1) = 32 check constraint');
  }

  const fnMatch = sql.match(/create\s+or\s+replace\s+function\s+public\.delete_my_account\s*\(\s*\)[\s\S]*?\$\$;/i);
  if (!fnMatch) {
    issues.push('Missing public.delete_my_account() function');
  } else {
    const fnBody = fnMatch[0];
    if (!/security\s+definer/i.test(fnBody)) issues.push('delete_my_account missing security definer');
    if (!/set\s+search_path\s*=\s*''/i.test(fnBody)) issues.push('delete_my_account missing set search_path = \'\'');
    if (!/auth\.uid\(\)/i.test(fnBody) || !/is\s+null/i.test(fnBody)) {
      issues.push('delete_my_account missing auth.uid() null guard');
    }
  }

  if (!/revoke\s+all\s+on\s+function\s+public\.delete_my_account\(\)\s+from\s+public\s*,\s*anon/i.test(sql)) {
    issues.push('Missing revoke on delete_my_account() from public, anon');
  }
  if (!/grant\s+execute\s+on\s+function\s+public\.delete_my_account\(\)\s+to\s+authenticated/i.test(sql)) {
    issues.push('Missing grant execute on delete_my_account() to authenticated');
  }

  const createBlocks = normalized.match(/create\s+table[\s\S]*?\);/g) || [];
  const forbiddenCols = ['raw_audio', 'audio_blob', 'transcript', 'recording', 'pcm_bytes', 'wav_data'];
  for (const block of createBlocks) {
    for (const col of forbiddenCols) {
      if (new RegExp(`\\b${col}\\b`).test(block)) {
        issues.push(`Forbidden column "${col}" found in create table block`);
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

mkdirSync(proofDir, { recursive: true });
const tempProfile = mkdtempSync(join(tmpdir(), 'hoot-prod-verify-'));
let previewProc = null;
let browserProc = null;
let cdp = null;

const checks = [];
const screenshots = [];
const antiSlopViolations = [];

function recordCheck(id, name, passed, detail) {
  checks.push({ id, name, passed, detail });
}

try {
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
  console.log(`[verify:prod] Preview server ready at ${PREVIEW_URL}`);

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
  const consoleErrors = [];
  const pageExceptions = [];

  cdp.on('Network.requestWillBeSent', (params) => {
    const url = params.request.url;
    if (url.startsWith('http://') || url.startsWith('https://')) {
      const host = new URL(url).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') {
        externalRequests.push(url);
      }
    }
  });

  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (text.startsWith('INFO: Created TensorFlow Lite')) return;
      consoleErrors.push(text);
    }
  });

  cdp.on('Runtime.exceptionThrown', (params) => {
    pageExceptions.push(params.exceptionDetails?.exception?.description || 'Unknown exception');
  });

  // Check 1: Desktop (1280x800) layout, Anti-Slop audit, & Theme toggle
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', { url: PREVIEW_URL });
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('#hoot-listen-title'))`), 10_000, 100, '#hoot-listen-title');
  await sleep(200);

  const desktopOverflow = await getHorizontalOverflow(cdp);
  screenshots.push(await capturePng(cdp, 'desktop-1280-light.png'));

  const mainSlop = await runAntiSlopAudit(cdp, 'main');
  antiSlopViolations.push(...mainSlop.gradientHits, ...mainSlop.capsHits);

  await cdp.evalJson(`document.querySelector('button[aria-label*="Switch to"]')?.click()`);
  await sleep(180);
  const darkTheme = await cdp.evalJson(`document.documentElement.getAttribute('data-theme')`);
  screenshots.push(await capturePng(cdp, 'desktop-1280-dark.png'));

  // Check 2: Keyboard Tab traversal + visible focus rings + Escape dismissal
  await cdp.evalJson(`(document.activeElement instanceof HTMLElement) && document.activeElement.blur()`);
  const visitedFocus = new Map();
  const focusFailures = [];
  for (let i = 0; i < 10; i++) {
    await dispatchKey(cdp, 'Tab', 'Tab', 9);
    await sleep(40);
    const info = await cdp.evalJson(`(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      const style = getComputedStyle(el);
      const selfRing = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2;
      const choice = el.closest('.hoot-choice');
      const choiceStyle = choice ? getComputedStyle(choice) : null;
      const choiceRing = Boolean(
        choiceStyle && choiceStyle.outlineStyle !== 'none' && Number.parseFloat(choiceStyle.outlineWidth) >= 2,
      );
      const key = [
        el.tagName,
        el.id || '',
        el.getAttribute('aria-label') || '',
        (el.textContent || '').trim().slice(0, 30),
      ].join('|');
      return {
        key,
        focusVisible: el.matches(':focus-visible'),
        hasRing: selfRing || choiceRing,
      };
    })()`);
    if (info) {
      visitedFocus.set(info.key, info);
      if (!info.focusVisible || !info.hasRing) {
        focusFailures.push(info);
      }
    }
  }

  await openSheetByButton(cdp, 'Room tuning');
  const tuningSlop = await runAntiSlopAudit(cdp, 'tuning-sheet');
  antiSlopViolations.push(...tuningSlop.gradientHits, ...tuningSlop.capsHits);
  screenshots.push(await capturePng(cdp, 'desktop-1280-tuning-sheet.png'));
  const tuningOverflow = await getHorizontalOverflow(cdp);

  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await waitForSheetClosed(cdp);
  const focusReturnedToTuning = await cdp.evalJson(
    `document.activeElement?.getAttribute('aria-label') === 'Room tuning'`,
  );

  const check2Ok =
    visitedFocus.size >= 6 &&
    focusFailures.length === 0 &&
    tuningOverflow <= 0 &&
    focusReturnedToTuning;
  recordCheck(
    2,
    'Keyboard Tab traversal + focus rings + Escape dismissal',
    check2Ok,
    `distinct=${visitedFocus.size}, failures=${focusFailures.length}, tuningOverflow=${tuningOverflow}px, focusReturned=${focusReturnedToTuning}`,
  );

  // Check 3: Account & Privacy Sheet + Guest Mode Export + IndexedDB Persistence Across Reload
  await openSheetByButton(cdp, 'Account and privacy');
  const accountSlop = await runAntiSlopAudit(cdp, 'account-sheet');
  antiSlopViolations.push(...accountSlop.gradientHits, ...accountSlop.capsHits);
  screenshots.push(await capturePng(cdp, 'desktop-1280-account-sheet.png'));
  const accountOverflow = await getHorizontalOverflow(cdp);
  const guestModeTextOk = await cdp.evalJson(
    `Boolean(document.querySelector('dialog.hoot-sheet[open]')?.innerText.includes('Sync is not set up'))`,
  );

  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('dialog.hoot-sheet[open] button'));
    const btn = buttons.find((b) => b.textContent?.includes('Download my data'));
    btn?.click();
  })()`);
  const exportSavedOk = await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('dialog.hoot-sheet[open]')?.innerText.includes('Saved as hoot-data.json.'))`),
    5_000,
    100,
    'Saved as hoot-data.json.',
  ).catch(() => false);

  await cdp.evalJson(`document.querySelector('dialog.hoot-sheet[open] button[aria-label="Close"]')?.click()`);
  await waitForSheetClosed(cdp);

  await openSheetByButton(cdp, 'Room tuning');
  await cdp.evalJson(`document.querySelector('input[name="hoot-room-type"][value="fan_ac"]')?.click()`);
  await sleep(100);
  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('dialog.hoot-sheet[open] .hoot-button-grid button'));
    const btn = buttons.find((b) => b.textContent?.includes('Doorbell or ringing'));
    btn?.click();
  })()`);
  await waitForSheetClosed(cdp);
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('.hoot-alert-card'))`), 5_000, 80, 'active alert card');

  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-alert-card button'));
    const btn = buttons.find((b) => b.textContent?.trim() === 'False alarm');
    btn?.click();
  })()`);
  await sleep(450);

  await cdp.send('Page.reload', { ignoreCache: false });
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('#hoot-recent-list'))`), 10_000, 100, '#hoot-recent-list');
  const persistedRecent = await cdp.evalJson(`(() => {
    const text = document.querySelector('#hoot-recent-list')?.innerText || '';
    return text.includes('Doorbell or ringing') && text.includes('false alarm');
  })()`);

  await openSheetByButton(cdp, 'Room tuning');
  const fanAcPersisted = await cdp.evalJson(
    `Boolean(document.querySelector('input[name="hoot-room-type"][value="fan_ac"]')?.checked)`,
  );
  await cdp.evalJson(`document.querySelector('dialog.hoot-sheet[open] button[aria-label="Close"]')?.click()`);
  await waitForSheetClosed(cdp);

  const idbAudit = await cdp.evalJson(`(async () => {
    const forbidden = new Set(['rawAudio', 'audioBlob', 'pcm', 'samples', 'transcript', 'waveform']);
    const hits = [];
    const scan = (val, path) => {
      if (!val || typeof val !== 'object') return;
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) scan(val[i], path + '[' + i + ']');
        return;
      }
      for (const [k, v] of Object.entries(val)) {
        if (forbidden.has(k)) hits.push(path + '.' + k);
        scan(v, path + '.' + k);
      }
    };
    const db = await new Promise((resolveDb, rejectDb) => {
      const req = indexedDB.open('hoot-local-db');
      req.onsuccess = () => resolveDb(req.result);
      req.onerror = () => rejectDb(req.error);
    });
    const stores = ['preferences', 'custom_vectors', 'alerts'];
    const counts = {};
    for (const storeName of stores) {
      if (!db.objectStoreNames.contains(storeName)) {
        counts[storeName] = -1;
        continue;
      }
      const records = await new Promise((resolveRec, rejectRec) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolveRec(req.result || []);
        req.onerror = () => rejectRec(req.error);
      });
      counts[storeName] = records.length;
      scan(records, storeName);
    }
    db.close();
    return { counts, hits };
  })()`);

  const check3Ok =
    accountOverflow <= 0 &&
    guestModeTextOk &&
    exportSavedOk &&
    persistedRecent &&
    fanAcPersisted &&
    idbAudit.hits.length === 0 &&
    idbAudit.counts.preferences > 0 &&
    idbAudit.counts.alerts > 0;
  recordCheck(
    3,
    'Account & Privacy Sheet + Guest export + IndexedDB persistence',
    check3Ok,
    `guestText=${guestModeTextOk}, export=${exportSavedOk}, recentPersisted=${persistedRecent}, fanAc=${fanAcPersisted}, idbCounts=${JSON.stringify(idbAudit.counts)}, forbiddenKeys=${idbAudit.hits.length}`,
  );

  // Check 4: prefers-reduced-motion: reduce + Seizure-Safe Alert Glow
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await sleep(100);
  const reducedMotionState = await cdp.evalJson(`({
    matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    durationPress: getComputedStyle(document.documentElement).getPropertyValue('--duration-press').trim(),
  })`);

  await openSheetByButton(cdp, 'Room tuning');
  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('dialog.hoot-sheet[open] .hoot-button-grid button'));
    const btn = buttons.find((b) => b.textContent?.includes('Door knock'));
    btn?.click();
  })()`);
  await waitForSheetClosed(cdp);
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('.hoot-edge-glow'))`), 5_000, 80, '.hoot-edge-glow');

  const motionCheck = await cdp.evalJson(`(() => {
    const glow = document.querySelector('.hoot-edge-glow');
    const fade = document.querySelector('.hoot-fade-in');
    const glowStyle = glow ? getComputedStyle(glow) : null;
    const fadeStyle = fade ? getComputedStyle(fade) : null;
    return {
      glowExists: Boolean(glow),
      glowAnimName: glowStyle?.animationName || '',
      glowAnimDur: glowStyle ? Number.parseFloat(glowStyle.animationDuration) : -1,
      fadeExists: Boolean(fade),
      fadeAnimName: fadeStyle?.animationName || '',
    };
  })()`);

  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });

  const check4Ok =
    reducedMotionState.matches === true &&
    reducedMotionState.durationPress === '0ms' &&
    motionCheck.glowExists &&
    (motionCheck.glowAnimName === 'none' || motionCheck.glowAnimDur <= 0.001) &&
    motionCheck.fadeExists &&
    motionCheck.fadeAnimName === 'none';
  recordCheck(
    4,
    'prefers-reduced-motion + seizure-safe alert glow',
    check4Ok,
    `matches=${reducedMotionState.matches}, durationPress=${reducedMotionState.durationPress}, glowAnim=${motionCheck.glowAnimName}/${motionCheck.glowAnimDur}s, fadeAnim=${motionCheck.fadeAnimName}`,
  );

  // Check 5: Mobile (360x800, DPR 2, mobile: true) layout + Touch Targets + OLED Desk Standby
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 800,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(180);
  const mobileOverflow = await getHorizontalOverflow(cdp);
  screenshots.push(await capturePng(cdp, 'mobile-360-main.png'));

  const touchTargets = await cdp.evalJson(`(() => {
    const failures = [];
    const buttons = Array.from(document.querySelectorAll('header button, main button'));
    for (const btn of buttons) {
      const style = getComputedStyle(btn);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const isIcon = btn.classList.contains('hoot-icon-btn');
      const ok = isIcon ? Math.min(rect.width, rect.height) >= 44 : rect.height >= 44;
      if (!ok) {
        failures.push({
          label: btn.getAttribute('aria-label') || btn.textContent?.trim() || 'button',
          w: Math.round(rect.width * 10) / 10,
          h: Math.round(rect.height * 10) / 10,
        });
      }
    }
    return { checked: buttons.length, failures };
  })()`);

  await cdp.evalJson(`document.querySelector('button[aria-label="Desk standby screen"]')?.click()`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('[role="dialog"][aria-label="Desk standby"]'))`),
    5_000,
    80,
    'Desk standby dialog',
  );
  await sleep(150);

  const standbyAttr = await cdp.evalJson(`document.documentElement.getAttribute('data-standby')`);
  const standbyOverflow = await getHorizontalOverflow(cdp);
  const standbySlop = await runAntiSlopAudit(cdp, 'desk-standby');
  antiSlopViolations.push(...standbySlop.gradientHits, ...standbySlop.capsHits);
  screenshots.push(await capturePng(cdp, 'mobile-360-standby-alert.png'));

  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await pollUntil(
    () => cdp.evalJson(`!document.documentElement.hasAttribute('data-standby')`),
    5_000,
    80,
    'standby cleared',
  );
  const standbyCleared = await cdp.evalJson(
    `!document.documentElement.hasAttribute('data-standby') && !document.querySelector('[role="dialog"][aria-label="Desk standby"]')`,
  );

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(150);

  // Finalize Check 1 now that all 4 surfaces (main, tuning, account, standby) were audited before Diagnostics
  const check1Ok =
    desktopOverflow <= 0 &&
    darkTheme === 'dark' &&
    antiSlopViolations.length === 0;
  checks.unshift({
    id: 1,
    name: 'Desktop 1280x800 layout, Anti-Slop audit, & Theme toggle',
    passed: check1Ok,
    detail: `overflow=${desktopOverflow}px, darkTheme=${darkTheme}, antiSlopViolations=${antiSlopViolations.length}`,
  });

  const check5Ok =
    mobileOverflow <= 0 &&
    touchTargets.failures.length === 0 &&
    standbyAttr === 'true' &&
    standbyOverflow <= 0 &&
    standbyCleared;
  recordCheck(
    5,
    'Mobile 360x800 layout + touch targets + OLED Desk Standby',
    check5Ok,
    `mobileOverflow=${mobileOverflow}px, touchFailures=${touchTargets.failures.length}/${touchTargets.checked}, standbyAttr=${standbyAttr}, standbyOverflow=${standbyOverflow}px, cleared=${standbyCleared}`,
  );

  // Check 6: Real Web Worker 8/8 YAMNet WASM Inference
  const onlineTest = await openDiagnosticsAndRunSelfTest(cdp);
  const check6Ok =
    onlineTest.workerActive &&
    onlineTest.passedCount === 8 &&
    onlineTest.totalCount === 8 &&
    onlineTest.score.includes('8 / 8') &&
    Number.isFinite(onlineTest.avgLatencyMs) &&
    onlineTest.avgLatencyMs < 25;
  recordCheck(
    6,
    'Real Web Worker 8/8 YAMNet WASM inference',
    check6Ok,
    `worker=${onlineTest.workerActive}, score="${onlineTest.score}", latency="${onlineTest.latency}"`,
  );

  // Check 7: PWA Manifest / Icons + Airplane Mode Cold Reload + Offline 8/8 Inference
  const manifestRes = await fetch(`${PREVIEW_URL}/manifest.webmanifest`);
  const manifestJson = manifestRes.ok ? await manifestRes.json() : null;
  const expectedIcons = ['icon-192.png', 'icon-512.png', 'icon-maskable.png'];
  const iconStatuses = [];
  if (manifestJson && Array.isArray(manifestJson.icons)) {
    for (const icon of manifestJson.icons) {
      const iconUrl = new URL(icon.src, PREVIEW_URL).toString();
      const res = await fetch(iconUrl);
      iconStatuses.push({ src: icon.src, status: res.status });
    }
  }
  const manifestIconsOk =
    manifestRes.status === 200 &&
    manifestJson !== null &&
    expectedIcons.every((name) => iconStatuses.some((i) => i.src.endsWith(name) && i.status === 200));

  const swReady = await cdp.evalJson(`(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 8000)),
    ]);
    return Boolean(reg && reg.active);
  })()`);

  let offlineRendered = false;
  let offlineTest = null;
  if (swReady) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    try {
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await sleep(200);
      await cdp.send('Page.navigate', { url: PREVIEW_URL });
      await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('#hoot-listen-title'))`), 15_000, 150, 'offline #hoot-listen-title');
      offlineRendered = true;
      await sleep(200);
      screenshots.push(await capturePng(cdp, 'offline-cold-reload.png'));
      offlineTest = await openDiagnosticsAndRunSelfTest(cdp, 25_000);
    } finally {
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    }
  }

  const check7Ok =
    manifestIconsOk &&
    swReady &&
    offlineRendered &&
    Boolean(offlineTest?.workerActive) &&
    offlineTest?.passedCount === 8 &&
    offlineTest?.totalCount === 8 &&
    Boolean(offlineTest?.score.includes('8 / 8'));
  recordCheck(
    7,
    'PWA Manifest/Icons + Airplane Mode cold reload + Offline 8/8 inference',
    check7Ok,
    `manifestIcons=${manifestIconsOk}, swReady=${swReady}, offlineRendered=${offlineRendered}, offlineWorker=${Boolean(offlineTest?.workerActive)}, offlineScore="${offlineTest?.score || 'n/a'}"`,
  );

  // Check 8: Guest Mode Privacy + Error-Free Runtime
  const check8Ok =
    externalRequests.length === 0 &&
    consoleErrors.length === 0 &&
    pageExceptions.length === 0;
  recordCheck(
    8,
    'Guest Mode Privacy + Error-Free Runtime',
    check8Ok,
    `externalRequests=${externalRequests.length}, consoleErrors=${consoleErrors.length}, pageExceptions=${pageExceptions.length}`,
  );

  // Check 9: Supabase RLS & Privacy Migration Static Audit
  const rlsAudit = auditSupabaseMigration();
  recordCheck(
    9,
    'Supabase RLS & Privacy Migration static audit',
    rlsAudit.ok,
    rlsAudit.ok ? 'RLS, revokes, authenticated policies, vector_32=32, delete_my_account(), 0 forbidden columns' : rlsAudit.issues.join('; '),
  );

  console.log('\n[verify:prod] Production Verification Summary:');
  for (const c of checks) {
    console.log(`  [${c.passed ? 'PASS' : 'FAIL'}] Check ${c.id}: ${c.name} — ${c.detail}`);
  }
  console.log('\n[verify:prod] Saved Proof Screenshots:');
  for (const shot of screenshots) {
    console.log(`  ${shot}`);
  }

  if (antiSlopViolations.length > 0) console.error('Anti-Slop violations:', antiSlopViolations);
  if (focusFailures.length > 0) console.error('Focus ring failures:', focusFailures);
  if (touchTargets.failures.length > 0) console.error('Touch target failures:', touchTargets.failures);
  if (externalRequests.length > 0) console.error('External requests:', externalRequests);
  if (consoleErrors.length > 0) console.error('Console errors:', consoleErrors);
  if (pageExceptions.length > 0) console.error('Page exceptions:', pageExceptions);

  const allPassed = checks.length === 9 && checks.every((c) => c.passed);
  if (!allPassed) {
    console.error('\n[verify:prod] VERDICT: NOT VERIFIED');
    process.exitCode = 1;
  } else {
    console.log('\n[verify:prod] VERDICT: VERIFIED');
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
