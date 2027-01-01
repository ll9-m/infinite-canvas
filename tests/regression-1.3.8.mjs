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

/* 模拟发布的两个开关（④ Service Worker 用例使用）：
   releaseVersion —— 改写 js/util.js 里的 App.VERSION：SW 注册 URL 与缓存名都跟着变，
                     且 PREFIX 不变，才能复现「新旧两份缓存并存」的竞争
   failAsset      —— 对某个资源返回 503，模拟刷新资源时服务器抖动 */
let releaseVersion = null;
let failAsset = null;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  try {
    if (failAsset && rel === failAsset) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end('unavailable');
      return;
    }
    const file = path.resolve(ROOT, '.' + rel);
    if (!file.startsWith(ROOT + path.sep)) throw new Error('invalid path');
    let data = await fs.readFile(file);
    if (rel === '/js/util.js' && releaseVersion) {
      data = Buffer.from(data.toString('utf8').replace(/App\.VERSION\s*=\s*'[^']*'/, `App.VERSION = '${releaseVersion}'`));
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

  // =====================================================================
  // ② 属性面板与自由变换、选择与组合、吸附与分布、覆盖层
  // =====================================================================

  /* 世界坐标 → CDP 视口坐标 */
  const at = async (x, y) => evaluate(`(() => { const r = document.getElementById('canvas').getBoundingClientRect(); const s = App.viewport.toScreen(${x}, ${y}); return { x: r.left + s.x, y: r.top + s.y }; })()`);
  /* 在属性面板某个数字输入框里模拟用户输入并提交（change） */
  const INSP_SET = (id, value) => evaluate(`(() => { const inp = document.getElementById('${id}'); if (!inp) return 'no-input'; inp.focus(); inp.value = ${JSON.stringify(String(value))}; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); inp.blur(); return 'ok'; })()`);

  await check('属性面板 X 输入：对象被拖动后再输入，落到输入值而不是累加偏移', async () => {
    await evaluate(CLEAN);
    const id = await evaluate(`(() => { const a = App.model.create('shape', { x: 100, y: 100, w: 200, h: 120 }); App.addElement(a); App.interaction.select([a.id], false); const o = App.capturePositions([a.id]); App.translatePositions([a.id], 400, 0); App.commitMove([a.id], o); return a.id; })()`);
    await sleep(250);
    const shown = await evaluate('document.getElementById("insp-x").value');
    await INSP_SET('insp-x', 520);
    await sleep(120);
    const x = await evaluate(`App.model.findInPage(App.currentPage(), ${JSON.stringify(id)}).x`);
    assert(String(shown) === '500', `面板应显示拖动后的 X=500，实际 ${shown}`);
    assert(x === 520, `输入 520 后 X 应为 520，实际 ${x}`);
    return `面板 ${shown} → 输入 520 → 实际 ${x}`;
  });

  await check('属性面板真实键入后按 Enter：只应用一次、只产生 1 条撤销记录', async () => {
    await evaluate(CLEAN);
    const id = await evaluate(`(() => { const a = App.model.create('shape', { x: 100, y: 100, w: 200, h: 120 }); App.addElement(a); App.interaction.select([a.id], false); return a.id; })()`);
    await sleep(250);
    await evaluate(`(() => { const inp = document.getElementById('insp-x'); inp.focus(); inp.select(); return true; })()`);
    await send('Input.insertText', { text: '160' });
    await key('Enter', 'Enter', 13);
    await sleep(200);
    const x = await evaluate(`(() => { const e = App.model.findInPage(App.currentPage(), ${JSON.stringify(id)}); return e ? e.x : null; })()`);
    const labels = await evaluate(`(() => { const out = []; while (App.history.canUndo() && out.length < 6) { out.push(App.history.undoLabel()); App.undo(); } return out; })()`);
    const geo = labels.filter((l) => l === '修改位置尺寸').length;
    assert(x === 160, `按 Enter 后 X 应为 160，实际 ${x}`);
    assert(geo === 1, `应只有 1 条「修改位置尺寸」，实际 ${geo}`);
    return 'X=160，1 条记录';
  });

  await check('负宽高直线：面板改 X 后仍是直线（不塌成 8×8）', async () => {
    await evaluate(CLEAN);
    const id = await evaluate(`(() => { const l = App.model.create('shape', { kind: 'line', x: 100, y: 100, w: -80, h: -60 }); App.addElement(l); App.interaction.select([l.id], false); return l.id; })()`);
    await sleep(250);
    await INSP_SET('insp-x', 150);
    await sleep(120);
    const r = await evaluate(`(() => { const l = App.model.findInPage(App.currentPage(), ${JSON.stringify(id)}); return { bx: App.model.geomBounds(l).x, w: l.w, h: l.h }; })()`);
    assert(r.w === -80 && r.h === -60, `直线宽高应保持 -80/-60，实际 ${r.w}/${r.h}`);
    assert(r.bx === 150, `直线包围盒左边界应为 150，实际 ${r.bx}`);
    return `包围盒 X=${r.bx}，宽高 ${r.w}/${r.h}`;
  });

  await check('选中吸附连线在面板改 X：不写入 NaN', async () => {
    await evaluate(CLEAN);
    const id = await evaluate(`(() => {
      App.createMindNodeAt(0, 0); const root = App.currentPage().elements.find((e) => e.type === 'mindNode');
      App.createMindChild(root.id); App.overlay.closeEditor();
      const conn = App.currentPage().elements.find((e) => e.type === 'connector');
      App.interaction.select([conn.id], false);
      return conn.id;
    })()`);
    await sleep(250);
    await INSP_SET('insp-x', 50);
    await sleep(120);
    const after = await evaluate(`(() => { const c = App.model.findInPage(App.currentPage(), ${JSON.stringify(id)}); return { w: c.w, h: c.h, finite: ['w', 'h', 'x', 'y'].every((k) => c[k] === undefined || isFinite(c[k])) }; })()`);
    assert(after.finite, `连线被写入了 NaN：w=${after.w} h=${after.h}`);
    return '连线未被写入 NaN';
  });

  await check('撤销字号修改后属性面板的字号输入框同步', async () => {
    await evaluate(CLEAN);
    await evaluate(`(() => { const t = App.model.create('text', { x: 0, y: 0, w: 200, h: 40, text: 'x', fontSize: 16 }); window.__t = t; App.addElement(t); App.interaction.select([t.id], false); return true; })()`);
    await sleep(250);
    await INSP_SET('insp-fs', 30);
    await sleep(120);
    await evaluate('App.undo()');
    await sleep(120);
    const r = await evaluate('({ fontSize: window.__t.fontSize, shown: document.getElementById("insp-fs") && document.getElementById("insp-fs").value })');
    assert(r.fontSize === 16 && String(r.shown) === '16', `元素字号 ${r.fontSize}，面板显示 ${r.shown}`);
    return '撤销后面板显示 16';
  });

  await check('锚点编辑后的形状（path）可以移动、缩放，粘贴有偏移', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const s = App.model.create('shape', { x: 0, y: 0, w: 200, h: 120 }); App.addElement(s);
      App.editAnchors(s.id); App.exitAnchorEdit();
      const kind = s.kind;
      const b0 = App.model.geomBounds(s);
      const o = App.capturePositions([s.id]);
      App.translatePositions([s.id], 100, 50); App.commitMove([s.id], o);
      const b1 = App.model.geomBounds(s);
      const origin = { positions: App.capturePositions([s.id]), box: b1 };
      App.applyResize([s.id], origin, { x: b1.x, y: b1.y, w: b1.w * 2, h: b1.h * 2 }); App.commitResize([s.id], origin);
      const b2 = App.model.geomBounds(s);
      App.interaction.select([s.id], false); App.copySelection(); App.pasteClipboard();
      const copy = App.currentPage().elements.find((e) => e !== s);
      const b3 = App.model.geomBounds(copy);
      return { kind, b0, b1, b2, b3 };
    })()`);
    assert(r.kind === 'path', '前置条件：形状应已转为 path');
    const near = (a, b) => Math.abs(a - b) < 0.01;
    assert(near(r.b1.x - r.b0.x, 100) && near(r.b1.y - r.b0.y, 50), `移动后包围盒应偏移 (100,50)，实际 (${r.b1.x - r.b0.x},${r.b1.y - r.b0.y})`);
    assert(near(r.b2.w, r.b1.w * 2) && near(r.b2.h, r.b1.h * 2), `缩放后尺寸应翻倍，实际 ${r.b2.w}×${r.b2.h}`);
    assert(near(r.b3.x - r.b2.x, 16) && near(r.b3.y - r.b2.y, 16), `粘贴副本应偏移 16，实际 (${r.b3.x - r.b2.x},${r.b3.y - r.b2.y})`);
    return 'path 可移动 / 缩放 / 带偏移粘贴';
  });

  await check('负宽高直线经缩放手柄（applyResize）不塌成 8×8', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const l = App.model.create('shape', { kind: 'line', x: 100, y: 100, w: -80, h: -60 }); App.addElement(l);
      const box = App.model.boundsOf(App.currentPage(), [l.id]);
      const origin = { positions: App.capturePositions([l.id]), box: box };
      App.applyResize([l.id], origin, { x: box.x - 10, y: box.y - 10, w: box.w * 2, h: box.h * 2 });
      return { w: l.w, h: l.h, bounds: App.model.geomBounds(l) };
    })()`);
    assert(r.w === -160 && r.h === -120, `直线宽高应为 -160/-120，实际 ${r.w}/${r.h}`);
    assert(r.bounds.w === 160 && r.bounds.h === 120, `包围盒应为 160×120，实际 ${r.bounds.w}×${r.bounds.h}`);
    return `宽高 ${r.w}/${r.h}，包围盒 ${r.bounds.w}×${r.bounds.h}`;
  });

  await check('角点手柄等比缩放（README：角点等比、边缘单轴）', async () => {
    const r = await evaluate(`(() => ({
      se: App.interaction.computeResize('se', { x: 0, y: 0, w: 180, h: 120 }, 360, 120),
      nw: App.interaction.computeResize('nw', { x: 100, y: 100, w: 180, h: 120 }, 10, 160),
      e: App.interaction.computeResize('e', { x: 0, y: 0, w: 180, h: 120 }, 360, 500)
    }))()`);
    assert(Math.abs(r.se.w / r.se.h - 1.5) < 1e-6, `拖右下角应保持 3:2，实际 ${r.se.w}×${r.se.h}`);
    assert(Math.abs(r.nw.w / r.nw.h - 1.5) < 1e-6 && r.nw.x + r.nw.w === 280 && r.nw.y + r.nw.h === 220, `拖左上角应保持比例且右下角不动，实际 ${JSON.stringify(r.nw)}`);
    assert(r.e.w === 360 && r.e.h === 120, `边缘手柄应只改一轴，实际 ${r.e.w}×${r.e.h}`);
    return `se ${r.se.w}×${r.se.h}，nw ${r.nw.w}×${r.nw.h}，e ${r.e.w}×${r.e.h}`;
  });

  await check('剪切思维导图父节点：连线一并移除、子节点变根，撤销完整还原到原层级', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      App.createMindNodeAt(0, 0); const page = App.currentPage(); const root = page.elements.find((e) => e.type === 'mindNode');
      App.createMindChild(root.id); App.overlay.closeEditor();
      const child = page.elements.find((e) => e.type === 'mindNode' && e.parentId === root.id);
      const connIndex = page.elements.findIndex((e) => e.type === 'connector');
      App.interaction.select([root.id], false); App.cutSelection();
      const afterCut = { conns: page.elements.filter((e) => e.type === 'connector').length, childParent: child.parentId, childLevel: child.level };
      App.undo();
      const afterUndo = { conns: page.elements.filter((e) => e.type === 'connector').length, childParent: child.parentId, connIndex: page.elements.findIndex((e) => e.type === 'connector') };
      return { connIndex, afterCut, afterUndo };
    })()`);
    assert(r.afterCut.conns === 0, `剪切后仍残留 ${r.afterCut.conns} 条连线`);
    assert(r.afterCut.childParent === null && r.afterCut.childLevel === 0, '剪切父节点后子节点应变回根节点');
    assert(r.afterUndo.conns === 1 && r.afterUndo.childParent, '撤销剪切应恢复连线与父子关系');
    assert(r.afterUndo.connIndex === r.connIndex, `撤销后连线应回到原层级位置：${r.connIndex} → ${r.afterUndo.connIndex}`);
    return '剪切级联、撤销还原到原层级';
  });

  await check('添加子节点 / 同级节点：各占 1 条撤销记录，撤销后节点与连线一起消失，选中的是节点', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      App.createMindNodeAt(0, 0); const page = App.currentPage(); const root = page.elements.find((e) => e.type === 'mindNode'); App.overlay.closeEditor();
      App.history.clear();
      App.createMindChild(root.id); App.overlay.closeEditor();
      const selType = (App.model.findInPage(page, App.state.selection[0]) || {}).type;
      const labels = []; while (App.history.canUndo() && labels.length < 5) { labels.push(App.history.undoLabel()); App.undo(); }
      const afterUndo = { nodes: page.elements.filter((e) => e.type === 'mindNode').length, conns: page.elements.filter((e) => e.type === 'connector').length };
      App.redo();
      const afterRedo = { nodes: page.elements.filter((e) => e.type === 'mindNode').length, conns: page.elements.filter((e) => e.type === 'connector').length };
      /* 同级节点（有父节点的子节点）：节点 + 连线一次加入，撤销一次应一起消失 */
      const child = page.elements.find((e) => e.type === 'mindNode' && e.parentId === root.id);
      const countBefore = page.elements.length;
      App.createMindSibling(child.id); App.overlay.closeEditor();
      const countAfter = page.elements.length;
      App.undo();
      const countUndone = page.elements.length;
      return { selType, labels, afterUndo, afterRedo, countBefore, countAfter, countUndone };
    })()`);
    assert(r.labels.length === 1, `添加子节点应只占 1 条撤销记录，实际 ${r.labels.length}（${r.labels.join('、')}）`);
    assert(r.selType === 'mindNode', `添加后应选中节点，实际选中 ${r.selType}`);
    assert(r.afterUndo.nodes === 1 && r.afterUndo.conns === 0, '撤销后节点与连线应一起消失');
    assert(r.afterRedo.nodes === 2 && r.afterRedo.conns === 1, '重做后节点与连线应一起恢复');
    assert(r.countAfter === r.countBefore + 2 && r.countUndone === r.countBefore, `添加同级节点应一次撤销即一起移除：${r.countBefore} → ${r.countAfter} → ${r.countUndone}`);
    return '子节点 / 同级节点各 1 条记录';
  });

  await check('思维导图：画布点击创建根节点落在点击位置；与现有根节点重叠时才顺延', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      App.createMindNodeAt(500, 500); App.overlay.closeEditor();
      App.createMindNodeAt(200, 1500); App.overlay.closeEditor();
      App.createMindNodeAt(520, 510); App.overlay.closeEditor();
      const nodes = App.currentPage().elements.filter((e) => e.type === 'mindNode');
      return { n1: [nodes[0].x, nodes[0].y], n2: [nodes[1].x, nodes[1].y], n3: [nodes[2].x, nodes[2].y] };
    })()`);
    assert(Math.abs(r.n2[0] - 115) < 2 && Math.abs(r.n2[1] - 1477) < 2, `第二个根节点应落在点击处 (115,1477)，实际 (${r.n2[0]},${r.n2[1]})`);
    assert(Math.abs(r.n3[0] - r.n1[0]) < 2 && r.n3[1] >= r.n1[1] + 46, `与现有根节点重叠时应顺延到其下方，实际 (${r.n3[0]},${r.n3[1]})`);
    return `点击处 (115,1477) ✓，重叠时顺延到 y=${r.n3[1]} ✓`;
  });

  await check('粘贴半吸附连线（只复制父节点 + 连线）：副本偏移且可移动', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      App.createMindNodeAt(0, 0); const page = App.currentPage(); const root = page.elements.find((e) => e.type === 'mindNode');
      App.createMindChild(root.id); App.overlay.closeEditor();
      const conn = page.elements.find((e) => e.type === 'connector');
      const e0 = App.render.connectorEndpoints(conn, page);
      App.interaction.select([root.id, conn.id], false); App.copySelection(); App.pasteClipboard();
      const copy = page.elements.find((e) => e.type === 'connector' && e !== conn);
      const e1 = App.render.connectorEndpoints(copy, page);
      App.interaction.select([copy.id], false); App.translatePositions([copy.id], 100, 0);
      const e2 = App.render.connectorEndpoints(copy, page);
      return { attached: !!(copy.fromId || copy.toId), moved: e2.x1 - e1.x1, offX: e1.x1 - e0.x1, offY: e1.y1 - e0.y1 };
    })()`);
    assert(!r.attached, '只复制一端对象时副本应退化为自由连线');
    assert(Math.abs(r.offX) > 1 || Math.abs(r.offY) > 1, '副本连线应从原位偏移');
    assert(r.moved !== 0, '副本连线应可以移动');
    return `退化为自由连线并偏移 (${Math.round(r.offX)},${Math.round(r.offY)})`;
  });

  await check('存在组合时 Ctrl+A 选中页面上全部对象；框选含组合与其它对象时全部选中', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const els = [[0, 0], [150, 0], [300, 0]].map(([x, y]) => App.model.create('shape', { x, y, w: 100, h: 100 }));
      els.forEach((e) => App.addElement(e));
      App.interaction.select([els[0].id, els[1].id], false); App.interaction.group();
      App.selectAll();
      const afterSelectAll = App.state.selection.length;
      App.interaction.select(els.map((e) => e.id), false);
      const afterMarquee = App.state.selection.length;
      return { afterSelectAll, afterMarquee };
    })()`);
    assert(r.afterSelectAll === 3, `Ctrl+A 应选中 3 个对象，实际 ${r.afterSelectAll}`);
    assert(r.afterMarquee === 3, `框选应选中 3 个对象，实际 ${r.afterMarquee}`);
    return '全选 / 框选均为 3';
  });

  await check('组合：点击组合外对象不再解散组合；成员被撤销后不留幽灵选中', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const a = App.model.create('shape', { x: 0, y: 0, w: 100, h: 100 }), b = App.model.create('shape', { x: 150, y: 0, w: 100, h: 100 }), c = App.model.create('shape', { x: 300, y: 0, w: 100, h: 100 });
      App.addElement(a); App.addElement(b); App.addElement(c);
      App.interaction.select([a.id, b.id], false); App.interaction.group();
      App.interaction.select([c.id], false);
      const survived = App.interaction.isGrouped();
      App.interaction.select([a.id], false);
      const selectA = App.state.selection.length;
      App.interaction.ungroup();
      return { survived, selectA };
    })()`);
    assert(r.survived, '点击组合外对象后组合被解散了');
    assert(r.selectA === 2, `点击组成员应选中整组，实际 ${r.selectA}`);
    const g = await evaluate(`(() => {
      const a = App.model.create('shape', { x: 0, y: 400, w: 100, h: 100 }), b = App.model.create('shape', { x: 150, y: 400, w: 100, h: 100 });
      App.addElement(a); App.addElement(b);
      App.interaction.select([a.id, b.id], false); App.interaction.group();
      App.undo();                       // 撤销「添加 b」
      App.onDocumentChanged();
      App.interaction.select([a.id], false);
      const sel = App.state.selection.slice();
      return { ghost: sel.filter((id) => !App.model.findInPage(App.currentPage(), id)).length, grouped: App.interaction.isGrouped(), sel };
    })()`);
    assert(g.ghost === 0, `选中集里有 ${g.ghost} 个已不存在的对象`);
    assert(g.grouped === false, '成员被撤销后组合应解散');
    return '组合保留、无幽灵';
  });

  await check('吸附开启时拖动带连线的思维导图节点：跟随指针、不抖动', async () => {
    await evaluate(CLEAN);
    await evaluate(`(() => { App.createMindNodeAt(100, 100); const root = App.currentPage().elements.find((e) => e.type === 'mindNode'); App.createMindChild(root.id); App.overlay.closeEditor(); window.__rootId = root.id; window.__x0 = root.x; App.setTool('select'); App.interaction.clearSelection(); App.settings.set('snapOn', true); return true; })()`);
    await sleep(150);
    const p = await at(185, 123);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    const raw = [3, 5, 7, 9, 11, 13];
    const actual = [];
    for (const d of raw) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + d, y: p.y, button: 'left', buttons: 1 });
      actual.push(await evaluate('App.currentPage().elements.find((e) => e.id === window.__rootId).x - window.__x0'));
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + 13, y: p.y, button: 'left', clickCount: 1 });
    await sleep(60);
    const exact = actual.every((v, i) => Math.abs(v - raw[i]) < 0.51);
    assert(exact, `拖动位移应与指针一致 ${JSON.stringify(raw)}，实际 ${JSON.stringify(actual)}`);
    return `位移 ${JSON.stringify(actual)}`;
  });

  await check('网格对齐：三个矩形对齐到同一基准线、统一尺寸', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const els = [[0, 0], [300, 0], [700, 40]].map(([x, y]) => App.model.create('shape', { x, y, w: 100, h: 80 }));
      els.forEach((e) => App.addElement(e));
      App.interaction.select(els.map((e) => e.id), false);
      App.distributeSelection('grid');
      return { xs: els.map((e) => e.x), ys: els.map((e) => e.y) };
    })()`);
    const aligned = r.xs.every((x) => x === r.xs[0]) && r.ys.every((y) => y === r.ys[0]);
    assert(aligned, `网格对齐后应处于同一位置，实际 x=${JSON.stringify(r.xs)} y=${JSON.stringify(r.ys)}`);
    return `统一到 (${r.xs[0]}, ${r.ys[0]})`;
  });

  await check('吸附参考线长度不混用另一轴坐标', async () => {
    await evaluate(CLEAN);
    const guides = await evaluate(`(() => { App.addElement(App.model.create('shape', { x: 2000, y: 100, w: 200, h: 150 })); return App.interaction.computeSnap({ x: 1998, y: 300, w: 200, h: 150 }, [], true).guides; })()`);
    const g = guides.find((x) => x.axis === 'x');
    assert(g, '前置条件：应产生 x 轴吸附');
    assert(g.to <= 460 && g.from >= 100, `竖直参考线的 y 范围应在两对象的并集内，实际 ${g.from}–${g.to}`);
    return `竖线 y ${g.from}–${g.to}`;
  });

  await check('文本编辑用 Enter 提交后焦点回到该对象', async () => {
    await evaluate(CLEAN);
    const id = await evaluate(`(() => { const t = App.model.create('text', { x: 0, y: 0, w: 200, h: 40, text: 'hi' }); App.addElement(t); App.render.request(); return t.id; })()`);
    await sleep(200);
    await evaluate(`(() => { document.querySelector('#overlay [data-id="${id}"]').focus(); return true; })()`);
    await key('Enter', 'Enter', 13);
    await sleep(120);
    await send('Input.insertText', { text: 'x' });
    await key('Enter', 'Enter', 13);
    await sleep(150);
    const r = await evaluate('({ tag: document.activeElement.tagName, id: document.activeElement.dataset ? document.activeElement.dataset.id : null })');
    assert(r.id === id, `提交后焦点应回到该对象，实际 ${r.tag}#${r.id || ''}`);
    return '焦点回到对象';
  });

  await check('多选后 Tab 聚焦其中一个对象不会把多选折叠成单选', async () => {
    await evaluate(CLEAN);
    await evaluate(`(() => { ['a', 'b', 'c'].forEach((k, i) => App.addElement(App.model.create('text', { x: i * 250, y: 0, w: 200, h: 40, text: k }))); App.interaction.select(App.currentPage().elements.map((e) => e.id), false); App.render.request(); return true; })()`);
    await sleep(200);
    const r = await evaluate(`(() => { document.querySelectorAll('#overlay [data-id]')[1].focus(); return App.state.selection.length; })()`);
    assert(r === 3, `聚焦后应仍选中 3 个对象，实际 ${r}`);
    return '仍为 3 个';
  });

  await check('旋转后的文本进入编辑时编辑框跟随旋转位置', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const t = App.model.create('text', { x: 300, y: 100, w: 300, h: 40, text: 'rot' }); App.addElement(t); App.setRotation([t.id], 90);
      App.editElement(t.id);
      const ed = document.querySelector('#overlay textarea.ov-editor');
      const tf = ed && ed.style.transform;
      App.overlay.cancelEditor();
      return tf || '';
    })()`);
    assert(/rotate\(90deg\)/.test(r), `编辑框应带 rotate(90deg)，实际 transform="${r}"`);
    return r;
  });

  await check('覆盖层节点不会压在缩放条 / 小地图 / 属性面板之上', async () => {
    await evaluate(CLEAN);
    await evaluate('App.settings.set("inspectorAutoOpen", false)');
    await evaluate('App.interaction.select([], false)');   // 触发一次选中变化，让已打开的属性面板收起
    await sleep(500);                 // 等属性面板开合引起的缩放条平移过渡结束再量位置
    const zoom = await evaluate(`(() => { const z = document.querySelector('.zoom-bar').getBoundingClientRect(); return { l: z.left, t: z.top, r: z.right, b: z.bottom }; })()`);
    const center = await evaluate(`(() => { const r = document.getElementById('canvas').getBoundingClientRect(); return App.viewport.toWorld(${(zoom.l + zoom.r) / 2} - r.left, ${zoom.t - 8} - r.top); })()`);
    /* 先建旁边的节点，再建压在缩放条上的节点：后者在覆盖层里排第 2（z-index 11），修复前会盖住 z-index 为 10 的缩放条 */
    await evaluate(`(() => { App.createMindNodeAt(${center.x - 300}, ${center.y}); App.overlay.closeEditor(); App.createMindNodeAt(${center.x}, ${center.y}); App.overlay.closeEditor(); return true; })()`);
    await sleep(200);
    const r = await evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('#overlay .ov-mind-add'));
      /* 面板开合会让缩放条平移，以「此刻」的缩放条位置为准 */
      const zr = document.querySelector('.zoom-bar').getBoundingClientRect();
      const z = { l: zr.left, t: zr.top, r: zr.right, b: zr.bottom };
      const over = btns.find((b) => { const r = b.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; return x >= z.l && x <= z.r && y >= z.t && y <= z.b; });
      if (!over) return { overlapped: false, n: btns.length, zoom: [Math.round(z.l), Math.round(z.t), Math.round(z.r), Math.round(z.b)], btns: btns.map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; }), nodes: Array.from(document.querySelectorAll('#overlay .ov-item')).map((n) => { const r = n.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), n.className]; }) };
      const r = over.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { overlapped: true, topIsButton: top === over || over.contains(top), top: top && (top.className || top.tagName), overlayZ: getComputedStyle(document.querySelector('.overlay')).zIndex, zoomZ: getComputedStyle(document.querySelector('.zoom-bar')).zIndex, stack: document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2).slice(0, 7).map((e) => e.className || e.tagName) };
    })()`);
    await evaluate('App.settings.set("inspectorAutoOpen", true)');
    assert(r.overlapped, `前置条件：应有一个「+」按钮落在缩放条区域内 ${JSON.stringify(r)}`);
    assert(!r.topIsButton, `缩放条应盖住「+」按钮，实际顶层是 ${r.top}（overlay z=${r.overlayZ}，zoom-bar z=${r.zoomZ}，命中栈 ${JSON.stringify(r.stack)}）`);
    return '面板盖住覆盖层节点';
  });

  // =====================================================================
  // ③ 设置校验、对话框与快捷键、缩放与层级、拖拽失焦、小地图
  // =====================================================================

  await check('[P0] 导入 toolbarOrder:{} / favorites:"x" / toolbarOrder:[1] 被拒绝，且不写入存储', async () => {
    const r = await evaluate(`(() => {
      const out = {};
      [['toolbarOrder', {}], ['favorites', 'x'], ['toolbarOrder', [1]], ['favorites', ['select', 2]]].forEach(([k, v], i) => {
        let threw = null; let res = null;
        try { res = App.settings.importFile(JSON.stringify({ settings: { [k]: v } })); } catch (e) { threw = e.message; }
        out[i] = { threw, ok: res && res.ok, stored: App.settings.get(k) };
      });
      let renderThrew = null; try { App.renderToolbar(); } catch (e) { renderThrew = e.message; }
      return { out, renderThrew, stored: JSON.parse(localStorage.getItem('infinite-canvas:settings') || '{}') };
    })()`);
    Object.keys(r.out).forEach((i) => {
      assert(r.out[i].threw === null && r.out[i].ok === false, `第 ${i} 组非法值应被拒绝而非抛错：${JSON.stringify(r.out[i])}`);
    });
    const so = r.stored.toolbarOrder;
    const sf = r.stored.favorites;
    const stringArray = (list) => Array.isArray(list) && list.every((s) => typeof s === 'string');
    assert(so === undefined || so === null || stringArray(so), `非法 toolbarOrder 不得落盘：${JSON.stringify(so)}`);
    assert(sf === undefined || stringArray(sf), `非法 favorites 不得落盘：${JSON.stringify(sf)}`);
    assert(r.renderThrew === null, '工具栏重建不应抛错');
    return '4 组非法值全部被拒绝，存储干净';
  });

  await check('[P0] localStorage 里已被写坏的 toolbarOrder 不影响启动', async () => {
    await evaluate(`(() => { const raw = JSON.parse(localStorage.getItem('infinite-canvas:settings') || '{}'); raw.toolbarOrder = {}; raw.favorites = 'bad'; localStorage.setItem('infinite-canvas:settings', JSON.stringify(raw)); return true; })()`);
    await load();
    const r = await evaluate('({ drafts: App.state.drafts.length, buttons: document.querySelectorAll("#tb-units [data-cmd]").length, order: App.settings.get("toolbarOrder"), fav: App.settings.get("favorites") })');
    assert(r.buttons > 0 && r.drafts >= 1, `应用应完整启动：草稿 ${r.drafts}，工具栏按钮 ${r.buttons}`);
    assert(r.order === null && Array.isArray(r.fav), `坏值应被忽略：toolbarOrder=${JSON.stringify(r.order)} favorites=${JSON.stringify(r.fav)}`);
    return `启动正常，工具栏 ${r.buttons} 个按钮，坏值已忽略`;
  });

  await check('点「恢复默认设置」后设置面板控件同步为默认值', async () => {
    const r = await evaluate(`(async () => {
      App.settings.set('theme', 'light'); App.settings.set('zoomMin', 20); App.settings.set('zoomMax', 2000);
      App.settings.open(); await new Promise((r) => setTimeout(r, 200));
      const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '恢复默认设置');
      if (!btn) return { missing: true };
      btn.click(); await new Promise((r) => setTimeout(r, 250));
      const probe = () => {
        const radios = Array.from(document.querySelectorAll('.modal-overlay input[type=radio]')).filter((i) => i.checked).map((i) => i.value);
        const nums = Array.from(document.querySelectorAll('.modal-overlay input[type=number]')).map((i) => i.value);
        return { radios, nums };
      };
      const after = probe();
      const live = { theme: App.settings.get('theme'), zoomMin: App.settings.get('zoomMin'), zoomMax: App.settings.get('zoomMax') };
      const panelOpen = !!document.querySelector('.modal-overlay') && !document.querySelector('.modal-overlay').hidden;
      App.dialog.close();
      App.applyZoomLimits();
      return { missing: false, after, live, panelOpen };
    })()`);
    assert(!r.missing, '找不到「恢复默认设置」按钮');
    assert(r.live.theme === 'dark' && r.live.zoomMin === 5 && r.live.zoomMax === 800, `运行态应为默认值：${JSON.stringify(r.live)}`);
    assert(r.panelOpen, '恢复默认后面板应仍然打开');
    assert(!r.after.radios.includes('light'), `面板主题仍选中浅色：${JSON.stringify(r.after.radios)}`);
    assert(!r.after.nums.includes('20') && !r.after.nums.includes('2000'), `面板缩放范围仍是旧值：${JSON.stringify(r.after.nums)}`);
    return `面板已同步：主题 ${r.after.radios.join('/')}，数值 ${r.after.nums.join(',')}`;
  });

  await check('导入含 storageMode 的设置备份 / 恢复默认设置：实际后端跟随偏好', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 500));   // 后端切换是异步的
      const before = { mode: App.storage.mode, pref: App.settings.get('storageMode') || 'auto' };
      const res = App.settings.importFile(JSON.stringify({ settings: { storageMode: 'local' } }));
      await wait();
      const afterImport = { mode: App.storage.mode, pref: App.settings.get('storageMode') };
      App.settings.reset();
      await wait();
      const afterReset = { mode: App.storage.mode, pref: App.settings.get('storageMode') || 'auto' };
      return { before, res, afterImport, afterReset };
    })()`);
    assert(r.afterImport.mode === 'local', `导入 storageMode=local 后实际后端应为 local，实际 ${r.afterImport.mode}`);
    assert(r.afterReset.mode === r.before.mode, `恢复默认后应回到 ${r.before.mode}，实际 ${r.afterReset.mode}`);
    return `导入→${r.afterImport.mode}，重置→${r.afterReset.mode}`;
  });

  await check('撤销步数上限：输入 5 / 5000 时存储值与生效值一致（钳到 10–1000）', async () => {
    const r = await evaluate(`(() => {
      App.settings.open();
      const inp = document.querySelector('.modal-overlay input[aria-label="撤销步数上限"]');
      if (!inp) return { missing: true };
      const type = (v) => { inp.value = String(v); inp.dispatchEvent(new Event('change', { bubbles: true })); return { stored: App.settings.get('undoLimit'), shown: inp.value }; };
      const lo = type(5); const hi = type(5000); const ok = type(120);
      App.dialog.close();
      App.settings.set('undoLimit', 200);
      return { missing: false, lo, hi, ok, imported: (function () { App.settings.importFile(JSON.stringify({ settings: { undoLimit: 0 } })); const v = App.settings.get('undoLimit'); App.settings.set('undoLimit', 200); return v; })() };
    })()`);
    assert(!r.missing, '找不到撤销步数输入框');
    assert(r.lo.stored === 10 && String(r.lo.shown) === '10', `输入 5 应钳为 10：${JSON.stringify(r.lo)}`);
    assert(r.hi.stored === 1000 && String(r.hi.shown) === '1000', `输入 5000 应钳为 1000：${JSON.stringify(r.hi)}`);
    assert(r.ok.stored === 120, `输入 120 应原样保存：${JSON.stringify(r.ok)}`);
    assert(r.imported === 10, `导入 undoLimit=0 应钳为 10，实际 ${r.imported}`);
    return '面板输入与导入均钳到 [10,1000]';
  });

  await check('设置面板内弹出确认框后点「取消」：设置面板仍然存在', async () => {
    const r = await evaluate(`(async () => {
      App.settings.open(); await new Promise((r) => setTimeout(r, 200));
      const hadPanel = Array.from(document.querySelectorAll('button')).some((b) => b.textContent === '恢复默认设置');
      const p = App.dialog.confirm({ title: '测试确认', message: 'x' });
      await new Promise((r) => setTimeout(r, 100));
      const confirmShown = Array.from(document.querySelectorAll('button')).some((b) => b.textContent === '恢复默认设置') === false;
      const cancel = Array.from(document.querySelectorAll('.modal-action')).find((b) => b.textContent === '取消');
      if (cancel) cancel.click();
      const yes = await p; await new Promise((r) => setTimeout(r, 150));
      const stillHasPanel = Array.from(document.querySelectorAll('button')).some((b) => b.textContent === '恢复默认设置');
      const overlayShown = !document.querySelector('.modal-overlay').hidden;
      App.dialog.close();
      const closedAfter = document.querySelector('.modal-overlay').hidden;
      return { hadPanel, confirmShown, yes, stillHasPanel, overlayShown, closedAfter };
    })()`);
    assert(r.hadPanel && r.confirmShown, '前置条件：设置面板打开且确认框覆盖其上');
    assert(r.yes === false, '应返回取消');
    assert(r.stillHasPanel && r.overlayShown, '取消后设置面板应恢复显示');
    assert(r.closedAfter, '之后关闭应真正关掉遮罩');
    return '确认框关闭后父面板恢复';
  });

  await check('设置面板打开时 Delete / Esc / 字母快捷键不作用于画布', async () => {
    await evaluate(CLEAN);
    await evaluate(`(() => { const a = App.model.create('shape', { x: 0, y: 0, w: 100, h: 100 }); App.addElement(a); App.interaction.select([a.id], false); App.setTool('pen'); App.settings.open(); return true; })()`);
    await sleep(250);
    const before = await evaluate('({ els: App.currentPage().elements.length, tool: App.state.activeTool, sel: App.state.selection.length })');
    await key('Delete', 'Delete', 46);
    const afterDelete = await evaluate('({ els: App.currentPage().elements.length, dialog: !document.querySelector(".modal-overlay").hidden })');
    await key('p', 'KeyP', 80);
    await key('+', 'Equal', 187);
    await key('Escape', 'Escape', 27);
    const afterEsc = await evaluate('({ tool: App.state.activeTool, sel: App.state.selection.length, dialog: !document.querySelector(".modal-overlay").hidden, scale: App.viewport.scale })');
    await evaluate('App.setTool("select"); App.resetZoom()');
    assert(afterDelete.els === before.els, `对话框打开时 Delete 删除了画布对象：${before.els} → ${afterDelete.els}`);
    assert(afterDelete.dialog, 'Delete 不应关闭对话框');
    assert(afterEsc.tool === before.tool && afterEsc.sel === before.sel, `Esc 穿透到画布：工具 ${before.tool}→${afterEsc.tool}，选中 ${before.sel}→${afterEsc.sel}`);
    assert(afterEsc.scale === 1 && afterEsc.dialog === false, `对话框打开时缩放不应变化（${afterEsc.scale}），Esc 应关闭对话框`);
    return '快捷键未穿透，Esc 仅关闭对话框';
  });

  await check('缩放范围设为 50%–60% 后，viewport.reset 落在范围内', async () => {
    const r = await evaluate(`(() => {
      App.settings.set('zoomMin', 50); App.settings.set('zoomMax', 60); App.applyZoomLimits();
      App.viewport.reset(); const s1 = App.viewport.scale;
      App.viewport.setScaleAt(1, 10, 10); const s2 = App.viewport.scale;
      App.settings.set('zoomMin', 5); App.settings.set('zoomMax', 800); App.applyZoomLimits(); App.viewport.reset();
      return { afterReset: s1, afterSetScale: s2 };
    })()`);
    assert(r.afterReset >= 0.5 && r.afterReset <= 0.6, `reset 后缩放应在 50%–60%，实际 ${r.afterReset}`);
    return `reset → ${Math.round(r.afterReset * 100)}%`;
  });

  await check('已在最底层的对象点「下移一层」不产生空撤销步', async () => {
    await evaluate(CLEAN);
    const r = await evaluate(`(() => {
      const a = App.model.create('shape', { x: 0, y: 0, w: 50, h: 50 }), b = App.model.create('shape', { x: 100, y: 0, w: 50, h: 50 });
      App.addElement(a); App.addElement(b); App.interaction.select([a.id], false);
      App.history.clear();
      App.reorder('backward');
      return { label: App.history.undoLabel(), canUndo: App.history.canUndo(), order: App.model.sortedElements(App.currentPage()).map((e) => e.id === a.id ? 'A' : 'B').join('') };
    })()`);
    assert(!r.canUndo, `不应产生撤销记录，实际「${r.label}」`);
    return '顺序未变，不入栈';
  });

  await check('拖动对象中途窗口失焦：对象不再粘住指针，位移回滚', async () => {
    await evaluate(CLEAN);
    await evaluate(`(() => { const a = App.model.create('shape', { x: 100, y: 100, w: 200, h: 150 }); window.__a = a; App.addElement(a); App.setTool('select'); App.interaction.clearSelection(); return true; })()`);
    await sleep(150);
    const p = await at(200, 175);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + 30, y: p.y + 30, button: 'left', buttons: 1 });
    await sleep(60);
    await evaluate(`window.dispatchEvent(new Event('blur')); true`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + 260, y: p.y + 200 });   // 无按键移动
    await sleep(80);
    const r = await evaluate(`({ x: window.__a.x, y: window.__a.y, sel: App.state.selection.length })`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + 260, y: p.y + 200, button: 'left', clickCount: 1 });
    await sleep(60);
    assert(r.x === 100 && r.y === 100, `失焦后对象不应跟着指针跑：(${r.x}, ${r.y})`);
    return `失焦后位置回滚到 (${r.x}, ${r.y})`;
  });

  await check('小地图点击：视口中心落到点击处（内容与小地图长宽比不同）', async () => {
    await evaluate(CLEAN);
    await evaluate(`(() => { App.addElement(App.model.create('shape', { x: 0, y: 0, w: 4200, h: 700 })); App.toggleMinimap(true); App.minimap.refresh(); return true; })()`);
    await sleep(200);
    const m = await evaluate(`(() => {
      const mc = document.getElementById('minimap-canvas'); const rect = mc.getBoundingClientRect();
      const page = App.currentPage();
      const content = App.model.boundsOf(page, page.elements.map((e) => e.id));
      const view = App.viewport.visibleWorld();
      const box = { x: Math.min(content.x, view.x), y: Math.min(content.y, view.y), w: Math.max(content.x + content.w, view.x + view.w) - Math.min(content.x, view.x), h: Math.max(content.y + content.h, view.y + view.h) - Math.min(content.y, view.y) };
      const scale = Math.min(rect.width / box.w, rect.height / box.h);
      const mx = (4100 - box.x) * scale + (rect.width - box.w * scale) / 2;
      const my = (350 - box.y) * scale + (rect.height - box.h * scale) / 2;
      return { x: rect.left + mx, y: rect.top + my };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: m.x, y: m.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: m.x, y: m.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: m.x, y: m.y, button: 'left', clickCount: 1 });
    await sleep(120);
    const c = await evaluate('(() => { const v = App.viewport; return { cx: v.offsetX + v.width / 2 / v.scale, cy: v.offsetY + v.height / 2 / v.scale }; })()');
    await evaluate('App.toggleMinimap(false)');
    assert(Math.abs(c.cx - 4100) < 5 && Math.abs(c.cy - 350) < 5, `视口中心应在 (4100,350)，实际 (${Math.round(c.cx)},${Math.round(c.cy)})`);
    return `视口中心 (${Math.round(c.cx)},${Math.round(c.cy)})`;
  });

  // =====================================================================
  // ④ Service Worker 更新流程与本地文件夹后端
  //    SW 用例会改变 worker / 缓存状态，放在最后；用同一前缀的两个版本来复现
  //    「稍后 → 冷启动」时新旧两份缓存并存的竞争（update-flow 每个版本换前缀，测不到）。
  // =====================================================================

  const A = await evaluate('App.VERSION');
  const B = '99.0.0';
  const C = '99.0.1';
  const DIALOG_UPDATE = `(() => { const o = document.querySelector('.modal-overlay'); const d = document.querySelector('[role=dialog]'); return !!(o && !o.hidden && d && d.textContent.indexOf('发现新版本') >= 0); })()`;
  const clickDialogAction = (label) => evaluate(`(() => { const b = Array.from(document.querySelectorAll('.modal-overlay button')).find((x) => x.textContent.trim() === '${label}'); if (!b) return false; b.click(); return true; })()`);
  const checkUpdate = () => evaluate(`Promise.race([App.pwa.checkUpdate(true), new Promise((_, reject) => setTimeout(() => reject(new Error('checkUpdate 超时')), 30000))])`);
  const cachedUtilVersion = (version) => evaluate(`caches.keys().then((ks) => { const name = ks.find((k) => k.indexOf('-${version}-') > 0); return name ? caches.open(name).then((c) => c.match('./js/util.js')).then((r) => (r ? r.text() : '')).then((t) => { const m = t.match(/App\\.VERSION\\s*=\\s*'([^']*)'/); return m ? m[1] : ''; }) : ''; })`);

  await check('首次安装（页面尚未被 SW 接管）不弹「发现新版本」', async () => {
    // 用假的注册对象模拟「首个 worker 还在安装」：此时没有 controller，不是更新
    await evaluate(`(() => {
      const sw = navigator.serviceWorker;
      window.__savedGetRegistration = sw.getRegistration;
      const worker = new EventTarget(); worker.state = 'installing';
      const reg = { installing: worker, waiting: null, active: null, update: () => Promise.resolve() };
      sw.getRegistration = () => Promise.resolve(reg);
      Object.defineProperty(sw, 'controller', { configurable: true, get: () => null });
      window.__checkResult = null;
      App.pwa.checkUpdate(true).then((r) => { window.__checkResult = r; });
      setTimeout(() => { worker.state = 'installed'; worker.dispatchEvent(new Event('statechange')); }, 300);
      return true;
    })()`);
    const result = await waitFor('window.__checkResult', 5000);
    await sleep(300);
    const dialogShown = await evaluate(DIALOG_UPDATE);
    await evaluate(`(() => { const sw = navigator.serviceWorker; sw.getRegistration = window.__savedGetRegistration; delete sw.controller; if (!document.querySelector('.modal-overlay').hidden) App.dialog.close(); return true; })()`);
    assert(result === 'latest', `应返回 latest，实际 ${result}`);
    assert(!dialogShown, '首次安装不该弹「发现新版本」');
    return '返回 latest，无弹窗';
  });

  await check('发现新版本点「稍后」后，再次检查更新会重新弹窗', async () => {
    releaseVersion = B;
    const found = await checkUpdate();
    assert(found === 'update', `应发现新版本，实际 ${found}`);
    assert(await evaluate(DIALOG_UPDATE), '应弹出「发现新版本」');
    assert(await clickDialogAction('稍后'), '找不到「稍后」按钮');
    await sleep(200);
    assert(!(await evaluate(DIALOG_UPDATE)), '点「稍后」后弹窗应关闭');
    const again = await checkUpdate();
    assert(again === 'update', `再次检查应仍报告有更新，实际 ${again}`);
    await sleep(200);
    assert(await evaluate(DIALOG_UPDATE), '再次检查应重新弹窗（此前本次会话再也不会提醒）');
    await clickDialogAction('稍后');
    return '稍后后可再次提醒';
  });

  await check('「稍后」后冷启动：新版本接管并切到新版本缓存，重载后已是新版本', async () => {
    // 模拟冷启动：浏览器回收全部 worker（等待中的新版本重启后丢失内存里的缓存名），再让它接管
    await send('ServiceWorker.enable').catch(() => {});
    await send('ServiceWorker.stopAllWorkers');
    await sleep(300);
    await evaluate(`navigator.serviceWorker.getRegistration().then((r) => { if (!r.waiting) throw new Error('没有等待中的新版本'); r.waiting.postMessage({ type: 'SKIP_WAITING' }); return true; })`);
    const tookOver = await waitFor(`navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL.indexOf('v=${B}') > 0`, 15000);
    assert(tookOver, '新版本没有接管页面');
    const switched = await waitFor(`caches.keys().then((ks) => ks.some((k) => k.indexOf('-${B}-') > 0) && !ks.some((k) => k.indexOf('-${A}-') > 0))`, 15000);
    const keys = await evaluate('caches.keys()');
    assert(switched, `缓存应切到新版本、清掉旧版本，实际：${JSON.stringify(keys)}`);
    // 没有页面配合刷新资源：接管时自己核对缓存里的版本号并刷新
    let utilVersion = '';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      utilVersion = await cachedUtilVersion(B);
      if (utilVersion === B) break;
      await sleep(200);
    }
    assert(utilVersion === B, `新版本缓存里的 js/util.js 仍是 ${utilVersion || '空'}，接管后应自己刷新`);
    await load();
    const now = await evaluate('App.VERSION');
    assert(now === B, `重载后应是新版本 ${B}，实际 ${now}`);
    return `缓存仅剩 ${keys.filter((k) => k.indexOf('-' + B + '-') > 0).join('')}，重载后版本 ${now}`;
  });

  await check('新版本资源部分下载失败时不重载（避免半新半旧白屏），恢复后可重新更新', async () => {
    const before = await evaluate('App.VERSION');      // 不写死上一条的版本：上一条失败时本条仍可独立判断
    releaseVersion = C;
    failAsset = '/js/zoom.js';
    const found = await checkUpdate();
    assert(found === 'update', `应发现新版本，实际 ${found}`);
    assert(await clickDialogAction('立即更新'), '找不到「立即更新」按钮');
    // 3 次重试（间隔 4 秒）后放弃：保留当前版本并提示，不重载
    const toast = await waitFor(`(() => { const t = document.getElementById('toast'); return t && !t.hidden && t.textContent.indexOf('下载失败') >= 0; })()`, 25000);
    const still = await evaluate('App.VERSION');
    assert(still === before, `资源没刷完就重载了：页面版本从 ${before} 变成 ${still}`);
    assert(toast, '应提示「新版本资源下载失败」');
    failAsset = null;
    const again = await evaluate(`Promise.race([App.pwa.checkUpdate(false), new Promise((_, reject) => setTimeout(() => reject(new Error('checkUpdate 超时')), 30000))])`);
    assert(again === 'update', `恢复后应仍能更新（新 SW 已接管但页面还是旧版），实际 ${again}`);
    await sleep(200);
    assert(await clickDialogAction('立即更新'), '找不到「立即更新」按钮');
    const ready = await waitFor(`document.readyState === 'complete' && !!(window.App && App.state && App.state.doc) && App.VERSION === '${C}'`, 30000);
    assert(ready, `资源恢复后重载应进入新版本 ${C}`);
    await sleep(500);
    return '失败不重载，恢复后更新到 ' + C;
  });

  // ---- 本地文件夹后端：用假的目录句柄代替系统选择器 ----
  const FAKE_HANDLE = `(() => {
    class FakeFile {
      constructor(text) { this.text = text || ''; }
      createWritable() { let buf = ''; const self = this; return { write: (s) => { buf += s; return Promise.resolve(); }, close: () => { self.text = buf; return Promise.resolve(); } }; }
      getFile() { const self = this; return { text: () => Promise.resolve(self.text) }; }
    }
    class FakeDir {
      constructor(o) { this.name = o.name; this.files = o.files || {}; this.perm = o.perm || 'granted'; }
      queryPermission() { return Promise.resolve(this.perm); }
      requestPermission() { this.perm = 'granted'; return Promise.resolve('granted'); }
      getFileHandle(name, o) {
        if (!this.files[name] && !(o && o.create)) return Promise.reject(new Error('NotFoundError'));
        if (!this.files[name]) this.files[name] = new FakeFile('');
        return Promise.resolve(this.files[name]);
      }
    }
    window.__mkDir = (o) => new FakeDir(o || {});
    return true;
  })()`;

  await check('选中空文件夹后进入本地文件夹模式并创建 草稿库.json（原先永远回落到浏览器存储）', async () => {
    await evaluate(FAKE_HANDLE);
    await evaluate('App.draft.rename(App.state.draftId, "文件夹里的草稿")');
    await evaluate('App.storage.saveNow()');
    const mode = await evaluate(`window.__dir = window.__mkDir({ name: '测试文件夹' }); App.storage.adoptFolder(window.__dir).then((ok) => ok ? App.storage.switchMode('files') : 'adopt 失败')`);
    await sleep(500);
    const state = await evaluate(`(() => { const f = window.__dir.files['草稿库.json']; let parsed = null; try { parsed = f ? JSON.parse(f.text) : null; } catch (e) {} return { mode: App.storage.mode, label: App.storage.backendLabel(), names: parsed && parsed.drafts ? parsed.drafts.map((d) => d.name) : null }; })()`);
    assert(state.mode === 'files', `应进入 files 模式，实际 ${state.mode}（${state.label}）`);
    assert(state.names && state.names.indexOf('文件夹里的草稿') >= 0, '草稿库.json 应被创建并写入当前草稿库：' + JSON.stringify(state.names));
    return `${state.label}，文件内草稿：${state.names.join('、')}`;
  });

  await check('文件夹权限失效时回落到浏览器存储并提示原因，设置里可一键重新授权', async () => {
    const before = await evaluate(`App.storage.init('files').then(() => ({ mode: App.storage.mode, label: App.storage.backendLabel() }))`);
    assert(before.mode === 'files', `前置：应处于 files 模式，实际 ${before.mode}`);
    await evaluate('window.__dir.perm = "prompt"; true');      // 模拟重启浏览器后权限失效
    const lost = await evaluate(`App.storage.init('files').then(() => ({ mode: App.storage.mode, label: App.storage.backendLabel() }))`);
    assert(lost.mode === 'local', `权限失效应回落到浏览器存储，实际 ${lost.mode}`);
    assert(lost.label.indexOf('重新授权') >= 0, `后端说明应提示重新授权，实际「${lost.label}」`);
    await evaluate('App.settings.open()');
    await sleep(300);
    const clicked = await evaluate(`(() => { const b = Array.from(document.querySelectorAll('.modal-overlay button')).find((x) => x.textContent.trim() === '重新授权本地文件夹'); if (!b) return false; b.click(); return true; })()`);
    assert(clicked, '设置里应有「重新授权本地文件夹」按钮');
    const restored = await waitFor(`App.storage.mode === 'files' && App.settings.get('storageMode') === 'files'`, 5000);
    await evaluate('App.dialog.close()');
    assert(restored, '重新授权后应回到本地文件夹模式');
    const label = await evaluate('App.storage.backendLabel()');
    // 收尾：断开文件夹，回到自动后端
    await evaluate(`App.storage.forgetFolder().then(() => { App.settings.set('storageMode', 'auto'); return App.storage.switchMode('auto'); })`);
    await sleep(500);
    return `回落提示「${lost.label}」→ 重新授权后「${label}」`;
  });

  // =====================================================================
  // ⑤ SVG 导入 transform（translate / rotate(a cx cy)，元素与 <g> 均可）
  // =====================================================================
  await load();
  const SVG = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${body}</svg>`;
  const parseSvg = (svg) => evaluate(`(() => { const r = App.svgImport.parse(${JSON.stringify(svg)}); if (!r.ok) throw new Error(r.error); return r.elements.map((e) => ({ type: e.type, kind: e.kind, x: e.x, y: e.y, w: e.w, h: e.h, angle: e.angle || 0, points: e.points || null, text: e.text || null })); })()`);
  const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;
  const expectBox = (el, want, what) => {
    assert(el && near(el.x, want.x) && near(el.y, want.y) && near(el.w, want.w) && near(el.h, want.h) && near(el.angle, want.angle || 0),
      `${what}：期望 x${want.x} y${want.y} w${want.w} h${want.h} 角${want.angle || 0}，实际 ${el ? `x${el.x} y${el.y} w${el.w} h${el.h} 角${el.angle}` : '缺失'}`);
  };

  await check('SVG 导入：rotate(a cx cy) 的矩形角度保留、绕中心旋转后位置不变（应用自己导出的写法）', async () => {
    const els = await parseSvg(SVG('<rect x="10" y="20" width="30" height="40" transform="rotate(30 25 40)"/>'));
    expectBox(els[0], { x: 10, y: 20, w: 30, h: 40, angle: 30 }, '旋转矩形');
    return `角度 ${els[0].angle}，位置 (${els[0].x}, ${els[0].y})`;
  });

  await check('SVG 导入：<g> 上的 translate 与 rotate 嵌套累乘（矩形 / 圆 / 椭圆）', async () => {
    const els = await parseSvg(SVG('<g transform="translate(100 50) rotate(90)"><rect x="-10" y="-20" width="20" height="40"/><circle cx="0" cy="0" r="10"/></g>' +
      '<g transform="translate(5)"><g transform="translate(10,20) rotate(45,0,0)"><ellipse cx="0" cy="0" rx="10" ry="5"/></g></g>'));
    expectBox(els[0], { x: 90, y: 30, w: 20, h: 40, angle: 90 }, '组内矩形');
    expectBox(els[1], { x: 90, y: 40, w: 20, h: 20, angle: 90 }, '组内圆');
    expectBox(els[2], { x: 5, y: 15, w: 20, h: 10, angle: 45 }, '嵌套组椭圆（单参数 translate）');
    return `矩形角 ${els[0].angle}，椭圆角 ${els[2].angle}`;
  });

  await check('SVG 导入：path 与 line 的端点随 transform 旋转', async () => {
    const els = await parseSvg(SVG('<g transform="rotate(90 0 0)"><path d="M 0 0 L 10 0"/><line x1="0" y1="0" x2="10" y2="0"/></g><path d="M 1 1 L 3 1" transform="translate(100 200)"/>'));
    const ink = els.find((e) => e.type === 'ink' && e.points.length === 2 && near(e.points[0].x, 0));
    assert(ink && near(ink.points[0].x, 0) && near(ink.points[0].y, 0) && near(ink.points[1].x, 0) && near(ink.points[1].y, 10), `旋转后的笔迹端点应为 (0,0)→(0,10)，实际 ${JSON.stringify(ink && ink.points)}`);
    const line = els.find((e) => e.type === 'shape' && e.kind === 'line');
    expectBox(line, { x: 0, y: 0, w: 0, h: 10 }, '旋转后的直线');
    const moved = els.find((e) => e.type === 'ink' && e.points[0].y > 100);
    assert(moved && near(moved.points[0].x, 101) && near(moved.points[0].y, 201) && near(moved.points[1].x, 103) && near(moved.points[1].y, 201), `平移后的笔迹端点应为 (101,201)→(103,201)，实际 ${JSON.stringify(moved && moved.points)}`);
    return `笔迹端点 (${ink.points[1].x}, ${ink.points[1].y})，直线终点 (${line.w}, ${line.h})`;
  });

  await check('SVG 导入：旋转 45° 的多边形按自身轴向还原尺寸，不被包围盒撑大', async () => {
    const els = await parseSvg(SVG('<polygon points="0,0 20,0 20,10 0,10" transform="rotate(45 10 5)"/><polygon points="0,0 20,0 20,10 0,10" transform="translate(50 50)"/>'));
    expectBox(els[0], { x: 0, y: 0, w: 20, h: 10, angle: 45 }, '旋转四边形');
    expectBox(els[1], { x: 50, y: 50, w: 20, h: 10, angle: 0 }, '平移四边形');
    return `旋转后仍为 ${els[0].w}×${els[0].h}`;
  });

  await check('SVG 导入：scale / matrix 暂不支持，按原尺寸放入且不报错', async () => {
    const els = await parseSvg(SVG('<rect x="1" y="2" width="3" height="4" transform="scale(2)"/><rect x="10" y="10" width="5" height="5" transform="matrix(2 0 0 2 0 0) skewX(30)"/>'));
    expectBox(els[0], { x: 1, y: 2, w: 3, h: 4, angle: 0 }, 'scale 矩形');
    expectBox(els[1], { x: 10, y: 10, w: 5, h: 5, angle: 0 }, 'matrix 矩形');
    return '2 个元素均按原尺寸导入';
  });

  await check('导出再导入：带旋转的矩形 / 椭圆 / 文本 / 笔迹，角度与位置保留', async () => {
    await evaluate(CLEAN);
    const origin = await evaluate(`(() => {
      const page = App.currentPage();
      const rect = App.model.create('shape', { kind: 'rect', x: 100, y: 200, w: 80, h: 120, angle: 30 });
      const ell = App.model.create('shape', { kind: 'ellipse', x: 300, y: 50, w: 60, h: 40, angle: -45 });
      const txt = App.model.create('text', { x: 400, y: 300, w: 120, h: 30, text: '旋转文本', fontSize: 20, angle: 90 });
      const ink = App.model.create('ink', { points: [{ x: 10, y: 10 }, { x: 60, y: 10 }], angle: 90, color: '#000000' });   // 两点直线段：导出端不产生平滑鼓出，便于精确比对
      page.elements.push(rect, ell, txt, ink);
      window.__orig = { rect, ell, txt, ink };
      const download = App.storage.downloadText;
      App.storage.downloadText = (name, text) => { window.__svg = text; };
      try { App.exporter.exportSVGForPage(page); } finally { App.storage.downloadText = download; }
      const m = window.__svg.match(/viewBox="([^"]+)"/);
      return m ? m[1].split(/\\s+/).map(Number) : [0, 0];
    })()`);
    const svg = await evaluate('window.__svg');
    const centers = await evaluate(`(() => { const o = window.__orig; return { rect: App.model.center(o.rect), ell: App.model.center(o.ell), txt: App.model.center(o.txt), ink: App.model.center(o.ink), inkPoints: o.ink.points }; })()`);
    const els = await parseSvg(svg);
    const shift = (c) => ({ x: c.x - origin[0], y: c.y - origin[1] });
    const pick = (pred, what) => { const e = els.find(pred); assert(e, `导入结果里找不到${what}：${JSON.stringify(els.map((x) => [x.type, x.kind, x.angle]))}`); return e; };
    const r = pick((e) => e.type === 'shape' && e.kind === 'rect' && near(e.angle, 30), '旋转矩形');
    const c = shift(centers.rect);
    expectBox(r, { x: c.x - 40, y: c.y - 60, w: 80, h: 120, angle: 30 }, '往返矩形');
    const el = pick((e) => e.type === 'shape' && e.kind === 'ellipse', '旋转椭圆');
    const ec = shift(centers.ell);
    expectBox(el, { x: ec.x - 30, y: ec.y - 20, w: 60, h: 40, angle: -45 }, '往返椭圆');
    const t = pick((e) => e.type === 'text', '旋转文本');
    assert(near(t.angle, 90, 0.01) && near(t.x + t.w / 2, shift(centers.txt).x) && near(t.y + t.h / 2, shift(centers.txt).y), `文本角度 / 中心应为 90 / ${JSON.stringify(shift(centers.txt))}，实际 ${t.angle} / (${t.x + t.w / 2}, ${t.y + t.h / 2})`);
    const ink = pick((e) => e.type === 'ink', '旋转笔迹');
    const ic = shift(centers.ink);
    const xs = ink.points.map((p) => p.x), ys = ink.points.map((p) => p.y);
    assert(near((Math.min(...xs) + Math.max(...xs)) / 2, ic.x) && near((Math.min(...ys) + Math.max(...ys)) / 2, ic.y), `笔迹中心应不变 ${JSON.stringify(ic)}，实际 (${(Math.min(...xs) + Math.max(...xs)) / 2}, ${(Math.min(...ys) + Math.max(...ys)) / 2})`);
    /* 原点绕中心转 90°：(dx, dy) → (-dy, dx) */
    const p0 = ink.points[0];
    const d0 = { x: centers.inkPoints[0].x - centers.ink.x, y: centers.inkPoints[0].y - centers.ink.y };
    assert(near(p0.x, ic.x - d0.y, 0.05) && near(p0.y, ic.y + d0.x, 0.05), `笔迹起点应旋转到 (${ic.x - d0.y}, ${ic.y + d0.x})，实际 (${p0.x}, ${p0.y})`);
    return `矩形 ${r.angle}°、椭圆 ${el.angle}°、文本 ${t.angle}°、笔迹已按 90° 烘进点列`;
  });

  await check('导出再导入：旋转的直线 / 便签 / 思维导图节点同样保留旋转（原先导出时漏写 transform）', async () => {
    await evaluate(CLEAN);
    const origin = await evaluate(`(() => {
      const page = App.currentPage();
      const line = App.model.create('shape', { kind: 'line', x: 100, y: 100, w: 80, h: 0, angle: 90 });
      const note = App.model.create('note', { x: 300, y: 50, w: 160, h: 120, text: '便签', angle: 30 });
      const node = App.model.create('mindNode', { x: 400, y: 300, w: 170, h: 46, text: '节点', angle: 45 });
      page.elements.push(line, note, node);
      window.__orig2 = { line, note, node };
      const download = App.storage.downloadText;
      App.storage.downloadText = (name, text) => { window.__svg = text; };
      try { App.exporter.exportSVGForPage(page); } finally { App.storage.downloadText = download; }
      const m = window.__svg.match(/viewBox="([^"]+)"/);
      return m ? m[1].split(/\\s+/).map(Number) : [0, 0];
    })()`);
    const svg = await evaluate('window.__svg');
    const centers = await evaluate(`(() => { const o = window.__orig2; return { line: App.model.center(o.line), note: App.model.center(o.note), node: App.model.center(o.node) }; })()`);
    const els = await parseSvg(svg);
    const shift = (c) => ({ x: c.x - origin[0], y: c.y - origin[1] });
    // 直线：水平线段绕中心转 90° 后应变为竖直，端点 (cx, cy∓40)
    const lc = shift(centers.line);
    const line = els.find((e) => e.type === 'shape' && e.kind === 'line');
    assert(line, '导入结果里找不到直线');
    const p1 = { x: line.x, y: line.y }, p2 = { x: line.x + line.w, y: line.y + line.h };
    const vertical = (a, b) => near(a.x, lc.x, 0.05) && near(b.x, lc.x, 0.05) && near(a.y, lc.y - 40, 0.05) && near(b.y, lc.y + 40, 0.05);
    assert(vertical(p1, p2) || vertical(p2, p1), `旋转 90° 的直线端点应竖直，实际 (${p1.x}, ${p1.y}) → (${p2.x}, ${p2.y})，中心 (${lc.x}, ${lc.y})`);
    // 便签：data-sewo 标记的矩形带 transform → 还原为带角度的便签
    const note = els.find((e) => e.type === 'note');
    const nc = shift(centers.note);
    assert(note && near(note.angle, 30, 0.01) && near(note.w, 160) && near(note.h, 120), `便签角度应为 30，实际 ${note ? note.angle : '缺失'}`);
    assert(note && near(note.x + note.w / 2, nc.x, 0.05) && near(note.y + note.h / 2, nc.y, 0.05), `便签中心应不变，实际 (${note && note.x + note.w / 2}, ${note && note.y + note.h / 2})`);
    // 思维导图节点：底板矩形与文字带同一旋转
    const plates = els.filter((e) => e.type === 'shape' && e.kind === 'rect' && near(e.w, 170) && near(e.h, 46));
    assert(plates.length === 1 && near(plates[0].angle, 45, 0.01), `节点底板应带 45° 旋转，实际 ${JSON.stringify(plates.map((e) => e.angle))}`);
    const texts = els.filter((e) => e.type === 'text' && e.text === '节点');
    assert(texts.length === 1 && near(texts[0].angle, 45, 0.01), `节点文字应为 45°，实际 ${JSON.stringify(texts.map((e) => e.angle))}`);
    return `直线已竖直、便签 ${note.angle}°、节点底板与文字 ${plates[0].angle}°`;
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
