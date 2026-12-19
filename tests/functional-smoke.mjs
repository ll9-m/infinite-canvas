// Functional smoke test (zero dependencies): Node 18+ and Microsoft Edge.
//
// Drives the real app in a headless browser and exercises the paths a user
// actually takes: draw / select / undo / redo, page management, draft library,
// settings persistence, export payloads, and reload persistence.
//
// Each check reports PASS / FAIL on its own so one broken area does not hide
// the rest. Exit code is 1 when any check fails.
//
// Run: node tests/functional-smoke.mjs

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
    path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe')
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
const debugPort = 9500 + Math.floor(Math.random() * 300);
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'cao-gao-smoke-'));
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
    const text = (detail.exception && detail.exception.description) || detail.text || '页面内求值失败';
    throw new Error(text);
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
  await send('Network.setCacheDisabled', { cacheDisabled: true });

  const load = async () => {
    await send('Page.navigate', { url: base });
    const ready = await waitFor(`document.readyState === 'complete' && !!(window.App && window.App.state && window.App.state.doc && window.App.el && window.App.el.pageStrip && document.getElementById('st-save'))`, 20000);
    assert(ready, '应用没有完成初始化');
    await sleep(400);
  };
  await load();

  // ---------- 基础状态 ----------
  await check('应用初始化：草稿库、页面、状态栏就绪', async () => {
    const s = await evaluate(`(() => ({
      drafts: App.state.drafts.length,
      pages: App.state.doc.pages.length,
      pageKids: App.el.pageStrip.children.length,
      save: document.getElementById('st-save').textContent,
      version: App.VERSION
    }))()`);
    assert(s.drafts >= 1, '草稿数应至少为 1，实际 ' + s.drafts);
    assert(s.pages >= 1, '页面数应至少为 1，实际 ' + s.pages);
    assert(s.pageKids >= 1, '页面列表没有渲染缩略图');
    assert(/已保存/.test(s.save), '状态栏保存状态异常：' + s.save);
    return `草稿 ${s.drafts} · 页面 ${s.pages} · v${s.version}`;
  });

  // ---------- 元素增删与撤销重做 ----------
  await check('添加形状 → 撤销 → 重做', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      const before = page.elements.length;
      const el = App.model.create('shape', { x: 100, y: 100, w: 180, h: 120 });
      App.addElement(el);
      const added = page.elements.length;
      App.undo();
      const afterUndo = page.elements.length;
      App.redo();
      const afterRedo = page.elements.length;
      return { before, added, afterUndo, afterRedo, sameId: page.elements.some((e) => e.id === el.id) };
    })()`);
    assert(r.added === r.before + 1, `添加后元素数应为 ${r.before + 1}，实际 ${r.added}`);
    assert(r.afterUndo === r.before, `撤销后应回到 ${r.before}，实际 ${r.afterUndo}`);
    assert(r.afterRedo === r.before + 1, `重做后应回到 ${r.before + 1}，实际 ${r.afterRedo}`);
    assert(r.sameId, '重做后没有恢复同一个对象');
    return `${r.before} → ${r.added} → ${r.afterUndo} → ${r.afterRedo}`;
  });

  await check('删除选中对象 → 撤销恢复位置', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      const el = App.model.create('shape', { x: 40, y: 60, w: 100, h: 80 });
      App.addElement(el);
      App.interaction.select([el.id]);
      const beforeIndex = App.model.indexOf(page, el.id);
      App.deleteSelection();
      const gone = !page.elements.some((e) => e.id === el.id);
      App.undo();
      const back = page.elements.some((e) => e.id === el.id);
      const restoredIndex = App.model.indexOf(page, el.id);
      return { gone, back, beforeIndex, restoredIndex };
    })()`);
    assert(r.gone, '删除后对象仍然存在');
    assert(r.back, '撤销后对象没有恢复');
    assert(r.beforeIndex === r.restoredIndex, `撤销后位置应为 ${r.beforeIndex}，实际 ${r.restoredIndex}`);
    return `索引 ${r.beforeIndex} → ${r.restoredIndex}`;
  });

  await check('清空当前页 → 撤销恢复全部对象', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      const n = page.elements.length;
      App.clearCurrentPage();
      const cleared = page.elements.length;
      App.undo();
      return { n, cleared, restored: page.elements.length };
    })()`);
    assert(r.cleared === 0, `清空后应为 0，实际 ${r.cleared}`);
    assert(r.restored === r.n, `撤销后应恢复 ${r.n}，实际 ${r.restored}`);
    return `${r.n} → ${r.cleared} → ${r.restored}`;
  });

  // ---------- 复制粘贴 / 剪贴板 ----------
  await check('复制粘贴：对象数翻倍且 id 不重复', async () => {
    const r = await evaluate(`(() => {
      const page = App.currentPage();
      App.clearCurrentPage();
      const el = App.model.create('shape', { x: 10, y: 10, w: 90, h: 60 });
      App.addElement(el);
      App.interaction.select([el.id]);
      App.copySelection();
      App.pasteClipboard();
      const ids = page.elements.map((e) => e.id);
      return { count: page.elements.length, unique: new Set(ids).size };
    })()`);
    assert(r.count === 2, `粘贴后应为 2 个对象，实际 ${r.count}`);
    assert(r.unique === 2, `粘贴产生了重复 id：${r.unique} 个唯一 id`);
    return `${r.count} 个对象，${r.unique} 个唯一 id`;
  });

  // ---------- 页面管理 ----------
  await check('新建页面 → 删除 → 撤销（撤销的是「删除页面」这一步）', async () => {
    const r = await evaluate(`(() => {
      const before = App.state.doc.pages.length;
      App.addPage();
      const added = App.state.doc.pages.length;
      const newId = App.state.currentPageId;
      App.removePage(newId);
      const removed = App.state.doc.pages.length;
      const labelAfterRemove = App.history.undoLabel();
      App.undo();
      const afterUndo = App.state.doc.pages.length;
      const restored = App.state.doc.pages.some((p) => p.id === newId);
      const labelAfterUndo = App.history.undoLabel();
      return { before, added, removed, labelAfterRemove, afterUndo, restored, labelAfterUndo };
    })()`);
    assert(r.added === r.before + 1, `新建后应为 ${r.before + 1}，实际 ${r.added}`);
    assert(r.removed === r.before, `删除后应回到 ${r.before}，实际 ${r.removed}`);
    assert(r.labelAfterRemove === '删除页面', `删除后栈顶应为「删除页面」，实际「${r.labelAfterRemove}」`);
    // 撤销「删除页面」应当把那一页原样恢复，而不是回退「新建页面」。
    assert(r.afterUndo === r.added, `撤销删除后应恢复到 ${r.added}，实际 ${r.afterUndo}`);
    assert(r.restored, '撤销删除后没有恢复被删除的那一页（恢复了别的页？）');
    assert(r.labelAfterUndo === '新建页面', `撤销后栈顶应回到「新建页面」，实际「${r.labelAfterUndo}」`);
    return `${r.before} → ${r.added} → ${r.removed} → ${r.afterUndo}（页面 id 恢复）`;
  });

  await check('最后一页不能被删除', async () => {
    const r = await evaluate(`(() => {
      const doc = App.state.doc;
      while (doc.pages.length > 1) App.state.doc.pages.pop();
      App.state.currentPageId = doc.pages[0].id;
      App.removePage(doc.pages[0].id);
      return { pages: doc.pages.length, toast: (document.getElementById('toast') || {}).textContent || '' };
    })()`);
    assert(r.pages === 1, `应仍保留 1 页，实际 ${r.pages}`);
    return '保留 1 页';
  });

  await check('页面重命名与切换', async () => {
    const r = await evaluate(`(() => {
      App.addPage();
      const id = App.state.currentPageId;
      App.renamePage(id, '测试页 A');
      const name = App.model.findPage(App.state.doc, id).name;
      App.switchPage(App.state.doc.pages[0].id);
      const current = App.state.currentPageId;
      return { name, switched: current !== id, pageId: id };
    })()`);
    assert(r.name === '测试页 A', `重命名失败，名称仍为 ${r.name}`);
    assert(r.switched, '切换页面没有生效');
    return r.name;
  });

  // ---------- 草稿库 ----------
  await check('新建草稿 → 切换回原草稿内容不丢', async () => {
    const r = await evaluate(`(() => {
      const firstId = App.state.draftId;
      const firstPage = App.currentPage();
      App.clearCurrentPage();
      App.addElement(App.model.create('shape', { x: 1, y: 2, w: 30, h: 30 }));
      const firstCount = firstPage.elements.length;
      App.draft.create('第二份草稿');
      const secondId = App.state.draftId;
      const secondEmpty = App.currentPage().elements.length;
      App.draft.switchTo(firstId);
      const backCount = App.currentPage().elements.length;
      return { firstCount, secondEmpty, backCount, separate: firstId !== secondId };
    })()`);
    assert(r.separate, '新建草稿后草稿 id 没有变化');
    assert(r.secondEmpty === 0, `新草稿应为空白，实际 ${r.secondEmpty} 个对象`);
    assert(r.backCount === r.firstCount, `切回后对象数应为 ${r.firstCount}，实际 ${r.backCount}`);
    return `${r.firstCount} / ${r.secondEmpty} / ${r.backCount}`;
  });

  await check('草稿重名被拒绝', async () => {
    const r = await evaluate(`(() => {
      const list = App.state.drafts;
      const name = list[0].name;
      const other = list[1] || list[0];
      const taken = App.draft.isNameTaken(name, other.id);
      const accepted = App.draft.rename(other.id, name);
      return { taken, accepted, finalName: (list[1] || list[0]).name };
    })()`);
    assert(r.taken, '重名检测没有识别出已存在的名称');
    assert(r.accepted === false, '重名重命名竟然成功了');
    return '重名被拒绝';
  });

  // ---------- 设置持久化 ----------
  await check('设置写入后被持久化并可复位', async () => {
    const r = await evaluate(`(() => {
      const before = App.settings.get('zoomMax');
      App.settings.set('zoomMax', 600);
      const raw = JSON.parse(localStorage.getItem('infinite-canvas:settings') || '{}');
      App.settings.set('zoomMax', before);
      return { before, stored: raw.zoomMax };
    })()`);
    assert(r.stored === 600, `localStorage 里应为 600，实际 ${r.stored}`);
    return `zoomMax=${r.stored}`;
  });

  // ---------- 导出负载 ----------
  await check('草稿 payload 可序列化且含全部草稿', async () => {
    const r = await evaluate(`(() => {
      const payload = App.draft.payload();
      const json = JSON.stringify(payload);
      return { drafts: payload.drafts.length, state: App.state.drafts.length, bytes: json.length, hasDoc: payload.drafts.every((d) => !!d.doc && Array.isArray(d.doc.pages)) };
    })()`);
    assert(r.drafts === r.state, `payload 草稿数 ${r.drafts} 与状态 ${r.state} 不一致`);
    assert(r.hasDoc, 'payload 中有草稿缺少 doc.pages');
    return `${r.drafts} 份草稿，${r.bytes} 字节`;
  });

  await check('JSON 校验拒绝损坏文档且不破坏当前文档', async () => {
    const r = await evaluate(`(() => {
      const bad = App.model.validate({ version: 99, pages: [] });
      const missing = App.model.validate(null);
      const good = App.model.validate(App.model.serialize(App.state.doc));
      return { bad: bad.ok, missing: missing.ok, good: good.ok, stillAlive: !!App.state.doc && Array.isArray(App.state.doc.pages) };
    })()`);
    assert(r.bad === false, '版本不兼容的文档被接受了');
    assert(r.missing === false, '空文档被接受了');
    assert(r.good === true, '当前文档自身校验失败');
    assert(r.stillAlive, '当前文档被破坏');
    return '校验正常';
  });

  // ---------- 持久化往返 ----------
  await check('刷新后草稿内容完整恢复', async () => {
    const saved = await evaluate(`(() => {
      const d = App.state.drafts[0];
      App.draft.switchTo(d.id);
      const page = App.currentPage();
      App.clearCurrentPage();
      App.addElement(App.model.create('text', { x: 20, y: 20, w: 200, h: 40, text: '持久化检查' }));
      return { draftId: d.id, count: page.elements.length, text: page.elements[0].text };
    })()`);
    await evaluate('App.storage.saveNow(() => App.draft.payload())', true);
    await sleep(600);
    await load();
    const after = await evaluate(`(() => {
      const page = App.currentPage();
      return { count: page.elements.length, text: page.elements[0] && page.elements[0].text, drafts: App.state.drafts.length };
    })()`);
    assert(after.count === saved.count, `刷新后对象数应为 ${saved.count}，实际 ${after.count}`);
    assert(after.text === saved.text, `刷新后文本内容不一致：${after.text}`);
    return `${after.count} 个对象，${after.drafts} 份草稿`;
  });

  // ---------- 渲染 ----------
  await check('画布与缩略图尺寸有效', async () => {
    const r = await evaluate(`(() => {
      const c = App.render.canvas();
      const thumb = document.querySelector('#page-strip canvas');
      return { w: c.width, h: c.height, thumbW: thumb ? thumb.width : 0 };
    })()`);
    assert(r.w > 0 && r.h > 0, `画布尺寸异常：${r.w}x${r.h}`);
    assert(r.thumbW > 0, '页面缩略图尺寸为 0');
    return `${r.w}x${r.h}，缩略图 ${r.thumbW}`;
  });

  results = {
    ok: checks.every((c) => c.ok),
    passed: checks.filter((c) => c.ok).length,
    failed: checks.filter((c) => !c.ok).length,
    pageErrors,
    checks
  };
  for (const c of checks) {
    console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? ' — ' + c.detail : ''));
  }
  console.log(JSON.stringify({ ok: results.ok, passed: results.passed, failed: results.failed, pageErrors: pageErrors.slice(0, 5) }, null, 2));
  if (!results.ok) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: ' + (error && error.message ? error.message : String(error)));
  for (const c of checks) {
    console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? ' — ' + c.detail : ''));
  }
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
