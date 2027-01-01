// Regression pass: 1.3.8 修复轮的行为回归（零依赖，需 Node 18+ 与 Microsoft Edge / Chrome）。
//
// 覆盖 1.3.8 修复轮靠实机探针才发现的缺陷，按提交主题分组：
//   ① 草稿库持久化与导入安全：重命名 / 复制不落盘、单文件「合并」实为替换、
//      合并后 id 冲突、整库备份重复导入翻倍、拖放 JSON 报错、撤销合并后页码失效
//   ② 属性面板与自由变换、选择与组合
//   ③ 设置校验、对话框与快捷键、缩放与层级
//   ④ Service Worker 更新流程与本地文件夹后端
//   ⑤ SVG 导入 transform
//
// Run: node tests/regression-1.3.8.mjs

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
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cao-gao-regression-138-'));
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

async function evaluate(expression, awaitPromise = true) {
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

const APP_READY = `document.readyState === 'complete' && !!(window.App && App.state && App.state.doc && App.el && App.el.pageStrip && document.getElementById('st-save'))`;

/* 回到「单草稿、单页、空页面」的干净起点（不依赖刷新） */
const CLEAN = `(() => {
  while (App.state.drafts.length > 1) App.draft.remove(App.state.drafts[App.state.drafts.length - 1].id);
  const doc = App.state.doc;
  while (doc.pages.length > 1) doc.pages.pop();
  doc.pages[0].elements.length = 0;
  App.state.currentPageId = doc.pages[0].id;
  App.state.selection = []; App.state.group = null; App.state.anchorEdit = null;
  if (App.overlay.cancelEditor) App.overlay.cancelEditor();
  App.history.clear();
  App.viewport.reset(); App.onViewportChanged();
  return true;
})()`;

/* 统计自动保存调度次数（不改动真实保存逻辑） */
const SAVE_SPY = `(() => {
  window.__saves = 0;
  if (!App.storage.__origSchedule) {
    App.storage.__origSchedule = App.storage.scheduleSave;
    App.storage.__origSaveNow = App.storage.saveNow;
    App.storage.scheduleSave = function (g) { window.__saves += 1; return App.storage.__origSchedule.call(App.storage, g); };
    App.storage.saveNow = function (g) { window.__saves += 1; return App.storage.__origSaveNow.call(App.storage, g); };
  }
  return true;
})()`;

const key = (k, code, vk, modifiers = 0) => send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  .then(() => send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }));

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
      pageErrors.push(((detail.exception && detail.exception.description) || detail.text || 'unknown').split('\n')[0]);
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

  // =====================================================================
  // ① 草稿库持久化与导入安全
  // =====================================================================

  await check('草稿重命名会触发保存，刷新后新名称保留', async () => {
    await evaluate(CLEAN);
    await sleep(1000);                 // 等此前调度的保存落定，避免把旧名称一起带走
    await evaluate(SAVE_SPY);
    const renamed = await evaluate('App.draft.rename(App.state.draftId, "重命名持久化")');
    await sleep(600);
    const saves = await evaluate('window.__saves');
    assert(renamed === true, '重命名应成功');
    assert(saves > 0, '重命名没有调度保存（saves=' + saves + '）');
    await sleep(1200);
    await load();
    const name = await evaluate('App.draft.active().name');
    assert(name === '重命名持久化', '刷新后名称回退为「' + name + '」');
    return `刷新后仍为「${name}」`;
  });

  await check('草稿复制会触发保存，刷新后副本保留', async () => {
    await evaluate(CLEAN);
    await sleep(1000);
    await evaluate(SAVE_SPY);
    const before = await evaluate('App.state.drafts.length');
    await evaluate('App.draft.duplicate(App.state.draftId)');
    await sleep(600);
    const saves = await evaluate('window.__saves');
    assert(saves > 0, '复制没有调度保存（saves=' + saves + '）');
    await sleep(1200);
    await load();
    const after = await evaluate('App.state.drafts.length');
    assert(after === before + 1, `刷新后副本丢失：${before} → ${after}`);
    return `草稿数 ${before} → ${after}`;
  });

  await check('单文件「合并到当前草稿」追加页面且可撤销，不替换现有内容', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(async () => {
      App.addElement(App.model.create('shape', { x: 0, y: 0, w: 100, h: 80 }));
      App.addPage();
      App.addElement(App.model.create('shape', { x: 50, y: 50, w: 100, h: 80 }));
      const before = { pages: App.state.doc.pages.length, els: App.state.doc.pages.map((p) => p.elements.length).join(',') };
      const foreign = { version: 1, pages: [{ id: 'ext_page_1', name: '外部页', background: '#1C1917', elements: [{ id: 'ext_el_1', type: 'shape', kind: 'rect', x: 0, y: 0, w: 10, h: 10 }] }] };
      const file = new File([JSON.stringify(foreign)], '外部草稿.json', { type: 'application/json' });
      const orig = App.dialog.choose;
      App.dialog.choose = () => Promise.resolve('merge');
      App.importJSONFiles([file]);
      await new Promise((r) => setTimeout(r, 700));
      App.dialog.choose = orig;
      const after = { pages: App.state.doc.pages.length, els: App.state.doc.pages.map((p) => p.elements.length).join(','), canUndo: App.history.canUndo() };
      App.undo();
      const undone = { pages: App.state.doc.pages.length, curValid: !!App.model.findPage(App.state.doc, App.state.currentPageId) };
      return { before, after, undone };
    })()`);
    assert(r.after.pages === r.before.pages + 1, `合并后应为 ${r.before.pages + 1} 页，实际 ${r.after.pages}（${r.after.els}）`);
    assert(r.after.canUndo, '合并应可撤销');
    assert(r.undone.pages === r.before.pages && r.undone.curValid, '撤销合并后应回到原页数且当前页有效');
    return `${r.before.pages} 页 → ${r.after.pages} 页 → 撤销 ${r.undone.pages} 页`;
  });

  await check('多文件「合并」重新生成 id：无冲突、引用重映射、编辑只改合并页', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(async () => {
      const t = App.model.create('text', { x: 0, y: 0, w: 200, h: 40, text: '原件' });
      App.addElement(t);
      App.createMindNodeAt(0, 200);
      const root = App.currentPage().elements.find((e) => e.type === 'mindNode');
      App.createMindChild(root.id);
      App.overlay.closeEditor();
      const child = App.currentPage().elements.find((e) => e.type === 'mindNode' && e.parentId === root.id);
      App.addPage();
      App.addElement(App.model.create('shape', { x: 0, y: 0, w: 100, h: 100 }));
      const doc = App.state.doc;
      const mk = (p, i) => new File([JSON.stringify({ version: 1, pages: [App.model.clone(p)] })], 'p' + i + '.json', { type: 'application/json' });
      const orig = App.dialog.choose;
      App.dialog.choose = () => Promise.resolve('merge');
      App.importJSONFiles([mk(doc.pages[0], 1), mk(doc.pages[1], 2)]);
      await new Promise((r) => setTimeout(r, 700));
      App.dialog.choose = orig;
      const ids = {};
      let dupEl = 0;
      doc.pages.forEach((p) => p.elements.forEach((e) => { ids[e.id] = (ids[e.id] || 0) + 1; if (ids[e.id] > 1) dupEl += 1; }));
      const pageIds = doc.pages.map((p) => p.id);
      const dupPage = pageIds.length - new Set(pageIds).size;
      const merged = doc.pages[2];
      const mRoot = merged.elements.find((e) => e.type === 'mindNode' && !e.parentId);
      const mChild = merged.elements.find((e) => e.type === 'mindNode' && e.parentId);
      const mConn = merged.elements.find((e) => e.type === 'connector');
      const refsOk = mRoot && mChild && mConn && mChild.parentId === mRoot.id && mConn.fromId === mRoot.id && mConn.toId === mChild.id;
      const mText = merged.elements.find((e) => e.type === 'text');
      App.switchPage(merged.id);
      await new Promise((r) => setTimeout(r, 100));
      App.editElement(mText.id);
      const editor = document.querySelector('#overlay textarea.ov-editor');
      if (editor) { editor.value = '在合并页修改'; editor.dispatchEvent(new Event('input', { bubbles: true })); }
      App.overlay.closeEditor();
      await new Promise((r) => setTimeout(r, 100));
      return {
        dupEl, dupPage, refsOk,
        originalText: doc.pages[0].elements.find((e) => e.type === 'text').text,
        mergedText: mText.text,
        pageIdChanged: merged.id !== doc.pages[0].id && pageIds[2] !== 'undefined'
      };
    })()`);
    assert(r.dupEl === 0, `合并后仍有 ${r.dupEl} 个重复元素 id`);
    assert(r.dupPage === 0, '合并后页面 id 重复');
    assert(r.refsOk, '合并页的父子关系 / 连线端点没有重映射到副本');
    assert(r.mergedText === '在合并页修改', `合并页文本应为「在合并页修改」，实际「${r.mergedText}」`);
    assert(r.originalText === '原件', `原页面文本被改成「${r.originalText}」`);
    return 'id 无冲突，引用指向副本，编辑只影响合并页';
  });

  await check('整库备份重复导入幂等：已存在的草稿跳过、不翻倍', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(async () => {
      /* 先造一份含两个草稿的备份，再恢复出厂模拟「换机器」，然后把同一份备份导入两次 */
      App.draft.create('备份甲');
      App.draft.create('备份乙');
      const payload = App.draft.payload();
      payload.kind = 'library';
      await new Promise((done) => App.factoryReset(done));
      const base = App.state.drafts.length;
      const mk = () => new File([JSON.stringify(payload)], '草稿库.json', { type: 'application/json' });
      App.importJSONFiles([mk()]);
      await new Promise((r) => setTimeout(r, 600));
      const once = App.state.drafts.length;
      const toastOnce = document.getElementById('toast').textContent;
      App.importJSONFiles([mk()]);
      await new Promise((r) => setTimeout(r, 600));
      const twice = App.state.drafts.length;
      const toastTwice = document.getElementById('toast').textContent;
      return { base, inPayload: payload.drafts.length, once, twice, toastOnce, toastTwice, names: App.state.drafts.map((d) => d.name) };
    })()`);
    assert(r.once === r.base + r.inPayload, `首次恢复应新增 ${r.inPayload} 个草稿：${r.base} → ${r.once}`);
    assert(r.twice === r.once, `重复导入不应翻倍：${r.once} → ${r.twice}（${r.names.join('、')}）`);
    assert(/跳过/.test(r.toastTwice), '重复导入应提示跳过了已存在的草稿：' + r.toastTwice);
    return `${r.base} → ${r.once} → ${r.twice}；「${r.toastTwice}」`;
  });

  await check('拖放草稿 JSON 到画布可导入且不报错', async () => {
    await evaluate(CLEAN);
    const errorsBefore = pageErrors.length;
    const r = await evaluate(`(async () => {
      const before = App.state.drafts.length;
      const payload = { version: 1, pages: [{ id: 'drop1', name: '拖放页', elements: [] }] };
      const dt = new DataTransfer();
      dt.items.add(new File([JSON.stringify(payload)], 'drop.json', { type: 'application/json' }));
      const ev = new DragEvent('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', { value: dt });
      const orig = App.dialog.choose;
      App.dialog.choose = () => Promise.resolve('new');
      document.getElementById('stage').dispatchEvent(ev);
      await new Promise((r) => setTimeout(r, 700));
      App.dialog.choose = orig;
      return { before, after: App.state.drafts.length };
    })()`);
    await sleep(200);
    assert(pageErrors.length === errorsBefore, '拖放时页面抛出异常：' + pageErrors.slice(errorsBefore).join(' | '));
    assert(r.after === r.before + 1, `拖放后草稿数应 +1，实际 ${r.before} → ${r.after}`);
    return `草稿 ${r.before} → ${r.after}`;
  });

  await check('关闭自动保存后导入：草稿库条目与当前文档保持一致', async () => {
    await evaluate(CLEAN);
    await evaluate('App.settings.set("autoSave", false)');
    const r = await evaluate(`(async () => {
      const foreign = { version: 1, pages: [{ id: 'ext_page_2', name: '外部', background: '#1C1917', elements: [] }] };
      const file = new File([JSON.stringify(foreign)], 'x.json', { type: 'application/json' });
      const orig = App.dialog.choose;
      App.dialog.choose = () => Promise.resolve('merge');
      App.importJSONFiles([file]);
      await new Promise((r) => setTimeout(r, 700));
      App.dialog.choose = orig;
      const a = App.draft.active();
      return { sameRef: a.doc === App.state.doc, statePages: App.state.doc.pages.map((p) => p.id).join(','), entryPages: a.doc.pages.map((p) => p.id).join(',') };
    })()`);
    await evaluate('App.settings.set("autoSave", true)');
    assert(r.sameRef, `条目与当前文档脱节：state=${r.statePages} entry=${r.entryPages}`);
    return '条目与当前文档一致';
  });

  await check('撤销多文件「合并」后当前页有效，状态栏不出现「第 0 页」', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(async () => {
      const f = (i) => new File([JSON.stringify({ version: 1, pages: [{ id: 'm' + i, name: 'M' + i, elements: [] }] })], 'm' + i + '.json', { type: 'application/json' });
      const orig = App.dialog.choose;
      App.dialog.choose = () => Promise.resolve('merge');
      App.importJSONFiles([f(1), f(2)]);
      await new Promise((r) => setTimeout(r, 600));
      App.dialog.choose = orig;
      App.undo();
      return { pages: App.state.doc.pages.length, curValid: !!App.model.findPage(App.state.doc, App.state.currentPageId), status: document.getElementById('st-pages').textContent };
    })()`);
    assert(r.curValid && !/第 0 /.test(r.status), `撤销后当前页无效：${r.status}`);
    return r.status;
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
