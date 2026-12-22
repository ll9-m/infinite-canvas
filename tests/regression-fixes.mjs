// Regression pass: 2026-12-21 修复轮的行为回归（零依赖，需 Microsoft Edge / Chrome）。
//
// 覆盖此前巡检没测到、靠实机探针才发现的缺陷：
//   设置导入 / 恢复默认后画笔状态、缩放手柄空点、层级上移下移、等间距对笔迹、
//   复制粘贴引用重映射、空格键激活按钮、Service Worker 重启后的缓存与离线启动、
//   吸附连线的选中框、删除思维导图分支后的悬空连线。
//
// Run: node tests/regression-fixes.mjs

import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
    path.join(process.env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe')
  ].filter(Boolean);
  const found = candidates.find((p) => fsSync.existsSync(p));
  if (!found) throw new Error('找不到 Edge / Chrome；可用 EDGE_PATH 指定浏览器可执行文件');
  return found;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  try {
    const file = path.resolve(ROOT, '.' + rel);
    if (!file.startsWith(ROOT + path.sep)) throw new Error('invalid path');
    const data = await fs.readFile(file);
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
const debugPort = 9300 + Math.floor(Math.random() * 300);
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cao-gao-regression-'));
const browser = spawn(findBrowser(), [
  '--headless=new',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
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
const pageErrors = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression, awaitPromise = false) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true
  });
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails;
    throw new Error((detail.exception && detail.exception.description) || detail.text || '页面内求值失败');
  }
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

const checks = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) });
  } catch (error) {
    checks.push({ name, ok: false, detail: String((error && error.message) || error).slice(0, 400) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const APP_READY = `!!(document.readyState === 'complete' && window.App && App.state && App.state.doc && App.el && App.el.pageStrip)`;

/* 清空当前页并重置历史，供每个用例从干净状态开始 */
const RESET_PAGE = `(() => {
  const page = App.currentPage();
  page.elements.length = 0;
  App.state.selection = [];
  App.state.group = null;
  App.history.clear();
  return true;
})()`;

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
    if (message.id && pending.has(message.id)) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else request.resolve(message.result);
      return;
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const detail = message.params.exceptionDetails || {};
      pageErrors.push((detail.exception && detail.exception.description) || detail.text || 'unknown');
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');

  const load = async () => {
    await send('Page.navigate', { url: base });
    const ready = await waitFor(APP_READY, 20000);
    assert(ready, '应用没有完成初始化');
    await sleep(400);
  };
  await load();

  // ---------- 设置：导入 / 恢复默认后运行态要跟上 ----------
  await check('导入设置备份后画笔状态立即生效', async () => {
    const r = await evaluate(`(() => {
      const res = App.settings.importFile(JSON.stringify({
        settings: { penColor: '#E11D48', penWidth: 9, penType: 'brush', shapeKind: 'ellipse' }
      }));
      return {
        ok: res.ok,
        statePenColor: App.state.penColor,
        statePenWidth: App.state.penWidth,
        statePenType: App.state.penType,
        stateShapeKind: App.state.shapeKind,
        inputValue: (document.getElementById('pen-color') || {}).value
      };
    })()`);
    assert(r.ok, '导入应当成功');
    assert(r.statePenColor === '#E11D48', '画笔颜色未同步：' + r.statePenColor);
    assert(r.statePenWidth === 9, '画笔粗细未同步：' + r.statePenWidth);
    assert(r.statePenType === 'brush', '笔型未同步：' + r.statePenType);
    assert(r.stateShapeKind === 'ellipse', '形状类型未同步：' + r.stateShapeKind);
    return `画笔 ${r.statePenColor} / ${r.statePenWidth}px / ${r.statePenType} / ${r.stateShapeKind}`;
  });

  await check('恢复默认设置后画笔状态与控件同步', async () => {
    const r = await evaluate(`(() => {
      App.settings.set('penColor', '#E11D48');
      App.settings.set('penWidth', 9);
      App.state.penColor = '#E11D48';
      App.state.penWidth = 9;
      App.settings.open();
      const btn = Array.prototype.slice.call(document.querySelectorAll('button'))
        .filter((b) => b.textContent === '恢复默认设置')[0];
      if (!btn) return { missing: true };
      btn.click();
      const input = document.getElementById('pen-color');
      return {
        statePenColor: App.state.penColor,
        settingsPenColor: App.settings.get('penColor'),
        statePenWidth: App.state.penWidth,
        inputValue: input && input.value
      };
    })()`);
    assert(!r.missing, '设置面板里找不到「恢复默认设置」按钮');
    assert(r.statePenColor === r.settingsPenColor, '运行态仍是旧颜色：' + r.statePenColor);
    assert(r.statePenWidth === 4, '运行态仍是旧粗细：' + r.statePenWidth);
    assert(String(r.inputValue).toLowerCase() === r.settingsPenColor.toLowerCase(),
      '工具栏取色器未同步：' + r.inputValue);
    return `画笔回到 ${r.statePenColor} / ${r.statePenWidth}px`;
  });

  // ---------- 撤销栈：空操作不该占位 ----------
  await check('点击缩放手柄不拖动不产生空撤销步', async () => {
    await evaluate(RESET_PAGE);
    const before = await evaluate(`(() => {
      const el = App.model.create('shape', { x: 200, y: 200, w: 180, h: 120 });
      App.addElement(el);
      App.interaction.select([el.id], false);
      App.render.request();
      return App.history.undoLabel();
    })()`);
    await sleep(300);
    const handle = await evaluate(`(() => {
      const se = (App.render.overlay.handles || []).find((h) => h.id === 'se');
      if (!se) return null;
      const rect = document.getElementById('canvas').getBoundingClientRect();
      const s = App.viewport.toScreen(se.x, se.y);
      return { x: rect.left + s.x, y: rect.top + s.y };
    })()`);
    assert(handle, '没有拿到缩放手柄的屏幕坐标');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x, y: handle.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handle.x, y: handle.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle.x, y: handle.y, button: 'left', clickCount: 1 });
    await sleep(200);
    const after = await evaluate(`App.history.undoLabel()`);
    assert(after === before, `撤销栈顶从「${before}」变成了「${after}」`);
    return `撤销栈顶仍是「${after}」`;
  });

  // ---------- 层级：置顶后仍能下移 ----------
  await check('置顶后再「下移一层」生效', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      page.elements.length = 0;
      App.history.clear();
      const a = App.model.create('shape', { x: 0, y: 0, w: 50, h: 50 });
      const b = App.model.create('shape', { x: 60, y: 0, w: 50, h: 50 });
      App.addElement(a);
      App.addElement(b);
      App.interaction.select([a.id], false);
      App.reorder('front');
      const afterFront = App.model.sortedElements(page).map((e) => (e.id === a.id ? 'A' : 'B')).join('');
      App.reorder('backward');
      const afterBackward = App.model.sortedElements(page).map((e) => (e.id === a.id ? 'A' : 'B')).join('');
      App.undo();
      const afterUndo = App.model.sortedElements(page).map((e) => (e.id === a.id ? 'A' : 'B')).join('');
      return { afterFront, afterBackward, afterUndo };
    })()`);
    assert(r.afterFront === 'BA', '置顶后 A 应在最上层，实际 ' + r.afterFront);
    assert(r.afterBackward === 'AB', '下移一层后 A 应落到 B 之下，实际 ' + r.afterBackward);
    assert(r.afterUndo === 'BA', '撤销下移后应回到置顶状态，实际 ' + r.afterUndo);
    return `${r.afterFront} → ${r.afterBackward}（撤销回到 ${r.afterUndo}）`;
  });

  // ---------- 等间距：笔迹要真的动 ----------
  await check('等间距分布对笔迹生效且不写脏字段', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      page.elements.length = 0;
      App.history.clear();
      const mk = (x) => App.model.create('ink', { points: [{ x, y: 10 }, { x: x + 20, y: 30 }], width: 4, color: '#000' });
      const inks = [mk(0), mk(100), mk(400)];
      inks.forEach((e) => App.addElement(e));
      App.interaction.select(inks.map((e) => e.id), false);
      App.distributeSelection('h');
      const after = inks.map((e) => e.points[0].x);
      const junk = inks.map((e) => e.x);
      App.undo();
      const undone = inks.map((e) => e.points[0].x);
      return { after, junk, undone };
    })()`);
    assert(r.after[1] !== 100, '中间那笔没有移动：' + r.after.join(','));
    assert(r.junk.every((v) => v === undefined || v === null), '笔迹被写入了无用的 x 字段：' + r.junk.join(','));
    assert(r.undone[1] === 100, '撤销后应回到原位：' + r.undone.join(','));
    return `点列 ${r.after.join(' / ')}（撤销回到 ${r.undone.join(' / ')}）`;
  });

  // ---------- 复制粘贴：引用要跟着副本走 ----------
  await check('复制粘贴思维导图：副本连线指向副本', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      page.elements.length = 0;
      App.history.clear();
      const root = App.model.create('mindNode', { x: 0, y: 0, w: 170, h: 46, text: 'root' });
      App.addElement(root);
      App.createMindChild(root.id);
      if (App.overlay.closeEditor) App.overlay.closeEditor();
      const originalIds = page.elements.map((e) => e.id);
      App.interaction.select(originalIds, false);
      App.copySelection();
      App.pasteClipboard();
      const pastedIds = page.elements.map((e) => e.id).filter((id) => originalIds.indexOf(id) < 0);
      const connectors = page.elements.filter((e) => e.type === 'connector');
      const pointingToOriginals = connectors.filter((c) => originalIds.indexOf(c.fromId) >= 0 || originalIds.indexOf(c.toId) >= 0).length;
      const pastedNodes = page.elements.filter((e) => e.type === 'mindNode' && pastedIds.indexOf(e.id) >= 0);
      const parentIsOriginal = pastedNodes.filter((n) => n.parentId && originalIds.indexOf(n.parentId) >= 0).length;
      return { connectors: connectors.length, pointingToOriginals, parentIsOriginal, pastedNodes: pastedNodes.length };
    })()`);
    assert(r.connectors === 2, '应有 2 条连线（原件 + 副本），实际 ' + r.connectors);
    assert(r.pointingToOriginals === 1, '副本连线不应指向原件，实际有 ' + r.pointingToOriginals + ' 条指向原件');
    assert(r.parentIsOriginal === 0, '副本节点的父节点不应是原件');
    return `连线 ${r.connectors} 条，仅原件那条指向原件`;
  });

  // ---------- 键盘：空格留给按钮激活 ----------
  await check('空格键不吞掉按钮的原生激活', async () => {
    const r = await evaluate(`(() => {
      const btn = document.querySelector('.tb-btn') || document.querySelector('button');
      btn.focus();
      const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
      btn.dispatchEvent(e);
      App.tools.setSpaceDown(false);
      return { prevented: e.defaultPrevented };
    })()`);
    assert(r.prevented === false, '空格在按钮上被 preventDefault，键盘用户无法激活按钮');
    return '未拦截默认行为';
  });

  // ---------- 吸附连线：选中框要贴合真实端点 ----------
  await check('吸附连线的选中框贴合真实端点', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      page.elements.length = 0;
      App.history.clear();
      const root = App.model.create('mindNode', { x: 100, y: 100, w: 170, h: 46, text: 'root' });
      App.addElement(root);
      App.createMindChild(root.id);
      if (App.overlay.closeEditor) App.overlay.closeEditor();
      const conn = page.elements.find((e) => e.type === 'connector');
      const frame = App.model.selectionFrame(page, [conn.id]);
      const ends = App.render.connectorEndpoints(conn, page);
      return { frame, ends, raw: [conn.x1, conn.y1, conn.x2, conn.y2] };
    })()`);
    assert(Math.abs(r.frame.cx - (r.ends.x1 + r.ends.x2) / 2) < 1,
      `选中框中心 ${r.frame.cx} 与连线中心 ${(r.ends.x1 + r.ends.x2) / 2} 不符`);
    assert(r.frame.w > 100, '选中框宽度异常：' + r.frame.w);
    return `选中框 ${Math.round(r.frame.w)}×${Math.round(r.frame.h)} @ (${Math.round(r.frame.cx)}, ${Math.round(r.frame.cy)})`;
  });

  // ---------- 删除思维导图分支：不应残留悬空连线 ----------
  await check('删除思维导图分支不残留悬空连线', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      page.elements.length = 0;
      App.history.clear();
      const root = App.model.create('mindNode', { x: 0, y: 0, w: 170, h: 46, text: 'root' });
      App.addElement(root);
      App.createMindChild(root.id);
      if (App.overlay.closeEditor) App.overlay.closeEditor();
      App.deleteMindSubtree(root.id);
      const left = page.elements.filter((e) => e.type === 'connector').length;
      App.undo();
      const restored = page.elements.filter((e) => e.type === 'connector').length;
      return { left, restored };
    })()`);
    assert(r.left === 0, '删除分支后仍残留 ' + r.left + ' 条连线');
    assert(r.restored === 1, '撤销后连线应恢复，实际 ' + r.restored);
    return `删除后 0 条，撤销恢复 ${r.restored} 条`;
  });

  // ---------- 页面：撤销新建 / 删除后当前页必须仍然有效 ----------
  await check('撤销新建页面后当前页仍指向存在的页且状态正确', async () => {
    const r = await evaluate(`(() => {
      const doc = App.state.doc;
      while (doc.pages.length > 1) doc.pages.pop();
      App.state.currentPageId = doc.pages[0].id;
      App.history.clear();
      App.addPage();
      App.undo();
      const idx = doc.pages.findIndex((p) => p.id === App.state.currentPageId);
      const status = document.getElementById('st-pages').textContent;
      App.redo();
      const redoValid = !!App.model.findPage(doc, App.state.currentPageId);
      App.undo();
      return { valid: idx >= 0, idx, status, redoValid };
    })()`);
    assert(r.valid, '撤销新建后当前页 id 指向了已删除的页面');
    assert(r.idx === 0, '当前页索引应回落到 0，实际 ' + r.idx);
    assert(!/第 0 /.test(r.status), '状态栏不应显示「第 0 页」，实际：' + r.status);
    assert(r.redoValid, '重做后当前页应有效');
    return r.status;
  });

  await check('删除当前页→撤销 恢复该页且当前页有效', async () => {
    const r = await evaluate(`(() => {
      const doc = App.state.doc;
      while (doc.pages.length > 1) doc.pages.pop();
      App.state.currentPageId = doc.pages[0].id;
      App.history.clear();
      App.addPage(); App.addPage();
      const cur = App.state.currentPageId;
      App.removePage(cur);
      const afterDelValid = !!App.model.findPage(doc, App.state.currentPageId);
      App.undo();
      const afterUndoValid = !!App.model.findPage(doc, App.state.currentPageId);
      const restored = !!App.model.findPage(doc, cur);
      return { afterDelValid, afterUndoValid, restored };
    })()`);
    assert(r.afterDelValid, '删除当前页后当前页应有效');
    assert(r.afterUndoValid, '撤销删除后当前页应有效');
    assert(r.restored, '撤销应恢复被删除的页面');
    return '删除/撤销后当前页均有效';
  });

  // ---------- Service Worker：重启后缓存名与离线启动 ----------
  await check('Service Worker 重启后缓存名不丢失', async () => {
    const before = JSON.parse(await evaluate(`caches.keys().then((k) => JSON.stringify(k))`, true));
    assert(before.length >= 1, '首次加载后应已有预缓存');
    await send('ServiceWorker.enable');
    await send('ServiceWorker.stopAllWorkers');
    await sleep(500);
    await load();
    await sleep(1200);
    const after = JSON.parse(await evaluate(`caches.keys().then((k) => JSON.stringify(k))`, true));
    const pendingCaches = after.filter((k) => k.endsWith('pending'));
    assert(pendingCaches.length === 0, 'SW 重启后退回了占位缓存：' + pendingCaches.join(','));
    assert(after.length >= 1, '重启后缓存被清空了');
    return `缓存 ${after.join(', ')}`;
  });

  await check('Service Worker 重启后断网仍能启动', async () => {
    await send('ServiceWorker.enable');
    await send('ServiceWorker.stopAllWorkers');
    await sleep(500);
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    try {
      await send('Page.navigate', { url: base });
      const ready = await waitFor(APP_READY, 8000);
      assert(ready, '断网后应用没能从缓存启动');
    } finally {
      await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    }
    return '离线启动成功';
  });

  results = {
    ok: checks.every((c) => c.ok) && pageErrors.length === 0,
    passed: checks.filter((c) => c.ok).length,
    failed: checks.filter((c) => !c.ok).length,
    pageErrors
  };
} catch (error) {
  results = { ok: false, error: String((error && error.message) || error), checks, pageErrors };
}

for (const c of checks) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ' — ' + c.detail : ''}`);
}
console.log(JSON.stringify(results, null, 2));

try { ws && ws.close(); } catch {}
browser.kill();
server.close();
process.exit(results && results.ok ? 0 : 1);
