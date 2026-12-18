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
const BENCH_URL = `${PREVIEW_URL}/?bench=1`;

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

async function auditProfileRail(cdp) {
  return cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('[aria-label="Switch listening profile"] button'));
    const vw = document.documentElement.clientWidth;
    const rects = buttons.map((b) => {
      const r = b.getBoundingClientRect();
      return {
        label: (b.textContent || '').trim(),
        top: Math.round(r.top * 10) / 10,
        left: Math.round(r.left * 10) / 10,
        right: Math.round(r.right * 10) / 10,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
      };
    });
    const tops = rects.map((r) => r.top);
    const singleRow = rects.length === 5 && Math.max(...tops) - Math.min(...tops) <= 2;
    const clipped = rects.some((r) => r.left < 0 || r.right > vw + 0.5);
    const minW = rects.length ? Math.min(...rects.map((r) => r.width)) : 0;
    const minH = rects.length ? Math.min(...rects.map((r) => r.height)) : 0;
    return { count: rects.length, singleRow, clipped, minW, minH, rects };
  })()`);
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

async function openSheetBySelector(cdp, selector, label) {
  const clicked = await cdp.evalJson(`(() => {
    const btn = document.querySelector(${JSON.stringify(selector)});
    if (!btn) return false;
    btn.focus();
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Button not found: ${label} (${selector})`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('.hoot-sheet[role="dialog"]'))`),
    5_000,
    80,
    `${label} sheet open`,
  );
  await sleep(360);
}

async function closeOpenSheet(cdp) {
  await cdp.evalJson(`document.querySelector('.hoot-sheet[role="dialog"] button[aria-label="Close"]')?.click()`);
  await waitForSheetClosed(cdp);
}

async function waitForSheetClosed(cdp) {
  await pollUntil(
    () => cdp.evalJson(`!document.querySelector('.hoot-sheet[role="dialog"]')`),
    5_000,
    80,
    'sheet close',
  );
  await sleep(120);
}

async function runBenchSelfTest(cdp, timeoutMs = 30_000) {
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
    'YAMNet WASM Ready on ?bench=1',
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
  if (!clicked) throw new Error('run-selftest-btn not found on ?bench=1');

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

function auditSupabaseMigrations() {
  const m1Path = join(projectRoot, 'supabase', 'migrations', '001_hoot_privacy_schema.sql');
  const m2Path = join(projectRoot, 'supabase', 'migrations', '002_hoot_v2_customization.sql');
  const issues = [];

  if (!existsSync(m1Path)) issues.push('Missing 001_hoot_privacy_schema.sql');
  if (!existsSync(m2Path)) issues.push('Missing 002_hoot_v2_customization.sql');
  if (issues.length > 0) return { ok: false, issues };

  const sql1 = readFileSync(m1Path, 'utf8');
  const sql2 = readFileSync(m2Path, 'utf8');
  const combinedNorm = `${sql1}\n${sql2}`.toLowerCase();

  const tables = ['user_preferences', 'alert_logs', 'custom_sound_vectors'];
  for (const table of tables) {
    if (!new RegExp(`alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security`, 'i').test(sql1)) {
      issues.push(`001: Missing RLS enable for ${table}`);
    }
    if (!new RegExp(`revoke\\s+all\\s+on\\s+public\\.${table}\\s+from\\s+public\\s*,\\s*anon`, 'i').test(sql1)) {
      issues.push(`001: Missing revoke from public, anon for ${table}`);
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
      if (!policyRe.test(sql1)) {
        issues.push(`001: Missing ${op} authenticated policy for ${table}`);
      }
    }
  }

  if (!/check\s*\(\s*array_length\(\s*vector_32\s*,\s*1\s*\)\s*=\s*32\s*\)/i.test(sql1)) {
    issues.push('001: Missing array_length(vector_32, 1) = 32 check constraint');
  }

  const fnMatch = sql1.match(/create\s+or\s+replace\s+function\s+public\.delete_my_account\s*\(\s*\)[\s\S]*?\$\$;/i);
  if (!fnMatch) {
    issues.push('001: Missing public.delete_my_account() function');
  } else {
    const fnBody = fnMatch[0];
    if (!/security\s+definer/i.test(fnBody)) issues.push('001: delete_my_account missing security definer');
    if (!/set\s+search_path\s*=\s*''/i.test(fnBody)) issues.push("001: delete_my_account missing set search_path = ''");
    if (!/auth\.uid\(\)/i.test(fnBody) || !/is\s+null/i.test(fnBody)) {
      issues.push('001: delete_my_account missing auth.uid() null guard');
    }
  }

  if (!/revoke\s+all\s+on\s+function\s+public\.delete_my_account\(\)\s+from\s+public\s*,\s*anon/i.test(sql1)) {
    issues.push('001: Missing revoke on delete_my_account() from public, anon');
  }
  if (!/grant\s+execute\s+on\s+function\s+public\.delete_my_account\(\)\s+to\s+authenticated/i.test(sql1)) {
    issues.push('001: Missing grant execute on delete_my_account() to authenticated');
  }

  // 002 checks: preserves RLS (must not disable RLS or grant to anon), validates trigger_id format, adds v2 columns
  if (/disable\s+row\s+level\s+security/i.test(sql2)) {
    issues.push('002: Disables RLS');
  }
  if (/grant\s+[\s\S]*?\bto\s+(public|anon)\b/i.test(sql2)) {
    issues.push('002: Grants privileges to public/anon');
  }
  if (!/alert_logs_trigger_id_format_check/i.test(sql2)) {
    issues.push('002: Missing alert_logs_trigger_id_format_check constraint');
  }
  for (const col of [
    'alert_delivery',
    'delivery_overrides',
    'profiles',
    'active_profile_id',
    'ignored_classes',
    'added_library_sounds',
    'accent_color',
    'history_limit',
    'terms_accepted_at',
    'category_id',
    'source_device_name',
  ]) {
    if (!new RegExp(`add\\s+column\\s+if\\s+not\\s+exists\\s+${col}\\b`, 'i').test(sql2)) {
      issues.push(`002: Missing column ${col}`);
    }
  }

  const forbiddenCols = ['raw_audio', 'audio_blob', 'transcript', 'recording', 'pcm_bytes', 'wav_data'];
  for (const col of forbiddenCols) {
    if (new RegExp(`\\b${col}\\b`).test(combinedNorm)) {
      issues.push(`Forbidden raw-audio/transcript token "${col}" found in migrations`);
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

  // =========================================================================
  // Check 1: Desktop 1280x800 Light/Dark ONLY + Anti-Slop + dynamic theme-color
  // =========================================================================
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await cdp.send('Page.navigate', { url: PREVIEW_URL });
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('#hoot-listen-title'))`), 10_000, 100, '#hoot-listen-title');
  await sleep(250);

  // Verify first-time Concept Preview modal opens, persists dismissal, and User Guide opens cleanly
  const previewModalVisible = await cdp.evalJson(
    `Boolean(document.querySelector('[data-testid="preview-continue-btn"]'))`,
  );
  if (!previewModalVisible) {
    throw new Error('Expected first-time Concept Preview modal to appear on fresh visit');
  }
  await cdp.evalJson(`document.querySelector('[data-testid="preview-continue-btn"]')?.click()`);
  await pollUntil(
    () => cdp.evalJson(`!document.querySelector('.hoot-sheet[role="dialog"]')`),
    5_000,
    80,
    'preview modal close',
  );
  const previewPersisted = await cdp.evalJson(
    `window.localStorage.getItem('hoot.previewNoticeSeen.v1') === 'true'`,
  );
  if (!previewPersisted) {
    throw new Error('Expected hoot.previewNoticeSeen.v1 to persist after dismissing preview modal');
  }

  await cdp.evalJson(`document.querySelector('button[aria-label="User guide"]')?.click()`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('.hoot-sheet[role="dialog"]')?.textContent?.includes('Quick start'))`),
    5_000,
    80,
    'user guide open',
  );
  await cdp.evalJson(`document.querySelector('.hoot-sheet[role="dialog"] button[aria-label="Close"]')?.click()`);
  await pollUntil(
    () => cdp.evalJson(`!document.querySelector('.hoot-sheet[role="dialog"]')`),
    5_000,
    80,
    'user guide close',
  );
  const hasFooterGithub = await cdp.evalJson(
    `Boolean(document.querySelector('footer a[href="https://github.com/matthewsardeng/HuliHoot"]'))`,
  );
  if (!hasFooterGithub) {
    throw new Error('Expected GitHub repository link in footer');
  }
  await sleep(150);

  const desktopOverflow = await getHorizontalOverflow(cdp);
  const initialThemeColor = await cdp.evalJson(`document.querySelector('meta#hoot-theme-color')?.getAttribute('content') || ''`);
  const initialThemeAttr = await cdp.evalJson(`document.documentElement.getAttribute('data-theme') || 'light'`);
  const focusInitialAudit = await cdp.evalJson(`(() => {
    const toggle = document.querySelector('[data-testid="focus-mode-toggle"]');
    const waveBars = document.querySelectorAll('.hoot-wave-bar').length;
    const profileHidden = !document.querySelector('[aria-label="Switch listening profile"]');
    const soundsHidden = !document.querySelector('ul[aria-label="Core sounds"]');
    return {
      hasToggle: Boolean(toggle),
      collapsedInitially: toggle?.getAttribute('aria-expanded') === 'false',
      waveBars,
      profileHidden,
      soundsHidden,
    };
  })()`);
  screenshots.push(await capturePng(cdp, 'desktop-1280-focus.png'));

  // Expand controls so ProfileBar, Core Sounds, and Recent Alerts are visible for full audit
  await cdp.evalJson(`document.querySelector('[data-testid="focus-mode-toggle"]')?.click()`);
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('[aria-label="Switch listening profile"]'))`), 5_000, 80, 'expanded controls');
  await sleep(150);
  screenshots.push(await capturePng(cdp, 'desktop-1280-light.png'));

  const mainSlop = await runAntiSlopAudit(cdp, 'main');
  antiSlopViolations.push(...mainSlop.gradientHits, ...mainSlop.capsHits);
  const desktopProfileRail = await auditProfileRail(cdp);

  // Click 1 -> dark
  await cdp.evalJson(`document.querySelector('button[aria-label*="Switch to"]')?.click()`);
  await sleep(180);
  const afterClick1Theme = await cdp.evalJson(`document.documentElement.getAttribute('data-theme')`);
  const afterClick1Color = await cdp.evalJson(`document.querySelector('meta#hoot-theme-color')?.getAttribute('content') || ''`);
  const afterClick1Scheme = await cdp.evalJson(`document.querySelector('meta#hoot-color-scheme')?.getAttribute('content') || ''`);
  screenshots.push(await capturePng(cdp, 'desktop-1280-dark.png'));

  // Click 2 -> back to light (NEVER high-contrast!)
  await cdp.evalJson(`document.querySelector('button[aria-label*="Switch to"]')?.click()`);
  await sleep(180);
  const afterClick2Theme = await cdp.evalJson(`document.documentElement.getAttribute('data-theme')`);
  const afterClick2Color = await cdp.evalJson(`document.querySelector('meta#hoot-theme-color')?.getAttribute('content') || ''`);
  const afterClick2Scheme = await cdp.evalJson(`document.querySelector('meta#hoot-color-scheme')?.getAttribute('content') || ''`);

  const themeCycleOk =
    initialThemeAttr !== 'high-contrast' &&
    afterClick1Theme === 'dark' &&
    afterClick1Color === '#111110' &&
    afterClick1Scheme === 'dark' &&
    afterClick2Theme === 'light' &&
    afterClick2Color === '#F7F6F2' &&
    afterClick2Scheme === 'light' &&
    initialThemeColor === '#F7F6F2';

  // Switch back to dark for nice contrast during checks or stay light
  await cdp.evalJson(`document.querySelector('button[aria-label*="Switch to"]')?.click()`);
  await sleep(120);

  // =========================================================================
  // Check 2: Options/Tuning sheet + NO Diagnostics + Keyboard focus + Escape
  // =========================================================================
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

  await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', 'Options and room tuning');
  const tuningSlop = await runAntiSlopAudit(cdp, 'tuning-sheet');
  antiSlopViolations.push(...tuningSlop.gradientHits, ...tuningSlop.capsHits);
  screenshots.push(await capturePng(cdp, 'desktop-1280-tuning-sheet.png'));
  const tuningOverflow = await getHorizontalOverflow(cdp);

  const tuningAudit = await cdp.evalJson(`(() => {
    const dlg = document.querySelector('.hoot-sheet[role="dialog"]');
    const hasDisclosure = Boolean(dlg?.querySelector('details.hoot-disclosure'));
    const hasDiagnosticsText = /diagnostics/i.test(dlg?.innerText || '');
    const testBtns = Array.from(dlg?.querySelectorAll('.hoot-button-grid button') || []);
    const heights = testBtns.map((b) => Math.round(b.getBoundingClientRect().height * 10) / 10);
    const minH = heights.length ? Math.min(...heights) : 0;
    const maxH = heights.length ? Math.max(...heights) : 0;
    return {
      hasDisclosure,
      hasDiagnosticsText,
      testBtnCount: testBtns.length,
      minH,
      maxH,
      uniform: testBtns.length >= 4 && (maxH - minH) <= 2 && maxH <= 56,
    };
  })()`);

  await dispatchKey(cdp, 'Escape', 'Escape', 27);
  await waitForSheetClosed(cdp);
  const focusReturnedToTuning = await cdp.evalJson(
    `document.activeElement?.getAttribute('aria-label') === 'Options and room tuning'`,
  );

  const check2Ok =
    visitedFocus.size >= 6 &&
    focusFailures.length === 0 &&
    tuningOverflow <= 0 &&
    !tuningAudit.hasDisclosure &&
    !tuningAudit.hasDiagnosticsText &&
    tuningAudit.uniform &&
    focusReturnedToTuning;
  recordCheck(
    2,
    'Options/Tuning sheet + NO Diagnostics + Keyboard focus + Escape',
    check2Ok,
    `distinctFocus=${visitedFocus.size}, focusFails=${focusFailures.length}, overflow=${tuningOverflow}px, noDiag=${!tuningAudit.hasDisclosure && !tuningAudit.hasDiagnosticsText}, testGridUniform=${tuningAudit.uniform}(${tuningAudit.minH}-${tuningAudit.maxH}px), focusReturn=${focusReturnedToTuning}`,
  );

  // =========================================================================
  // Check 3: Flat 7-sound list, Multi-Alert Stacking, Account & Privacy + IndexedDB
  // =========================================================================
  const coreListCheck = await cdp.evalJson(`(() => {
    const expectOn = ['emergency_siren', 'doorbell', 'alarm_beep', 'clap_snap'];
    const expectOff = ['phone_ring', 'buzzer', 'knock'];
    const onList = document.querySelector('ul[aria-label="Core sounds"]');
    const offList = document.querySelector('ul[aria-label="Optional sounds"]');
    const divider = document.querySelector('.hoot-list-divider');
    const idsIn = (list) =>
      list ? Array.from(list.querySelectorAll('input[id^="hoot-trigger-"]')).map((i) => i.id.replace('hoot-trigger-', '')) : [];
    const checkedIn = (list) =>
      list ? Array.from(list.querySelectorAll('input[id^="hoot-trigger-"]')).map((i) => i.checked) : [];
    const onIds = idsIn(onList);
    const offIds = idsIn(offList);
    const dividerAfterOn =
      Boolean(divider && onList && offList) &&
      Boolean(onList.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      Boolean(divider.compareDocumentPosition(offList) & Node.DOCUMENT_POSITION_FOLLOWING);
    return {
      flatCount: onIds.length + offIds.length,
      onOk: JSON.stringify(onIds) === JSON.stringify(expectOn) && checkedIn(onList).every(Boolean),
      offOk: JSON.stringify(offIds) === JSON.stringify(expectOff) && checkedIn(offList).every((c) => !c),
      dividerOk: dividerAfterOn && (divider?.textContent || '').includes('Optional sounds (off by default)'),
      noAccordions: document.querySelectorAll('button[aria-controls^="hoot-cat-panel-"]').length === 0,
    };
  })()`);

  // Trigger 2 test alerts back-to-back without pressing "Got it"
  await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', 'Options and room tuning');
  await cdp.evalJson(`document.querySelector('input[name="hoot-room-type"][value="fan_ac"]')?.click()`);
  await sleep(80);
  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] .hoot-button-grid button'));
    const btn = buttons.find((b) => b.textContent?.includes('Doorbell'));
    btn?.click();
  })()`);
  await waitForSheetClosed(cdp);
  await pollUntil(() => cdp.evalJson(`document.querySelectorAll('.hoot-alert-card').length >= 1`), 5_000, 80, 'first alert card');

  await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', 'Options and room tuning');
  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] .hoot-button-grid button'));
    const btn = buttons.find((b) => b.textContent?.includes('Knock'));
    btn?.click();
  })()`);
  await waitForSheetClosed(cdp);
  await pollUntil(() => cdp.evalJson(`document.querySelectorAll('.hoot-alert-card').length >= 2`), 5_000, 80, 'stacked >= 2 alert cards');

  const multiAlertAudit = await cdp.evalJson(`(() => {
    const cards = Array.from(document.querySelectorAll('.hoot-alert-card'));
    const firstActions = Array.from(cards[0]?.querySelectorAll('.hoot-alert-actions button') || []);
    const h = firstActions.map((b) => Math.round(b.getBoundingClientRect().height * 10) / 10);
    const uniformActions = h.length >= 2 && Math.abs(h[0] - h[1]) <= 2 && Math.max(...h) <= 56;
    return { cardCount: cards.length, actionHeights: h, uniformActions };
  })()`);

  // Mark top alert as false alarm for persistence check
  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-alert-card button'));
    const btn = buttons.find((b) => b.textContent?.trim() === 'False alarm');
    btn?.click();
  })()`);
  await sleep(300);

  // Account & Privacy sheet + Guest export
  await openSheetBySelector(cdp, 'button[aria-label="Account, privacy and legal"]', 'Account, privacy and legal');
  const accountSlop = await runAntiSlopAudit(cdp, 'account-sheet');
  antiSlopViolations.push(...accountSlop.gradientHits, ...accountSlop.capsHits);
  screenshots.push(await capturePng(cdp, 'desktop-1280-account-sheet.png'));
  const accountOverflow = await getHorizontalOverflow(cdp);

  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] button'));
    const btn = buttons.find((b) => b.textContent?.includes('Download my data'));
    btn?.click();
  })()`);
  const exportSavedOk = await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('.hoot-sheet[role="dialog"]')?.innerText.includes('Saved as hulihoot-data.json.'))`),
    5_000,
    100,
    'Saved as hulihoot-data.json.',
  ).catch(() => false);

  await closeOpenSheet(cdp);

  // Reload and verify IndexedDB persistence + zero forbidden raw-audio keys
  await cdp.send('Page.reload', { ignoreCache: false });
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('#hoot-recent-list'))`), 10_000, 100, '#hoot-recent-list');
  const persistedRecent = await cdp.evalJson(`(() => {
    const text = document.querySelector('#hoot-recent-list')?.innerText || '';
    return text.includes('Door knock') && text.includes('false alarm');
  })()`);

  await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', 'Options and room tuning');
  const fanAcPersisted = await cdp.evalJson(
    `Boolean(document.querySelector('input[name="hoot-room-type"][value="fan_ac"]')?.checked)`,
  );
  await closeOpenSheet(cdp);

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
    coreListCheck.flatCount === 7 &&
    coreListCheck.onOk &&
    coreListCheck.offOk &&
    coreListCheck.dividerOk &&
    coreListCheck.noAccordions &&
    multiAlertAudit.cardCount >= 2 &&
    multiAlertAudit.uniformActions &&
    accountOverflow <= 0 &&
    exportSavedOk &&
    persistedRecent &&
    fanAcPersisted &&
    idbAudit.hits.length === 0 &&
    idbAudit.counts.preferences > 0 &&
    idbAudit.counts.alerts > 0;
  recordCheck(
    3,
    'Flat 7-sound list, Multi-Alert Stacking, Account & Privacy + IndexedDB',
    check3Ok,
    `sounds=${coreListCheck.flatCount}, on4=${coreListCheck.onOk}, off3=${coreListCheck.offOk}, divider=${coreListCheck.dividerOk}, noAccordions=${coreListCheck.noAccordions}, stacked=${multiAlertAudit.cardCount}, uniformBtn=${multiAlertAudit.uniformActions}, export=${exportSavedOk}, recent=${persistedRecent}, fanAc=${fanAcPersisted}, idb=${JSON.stringify(idbAudit.counts)}, forbidden=${idbAudit.hits.length}`,
  );

  // =========================================================================
  // Check 4: Pair Device Sheet (Device Name Edit, Role-Dynamic UI, Receiver Only)
  //          + No "Hearing:" Strip + Legal Sheet + PWA badge-96.png alpha
  // =========================================================================
  const noHearingTextOnMain = await cdp.evalJson(`(() => {
    const hero = document.querySelector('.hoot-listen-hero');
    const txt = (hero?.textContent || '');
    return !txt.includes('Hearing:') && !document.querySelector('.hoot-live-pill');
  })()`);

  await openSheetBySelector(cdp, 'button[aria-label^="Pair device"]', 'Pair device');
  const pairSlop = await runAntiSlopAudit(cdp, 'pair-sheet');
  antiSlopViolations.push(...pairSlop.gradientHits, ...pairSlop.capsHits);

  // Verify device name input can be cleared to empty and edited with spaces without snapping back
  const deviceNameEditOk = await cdp.evalJson(`(async () => {
    const input = document.querySelector('.hoot-sheet[role="dialog"] input[placeholder="Living Room Phone"]');
    if (!input) return { ok: false, reason: 'missing input' };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    input.focus();
    setter?.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 40));
    const stayedEmptyWhileEditing = input.value === '';
    setter?.call(input, 'Living Room Phone');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 40));
    const keptSpacesWhileTyping = input.value === 'Living Room Phone';
    input.blur();
    await new Promise((r) => setTimeout(r, 60));
    const persistedAfterBlur = input.value === 'Living Room Phone';
    return {
      ok: stayedEmptyWhileEditing && keptSpacesWhileTyping && persistedAfterBlur,
      stayedEmptyWhileEditing,
      keptSpacesWhileTyping,
      persistedAfterBlur,
    };
  })()`);

  // Verify Receiver Only hides mute-while-relaying row and adapts main hero
  const receiverRoleOk = await cdp.evalJson(`(async () => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] .hoot-segmented-btn'));
    const receiverBtn = buttons.find((b) => (b.textContent || '').trim() === 'Receiver Only');
    const bothBtn = buttons.find((b) => (b.textContent || '').trim() === 'Listen & Alert');
    if (!receiverBtn || !bothBtn) return { ok: false, reason: 'missing role buttons' };
    receiverBtn.click();
    await new Promise((r) => setTimeout(r, 80));
    const sheetText = document.querySelector('.hoot-sheet[role="dialog"]')?.textContent || '';
    const muteHidden = !sheetText.includes('Mute alerts on this device');
    const heroText = document.querySelector('.hoot-listen-hero')?.textContent || '';
    const heroAdapted =
      heroText.includes('Receiver mode') &&
      heroText.includes('Pair a device') &&
      !heroText.includes('Start listening');
    bothBtn.click();
    await new Promise((r) => setTimeout(r, 80));
    const restoredText = document.querySelector('.hoot-sheet[role="dialog"]')?.textContent || '';
    const muteRestoredDynamic = restoredText.includes('Living Room Phone');
    return { ok: muteHidden && heroAdapted && muteRestoredDynamic, muteHidden, heroAdapted, muteRestoredDynamic };
  })()`);

  const hasScanQrButton = await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] button'));
    return buttons.some((b) => (b.textContent || '').includes('Scan QR'));
  })()`);

  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] button'));
    const btn = buttons.find((b) => b.textContent?.includes('Create code'));
    btn?.click();
  })()`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('.hoot-sheet[role="dialog"] .hoot-pair-code'))`),
    5_000,
    100,
    'pairing code rendered',
  );
  await sleep(150);
  const pairOverflow = await getHorizontalOverflow(cdp);
  const pairAudit = await cdp.evalJson(`(() => {
    const code = (document.querySelector('.hoot-sheet[role="dialog"] .hoot-pair-code')?.textContent || '').trim();
    const qrSvg = document.querySelector('.hoot-sheet[role="dialog"] svg[aria-label="Pairing QR code"]');
    return {
      code,
      codeValid: /^[A-Z0-9]{6}$/.test(code),
      hasQrSvg: Boolean(qrSvg && qrSvg.querySelectorAll('rect').length > 20),
    };
  })()`);
  screenshots.push(await capturePng(cdp, 'desktop-1280-pair-sheet.png'));
  await closeOpenSheet(cdp);

  // Open Legal sheet from footer (Terms button)
  await cdp.evalJson(`(() => {
    const btn = Array.from(document.querySelectorAll('footer nav button')).find((b) => (b.textContent || '').trim() === 'Terms');
    btn?.click();
  })()`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('.hoot-sheet[role="dialog"]'))`),
    5_000,
    80,
    'Legal (Terms) sheet open',
  );
  await sleep(160);
  const legalSlop = await runAntiSlopAudit(cdp, 'legal-sheet');
  antiSlopViolations.push(...legalSlop.gradientHits, ...legalSlop.capsHits);

  const legalTabsAudit = await cdp.evalJson(`(async () => {
    const expectedTabs = ['Terms & Conditions', 'Data Privacy', 'Safety & Licenses'];
    const results = [];
    for (const label of expectedTabs) {
      const tab = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] [role="tab"]'))
        .find((b) => (b.textContent || '').trim() === label);
      if (!tab) {
        results.push({ label, found: false, hasContent: false, overflow: 999 });
        continue;
      }
      tab.click();
      await new Promise((r) => setTimeout(r, 80));
      const panel = document.querySelector('.hoot-sheet[role="dialog"] [role="tabpanel"]');
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      results.push({
        label,
        found: true,
        hasContent: Boolean(panel && panel.innerText.trim().length > 80),
        overflow,
      });
    }
    return results;
  })()`);
  screenshots.push(await capturePng(cdp, 'desktop-1280-legal-sheet.png'));
  await closeOpenSheet(cdp);

  // Check dist/icons/badge-96.png exists + top-left pixel alpha === 0 + manifest.webmanifest
  const badgeDistExists = existsSync(join(distDir, 'icons', 'badge-96.png'));
  const badgeAlpha = await cdp.evalJson(`(async () => {
    const res = await fetch('/icons/badge-96.png');
    if (!res.ok) return { ok: false, alpha: -1 };
    const blob = await res.blob();
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, 1, 1).data;
    return { ok: true, width: bmp.width, height: bmp.height, alpha: px[3] };
  })()`);

  const manifestRes = await fetch(`${PREVIEW_URL}/manifest.webmanifest`);
  const manifestJson = manifestRes.ok ? await manifestRes.json() : null;
  const manifestOk =
    manifestRes.status === 200 &&
    manifestJson?.display === 'standalone' &&
    Array.isArray(manifestJson?.shortcuts) &&
    manifestJson.shortcuts.length > 0;

  const legalAllOk =
    legalTabsAudit.length === 3 &&
    legalTabsAudit.every((t) => t.found && t.hasContent && t.overflow <= 0);

  const vercelJsonText = readFileSync(join(projectRoot, 'vercel.json'), 'utf8');
  const cameraPolicyOk = vercelJsonText.includes('camera=(self)');

  const check4Ok =
    noHearingTextOnMain &&
    deviceNameEditOk.ok &&
    receiverRoleOk.ok &&
    hasScanQrButton &&
    cameraPolicyOk &&
    pairAudit.codeValid &&
    pairAudit.hasQrSvg &&
    pairOverflow <= 0 &&
    legalAllOk &&
    badgeDistExists &&
    badgeAlpha.ok &&
    badgeAlpha.alpha === 0 &&
    manifestOk;
  recordCheck(
    4,
    'Pair Device Sheet + QR Scan + Legal Sheet + PWA badge-96.png alpha + manifest',
    check4Ok,
    `noHearing=${noHearingTextOnMain}, nameEdit=${deviceNameEditOk.ok}, receiverRole=${receiverRoleOk.ok}, scanQr=${hasScanQrButton}, cameraPolicy=${cameraPolicyOk}, pairCode=${pairAudit.code}, qr=${pairAudit.hasQrSvg}, pairOverflow=${pairOverflow}px, legalOk=${legalAllOk}, badgeExists=${badgeDistExists}, badgeAlpha=${badgeAlpha.alpha}, manifestStandaloneShortcuts=${manifestOk}`,
  );

  // =========================================================================
  // Check 5: Mobile 360x800 Layout, 1-line Consistency, Sheet Animation,
  //          Touch Targets, Standby & Reduced Motion
  // =========================================================================
  // Trigger a fresh test alert so both ActiveAlertCard and RecentAlerts are visible on mobile
  await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', 'Options and room tuning');
  await cdp.evalJson(`(() => {
    const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] .hoot-button-grid button'));
    const btn = buttons.find((b) => b.textContent?.includes('Knock'));
    btn?.click();
  })()`);
  await waitForSheetClosed(cdp);
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('.hoot-alert-card'))`), 5_000, 80, 'mobile alert card');

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 800,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(200);

  const mobileOverflow = await getHorizontalOverflow(cdp);
  const mobileProfileRail = await auditProfileRail(cdp);
  screenshots.push(await capturePng(cdp, 'mobile-360-main.png'));

  const mobileLayoutAudit = await cdp.evalJson(`(() => {
    const touchFailures = [];
    const buttons = Array.from(document.querySelectorAll('header button, main button'));
    for (const btn of buttons) {
      const style = getComputedStyle(btn);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      // Filter chips inside horizontal rails intentionally use compact 34px+ height; check all primary/icon/action buttons >= 44px
      if (btn.classList.contains('hoot-chip')) continue;
      const isIcon = btn.classList.contains('hoot-icon-btn');
      const ok = isIcon ? Math.min(rect.width, rect.height) >= 44 : rect.height >= 44;
      if (!ok) {
        touchFailures.push({
          label: btn.getAttribute('aria-label') || btn.textContent?.trim() || 'button',
          w: Math.round(rect.width * 10) / 10,
          h: Math.round(rect.height * 10) / 10,
        });
      }
    }

    const alertBtns = Array.from(document.querySelectorAll('.hoot-alert-card .hoot-alert-actions button')).map(
      (b) => Math.round(b.getBoundingClientRect().height * 10) / 10,
    );
    const alertUniform =
      alertBtns.length >= 2 &&
      Math.abs(alertBtns[0] - alertBtns[1]) <= 2 &&
      Math.max(...alertBtns) <= 56;

    const recentActionBtns = Array.from(document.querySelectorAll('#hoot-recent-list .hoot-row-actions button')).map(
      (b) => Math.round(b.getBoundingClientRect().height * 10) / 10,
    );
    const recentUniform =
      recentActionBtns.length === 0 ||
      (Math.max(...recentActionBtns) - Math.min(...recentActionBtns) <= 2 &&
        Math.max(...recentActionBtns) <= 56);

    const brandSpan = document.querySelector('.hoot-topbar-brand span');
    const brandNotTruncated = Boolean(brandSpan && brandSpan.scrollWidth <= brandSpan.clientWidth + 1);

    return {
      checked: buttons.length,
      touchFailures,
      alertBtns,
      alertUniform,
      recentActionBtns,
      recentUniform,
      brandNotTruncated,
    };
  })()`);

  // Open Options sheet on 360px mobile
  await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', 'Mobile Options sheet');
  const mobileTuningSheet = await cdp.evalJson(`(() => {
    const dlg = document.querySelector('.hoot-sheet[role="dialog"]');
    const backdrop = dlg?.querySelector('.hoot-sheet-backdrop');
    return {
      open: Boolean(dlg),
      hasBackdrop: Boolean(backdrop),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
  screenshots.push(await capturePng(cdp, 'mobile-360-tuning-sheet.png'));
  await closeOpenSheet(cdp);

  // Open Account sheet on 360px mobile
  await openSheetBySelector(cdp, 'button[aria-label="Account, privacy and legal"]', 'Mobile Account sheet');
  const mobileAccountSheet = await cdp.evalJson(`(() => {
    const dlg = document.querySelector('.hoot-sheet[role="dialog"]');
    const backdrop = dlg?.querySelector('.hoot-sheet-backdrop');
    return {
      open: Boolean(dlg),
      hasBackdrop: Boolean(backdrop),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
  await closeOpenSheet(cdp);

  // Desk Standby on 360px mobile
  await cdp.evalJson(`document.querySelector('button[aria-label="Desk standby screen"]')?.click()`);
  await pollUntil(
    () => cdp.evalJson(`Boolean(document.querySelector('[role="dialog"][aria-label="Desk standby"]'))`),
    5_000,
    80,
    'Desk standby dialog',
  );
  await sleep(150);
  const standbyAttr = await cdp.evalJson(`document.documentElement.getAttribute('data-standby')`);
  const standbyThemeColor = await cdp.evalJson(`document.querySelector('meta#hoot-theme-color')?.getAttribute('content') || ''`);
  const standbyColorScheme = await cdp.evalJson(`document.querySelector('meta#hoot-color-scheme')?.getAttribute('content') || ''`);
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

  // prefers-reduced-motion: reduce + seizure-safe alert glow
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await sleep(100);
  const reducedMotionCheck = await cdp.evalJson(`(() => {
    const matches = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const durationPress = getComputedStyle(document.documentElement).getPropertyValue('--duration-press').trim();
    const glow = document.querySelector('.hoot-edge-glow');
    const fade = document.querySelector('.hoot-fade-in');
    const glowStyle = glow ? getComputedStyle(glow) : null;
    const fadeStyle = fade ? getComputedStyle(fade) : null;
    return {
      matches,
      durationPress,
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
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(150);

  const reducedMotionOk =
    reducedMotionCheck.matches === true &&
    reducedMotionCheck.durationPress === '0ms' &&
    reducedMotionCheck.glowExists &&
    (reducedMotionCheck.glowAnimName === 'none' || reducedMotionCheck.glowAnimDur <= 0.001) &&
    reducedMotionCheck.fadeExists &&
    reducedMotionCheck.fadeAnimName === 'none';

  const mobileProfileOk =
    mobileProfileRail.singleRow &&
    !mobileProfileRail.clipped &&
    mobileProfileRail.minW >= 44 &&
    mobileProfileRail.minH >= 44;

  const check5Ok =
    mobileOverflow <= 0 &&
    mobileProfileOk &&
    mobileLayoutAudit.brandNotTruncated &&
    mobileLayoutAudit.touchFailures.length === 0 &&
    mobileLayoutAudit.alertUniform &&
    mobileLayoutAudit.recentUniform &&
    mobileTuningSheet.open &&
    mobileTuningSheet.hasBackdrop &&
    mobileTuningSheet.overflow <= 0 &&
    mobileAccountSheet.open &&
    mobileAccountSheet.hasBackdrop &&
    mobileAccountSheet.overflow <= 0 &&
    standbyAttr === 'true' &&
    standbyThemeColor === '#000000' &&
    standbyColorScheme === 'dark' &&
    standbyOverflow <= 0 &&
    reducedMotionOk;
  recordCheck(
    5,
    'Mobile 360x800 Layout, 1-line Buttons, Sheets, Standby & Reduced Motion',
    check5Ok,
    `overflow=${mobileOverflow}px, brandFull=${mobileLayoutAudit.brandNotTruncated}, profileRow=${mobileProfileRail.singleRow}(clipped=${mobileProfileRail.clipped},min=${mobileProfileRail.minW}x${mobileProfileRail.minH}), touchFails=${mobileLayoutAudit.touchFailures.length}/${mobileLayoutAudit.checked}, alert1Line=${mobileLayoutAudit.alertUniform}, recent1Line=${mobileLayoutAudit.recentUniform}, sheetsOk=${mobileTuningSheet.open && mobileTuningSheet.hasBackdrop && mobileAccountSheet.open && mobileAccountSheet.hasBackdrop}, standby=${standbyAttr}, reducedMotion=${reducedMotionOk}`,
  );

  // Finalize Check 1 now that all surfaces (main, tuning, account, pair, legal, standby) were audited
  const desktopProfileOk =
    desktopProfileRail.singleRow &&
    !desktopProfileRail.clipped &&
    desktopProfileRail.minW >= 44 &&
    desktopProfileRail.minH >= 44;
  const focusOk =
    focusInitialAudit.hasToggle &&
    focusInitialAudit.collapsedInitially &&
    focusInitialAudit.waveBars === 48 &&
    focusInitialAudit.profileHidden &&
    focusInitialAudit.soundsHidden;
  const check1Ok =
    desktopOverflow <= 0 &&
    desktopProfileOk &&
    focusOk &&
    themeCycleOk &&
    antiSlopViolations.length === 0;
  checks.unshift({
    id: 1,
    name: 'Desktop 1280x800 Light/Dark ONLY + Anti-Slop + dynamic theme-color',
    passed: check1Ok,
    detail: `overflow=${desktopOverflow}px, themeCycle=${themeCycleOk}(${initialThemeAttr}->${afterClick1Theme}/${afterClick1Color}->${afterClick2Theme}/${afterClick2Color}), antiSlopViolations=${antiSlopViolations.length}`,
  });

  // =========================================================================
  // Check 6: Supabase Migrations 001 + 002 Privacy/RLS Audit
  // =========================================================================
  const rlsAudit = auditSupabaseMigrations();
  recordCheck(
    6,
    'Supabase Migrations 001 + 002 Privacy/RLS Audit',
    rlsAudit.ok,
    rlsAudit.ok
      ? '001+002 RLS, revokes, authenticated policies, vector_32=32, delete_my_account(), v2 columns, 0 forbidden columns'
      : rlsAudit.issues.join('; '),
  );

  // =========================================================================
  // Check 7: Real Model WASM + Offline SW Reload via /?bench=1 + 0 External Reqs
  // =========================================================================
  await cdp.send('Page.navigate', { url: BENCH_URL });
  const onlineTest = await runBenchSelfTest(cdp, 30_000);

  const swReady = await cdp.evalJson(`(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 8000)),
    ]);
    return Boolean(reg && reg.active);
  })()`);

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
      await cdp.send('Page.navigate', { url: BENCH_URL });
      offlineTest = await runBenchSelfTest(cdp, 30_000);
      screenshots.push(await capturePng(cdp, 'offline-cold-reload.png'));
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
    onlineTest.workerActive &&
    onlineTest.totalCount > 0 &&
    onlineTest.passedCount === onlineTest.totalCount &&
    Number.isFinite(onlineTest.avgLatencyMs) &&
    onlineTest.avgLatencyMs < 25 &&
    swReady &&
    Boolean(offlineTest?.workerActive) &&
    offlineTest?.totalCount === onlineTest.totalCount &&
    offlineTest?.passedCount === offlineTest?.totalCount &&
    externalRequests.length === 0 &&
    consoleErrors.length === 0 &&
    pageExceptions.length === 0;
  recordCheck(
    7,
    'Real Model WASM + Offline SW Reload (/?bench=1) + Privacy',
    check7Ok,
    `worker=${onlineTest.workerActive}, online="${onlineTest.score}" (${onlineTest.avgLatencyMs}ms), swReady=${swReady}, offline="${offlineTest?.score || 'n/a'}", extReqs=${externalRequests.length}, consoleErrs=${consoleErrors.length}, pageErrs=${pageExceptions.length}`,
  );

  // =========================================================================
  // Check 8: Real Desktop (1280x800) & Mobile (360x800) SW Notifications
  // =========================================================================
  await cdp.send('Browser.grantPermissions', {
    origin: PREVIEW_URL,
    permissions: ['notifications'],
  });
  await cdp.send('Page.navigate', { url: PREVIEW_URL });
  await pollUntil(() => cdp.evalJson(`Boolean(document.querySelector('#hoot-listen-title'))`), 10_000, 100, 'notif page ready');
  await cdp.evalJson(`(async () => {
    const reg = await navigator.serviceWorker.ready;
    return Boolean(reg && reg.active);
  })()`);

  const runNotificationProbe = async (label, viewport) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', viewport);
    await sleep(120);
    await cdp.evalJson(`(() => {
      window.__hootNotifCalls = [];
      if (!window.__hootSwPatched) {
        const orig = ServiceWorkerRegistration.prototype.showNotification;
        ServiceWorkerRegistration.prototype.showNotification = function (title, options) {
          window.__hootNotifCalls.push({ title, options: options || {} });
          return orig.call(this, title, options);
        };
        window.__hootSwPatched = true;
      }
    })()`);

    await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', `${label} Options`);
    await cdp.evalJson(`(() => {
      const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] .hoot-button-grid button'));
      buttons.find((b) => b.textContent?.includes('Doorbell'))?.click();
    })()`);
    await waitForSheetClosed(cdp);
    await sleep(250);

    await openSheetBySelector(cdp, 'button[aria-label="Options and room tuning"]', `${label} Options emergency`);
    await cdp.evalJson(`(() => {
      const buttons = Array.from(document.querySelectorAll('.hoot-sheet[role="dialog"] .hoot-button-grid button'));
      buttons.find((b) => b.textContent?.includes('Emergency'))?.click();
    })()`);
    await waitForSheetClosed(cdp);
    await sleep(250);

    return cdp.evalJson(`(() => {
      const calls = window.__hootNotifCalls || [];
      const doorbell = calls.find((c) => c.title === 'Doorbell & Chime');
      const emergency = calls.find((c) => c.title === 'Urgent: Emergency & Sirens');
      const hasActions = (c) =>
        Array.isArray(c?.options?.actions) &&
        c.options.actions.some((a) => a.action === 'got-it') &&
        c.options.actions.some((a) => a.action === 'snooze-15');
      return {
        permission: Notification.permission,
        count: calls.length,
        doorbellOk: Boolean(
          doorbell &&
            typeof doorbell.options?.body === 'string' &&
            doorbell.options.body.includes('Heard at') &&
            doorbell.options.icon === '/icons/icon-192.png' &&
            doorbell.options.badge === '/icons/badge-96.png' &&
            doorbell.options.silent === false &&
            Array.isArray(doorbell.options.vibrate) &&
            doorbell.options.vibrate.length > 0 &&
            doorbell.options.requireInteraction === true &&
            hasActions(doorbell),
        ),
        emergencyOk: Boolean(
          emergency &&
            typeof emergency.options?.body === 'string' &&
            emergency.options.body.includes('Heard at') &&
            emergency.options.silent === false &&
            Array.isArray(emergency.options.vibrate) &&
            emergency.options.vibrate.length > 0 &&
            emergency.options.requireInteraction === true &&
            hasActions(emergency),
        ),
      };
    })()`);
  };

  const desktopNotif = await runNotificationProbe('Desktop', {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const mobileNotif = await runNotificationProbe('Mobile', {
    width: 360,
    height: 800,
    deviceScaleFactor: 2,
    mobile: true,
  });

  const swFileText = readFileSync(join(distDir, 'sw.js'), 'utf8');
  const swNotifHandlerExists = existsSync(join(distDir, 'sw-notifications.js')) && swFileText.includes('sw-notifications.js');
  const swNotifText = existsSync(join(distDir, 'sw-notifications.js'))
    ? readFileSync(join(distDir, 'sw-notifications.js'), 'utf8')
    : '';
  const swActionsWired =
    swNotifText.includes('HOOT_DISMISS_ALERT') && swNotifText.includes('HOOT_SNOOZE');

  const check8Ok =
    desktopNotif.permission === 'granted' &&
    desktopNotif.doorbellOk &&
    desktopNotif.emergencyOk &&
    mobileNotif.permission === 'granted' &&
    mobileNotif.doorbellOk &&
    mobileNotif.emergencyOk &&
    swNotifHandlerExists &&
    swActionsWired;
  recordCheck(
    8,
    'Real Desktop & Mobile SW Notifications (Sound-first, requireInteraction, Got it + Snooze 15m)',
    check8Ok,
    `desktop(doorbell=${desktopNotif.doorbellOk},emergency=${desktopNotif.emergencyOk}), mobile(doorbell=${mobileNotif.doorbellOk},emergency=${mobileNotif.emergencyOk}), swNotifImported=${swNotifHandlerExists}, swActions=${swActionsWired}`,
  );

  console.log('\n[verify:prod] Production Verification Summary:');
  for (const c of checks) {
    console.log(`  [${c.passed ? 'PASS' : 'FAIL'}] Check ${c.id}: ${c.name}: ${c.detail}`);
  }
  console.log('\n[verify:prod] Saved Proof Screenshots:');
  for (const shot of screenshots) {
    console.log(`  ${shot}`);
  }

  if (antiSlopViolations.length > 0) console.error('Anti-Slop violations:', antiSlopViolations);
  if (focusFailures.length > 0) console.error('Focus ring failures:', focusFailures);
  if (mobileLayoutAudit.touchFailures.length > 0) console.error('Touch target failures:', mobileLayoutAudit.touchFailures);
  if (externalRequests.length > 0) console.error('External requests:', externalRequests);
  if (consoleErrors.length > 0) console.error('Console errors:', consoleErrors);
  if (pageExceptions.length > 0) console.error('Page exceptions:', pageExceptions);

  const allPassed = checks.length === 8 && checks.every((c) => c.passed);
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
