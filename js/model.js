/* model.js — 文档模型：Page / Element 类型、序列化与校验 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var model = (App.model = {});

  var SCHEMA_VERSION = 1;
  var uidCounter = 0;

  function uid(prefix) {
    uidCounter += 1;
    return (
      (prefix || 'el') +
      '_' +
      Date.now().toString(36) +
      '_' +
      uidCounter.toString(36) +
      Math.random().toString(36).slice(2, 7)
    );
  }

  model.uid = uid;

  /* ---------- 元素工厂 ---------- */

  var DEFAULTS = {
    ink: function () {
      return {
        type: 'ink',
        penType: 'hard',
        color: '#7C3AED',
        width: 4,
        points: []
      };
    },
    text: function () {
      return {
        type: 'text',
        x: 0,
        y: 0,
        w: 240,
        h: 40,
        text: '',
        fontSize: 20,
        /* color 为 null 表示「跟随主题」，由渲染层按当前主题解析，
           保证深/浅色主题下都有足够对比度；用户手动指定后即为固定值。 */
        color: null,
        align: 'left'
      };
    },
    shape: function () {
      return {
        type: 'shape',
        kind: 'rect',
        x: 0,
        y: 0,
        w: 180,
        h: 120,
        fill: 'rgba(124,58,237,0.16)',
        stroke: '#7C3AED',
        stroke: '#7C3AED',
        strokeWidth: 2
      };
    },
    note: function () {
      return {
        type: 'note',
        x: 0,
        y: 0,
        w: 190,
        h: 150,
        text: '',
        bg: '#F5D76E',
        color: '#1C1917',
        fontSize: 16
      };
    },
    image: function () {
      return {
        type: 'image',
        x: 0,
        y: 0,
        w: 240,
        h: 180,
        dataUrl: '',
        name: ''
      };
    },
    connector: function () {
      return {
        type: 'connector',
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 0,
        style: 'arrow',
        color: '#8B5CF6',
        strokeWidth: 2,
        fromId: null,
        toId: null
      };
    },
    mindNode: function () {
      return {
        type: 'mindNode',
        x: 0,
        y: 0,
        w: 170,
        h: 46,
        text: '',
        parentId: null,
        level: 0,
        color: '#7C3AED',
        fontSize: 15
      };
    }
  };

  model.create = function (type, props) {
    var factory = DEFAULTS[type];
    if (!factory) throw new Error('未知元素类型: ' + type);
    var el = factory();
    el.id = uid(type);
    if (props) {
      Object.keys(props).forEach(function (k) {
        el[k] = props[k];
      });
    }
    el.angle = el.angle || 0;   /* 旋转角度（度），0 = 不旋转 */
    el.layer = typeof el.layer === 'number' ? el.layer : 0;   /* 图层号：0 = 最底层 */
    return el;
  };

  /* ---------- 页面与文档 ---------- */

  model.createPage = function (name, elements) {
    return {
      id: uid('page'),
      name: name || '页面',
      background: '#1C1917',
      elements: elements || []
    };
  };

  model.createDoc = function () {
    var doc = { version: SCHEMA_VERSION, pages: [] };
    doc.pages.push(model.createPage('页面 1'));
    return doc;
  };

  model.currentPage = function (doc, pageId) {
    var pages = doc.pages;
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].id === pageId) return pages[i];
    }
    return pages[0] || null;
  };

  model.findPage = function (doc, pageId) {
    for (var i = 0; i < doc.pages.length; i++) {
      if (doc.pages[i].id === pageId) return doc.pages[i];
    }
    return null;
  };

  model.findElement = function (doc, elId) {
    for (var i = 0; i < doc.pages.length; i++) {
      var els = doc.pages[i].elements;
      for (var j = 0; j < els.length; j++) {
        if (els[j].id === elId) return els[j];
      }
    }
    return null;
  };

  model.pageOf = function (doc, elId) {
    for (var i = 0; i < doc.pages.length; i++) {
      var els = doc.pages[i].elements;
      for (var j = 0; j < els.length; j++) {
        if (els[j].id === elId) return doc.pages[i];
      }
    }
    return null;
  };

  model.indexOf = function (page, elId) {
    for (var i = 0; i < page.elements.length; i++) {
      if (page.elements[i].id === elId) return i;
    }
    return -1;
  };

  /* ---------- 几何 ---------- */

  function inkBounds(el) {
    var pts = el.points || [];
    if (!pts.length) return null;
    var minX = Infinity;
    var minY = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    for (var i = 0; i < pts.length; i++) {
      if (pts[i].x < minX) minX = pts[i].x;
      if (pts[i].x > maxX) maxX = pts[i].x;
      if (pts[i].y < minY) minY = pts[i].y;
      if (pts[i].y > maxY) maxY = pts[i].y;
    }
    var pad = (el.width || 4) / 2 + 1;
    return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  }

  /* 原始几何包围盒（不含旋转） */
  model.geomBounds = function (el) {
    if (!el) return null;
    switch (el.type) {
      case 'ink':
        return inkBounds(el);
      case 'connector': {
        var pad = (el.strokeWidth || 2) / 2 + 1;
        var minX = Math.min(el.x1, el.x2) - pad;
        var minY = Math.min(el.y1, el.y2) - pad;
        var maxX = Math.max(el.x1, el.x2) + pad;
        var maxY = Math.max(el.y1, el.y2) + pad;
        return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      }
      case 'shape': {
        /* 直线：w/h 带符号，包围盒需归一化 */
        if (el.kind === 'line') {
          return {
            x: Math.min(el.x, el.x + el.w),
            y: Math.min(el.y, el.y + el.h),
            w: Math.abs(el.w),
            h: Math.abs(el.h)
          };
        }
        /* 自由路径：锚点决定形状 */
        if (el.kind === 'path' && el.points && el.points.length) {
          var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          el.points.forEach(function (p) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
          });
          return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
        }
        return { x: el.x, y: el.y, w: el.w, h: el.h };
      }
      default:
        return { x: el.x, y: el.y, w: el.w, h: el.h };
    }
  };

  /* 元素的旋转中心（几何中心，旋转过程中保持不变） */
  model.center = function (el) {
    var g = model.geomBounds(el);
    if (!g) return null;
    return { x: g.x + g.w / 2, y: g.y + g.h / 2 };
  };

  /* 可旋转的类型：连线在未吸附到对象时可以自由旋转；
     吸附到两端对象的连线方向由对象位置决定，不参与旋转 */
  model.canRotate = function (el) {
    if (!el) return false;
    if (el.type === 'connector') return !el.fromId && !el.toId;
    return el.type === 'shape' || el.type === 'text' || el.type === 'note' ||
      el.type === 'image' || el.type === 'mindNode' || el.type === 'ink';
  };

  /* 可视包围盒：旋转后的轴对齐外框 */
  model.bounds = function (el) {
    var raw = model.geomBounds(el);
    if (!raw) return null;
    var angle = el.angle || 0;
    if (!angle) return raw;
    var cx = raw.x + raw.w / 2;
    var cy = raw.y + raw.h / 2;
    var a = angle * Math.PI / 180;
    var cos = Math.cos(a);
    var sin = Math.sin(a);
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    [[raw.x, raw.y], [raw.x + raw.w, raw.y], [raw.x + raw.w, raw.y + raw.h], [raw.x, raw.y + raw.h]]
      .forEach(function (c) {
        var dx = c[0] - cx;
        var dy = c[1] - cy;
        var rx = cx + dx * cos - dy * sin;
        var ry = cy + dx * sin + dy * cos;
        minX = Math.min(minX, rx); maxX = Math.max(maxX, rx);
        minY = Math.min(minY, ry); maxY = Math.max(maxY, ry);
      });
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  };

  /* 世界坐标 → 元素局部坐标（逆旋转），用于命中测试 */
  model.toLocal = function (el, wx, wy) {
    if (!el || !el.angle) return { x: wx, y: wy };
    var c = model.center(el);
    if (!c) return { x: wx, y: wy };
    var a = -el.angle * Math.PI / 180;
    var dx = wx - c.x;
    var dy = wy - c.y;
    var cos = Math.cos(a);
    var sin = Math.sin(a);
    return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
  };

  /* 按图层排序（稳定排序：同层内保持原有先后） */
  model.sortedElements = function (page) {
    if (!page || !page.elements) return [];
    return page.elements.map(function (el, i) {
      return { el: el, i: i };
    }).sort(function (a, b) {
      var la = a.el.layer || 0;
      var lb = b.el.layer || 0;
      if (la !== lb) return la - lb;
      return a.i - b.i;
    }).map(function (x) {
      return x.el;
    });
  };

  /* 当前页的图层上限（自动计算） */
  model.maxLayer = function (page) {
    if (!page || !page.elements || !page.elements.length) return 0;
    var max = 0;
    page.elements.forEach(function (el) {
      var l = el.layer || 0;
      if (l > max) max = l;
    });
    return max;
  };

  model.boundsOf = function (page, ids) {
    var box = null;
    ids.forEach(function (id) {
      var el = model.findInPage(page, id);
      if (!el) return;
      var b = model.bounds(el);
      if (!b) return;
      if (!box) box = { x: b.x, y: b.y, w: b.w, h: b.h };
      else {
        var maxX = Math.max(box.x + box.w, b.x + b.w);
        var maxY = Math.max(box.y + box.h, b.y + b.h);
        box.x = Math.min(box.x, b.x);
        box.y = Math.min(box.y, b.y);
        box.w = maxX - box.x;
        box.h = maxY - box.y;
      }
    });
    return box;
  };

  /* 选中框：单个带旋转的对象用它的真实旋转矩形，多选或未旋转时用轴对齐外框。
     只画这一个框，不再额外画虚线轮廓，避免「两个框对不上」。 */
  model.selectionFrame = function (page, ids) {
    var list = (ids || []).map(function (id) {
      return model.findInPage(page, id);
    }).filter(Boolean);

    if (list.length === 1) {
      var el = list[0];
      var g = model.geomBounds(el);
      if (g) {
        return {
          x: g.x, y: g.y, w: g.w, h: g.h,
          angle: el.angle || 0,
          cx: g.x + g.w / 2, cy: g.y + g.h / 2
        };
      }
    }

    var b = model.boundsOf(page, ids);
    if (!b) return null;
    return { x: b.x, y: b.y, w: b.w, h: b.h, angle: 0, cx: b.x + b.w / 2, cy: b.y + b.h / 2 };
  };

  model.findInPage = function (page, elId) {
    if (!page) return null;
    for (var i = 0; i < page.elements.length; i++) {
      if (page.elements[i].id === elId) return page.elements[i];
    }
    return null;
  };

  model.center = function (el) {
    var b = model.bounds(el);
    if (!b) return { x: 0, y: 0 };
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  };

  /* ---------- 序列化与校验 ---------- */

  model.clone = function (obj) {
    return JSON.parse(JSON.stringify(obj));
  };

  model.serialize = function (doc) {
    return {
      version: SCHEMA_VERSION,
      app: 'infinite-canvas-prototype',
      exportedAt: new Date().toISOString(),
      pages: doc.pages.map(function (page) {
        return {
          id: page.id,
          name: page.name,
          background: page.background,
          elements: page.elements.map(function (el) {
            var copy = model.clone(el);
            if (copy.type === 'image') {
              copy.dataUrl = String(copy.dataUrl || '').slice(0, 20 * 1024 * 1024);
            }
            return copy;
          })
        };
      })
    };
  };

  var VALID_TYPES = ['ink', 'text', 'shape', 'note', 'image', 'connector', 'mindNode'];

  model.validate = function (raw) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: '文件内容不是有效的 JSON 对象' };
    }
    if (raw.version !== SCHEMA_VERSION) {
      return { ok: false, error: '草稿版本不兼容（期望版本 ' + SCHEMA_VERSION + '，实际 ' + raw.version + '）' };
    }
    if (!Array.isArray(raw.pages) || raw.pages.length === 0) {
      return { ok: false, error: '草稿缺少页面数据' };
    }
    var pages = [];
    for (var i = 0; i < raw.pages.length; i++) {
      var p = raw.pages[i];
      if (!p || !Array.isArray(p.elements)) {
        return { ok: false, error: '第 ' + (i + 1) + ' 页数据损坏' };
      }
      var elements = [];
      for (var j = 0; j < p.elements.length; j++) {
        var el = p.elements[j];
        if (!el || !el.type || VALID_TYPES.indexOf(el.type) === -1) {
          return { ok: false, error: '第 ' + (i + 1) + ' 页存在未知元素类型' };
        }
        if (typeof el.id !== 'string' || !el.id) {
          return { ok: false, error: '第 ' + (i + 1) + ' 页存在缺少 id 的元素' };
        }
        elements.push(el);
      }
      pages.push({
        id: typeof p.id === 'string' ? p.id : uid('page'),
        name: typeof p.name === 'string' ? p.name : '页面 ' + (i + 1),
        background: typeof p.background === 'string' ? p.background : '#1C1917',
        elements: elements
      });
    }
    return { ok: true, doc: { version: SCHEMA_VERSION, pages: pages } };
  };

  model.SCHEMA_VERSION = SCHEMA_VERSION;
  model.VALID_TYPES = VALID_TYPES;

  /* ---------- 笔迹点列简化（Ramer–Douglas–Peucker） ---------- */

  /* ---------- 笔迹折线化（「曲线转直线」） ----------

     目标：把手绘曲线变成「连续的直线段」，同时保留转折：
       - 手画正方形 → 4 条笔直的边（角点偏离远大于边缘抖动，会被保留）
       - 手画圆形   → 简化成多边形，形状不变
       - 一条曲线   → 起点到终点拉成一条直线
     做法：Ramer–Douglas–Peucker 简化挑出关键顶点，直接作为笔迹点列。
     渲染时按折线连接，关键顶点之间自然是直线。 */
  model.polylinePoints = function (points, tolerance) {
    if (!points || points.length < 3) return (points || []).slice();

    var xs = points.map(function (p) { return p.x; });
    var ys = points.map(function (p) { return p.y; });
    var w = Math.max.apply(null, xs) - Math.min.apply(null, xs);
    var h = Math.max.apply(null, ys) - Math.min.apply(null, ys);
    var size = Math.max(w, h);
    if (size < 1e-6) return points.slice();

    /* 容差：随笔迹尺寸缩放，并设上下限 ——
       下限要大于手抖（几个像素），上限要保证角点不会被削掉 */
    var tol = tolerance == null ? size * 0.035 : tolerance;
    tol = Math.max(1.2, Math.min(tol, size * 0.12));

    var key = model.simplifyPoints(points, tol);
    if (!key || key.length < 2) return points.slice();
    return key;
  };

  model.simplifyPoints = function (points, tolerance) {
    if (!points || points.length < 3) return points || [];
    var tol = tolerance == null ? 0.6 : tolerance;

    function rdp(pts, first, last, out) {
      var maxDist = 0;
      var index = -1;
      var a = pts[first];
      var b = pts[last];
      var dx = b.x - a.x;
      var dy = b.y - a.y;
      var lenSq = dx * dx + dy * dy;
      for (var i = first + 1; i < last; i++) {
        var p = pts[i];
        var t = lenSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));
        var cx = a.x + t * dx;
        var cy = a.y + t * dy;
        var d = Math.hypot(p.x - cx, p.y - cy);
        if (d > maxDist) {
          maxDist = d;
          index = i;
        }
      }
      if (maxDist > tol && index > 0) {
        rdp(pts, first, index, out);
        rdp(pts, index, last, out);
      } else {
        out.push(pts[last]);
      }
    }

    var out = [points[0]];
    rdp(points, 0, points.length - 1, out);
    return out;
  };
})(window);
