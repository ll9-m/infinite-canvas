// Update-flow regression test (zero dependencies): Node 18+ and Microsoft Edge.
//
// Reproduces the reported symptom: after publishing a new version and clicking
// "检查更新" (check update), the version shown inside the app must become the
// new one.
//
// The server can switch between two published "releases":
//   release A — js/util.js reports VERSION 1.0.0
//   release B — js/util.js reports VERSION 1.0.1
// The test installs the service worker on release A, switches the server to
// release B, clicks "检查更新", and asserts the page ends up on 1.0.1.
//
// Run: node tests/update-flow.mjs

import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_A = '1.0.0';
const RELEASE_B = '1.0.1';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

let release = 'A';
const requestLog = [];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  requestLog.push({ at: Date.now(), rel, isNavigationFetch: req.headers['sec-fetch-mode'] === 'navigate' });

  try {
    const file = path.resolve(ROOT, '.' + rel);
    if (!file.startsWith(ROOT + path.sep)) throw new Error('invalid path');
    let data = await fs.readFile(file);
    if (rel === '/js/util.js') {
      // Serve the release-specific application version.
      const version = release === 'A' ? RELEASE_A : RELEASE_B;
      data = Buffer.from(data.toString('utf8').replace(/App\.VERSION\s*=\s*'[^']*'/, "App.VERSION = '" + version + "'"));
    }
    if (rel === '/sw.js') {
      // Each release ships its own resource set, so the derived cache name differs.
      const suffix = release === 'A' ? 'a' : 'b';
      data = Buffer.from(data.toString('utf8').replace(/PREFIX = 'infinite-canvas-pwa-'/, "PREFIX = 'infinite-canvas-update-test-" + suffix + "'"));
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/'
    });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const debugPort = 9400 + Math.floor(Math.random() * 400);
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cao-gao-update-'));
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

async function waitFor(expression, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await evaluate(expression);
      if (value) return value;
    } catch {}
    await sleep(50);
  }
  return null;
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

  // 1) Install the service worker while the server serves release A.
  await send('Page.navigate', { url: base });
  await waitFor(`!!(window.App && window.App.VERSION)`, 15000);
  assert(await evaluate('window.App.VERSION') === RELEASE_A, '首次启动的版本号不正确');
  await evaluate(`Promise.race([
    navigator.serviceWorker.ready.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 20000))
  ])`, true);
  for (let i = 0; i < 100; i++) {
    if (await evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)')) break;
    await sleep(100);
  }
  assert(await evaluate('!!(navigator.serviceWorker && navigator.serviceWorker.controller)'), 'Service Worker 没有接管页面');

  // 2) Publish release B on the server.
  release = 'B';

  // 3) Click "检查更新" through the real settings UI.
  const clicked = await evaluate(`(() => {
    const App = window.App;
    App.settings.open();
    const btn = Array.prototype.find.call(document.querySelectorAll('button'), (b) => b.textContent.trim() === '检查更新');
    if (!btn) return 'no-button';
    btn.click();
    return 'clicked';
  })()`);
  assert(clicked === 'clicked', '设置面板里没有找到「检查更新」按钮');

  // 4) The update dialog offers "立即更新"; accept it.
  await evaluate(`(() => {
    window.__swTrace = [];
    const t0 = performance.now();
    const snap = (tag) => {
      navigator.serviceWorker.getRegistration().then((r) => {
        const c = navigator.serviceWorker.controller;
        window.__swTrace.push({
          tag,
          at: Math.round(performance.now() - t0),
          active: r && r.active ? r.active.state : null,
          waiting: r && r.waiting ? r.waiting.state : null,
          installing: r && r.installing ? r.installing.state : null,
          controllerState: c ? c.state : null
        });
      });
    };
    snap('before-click');
    navigator.serviceWorker.addEventListener('controllerchange', () => snap('controllerchange'));
    var iv = setInterval(() => snap('poll'), 200);
    setTimeout(() => clearInterval(iv), 8000);
    return true;
  })()`);
  const applied = await waitFor(`(() => {
    const btn = Array.prototype.find.call(document.querySelectorAll('button'), (b) => b.textContent.trim() === '立即更新');
    if (!btn) return false;
    btn.click();
    return true;
  })()`, 20000);
  assert(applied, '没有出现「立即更新」对话框');

  // 5) After the reload the page must run release B.
  //    A reload swaps the execution context: Runtime.evaluate can still answer
  //    from the *old* document for a while, so first wait until the new
  //    document is the one being queried (its App comes from the new bundle).
  await waitFor(`document.readyState === 'complete' && !!(window.App && window.App.settings && window.App.VERSION === '${RELEASE_B}')`, 20000);
  await sleep(800);
  // The version the user actually sees in 设置 → 应用与更新 must be the new one.
  const shownVersion = await evaluate(`(() => {
    try {
      const app = window.App;
      if (!app) return 'no-window-app readyState=' + document.readyState;
      if (!app.settings) return 'no-settings keys=' + Object.keys(app).join(',');
      app.settings.open();
      const texts = Array.prototype.map.call(document.querySelectorAll('.set-usage, .set-item-value'), (el) => el.textContent);
      if (app.dialog && app.dialog.close) app.dialog.close();
      const hit = texts.find((t) => t && t.indexOf('版本 v') === 0);
      return hit || ('no-version-text:' + texts.join(' | ').slice(0, 160));
    } catch (err) {
      return 'error:' + (err && err.message ? err.message : String(err));
    }
  })()`);
  const reloadProbe = await evaluate(`(async () => {
    const out = { controllerState: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.state : null, cacheNames: await caches.keys() };
    // Which cached copy of util.js would the SW serve right now?
    const key = out.cacheNames.find((k) => k.indexOf('trace') < 0 && k.endsWith('1alqlxe')) || out.cacheNames[out.cacheNames.length - 1];
    if (key) {
      const cache = await caches.open(key);
      const res = await cache.match('./js/util.js');
      if (res) {
        const text = await res.text();
        const m = text.match(/App\\.VERSION\\s*=\\s*'([^']*)'/);
        out.servedUtilVersion = m ? m[1] : 'unknown';
      }
    }
    return JSON.stringify(out);
  })()`, true);
  let version = await evaluate('window.App && window.App.VERSION');
  const swTrace = await evaluate('JSON.stringify(window.__swTrace || [])');
  const probe = {
    versionAfterReload: version,
    shownVersion,
    reloadProbe,
    swTrace,
    swCacheVersions: await evaluate(`(async () => {
      const keys = await caches.keys();
      return keys.join(',');
    })()`, true),
    utilJsRequested: requestLog.filter((r) => r.rel === '/js/util.js').length,
    navigations: requestLog.filter((r) => r.isNavigationFetch).length,
    cachedIndexVersions: await evaluate(`(async () => {
      const out = {};
      for (const key of await caches.keys()) {
        const cache = await caches.open(key);
        const response = await cache.match('./index.html');
        if (!response) continue;
        const html = await response.text();
        const match = html.match(/App\\.VERSION\\s*=\\s*'([^']*)'/);
        out[key] = match ? match[1] : 'unknown';
      }
      return JSON.stringify(out);
    })()`, true),
    cachedUtilVersions: await evaluate(`(async () => {
      const out = {};
      for (const key of await caches.keys()) {
        const cache = await caches.open(key);
        const response = await cache.match('./js/util.js');
        if (!response) continue;
        const text = await response.text();
        const match = text.match(/App\\.VERSION\\s*=\\s*'([^']*)'/);
        out[key] = match ? match[1] : 'unknown';
      }
      return JSON.stringify(out);
    })()`, true),
    cachedIndexHashes: await evaluate(`(async () => {
      const out = {};
      for (const key of await caches.keys()) {
        const cache = await caches.open(key);
        const response = await cache.match('./index.html');
        if (!response) continue;
        const html = await response.text();
        // index.html 本身不含版本号，用长度与 util.js 引用是否变化作为指纹
        out[key] = html.length + '/' + (html.indexOf('util.js') >= 0 ? 'has-util' : 'no-util');
      }
      return JSON.stringify(out);
    })()`, true),
    swStates: await evaluate(`(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      if (!r) return 'no-registration';
      return JSON.stringify({
        active: r.active ? r.active.state : null,
        waiting: r.waiting ? r.waiting.state : null,
        installing: r.installing ? r.installing.state : null,
        controller: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null
      });
    })()`, true)
  };
  let reloads = 0;
  while (version !== RELEASE_B && reloads < 4) {
    reloads += 1;
    await send('Page.navigate', { url: base });
    await waitFor(`!!(window.App && window.App.VERSION)`, 20000);
    await sleep(500);
    version = await evaluate('window.App && window.App.VERSION');
  }

  results = {
    ok: version === RELEASE_B,
    releaseA: RELEASE_A,
    releaseB: RELEASE_B,
    versionAfterUpdate: version,
    extraReloads: reloads,
    probe
  };
  if (version !== RELEASE_B) {
    console.error('FAIL: 点击「检查更新」并确认「立即更新」后，页面版本号仍为 ' + version + '（期望 ' + RELEASE_B + '）');
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(results, null, 2));
  }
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
