/* render.js — Canvas 渲染引擎：网格、笔迹、形状、连线、图片、文本、选择态 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var render = (App.render = {});

  var canvas = null;
  var ctx = null;
  var dpr = 1;

  var dirty = false;
  var rafId = null;
  var errorCount = 0;

  /* 由 interaction.js 写入的瞬态覆盖信息 */
  render.overlay = {
    marquee: null,   /* {x,y,w,h} 世界坐标 */
    guides: [],      /* [{axis:'x'|'y', pos, from, to}] */
    handles: null,   /* 选中框的 8 个手柄（屏幕坐标） */
    rotate: null,    /* 旋转手柄（世界坐标） */
    anchors: []      /* 锚点编辑模式的锚点（世界坐标） */
  };

  /* 正在绘制中的临时元素，尚未加入文档 */
  render.pending = null;

  var imageCache = {};

  var FONT_STACK =
    'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Source Han Sans SC", sans-serif';

  render.FONT_STACK = FONT_STACK;

  /* ---------- 初始化 ---------- */

  render.init = function (canvasEl) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');
    render.resize();
  };

  render.canvas = function () {
    return canvas;
  };

  render.context = function () {
    return ctx;
  };

  render.resize = function () {
    if (!canvas) return;
    var rect = canvas.getBoundingClientRect();
    dpr = Math.min(3, global.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    App.viewport.setSize(rect.width, rect.height);
    render.request();
  };

  render.request = function () {
    dirty = true;
    if (rafId === null) {
      rafId = global.requestAnimationFrame(function () {
        rafId = null;
        render.flush();
      });
    }
  };

  render.flush = function () {
    if (!dirty || !ctx) return;
    dirty = false;
    try {
      render.draw();
      errorCount = 0;
    } catch (err) {
      errorCount += 1;
      if (errorCount <= 3) {
        render.request();
      } else {
        if (typeof App.setStatusError === 'function') {
          App.setStatusError('渲染异常：' + (err && err.message ? err.message : '未知错误'));
        }
      }
    }
  };

  /* ---------- 颜色 ---------- */

  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    v = String(v || '').trim();
    return v || fallback;
  }

  render.canvasBackground = function () {
    return cssVar('--canvas-bg', '#1C1917');
  };

  render.gridColors = function () {
    return {
      minor: cssVar('--canvas-grid-minor', 'rgba(255,255,255,0.06)'),
      major: cssVar('--canvas-grid-major', 'rgba(255,255,255,0.10)')
    };
  };

  render.selectionColor = function () {
    return cssVar('--canvas-selection', '#8B5CF6');
  };

  render.guideColor = function () {
    return cssVar('--canvas-guide', '#7C3AED');
  };

  /* ---------- 主绘制 ---------- */

  /* 这些类型在 DOM 覆盖层中仍保留一个透明代理（可聚焦、可编辑），
     但实际显示由 Canvas 统一绘制 —— 这样不同类型的对象之间
     的图层先后也能交错（否则 DOM 覆盖层总体浮在 canvas 之上，
     无法与笔迹 / 形状交错）。 */
  var DOM_TYPES = { text: 1, note: 1, mindNode: 1 };

  render.DOM_TYPES = DOM_TYPES;

  render.draw = function () {
    if (!ctx) return;
    var state = App.state;
    var vp = App.viewport;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vp.width, vp.height);
    ctx.fillStyle = render.canvasBackground();
    ctx.fillRect(0, 0, vp.width, vp.height);

    if (state.gridOn) render.drawGrid(ctx);

    var page = App.model.currentPage(state.doc, state.currentPageId);
    if (!page) return;

    /* 元素以世界坐标绘制，需先应用视口变换：
       screen = (world - offset) * scale，再乘以 devicePixelRatio。 */
    ctx.save();
    ctx.setTransform(
      vp.scale * dpr, 0, 0, vp.scale * dpr,
      -vp.offsetX * vp.scale * dpr, -vp.offsetY * vp.scale * dpr
    );

    /* 按图层顺序绘制（层号小的在下）：
       所有类型（包括文本 / 便签 / 思维导图节点）都由 Canvas 绘制，
       因此不同类型之间的图层先后也能正确交错。 */
    var elements = App.model.sortedElements(page);
    /* 正在编辑的对象由覆盖层的编辑框展示，
       此时跳过 canvas 绘制，避免与编辑框重影 */
    var editingId = App.overlay && App.overlay.editingId ? App.overlay.editingId() : null;
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (editingId && el.id === editingId) continue;
      if (!App.viewport.visibleIntersects(App.model.bounds(el))) continue;
      render.drawElement(ctx, el);
    }

    /* 正在绘制中的临时元素（笔迹 / 形状 / 连线） */
    if (render.pending) {
      render.drawElement(ctx, render.pending);
    }
    ctx.restore();

    /* 选择态覆盖层使用屏幕坐标，需回到设备像素空间 */
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    render.drawSelectionOverlay(ctx);
  };

  /* 绘制到任意 2D 上下文（含 DOM 类型元素），供导出与缩略图使用。
     使用 translate/scale 组合而非 setTransform，以保留调用方已有的变换。 */
  render.drawPageTo = function (c, page, opts) {
    var options = opts || {};
    var scale = options.scale || 1;
    var offsetX = options.offsetX || 0;
    var offsetY = options.offsetY || 0;

    c.save();
    c.translate(offsetX * scale, offsetY * scale);
    c.scale(scale, scale);
    /* 按图层顺序绘制（层号小的在下） */
    var ordered = App.model.sortedElements(page);
    for (var i = 0; i < ordered.length; i++) {
      render.drawElement(c, ordered[i]);
    }
    c.restore();
  };

  /* ---------- 网格 ---------- */

  render.drawGrid = function (c) {
    var vp = App.viewport;
    var step = vp.gridStep(40);
    var colors = render.gridColors();
    var visible = vp.visibleWorld();
    var startX = Math.floor(visible.x / step) * step;
    var startY = Math.floor(visible.y / step) * step;

    c.save();
    c.lineWidth = 1;

    var i = 0;
    for (var x = startX; x <= visible.x + visible.w; x += step, i++) {
      var sx = Math.round((x - vp.offsetX) * vp.scale) + 0.5;
      var major = Math.abs(Math.round(x / step)) % 5 === 0;
      c.strokeStyle = major ? colors.major : colors.minor;
      c.beginPath();
      c.moveTo(sx, 0);
      c.lineTo(sx, vp.height);
      c.stroke();
    }

    var j = 0;
    for (var y = startY; y <= visible.y + visible.h; y += step, j++) {
      var sy = Math.round((y - vp.offsetY) * vp.scale) + 0.5;
      var majorY = Math.abs(Math.round(y / step)) % 5 === 0;
      c.strokeStyle = majorY ? colors.major : colors.minor;
      c.beginPath();
      c.moveTo(0, sy);
      c.lineTo(vp.width, sy);
      c.stroke();
    }
    c.restore();
  };

  /* ---------- 元素绘制 ---------- */

  render.drawElement = function (c, el, options) {
    if (!el) return;
    /* 旋转：绕元素几何中心（不是随旋转变化的可视中心） */
    var angle = el.angle || 0;
    var rotated = false;
    if (angle) {
      var ctr = App.model.center(el);
      if (ctr) {
        c.save();
        c.translate(ctr.x, ctr.y);
        c.rotate(angle * Math.PI / 180);
        c.translate(-ctr.x, -ctr.y);
        rotated = true;
      }
    }
    switch (el.type) {
      case 'ink':
        render.drawInk(c, el);
        break;
      case 'shape':
        render.drawShape(c, el);
        break;
      case 'connector':
        render.drawConnector(c, el);
        break;
      case 'image':
        render.drawImage(c, el);
        break;
      case 'text':
        render.drawText(c, el);
        break;
      case 'note':
        render.drawNote(c, el);
        break;
      case 'mindNode':
        render.drawMindNode(c, el);
        break;
      default:
        break;
    }
    if (rotated) c.restore();
  };

  /* 笔迹：Catmull-Rom → 三次贝塞尔 */
  function inkPath(c, pts, el) {
    if (!pts || pts.length === 0) return false;
    c.beginPath();
    if (pts.length === 1) {
      c.moveTo(pts[0].x, pts[0].y);
      c.lineTo(pts[0].x + 0.01, pts[0].y);
      return true;
    }
    if (pts.length === 2) {
      c.moveTo(pts[0].x, pts[0].y);
      c.lineTo(pts[1].x, pts[1].y);
      return true;
    }
    c.moveTo(pts[0].x, pts[0].y);
    /* 「曲线转直线」笔型：跳过贝塞尔平滑，直接折线连接 */
    if (el && el.penType === 'straight') {
      for (var si = 1; si < pts.length; si++) c.lineTo(pts[si].x, pts[si].y);
      return true;
    }
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[i + 2] || p2;
      var c1x = p1.x + (p2.x - p0.x) / 6;
      var c1y = p1.y + (p2.y - p0.y) / 6;
      var c2x = p2.x - (p3.x - p1.x) / 6;
      var c2y = p2.y - (p3.y - p1.y) / 6;
      c.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y);
    }
    return true;
  }

  render.inkPath = inkPath;

  render.drawInk = function (c, el) {
    var pts = el.points || [];
    if (!pts.length) return;
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = el.color || '#7C3AED';

    if (el.penType === 'highlighter') {
      c.globalAlpha = 0.35;
      c.lineWidth = (el.width || 4) * 3;
      c.lineCap = 'butt';
      if (inkPath(c, pts, el)) c.stroke();
    } else if (el.penType === 'brush') {
      /* 毛笔：沿路径按固定包络调制宽度（非压感） */
      var base = el.width || 4;
      var total = pts.length;
      if (total < 2) {
        c.lineWidth = base;
        if (inkPath(c, pts, el)) c.stroke();
      } else {
        c.fillStyle = el.color || '#7C3AED';
        for (var i = 0; i < total - 1; i++) {
          var t = i / (total - 1);
          var envelope = Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
          var jitter = 0.75 + 0.25 * Math.sin(i * 0.9);
          c.lineWidth = Math.max(0.6, base * (0.35 + 1.15 * envelope) * jitter);
          c.beginPath();
          c.moveTo(pts[i].x, pts[i].y);
          c.lineTo(pts[i + 1].x, pts[i + 1].y);
          c.stroke();
        }
      }
    } else {
      c.lineWidth = el.width || 4;
      if (inkPath(c, pts, el)) c.stroke();
    }
    c.restore();
  };

  function traceShape(c, el) {
    var x = el.x;
    var y = el.y;
    var w = el.w;
    var h = el.h;
    c.beginPath();
    switch (el.kind) {
      case 'ellipse':
        c.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
        break;
      case 'triangle':
        c.moveTo(x + w / 2, y);
        c.lineTo(x + w, y + h);
        c.lineTo(x, y + h);
        c.closePath();
        break;
      case 'diamond':
        c.moveTo(x + w / 2, y);
        c.lineTo(x + w, y + h / 2);
        c.lineTo(x + w / 2, y + h);
        c.lineTo(x, y + h / 2);
        c.closePath();
        break;
      case 'line':
        c.moveTo(x, y);
        c.lineTo(x + w, y + h);
        break;
      case 'path': {
        var pts = el.points || [];
        if (!pts.length) break;
        c.moveTo(pts[0].x, pts[0].y);
        for (var pi = 1; pi < pts.length; pi++) c.lineTo(pts[pi].x, pts[pi].y);
        c.closePath();
        break;
      }
      case 'rect':
      default:
        c.rect(x, y, w, h);
        break;
    }
  }

  render.drawShape = function (c, el) {
    c.save();
    traceShape(c, el);
    if (el.kind !== 'line' && el.fill && el.fill !== 'none') {
      c.fillStyle = el.fill;
      c.fill();
    }
    if (el.stroke && el.stroke !== 'none') {
      c.strokeStyle = el.stroke;
      c.lineWidth = el.strokeWidth || 2;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.stroke();
    }
    c.restore();
  };

  render.connectorEndpoints = function (el, page) {
    if (el.fromId && el.toId && page) {
      var a = App.model.findInPage(page, el.fromId);
      var b = App.model.findInPage(page, el.toId);
      if (a && b) {
        var ca = App.model.center(a);
        var cb = App.model.center(b);
        return { x1: ca.x, y1: ca.y, x2: cb.x, y2: cb.y };
      }
    }
    return { x1: el.x1, y1: el.y1, x2: el.x2, y2: el.y2 };
  };

  render.drawConnector = function (c, el) {
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    var p = render.connectorEndpoints(el, page);
    c.save();
    c.strokeStyle = el.color || '#8B5CF6';
    c.lineWidth = el.strokeWidth || 2;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(p.x1, p.y1);
    c.lineTo(p.x2, p.y2);
    c.stroke();

    if (el.style === 'arrow') {
      var angle = Math.atan2(p.y2 - p.y1, p.x2 - p.x1);
      var size = Math.max(8, (el.strokeWidth || 2) * 4);
      c.beginPath();
      c.moveTo(p.x2, p.y2);
      c.lineTo(
        p.x2 - size * Math.cos(angle - Math.PI / 7),
        p.y2 - size * Math.sin(angle - Math.PI / 7)
      );
      c.lineTo(
        p.x2 - size * Math.cos(angle + Math.PI / 7),
        p.y2 - size * Math.sin(angle + Math.PI / 7)
      );
      c.closePath();
      c.fillStyle = el.color || '#8B5CF6';
      c.fill();
    }
    c.restore();
  };

  function getImage(dataUrl, onReady) {
    if (!dataUrl) return null;
    if (imageCache[dataUrl]) return imageCache[dataUrl];
    var img = new Image();
    imageCache[dataUrl] = img;
    img.onload = function () {
      render.request();
      if (onReady) onReady(img);
    };
    img.onerror = function () {
      /* 解码失败的条目保留下来（complete 且 naturalWidth 为 0 即失败）：若在这里删掉缓存，
         下一帧又会重新 new Image() 再解码一次，坏图片会每帧重试、控制台持续报错。 */
      render.request();
    };
    img.src = dataUrl;
    return img;
  }

  render.drawImage = function (c, el) {
    var img = getImage(el.dataUrl);
    /* 没有数据或解码失败：画占位框 */
    if (!img || (img.complete && !img.naturalWidth)) {
      /* 解码失败占位框 */
      c.save();
      c.strokeStyle = '#DC2626';
      c.setLineDash([6, 4]);
      c.lineWidth = 2;
      c.strokeRect(el.x, el.y, el.w, el.h);
      c.setLineDash([]);
      c.fillStyle = '#DC2626';
      c.font = '13px ' + FONT_STACK;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('图片无法解码', el.x + el.w / 2, el.y + el.h / 2);
      c.restore();
      return;
    }
    if (!img.complete || !img.naturalWidth) return;
    c.save();
    c.drawImage(img, el.x, el.y, el.w, el.h);
    c.restore();
  };

  /* 文本换行：中文按字断行，西文按词断行 */
  function wrapText(c, text, maxWidth) {
    var lines = [];
    var paragraphs = String(text == null ? '' : text).split('\n');
    for (var p = 0; p < paragraphs.length; p++) {
      var para = paragraphs[p];
      if (!para) {
        lines.push('');
        continue;
      }
      var tokens = para.match(/[A-Za-z0-9_'’-]+[ ]?|[^\s]|\s+/g) || [];
      var current = '';
      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        var candidate = current + token;
        if (current && c.measureText(candidate).width > maxWidth) {
          lines.push(current.replace(/\s+$/, ''));
          current = /^\s+$/.test(token) ? '' : token;
        } else {
          current = candidate;
        }
      }
      lines.push(current.replace(/\s+$/, ''));
    }
    return lines;
  }

  render.wrapText = wrapText;

  /* 解析文本实际颜色：null 表示跟随主题 */
  render.resolveTextColor = function (el) {
    if (el && el.color) return el.color;
    var theme = document.documentElement.getAttribute('data-theme');
    return theme === 'light' ? '#1C1917' : '#FFFFFF';
  };

  render.drawText = function (c, el) {
    c.save();
    var fontSize = el.fontSize || 20;
    c.font = fontSize + 'px ' + FONT_STACK;
    c.fillStyle = render.resolveTextColor(el);
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    var lines = wrapText(c, el.text || '', Math.max(8, el.w));
    var lh = fontSize * 1.45;
    /* 文本块在框内垂直居中，与 DOM 覆盖层表现一致 */
    var blockH = lines.length * lh;
    var startY = el.y + (el.h - blockH) / 2 + lh / 2;
    for (var i = 0; i < lines.length; i++) {
      c.fillText(lines[i], el.x + el.w / 2, startY + i * lh);
    }
    c.restore();
  };

  function roundRectPath(c, x, y, w, h, r) {
    var radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    c.beginPath();
    c.moveTo(x + radius, y);
    c.lineTo(x + w - radius, y);
    c.quadraticCurveTo(x + w, y, x + w, y + radius);
    c.lineTo(x + w, y + h - radius);
    c.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    c.lineTo(x + radius, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - radius);
    c.lineTo(x, y + radius);
    c.quadraticCurveTo(x, y, x + radius, y);
    c.closePath();
  }

  render.roundRectPath = roundRectPath;

  render.drawNote = function (c, el) {
    c.save();
    roundRectPath(c, el.x, el.y, el.w, el.h, 6);
    c.fillStyle = el.bg || '#F5D76E';
    c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.14)';
    c.lineWidth = 1;
    c.stroke();

    var fontSize = el.fontSize || 16;
    c.font = fontSize + 'px ' + FONT_STACK;
    c.fillStyle = el.color || '#1C1917';
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    var pad = 10;
    var lines = wrapText(c, el.text || '', Math.max(8, el.w - pad * 2));
    var lh = fontSize * 1.45;
    /* 便签内容在框内居中，与 DOM 覆盖层表现一致 */
    var blockH = lines.length * lh;
    var startY = el.y + (el.h - blockH) / 2 + lh / 2;
    for (var i = 0; i < lines.length; i++) {
      c.fillText(lines[i], el.x + el.w / 2, startY + i * lh);
    }
    c.restore();
  };

  render.drawMindNode = function (c, el) {
    c.save();
    roundRectPath(c, el.x, el.y, el.w, el.h, 8);
    c.fillStyle = el.color || '#7C3AED';
    c.fill();

    c.font = '600 ' + (el.fontSize || 15) + 'px ' + FONT_STACK;
    c.fillStyle = '#FFFFFF';
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    c.fillText(el.text || '', el.x + el.w / 2, el.y + el.h / 2);
    c.restore();
  };

  /* ---------- 选择态覆盖 ---------- */

  render.drawSelectionOverlay = function (c) {
    var state = App.state;
    var vp = App.viewport;
    var sel = state.selection;

    /* 选中框与手柄可以整体隐藏（设置 → 选中与显示）。
       即便不绘制，手柄坐标仍需计算，供命中测试与拖拽缩放使用。 */
    var showBox = !App.settings || App.settings.get('selectionBox') !== 'off';

    if (sel && sel.length) {
      var page = App.model.currentPage(state.doc, state.currentPageId);
      var frame = App.model.selectionFrame(page, sel);
      if (frame) {
        var ang = frame.angle || 0;

        /* 未旋转的局部坐标 → 世界坐标：绕选中框中心旋转 */
        function frameToWorld(px, py) {
          if (!ang) return { x: px, y: py };
          var rad = ang * Math.PI / 180;
          var cs = Math.cos(rad), sn = Math.sin(rad);
          var dx = px - frame.cx, dy = py - frame.cy;
          return { x: frame.cx + dx * cs - dy * sn, y: frame.cy + dx * sn + dy * cs };
        }

        /* 手柄同样存在世界坐标里（已含旋转），
           命中测试用 toScreen 换回去即可，旋转对象也不会错位 */
        var hs = 8;
        render.overlay.handles = render.handlePositions(frame.x, frame.y, frame.w, frame.h).map(function (h) {
          var w = frameToWorld(h.x, h.y);
          return { id: h.id, x: w.x, y: w.y };
        });
        var handleScr = render.overlay.handles.map(function (h) {
          var s = vp.toScreen(h.x, h.y);
          return { id: h.id, x: s.x, y: s.y };
        });
        function scrOf(id) {
          for (var k = 0; k < handleScr.length; k++) {
            if (handleScr[k].id === id) return handleScr[k];
          }
          return null;
        }

        if (showBox) {
          c.save();
          c.strokeStyle = render.selectionColor();
          c.lineWidth = 1.5;
          /* 选中框跟着对象一起转：只有一个框 */
          c.beginPath();
          ['nw', 'ne', 'se', 'sw'].forEach(function (id, i) {
            var pt = scrOf(id);
            if (!pt) return;
            if (i === 0) c.moveTo(pt.x, pt.y); else c.lineTo(pt.x, pt.y);
          });
          c.closePath();
          c.stroke();
          c.fillStyle = '#FFFFFF';
          c.strokeStyle = render.selectionColor();
          c.lineWidth = 1.5;
          handleScr.forEach(function (h) {
            c.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
            c.strokeRect(h.x - hs / 2 + 0.5, h.y - hs / 2 + 0.5, hs, hs);
          });
          c.restore();

          /* 旋转手柄：贴住选中框上边中点，跟着框一起转 */
          var baseW = frameToWorld(frame.cx, frame.y);
          var rotW = frameToWorld(frame.cx, frame.y - 26 / vp.scale);
          render.overlay.rotate = { x: rotW.x, y: rotW.y };
          var bp = vp.toScreen(baseW.x, baseW.y);
          var rp = vp.toScreen(rotW.x, rotW.y);
          c.save();
          c.strokeStyle = render.selectionColor();
          c.lineWidth = 1.5;
          c.beginPath();
          c.moveTo(bp.x, bp.y);
          c.lineTo(rp.x, rp.y);
          c.stroke();
          c.fillStyle = '#FFFFFF';
          c.beginPath();
          c.arc(rp.x, rp.y, 5, 0, Math.PI * 2);
          c.fill();
          c.stroke();
          c.restore();
        } else {
          render.overlay.rotate = null;
        }
      }
    } else {
      render.overlay.handles = null;
      render.overlay.rotate = null;
    }

    /* 对齐参考线 */
    if (render.overlay.guides && render.overlay.guides.length) {
      c.save();
      c.strokeStyle = render.guideColor();
      c.lineWidth = 1;
      c.setLineDash([4, 4]);
      render.overlay.guides.forEach(function (g) {
        c.beginPath();
        if (g.axis === 'x') {
          var sx = Math.round(vp.toScreen(g.pos, 0).x) + 0.5;
          c.moveTo(sx, vp.toScreen(0, g.from).y);
          c.lineTo(sx, vp.toScreen(0, g.to).y);
        } else {
          var sy2 = Math.round(vp.toScreen(0, g.pos).y) + 0.5;
          c.moveTo(vp.toScreen(g.from, 0).x, sy2);
          c.lineTo(vp.toScreen(g.to, 0).x, sy2);
        }
        c.stroke();
      });
      c.restore();
    }

    /* 锚点编辑模式：把可拖动的锚点画出来 */
    render.overlay.anchors = [];
    var aeId = App.state.anchorEdit;
    if (aeId) {
      var aePage = App.model.currentPage(state.doc, state.currentPageId);
      var aeEl = aePage ? App.model.findInPage(aePage, aeId) : null;
      if (aeEl && aeEl.points) {
        render.overlay.anchors = aeEl.points.map(function (p) {
          return { x: p.x, y: p.y };
        });
        c.save();
        render.overlay.anchors.forEach(function (a) {
          var sp = vp.toScreen(a.x, a.y);
          c.fillStyle = '#FFFFFF';
          c.strokeStyle = render.selectionColor();
          c.lineWidth = 1.5;
          c.beginPath();
          c.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
          c.fill();
          c.stroke();
        });
        c.restore();
      }
    }

    /* 框选矩形 */
    if (render.overlay.marquee) {
      var m = render.overlay.marquee;
      var m1 = vp.toScreen(m.x, m.y);
      var m2 = vp.toScreen(m.x + m.w, m.y + m.h);
      c.save();
      c.fillStyle = 'rgba(139, 92, 246, 0.14)';
      c.strokeStyle = render.selectionColor();
      c.lineWidth = 1;
      c.setLineDash([4, 3]);
      c.fillRect(m1.x, m1.y, m2.x - m1.x, m2.y - m1.y);
      c.strokeRect(m1.x + 0.5, m1.y + 0.5, m2.x - m1.x, m2.y - m1.y);
      c.restore();
    }
  };

  var HANDLE_IDS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  render.handlePositions = function (sx, sy, sw, sh) {
    var mx = sx + sw / 2;
    var my = sy + sh / 2;
    var map = {
      nw: [sx, sy],
      n: [mx, sy],
      ne: [sx + sw, sy],
      e: [sx + sw, my],
      se: [sx + sw, sy + sh],
      s: [mx, sy + sh],
      sw: [sx, sy + sh],
      w: [sx, my]
    };
    return HANDLE_IDS.map(function (id) {
      return { id: id, x: map[id][0], y: map[id][1] };
    });
  };

  render.HANDLE_IDS = HANDLE_IDS;
})(window);
