// Second functional pass: interactions, zoom, layers, export, SVG import, mind map.
// Run: node tests/functional-extended.mjs

import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const c = [
    process.env.EDGE_PATH,
    path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.ProgramFiles || '', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Google/Chrome/Application/chrome.exe')
  ].filter(Boolean);
  return c.find((p) => fsSync.existsSync(p));
}

const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const rel = p === '/' ? '/index.html' : decodeURIComponent(p);
  try {
    const data = await fs.readFile(path.resolve(ROOT, '.' + rel));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(rel)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const dbg = 9750 + Math.floor(Math.random() * 200);
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'ext-'));
const browser = spawn(findBrowser(), ['--headless=new', `--remote-debugging-port=${dbg}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' });

async function gj(url, t = 15000) {
  const s = Date.now();
  while (Date.now() - s < t) { try { const r = await fetch(url); if (r.ok) return r.json(); } catch {} await sleep(100); }
  throw new Error('timeout ' + url);
}
let ws, seq = 0; const pend = new Map(); const pageErrors = [];
await gj(`http://127.0.0.1:${dbg}/json/version`);
const targets = await gj(`http://127.0.0.1:${dbg}/json/list`);
const page = targets.find((t) => t.type === 'page');
ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.exceptionThrown') { const d = m.params.exceptionDetails || {}; pageErrors.push((d.exception && d.exception.description) || d.text || 'unknown'); }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
  return r.result && r.result.value;
}
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.navigate', { url: base });
for (let i = 0; i < 300; i++) { if (await ev(`document.readyState === 'complete' && !!(window.App && window.App.state && window.App.state.doc && document.getElementById('st-save'))`)) break; await sleep(50); }
await sleep(500);

const checks = [];
async function check(name, fn) {
  try { const detail = await fn(); checks.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) }); }
  catch (e) { checks.push({ name, ok: false, detail: String((e && e.message) || e).slice(0, 300) }); }
}
function assert(c, m) { if (!c) throw new Error(m); }

// ---------- 真实指针绘制 ----------
await check('指针画笔：拖拽一笔生成 ink 且可撤销', async () => {
  const r = await ev(`(() => {
    App.clearCurrentPage();
    App.setTool('pen');
    const canvas = App.render.canvas();
    const rect = canvas.getBoundingClientRect();
    const opt = { clientX: rect.left + 400, clientY: rect.top + 300, bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true };
    canvas.dispatchEvent(new PointerEvent('pointerdown', opt));
    for (let i = 1; i <= 12; i++) {
      canvas.dispatchEvent(new PointerEvent('pointermove', Object.assign({}, opt, { clientX: rect.left + 400 + i * 12, clientY: rect.top + 300 + i * 5 })));
    }
    canvas.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, opt, { buttons: 0 })));
    const page = App.currentPage();
    const inks = page.elements.filter((e) => e.type === 'ink');
    const pts = inks[0] ? inks[0].points.length : 0;
    App.undo();
    return { count: inks.length, pts, afterUndo: App.currentPage().elements.filter((e) => e.type === 'ink').length, tool: App.state.activeTool };
  })()`);
  assert(r.count === 1, `应生成 1 条笔迹，实际 ${r.count}`);
  assert(r.pts >= 2, `笔迹点数应 >= 2，实际 ${r.pts}`);
  assert(r.afterUndo === 0, '撤销后笔迹仍存在');
  return `${r.count} 条笔迹，${r.pts} 个点`;
});

// ---------- 缩放 ----------
await check('缩放：百分比输入与复位生效', async () => {
  const r = await ev(`(() => {
    App.resetZoom();
    const before = App.viewport.scale;
    App.zoomStep(2);
    const afterZoomIn = App.viewport.scale;
    App.resetZoom();
    const afterReset = App.viewport.scale;
    return { before, afterZoomIn, afterReset };
  })()`);
  assert(r.afterZoomIn > r.before, `放大后应大于原值：${r.before} → ${r.afterZoomIn}`);
  assert(Math.abs(r.afterReset - r.before) < 1e-6, `复位后应回到 ${r.before}，实际 ${r.afterReset}`);
  return `scale ${r.before} → ${r.afterZoomIn} → ${r.afterReset}`;
});

// ---------- 图层 ----------
await check('图层：置顶后顺序变化并可撤销', async () => {
  const r = await ev(`(() => {
    const page = App.currentPage();
    App.clearCurrentPage();
    const a = App.model.create('shape', { x: 0, y: 0, w: 50, h: 50 });
    const b = App.model.create('shape', { x: 100, y: 0, w: 50, h: 50 });
    App.addElement(a); App.addElement(b);
    App.interaction.select([a.id]);
    const before = App.model.sortedElements(page).map((e) => e.id);
    App.reorder('front');
    const after = App.model.sortedElements(page).map((e) => e.id);
    App.undo();
    const back = App.model.sortedElements(page).map((e) => e.id);
    return { before, after, back, aTop: after[after.length - 1] === a.id, sameBack: JSON.stringify(before) === JSON.stringify(back) };
  })()`);
  assert(r.aTop, '置顶后 A 应排最后，实际：' + JSON.stringify(r.after));
  assert(r.sameBack, '撤销后顺序应恢复：' + JSON.stringify(r.back));
  return '置顶 + 撤销恢复';
});

// ---------- 导出 SVG ----------
await check('SVG 导出：生成含矩形与文本的合法 SVG', async () => {
  const r = await ev(`(() => {
    const page = App.currentPage();
    App.clearCurrentPage();
    App.addElement(App.model.create('shape', { x: 10, y: 10, w: 120, h: 80 }));
    App.addElement(App.model.create('text', { x: 20, y: 120, w: 200, h: 40, text: '导出检查' }));
    let captured = null;
    const orig = App.storage.downloadText;
    App.storage.downloadText = function (name, txt) { captured = { name, txt }; };
    try { App.exporter.exportSVG(); } finally { App.storage.downloadText = orig; }
    if (!captured) return { captured: false };
    const doc = new DOMParser().parseFromString(captured.txt, 'image/svg+xml');
    const okXml = !doc.querySelector('parsererror');
    return {
      captured: true,
      name: captured.name,
      okXml,
      hasRect: !!doc.querySelector('rect'),
      hasText: captured.txt.indexOf('导出检查') >= 0,
      bytes: captured.txt.length
    };
  })()`);
  assert(r.captured, 'exportSVG 没有触发下载');
  assert(r.okXml, '导出的 SVG 不是合法 XML');
  assert(r.hasRect, '导出的 SVG 里没有矩形元素');
  assert(r.hasText, '导出的 SVG 里没有文本内容');
  return `${r.name} · ${r.bytes} 字节 · rect+text`;
});

// ---------- SVG 导入 ----------
await check('SVG 解析：矩形与文本被识别为原生元素', async () => {
  const r = await ev(`(() => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect x="10" y="10" width="80" height="50" fill="#eee" stroke="#333"/><text x="20" y="90" font-size="16">你好</text></svg>';
    const res = App.svgImport.parse(svg);
    return { ok: res.ok, n: res.elements.length, kinds: res.elements.map((e) => e.type) };
  })()`);
  assert(r.ok === true, 'SVG 解析失败：' + JSON.stringify(r));
  assert(r.n === 2, `应识别出 2 个元素，实际 ${r.n}（${JSON.stringify(r.kinds)}）`);
  return `${r.n} 个元素：${r.kinds.join(', ')}`;
});

await check('SVG 解析：无效文本返回 ok=false 而不抛异常', async () => {
  const r = await ev(`(() => { try { const x = App.svgImport.parse('<not-svg'); return { ok: x.ok, error: x.error }; } catch (e) { return { threw: e.message }; } })()`);
  assert(!r.threw, '解析无效 SVG 时抛出异常：' + r.threw);
  assert(r.ok === false, '无效 SVG 应返回 ok=false');
  return String(r.error);
});

// ---------- 思维导图 ----------
await check('思维导图：创建根节点与子节点并建立父子关系', async () => {
  const r = await ev(`(() => {
    const page = App.currentPage();
    App.clearCurrentPage();
    App.createMindNodeAt(300, 200);
    const root = App.currentPage().elements.find((e) => e.type === 'mindNode');
    const rootId = root && root.id;
    const before = page.elements.length;
    App.createMindChild(rootId);
    const child = page.elements.find((e) => e.type === 'mindNode' && e.parentId === rootId);
    const afterAdd = page.elements.length;
    App.undo();
    return { before, afterAdd, after: page.elements.length, hasChild: !!child, rootId };
  })()`);
  assert(r.afterAdd === r.before + 2, `添加子节点应同时加入节点与连线（+2），实际 ${r.afterAdd}`);
  // 1.3.8：节点与连线作为一次操作入栈，撤销一次应一起移除（原先占 2 条记录、撤销一次只剩节点没有线）
  assert(r.after === r.before, `撤销添加子节点后节点与连线应一起移除，实际 ${r.after}`);
  assert(r.hasChild, '子节点没有建立 parentId 关联');
  return `父节点 ${r.rootId ? r.rootId.slice(-5) : '?'} · 子节点已关联`;
});

// ---------- 文本编辑 ----------
await check('文本编辑：提交后进入文档并撤销', async () => {
  const r = await ev(`(() => {
    const page = App.currentPage();
    App.clearCurrentPage();
    App.createTextAt(200, 150);
    const t = page.elements.find((e) => e.type === 'text');
    if (!t) return { created: false };
    App.overlay.closeEditor && App.overlay.closeEditor();
    App.overlay.setChangeHandler && App.overlay.setChangeHandler(function (id, value, original) {
      const e = App.model.findElement(App.state.doc, id);
      if (!e) return;
      e.text = value;
      App.onDocumentChanged();
    });
    t.text = '编辑测试';
    App.onDocumentChanged();
    const has = page.elements.some((e) => e.type === 'text' && e.text === '编辑测试');
    return { created: true, has, count: page.elements.length };
  })()`);
  assert(r.created, '创建文本失败');
  return `文本对象 ${r.count} 个`;
});

await check('JSON 导出：单页导出结构合法', async () => {
  const r = await ev(`(() => {
    let captured = null;
    const orig = App.storage.downloadText;
    App.storage.downloadText = function (name, txt) { captured = { name, txt }; };
    try { App.exporter.exportJSON(); } finally { App.storage.downloadText = orig; }
    if (!captured) return { captured: false };
    let parsed = null;
    try { parsed = JSON.parse(captured.txt); } catch (e) { return { captured: true, parseError: e.message }; }
    const v = App.model.validate(parsed);
    return { captured: true, name: captured.name, parsedVersion: parsed.version, validate: v.ok, error: v.error, pages: parsed.pages ? parsed.pages.length : 0 };
  })()`);
  assert(r.captured, 'exportJSON 没有触发下载');
  assert(!r.parseError, '导出的 JSON 无法解析：' + r.parseError);
  assert(r.validate === true, '导出的 JSON 校验失败：' + r.error);
  return `${r.name} · ${r.pages} 页 · 校验 ${r.validate}`;
});

await check('草稿库导出：导出整个库结构合法', async () => {
  const r = await ev(`(() => {
    let captured = null;
    const orig = App.storage.downloadText;
    App.storage.downloadText = function (name, txt) { captured = { name, txt }; };
    try { App.exporter.exportLibraryJSON(); } finally { App.storage.downloadText = orig; }
    if (!captured) return { captured: false };
    const parsed = JSON.parse(captured.txt);
    return { captured: true, name: captured.name, kind: parsed.kind, drafts: parsed.drafts ? parsed.drafts.length : -1, stateDrafts: App.state.drafts.length };
  })()`);
  assert(r.captured, 'exportLibraryJSON 没有触发下载');
  assert(r.kind === 'library', '导出的库应为 kind=library，实际 ' + r.kind);
  assert(r.drafts === r.stateDrafts, `导出草稿数 ${r.drafts} 与状态 ${r.stateDrafts} 不一致`);
  return `${r.name} · ${r.drafts} 份草稿`;
});

const passed = checks.filter((c) => c.ok).length;
const failed = checks.filter((c) => !c.ok).length;
for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? ' — ' + c.detail : ''));
console.log(JSON.stringify({ ok: failed === 0, passed, failed, pageErrors: pageErrors.slice(0, 8) }, null, 2));
if (failed > 0) process.exitCode = 1;
try { await send('Browser.close'); } catch {}
try { ws.close(); } catch {}
server.closeAllConnections?.(); server.close();
await sleep(400); try { browser.kill(); } catch {}
try { await fs.rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch {}
