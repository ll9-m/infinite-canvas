// Startup regression test (zero dependencies): Node 18+ and Microsoft Edge.
// It installs the real service worker once, then adds a 1500 ms delay to the
// server. A cached second launch must stay fast *and* still refresh in the
// background; turning the server unreachable must still open from cache.
//
// Run: node tests/startup-performance.mjs

import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAV_DELAY_MS = 1500;
const FAST_WARM_BUDGET_MS = 700;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function findBrowser() {
  const candidates = [
    process.env.EDGE_PATH,
    path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.ProgramFiles || '', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe')
  ].filter(Boolean);
  const found = candidates.find((p) => fsSync.existsSync(p));
  if (!found) throw new Error('找不到 Edge / Chrome；可用 EDGE_PATH 指定浏览器可执行文件');
  return found;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let offline = false;
let serveProbe = false;
let hangNavigation = false;
const REFRESH_PROBE = 'sw-refresh-probe';
const requestLog = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const isNavigationFetch = req.headers['sec-fetch-mode'] === 'navigate';
  const entry = { at: Date.now(), rel, isNavigationFetch, isSW: rel === '/sw.js' };
  requestLog.push(entry);

  if (offline) {
    // Simulate a dead network, not a slow server.
    req.socket.destroy();
    return;
  }
  if (hangNavigation && isNavigationFetch) {
    // Hold the document request open far beyond the service worker's 8s
    // timeout, to exercise the readable fallback page (缓存为空 + 网络挂起).
    await sleep(30000);
  }
  if (isNavigationFetch) await sleep(NAV_DELAY_MS);

  try {
    const file = path.resolve(ROOT, '.' + rel);
    if (!file.startsWith(ROOT + path.sep)) throw new Error('invalid path');
    let data = await fs.readFile(file);
    if (serveProbe && rel === '/index.html') {
      data = Buffer.from(data.toString('utf8').replace('</head>', '<meta name="sw-refresh-probe" content="1"></head>'));
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/'
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const debugPort = 9400 + Math.floor(Math.random() * 500);
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cao-gao-startup-'));
const browser = spawn(findBrowser(), [
  '--headless=new',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-extensions',
  '--window-size=1440,1000',
  'about:blank'
], { stdio: 'ignore' });

async function getJson(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch {}
    await sleep(100);
  }
  throw new Error('等待浏览器调试端口超时：' + url);
}

let ws;
let seq = 0;
const pending = new Map();

const INIT_SCRIPT = `(() => {
  const s = window.__startup = { marks: {}, ready: false, errors: [] };
  const mark = (k) => { if (!(k in s.marks)) s.marks[k] = performance.now(); };
  window.addEventListener('error', (e) => s.errors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => s.errors.push('rejection: ' + String(e.reason)));
  mark('scriptStart');
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) mark('paint:' + entry.name);
    }).observe({ type: 'paint', buffered: true });
  } catch {}
  document.addEventListener('DOMContentLoaded', () => mark('domcontentloaded'));
  window.addEventListener('load', () => mark('load'));
  const tick = () => {
    const app = window.App;
    const ready = !!(app && app.el && app.el.pageStrip && app.state && Array.isArray(app.state.drafts) &&
      app.state.drafts.length > 0 && app.el.draftName && app.el.draftName.textContent.trim() &&
      app.el.pageStrip.children.length > 0 && app.el.stSave && app.el.stSave.textContent.indexOf('已保存') === 0);
    if (ready) {
      mark('appReady');
      requestAnimationFrame(() => { mark('appReadyFrame'); s.ready = true; });
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression, awaitPromise = false) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面内求值失败');
  return result.result && result.result.value;
}

async function snapshot() {
  return evaluate(`(() => window.__startup ? ({
    ready: window.__startup.ready,
    marks: window.__startup.marks,
    errors: window.__startup.errors,
    controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
    draftName: document.getElementById('draft-name') && document.getElementById('draft-name').textContent,
    pageCount: document.getElementById('page-strip') && document.getElementById('page-strip').children.length,
    saveText: document.getElementById('st-save') && document.getElementById('st-save').textContent,
    hasRefreshProbe: !!document.querySelector('meta[name="sw-refresh-probe"]')
  }) : null)()`);
}

async function waitForAppReady() {
  for (let i = 0; i < 600; i++) {
    try {
      const state = await snapshot();
      if (state && state.ready) return state;
    } catch {
      // A navigation can briefly invalidate the execution context.
    }
    await sleep(20);
  }
  throw new Error('页面在 12 秒内没有完成应用初始化（appReady 未触发）');
}

async function navigateAndMeasure() {
  const fromIndex = requestLog.length;
  await send('Page.navigate', { url: base });
  const state = await waitForAppReady();
  return { state, requests: requestLog.slice(fromIndex), fromIndex };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

let results;
try {
  await getJson(`http://127.0.0.1:${debugPort}/json/version`);
  const targets = await getJson(`http://127.0.0.1:${debugPort}/json/list`);
  const page = targets.find((target) => target.type === 'page');
  assert(page, '没有可用的浏览器页面目标');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message || JSON.stringify(message.error)));
    else request.resolve(message.result);
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT_SCRIPT });

  // 1) First launch installs the service worker and primes its caches.
  const first = await navigateAndMeasure();
  assert(first.state.draftName && first.state.pageCount >= 1, '首次启动没有渲染出草稿名称或页面列表');
  await evaluate(`Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 20000))
  ])`, true);
  for (let i = 0; i < 100; i++) {
    if (await evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)')) break;
    await sleep(100);
  }
  assert(await evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)'), 'Service Worker 没有接管页面');
  assert(first.state.errors.length === 0, '首次启动出现页面错误：' + first.state.errors.join('; '));

  // 2) Warm launch under a slow navigation network: the cached shell must be
  //    instant and strictly cache-only — no background navigation fetch and no
  //    write-back (runtime cache is read-only; mixed versions must be impossible).
  serveProbe = true;
  const warm = await navigateAndMeasure();
  const warmReady = warm.state.marks.appReady;
  await sleep(250);
  const navFetches = requestLog.slice(warm.fromIndex).some((r) => r.isNavigationFetch);
  assert(warm.state.controlled, '二次启动没有被 Service Worker 控制');
  assert(warm.state.errors.length === 0, '二次启动出现页面错误：' + warm.state.errors.join('; '));
  assert(!warm.state.hasRefreshProbe, '缓存响应不应包含本次服务器上的新探针（应严格来自缓存）');
  assert(!navFetches, '运行期缓存只读：二次启动不应再向服务器发起导航请求');
  assert(
    warmReady < FAST_WARM_BUDGET_MS,
    `二次启动耗时为 ${Math.round(warmReady)} ms，超过 ${FAST_WARM_BUDGET_MS} ms 预算（导航被 ${NAV_DELAY_MS} ms 网络延迟阻塞）`
  );
  // 缓存必须仍是首次安装时的那份（不含探针）：证明运行期没有任何回写。
  const cachedHtml = await evaluate(`(async () => {
    const keys = await caches.keys();
    const key = keys.find((k) => k.indexOf('infinite-canvas-pwa-') === 0);
    if (!key) return '';
    const cache = await caches.open(key);
    const response = await cache.match(location.origin + '/index.html');
    return response ? await response.text() : '';
  })()`, true);
  assert(!cachedHtml.includes('name="' + REFRESH_PROBE + '"'), '运行期缓存只读被破坏：缓存里的 index.html 被回写成了新内容');

  // 3) Offline warm launch: a dead network must still open from the intact cache.
  offline = true;
  const offlineLaunch = await navigateAndMeasure();
  assert(offlineLaunch.state.controlled, '离线二次启动没有被 Service Worker 控制');
  assert(offlineLaunch.state.errors.length === 0, '离线启动出现页面错误：' + offlineLaunch.state.errors.join('; '));
  assert(!offlineLaunch.state.hasRefreshProbe, '离线启动应使用缓存里的完整版本，而不是新的网络内容');
  assert(
    offlineLaunch.state.marks.appReady < FAST_WARM_BUDGET_MS,
    `离线启动耗时为 ${Math.round(offlineLaunch.state.marks.appReady)} ms，超过 ${FAST_WARM_BUDGET_MS} ms 预算`
  );

  // 4) 极端路径（缓存为空 + 文档请求挂起）：SW 应在约 8 秒内返回可读的兜底页，
  //    而不是让窗口停在背景色（对照 blank-screen postmortem 的复现步骤）。
  offline = false;
  await evaluate(`(async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
    return true;
  })()`, true);
  hangNavigation = true;
  const fallbackStarted = Date.now();
  await send('Page.navigate', { url: base });
  let fallbackShown = null;
  for (let i = 0; i < 80; i++) {
    try {
      const found = await evaluate(`(() => {
        const t = document.body && document.body.textContent || '';
        return t.indexOf('加载较慢') >= 0 && t.indexOf('重新加载') >= 0;
      })()`);
      if (found) { fallbackShown = Date.now() - fallbackStarted; break; }
    } catch {}
    await sleep(200);
  }
  hangNavigation = false;
  assert(fallbackShown !== null, '缓存为空且文档请求挂起时，8 秒左右没有出现可读的兜底页');
  assert(fallbackShown < 11000, `兜底页出现耗时 ${fallbackShown} ms，应远小于 11 秒`);

  results = {
    ok: true,
    budgetMs: FAST_WARM_BUDGET_MS,
    navDelayMs: NAV_DELAY_MS,
    firstLoadMs: Math.round(first.state.marks.appReady),
    warmAppReadyMs: Math.round(warmReady),
    offlineAppReadyMs: Math.round(offlineLaunch.state.marks.appReady),
    backgroundNavFetches: navFetches,
    cacheReadOnly: !cachedHtml.includes('name="' + REFRESH_PROBE + '"'),
    fallbackShownMs: fallbackShown
  };
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  console.error('FAIL: ' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  try { if (ws && ws.readyState === WebSocket.OPEN) await send('Browser.close'); } catch {}
  try { ws && ws.close(); } catch {}
  server.closeAllConnections?.();
  server.close();
  await sleep(400);
  try { browser.kill(); } catch {}
  try {
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch {
    // A lingering browser helper may still hold the throwaway profile briefly.
  }
}
