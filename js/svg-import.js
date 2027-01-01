/* svg-import.js — 导入 SVG：解析矢量文件并还原为本应用的可编辑元素
   目标：导出的 SVG 能被重新导入，且导入后仍是可编辑的原生对象
   （笔迹 → ink、矩形/椭圆/多边形 → shape、文本 → text、位图 → image）
   transform 支持 translate(x [y]) 与 rotate(a [cx cy])（元素与 <g> 上均可，可嵌套累乘），
   导出时带旋转的对象重新导入后角度保留；scale / matrix / skew 暂不支持，会被忽略 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var svgImport = (App.svgImport = {});

  /* ---------- 基础工具 ---------- */

  function parseNum(v, fallback) {
    var n = parseFloat(v);
    return isFinite(n) ? n : (fallback || 0);
  }

  /* 解析 path 的 d 属性，返回指令序列 [{cmd, nums:[...]}] */
  function parsePathData(d) {
    var out = [];
    if (!d) return out;
    var re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
    var m;
    while ((m = re.exec(d)) !== null) {
      var cmd = m[1];
      var nums = (m[2].match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(parseFloat);
      out.push({ cmd: cmd, nums: nums });
    }
    return out;
  }

  /* 从 path 指令重建折线点列（M/C/Q/L 等都转成采样点） */
  function pathToPoints(segments) {
    var pts = [];
    var cur = { x: 0, y: 0 };
    var start = { x: 0, y: 0 };

    function push(x, y) {
      var last = pts[pts.length - 1];
      if (!last || Math.abs(last.x - x) > 0.01 || Math.abs(last.y - y) > 0.01) {
        pts.push({ x: x, y: y });
      }
    }

    segments.forEach(function (seg) {
      var n = seg.nums;
      var cmd = seg.cmd;
      var i = 0;
      switch (cmd) {
        case 'M':
        case 'm':
          while (i + 1 < n.length) {
            var x = cmd === 'M' ? n[i] : cur.x + n[i];
            var y = cmd === 'M' ? n[i + 1] : cur.y + n[i + 1];
            cur = { x: x, y: y };
            if (i === 0) { start = { x: x, y: y }; push(x, y); }
            else push(x, y);
            i += 2;
          }
          break;
        case 'L':
        case 'l':
          while (i + 1 < n.length) {
            cur = { x: cmd === 'L' ? n[i] : cur.x + n[i], y: cmd === 'L' ? n[i + 1] : cur.y + n[i + 1] };
            push(cur.x, cur.y);
            i += 2;
          }
          break;
        case 'H':
        case 'h':
          while (i < n.length) {
            cur = { x: cmd === 'H' ? n[i] : cur.x + n[i], y: cur.y };
            push(cur.x, cur.y);
            i += 1;
          }
          break;
        case 'V':
        case 'v':
          while (i < n.length) {
            cur = { x: cur.x, y: cmd === 'V' ? n[i] : cur.y + n[i] };
            push(cur.x, cur.y);
            i += 1;
          }
          break;
        case 'C':
        case 'c':
          while (i + 5 < n.length) {
            var rel = cmd === 'c';
            var p1 = { x: rel ? cur.x + n[i] : n[i], y: rel ? cur.y + n[i + 1] : n[i + 1] };
            var p2 = { x: rel ? cur.x + n[i + 2] : n[i + 2], y: rel ? cur.y + n[i + 3] : n[i + 3] };
            var p3 = { x: rel ? cur.x + n[i + 4] : n[i + 4], y: rel ? cur.y + n[i + 5] : n[i + 5] };
            /* 采样三次贝塞尔 */
            for (var s = 0; s <= 8; s++) {
              var t = s / 8;
              var mt = 1 - t;
              var bx = mt * mt * mt * cur.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x;
              var by = mt * mt * mt * cur.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y;
              push(bx, by);
            }
            cur = p3;
            i += 6;
          }
          break;
        case 'Q':
        case 'q':
          while (i + 3 < n.length) {
            var relq = cmd === 'q';
            var q1 = { x: relq ? cur.x + n[i] : n[i], y: relq ? cur.y + n[i + 1] : n[i + 1] };
            var q2 = { x: relq ? cur.x + n[i + 2] : n[i + 2], y: relq ? cur.y + n[i + 3] : n[i + 3] };
            for (var tq = 0; tq <= 8; tq++) {
              var u = tq / 8;
              var mu = 1 - u;
              var qx = mu * mu * cur.x + 2 * mu * u * q1.x + u * u * q2.x;
              var qy = mu * mu * cur.y + 2 * mu * u * q1.y + u * u * q2.y;
              push(qx, qy);
            }
            cur = q2;
            i += 4;
          }
          break;
        case 'S':
        case 's':
          while (i + 3 < n.length) {
            var rels = cmd === 's';
            var s2 = { x: rels ? cur.x + n[i] : n[i], y: rels ? cur.y + n[i + 1] : n[i + 1] };
            var s3 = { x: rels ? cur.x + n[i + 2] : n[i + 2], y: rels ? cur.y + n[i + 3] : n[i + 3] };
            for (var ts = 0; ts <= 8; ts++) {
              var u2 = ts / 8;
              var mu2 = 1 - u2;
              var sx2 = mu2 * mu2 * cur.x + 2 * mu2 * u2 * s2.x + u2 * u2 * s3.x;
              var sy2 = mu2 * mu2 * cur.y + 2 * mu2 * u2 * s2.y + u2 * u2 * s3.y;
              push(sx2, sy2);
            }
            cur = s3;
            i += 4;
          }
          break;
        case 'T':
        case 't':
          while (i + 1 < n.length) {
            cur = { x: cmd === 'T' ? n[i] : cur.x + n[i], y: cmd === 'T' ? n[i + 1] : cur.y + n[i + 1] };
            push(cur.x, cur.y);
            i += 2;
          }
          break;
        case 'A':
        case 'a':
          /* 圆弧按直线近似处理（本应用导出的 SVG 不含弧线） */
          while (i + 6 < n.length) {
            cur = { x: cmd === 'A' ? n[i + 5] : cur.x + n[i + 5], y: cmd === 'A' ? n[i + 6] : cur.y + n[i + 6] };
            push(cur.x, cur.y);
            i += 7;
          }
          break;
        case 'Z':
        case 'z':
          push(start.x, start.y);
          cur = { x: start.x, y: start.y };
          break;
        default:
          break;
      }
    });
    return pts;
  }

  /* ---------- transform：只支持 translate / rotate（不含缩放） ---------- */

  /* 矩阵按 SVG 顺序存：x' = a·x + c·y + e，y' = b·x + d·y + f */
  var IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  /* m · n：先应用 n 再应用 m（SVG 的 transform 列表从右往左生效，所以逐个左乘） */
  function multiply(m, n) {
    return {
      a: m.a * n.a + m.c * n.b,
      b: m.b * n.a + m.d * n.b,
      c: m.a * n.c + m.c * n.d,
      d: m.b * n.c + m.d * n.d,
      e: m.a * n.e + m.c * n.f + m.e,
      f: m.b * n.e + m.d * n.f + m.f
    };
  }

  function translation(tx, ty) {
    return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
  }

  function rotation(deg) {
    var rad = deg * Math.PI / 180;
    var cos = Math.cos(rad);
    var sin = Math.sin(rad);
    return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  }

  function applyPoint(m, x, y) {
    return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
  }

  /* 角度值：SVG 允许 rad / grad 后缀，无后缀为度 */
  function parseAngle(raw) {
    var v = parseFloat(raw);
    if (!isFinite(v)) return 0;
    if (/rad$/i.test(raw)) return v * 180 / Math.PI;
    if (/grad$/i.test(raw)) return v * 0.9;
    return v;
  }

  /* 解析 transform 属性：只认 translate(x [y]) 与 rotate(a [cx cy])，可以连续写多个。
     scale / matrix / skewX / skewY 会被忽略：本应用的元素模型没有非等比缩放，
     强行套用会把形状压扁成错的包围盒，不如按原尺寸放进画布。 */
  function parseTransform(text) {
    var m = IDENTITY;
    if (!text) return m;
    var re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
    var match;
    while ((match = re.exec(text)) !== null) {
      var name = match[1].toLowerCase();
      var rawParts = match[2].trim().split(/[\s,]+/);
      var nums = rawParts.map(parseFloat);
      var step = IDENTITY;
      if (name === 'translate' && nums.length && isFinite(nums[0])) {
        step = translation(nums[0], isFinite(nums[1]) ? nums[1] : 0);
      } else if (name === 'rotate' && nums.length && isFinite(nums[0])) {
        step = rotation(parseAngle(rawParts[0]));
        /* rotate(a cx cy) 等价于 translate(cx,cy) rotate(a) translate(-cx,-cy) */
        if (nums.length >= 3 && isFinite(nums[1]) && isFinite(nums[2])) {
          step = multiply(multiply(translation(nums[1], nums[2]), step), translation(-nums[1], -nums[2]));
        }
      }
      m = multiply(m, step);
    }
    return m;
  }

  /* 矩阵里的旋转角（度）。只由 translate / rotate 合成出来的是刚体变换，a = cosθ、b = sinθ */
  function rotationOf(m) {
    var deg = Math.atan2(m.b, m.a) * 180 / Math.PI;
    if (deg > 180) deg -= 360;
    if (deg <= -180) deg += 360;
    deg = Math.round(deg * 100) / 100;
    return deg === 0 ? 0 : deg;   // 去掉 -0
  }

  /* 把「局部坐标里的点列」放回用户坐标系，返回它在自己坐标系里的轴对齐盒子
     {x, y, w, h, angle}（用户坐标，未扣除 viewBox 原点）。
     做法：先把整体旋转撤销再取包围盒，盒心只需再乘旋转部分（平移在撤销时已抵消）。
     本应用导出的矩形 / 三角形 / 菱形顶点在自身坐标系里是轴对齐的，因此能精确还原；
     任意多边形仍按包围盒近似（与未旋转时一致）。 */
  function placePoints(m, pts) {
    var angle = rotationOf(m);
    var undo = angle ? multiply(rotation(-angle), m) : m;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(function (p) {
      var q = applyPoint(undo, p.x, p.y);
      if (q.x < minX) minX = q.x;
      if (q.x > maxX) maxX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.y > maxY) maxY = q.y;
    });
    var w = maxX - minX;
    var h = maxY - minY;
    var cx = (minX + maxX) / 2;
    var cy = (minY + maxY) / 2;
    if (angle) {
      var turned = { x: m.a * cx + m.c * cy, y: m.b * cx + m.d * cy };
      cx = turned.x;
      cy = turned.y;
    }
    return { x: cx - w / 2, y: cy - h / 2, w: w, h: h, angle: angle };
  }

  /* 局部坐标里的轴对齐盒子（矩形 / 椭圆 / 文本 / 图片）放进用户坐标系 */
  function placeBox(m, x, y, w, h) {
    return placePoints(m, [{ x: x, y: y }, { x: x + w, y: y }, { x: x + w, y: y + h }, { x: x, y: y + h }]);
  }

  /* ---------- 颜色 ---------- */

  function parseColor(value) {
    if (!value) return null;
    var v = String(value).trim();
    if (!v || v === 'none' || v === 'transparent') return null;
    if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) {
      if (v.length === 4) {
        var r = parseInt(v[1] + v[1], 16);
        var g = parseInt(v[2] + v[2], 16);
        var b = parseInt(v[3] + v[3], 16);
        return '#' + [r, g, b].map(function (c) {
          return c.toString(16).padStart(2, '0');
        }).join('').toUpperCase();
      }
      return v.toUpperCase();
    }
    var rgb = v.match(/rgba?\(([^)]+)\)/i);
    if (rgb) {
      var parts = rgb[1].split(',').map(function (p) {
        return parseFloat(p);
      });
      if (parts.length >= 3) {
        var alpha = parts.length > 3 ? parts[3] : 1;
        var hex = '#' + [parts[0], parts[1], parts[2]].map(function (c) {
          return Math.round(c).toString(16).padStart(2, '0');
        }).join('').toUpperCase();
        return alpha < 0.999 ? 'rgba(' + Math.round(parts[0]) + ',' + Math.round(parts[1]) + ',' +
          Math.round(parts[2]) + ',' + Math.round(alpha * 100) / 100 + ')' : hex;
      }
    }
    if (v === 'white') return '#FFFFFF';
    if (v === 'black') return '#000000';
    return null;
  }

  /* ---------- 主解析 ---------- */

  /* 解析 SVG 文本，返回元素数组 */
  svgImport.parse = function (svgText) {
    var doc;
    try {
      doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    } catch (err) {
      return { ok: false, error: 'SVG 解析失败：' + (err && err.message ? err.message : '格式错误'), elements: [] };
    }
    if (!doc || doc.querySelector('parsererror')) {
      return { ok: false, error: 'SVG 格式错误，无法解析', elements: [] };
    }

    var root = doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== 'svg') {
      return { ok: false, error: '不是有效的 SVG 文件', elements: [] };
    }

    /* viewBox 决定坐标系原点与缩放 */
    var vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(parseFloat);
    var vbValid = vb.length === 4 && isFinite(vb[0]) && isFinite(vb[1]) && isFinite(vb[2]) && isFinite(vb[3]);
    var originX = vbValid ? vb[0] : 0;
    var originY = vbValid ? vb[1] : 0;

    var elements = [];
    /* 便签的正文紧随其矩形之后，需要合并回便签元素 */
    var pendingNote = null;

    /* 递归遍历顶层节点，处理 g 分组（继承 fill / font-size 等属性，并累乘 transform） */
    function walk(node, inherited, matrix) {
      var children = node.childNodes;
      for (var i = 0; i < children.length; i++) {
        var child = children[i];
        if (child.nodeType !== 1) continue;
        var tag = child.nodeName.toLowerCase();
        if (tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'metadata') continue;

        var style = {
          fill: inherited.fill,
          stroke: inherited.stroke,
          strokeWidth: inherited.strokeWidth,
          fontSize: inherited.fontSize,
          fontFamily: inherited.fontFamily
        };

        var f = child.getAttribute('fill');
        if (f !== null) style.fill = f;
        var s = child.getAttribute('stroke');
        if (s !== null) style.stroke = s;
        var sw = child.getAttribute('stroke-width');
        if (sw !== null) style.strokeWidth = parseNum(sw, 2);
        var fs = child.getAttribute('font-size');
        if (fs !== null) style.fontSize = parseNum(fs, 16);
        var ff = child.getAttribute('font-family');
        if (ff !== null) style.fontFamily = ff;

        /* 便签矩形之后的第一个文本属于该便签 */
        if (pendingNote && tag === 'text') {
          var noteText = (child.textContent || '').trim();
          if (noteText) pendingNote.text = noteText;
          pendingNote = null;
          continue;
        }
        if (tag === 'g' && pendingNote) {
          /* 便签正文被包在 <g> 中，取该组的文本 */
          var gText = (child.textContent || '').trim();
          if (gText) pendingNote.text = gText;
          pendingNote = null;
          continue;
        }

        /* 本节点的 transform 叠在父组之上 */
        var own = child.getAttribute('transform');
        var m = own ? multiply(matrix, parseTransform(own)) : matrix;

        var el = convertElement(child, tag, style, m);
        if (el) {
          elements.push(el);
          if (el.type === 'note') pendingNote = el;
        }

        if (tag === 'g') walk(child, style, m);
      }
    }

    function convertElement(node, tag, style, m) {
      switch (tag) {
        case 'path': {
          var pts = pathToPoints(parsePathData(node.getAttribute('d')));
          if (pts.length < 2) return null;
          var stroke = parseColor(style.stroke) || '#7C3AED';
          var sw = style.strokeWidth || 4;
          return App.model.create('ink', {
            penType: 'hard',
            color: stroke,
            width: sw,
            points: pts.map(function (p) {
              var q = applyPoint(m, p.x, p.y);
              return { x: q.x - originX, y: q.y - originY };
            })
          });
        }
        case 'rect': {
          var rx = parseNum(node.getAttribute('x'), 0);
          var ry = parseNum(node.getAttribute('y'), 0);
          var rw = parseNum(node.getAttribute('width'), 0);
          var rh = parseNum(node.getAttribute('height'), 0);
          if (rw <= 0 || rh <= 0) return null;
          var rbox = placeBox(m, rx, ry, rw, rh);
          /* 带 data-sewo="note" 标记的是便签，需还原为便签元素 */
          if (node.getAttribute('data-sewo') === 'note') {
            return App.model.create('note', {
              x: rbox.x - originX, y: rbox.y - originY, w: rw, h: rh, angle: rbox.angle,
              text: '',
              bg: parseColor(style.fill) || '#F5D76E',
              color: '#1C1917',
              fontSize: style.fontSize || 16
            });
          }
          return App.model.create('shape', {
            kind: 'rect',
            x: rbox.x - originX, y: rbox.y - originY, w: rw, h: rh, angle: rbox.angle,
            fill: parseColor(style.fill) || 'rgba(124,58,237,0.16)',
            stroke: parseColor(style.stroke) || '#7C3AED',
            strokeWidth: style.strokeWidth || 2
          });
        }
        case 'circle':
        case 'ellipse': {
          var cx = parseNum(node.getAttribute('cx'), 0);
          var cy = parseNum(node.getAttribute('cy'), 0);
          var ex, ey;
          if (tag === 'circle') {
            var rr = parseNum(node.getAttribute('r'), 0);
            ex = rr; ey = rr;
          } else {
            ex = parseNum(node.getAttribute('rx'), 0);
            ey = parseNum(node.getAttribute('ry'), 0);
          }
          if (ex <= 0 || ey <= 0) return null;
          var ebox = placeBox(m, cx - ex, cy - ey, ex * 2, ey * 2);
          return App.model.create('shape', {
            kind: 'ellipse',
            x: ebox.x - originX, y: ebox.y - originY, w: ebox.w, h: ebox.h, angle: ebox.angle,
            fill: parseColor(style.fill) || 'rgba(8,145,178,0.18)',
            stroke: parseColor(style.stroke) || '#0891B2',
            strokeWidth: style.strokeWidth || 2
          });
        }
        case 'polygon':
        case 'polyline': {
          var raw = (node.getAttribute('points') || '').trim();
          if (!raw) return null;
          var pn = raw.split(/[\s,]+/).map(parseFloat).filter(function (v) {
            return isFinite(v);
          });
          if (pn.length < 6) return null;
          var ppts = [];
          for (var k = 0; k + 1 < pn.length; k += 2) {
            ppts.push({ x: pn[k], y: pn[k + 1] });
          }
          var pbox = placePoints(m, ppts);
          var kind = ppts.length === 3 ? 'triangle' : (ppts.length === 4 ? 'diamond' : 'rect');
          return App.model.create('shape', {
            kind: kind,
            x: pbox.x - originX, y: pbox.y - originY, w: pbox.w, h: pbox.h, angle: pbox.angle,
            fill: parseColor(style.fill) || 'rgba(220,38,38,0.12)',
            stroke: parseColor(style.stroke) || '#DC2626',
            strokeWidth: style.strokeWidth || 2
          });
        }
        case 'line': {
          var p1 = applyPoint(m, parseNum(node.getAttribute('x1'), 0), parseNum(node.getAttribute('y1'), 0));
          var p2 = applyPoint(m, parseNum(node.getAttribute('x2'), 0), parseNum(node.getAttribute('y2'), 0));
          return App.model.create('shape', {
            kind: 'line',
            x: p1.x - originX, y: p1.y - originY, w: p2.x - p1.x, h: p2.y - p1.y,
            fill: 'none',
            stroke: parseColor(style.stroke) || '#8B5CF6',
            strokeWidth: style.strokeWidth || 2
          });
        }
        case 'text': {
          var content = (node.textContent || '').trim();
          if (!content) return null;
          var anchor = applyPoint(m, parseNum(node.getAttribute('x'), 0), parseNum(node.getAttribute('y'), 0));
          var tfs = style.fontSize || 16;
          /* 估算文本框尺寸：本应用导出时文本为单行居中 */
          var approxW = Math.max(40, content.length * tfs * 0.62);
          return App.model.create('text', {
            x: anchor.x - approxW / 2 - originX,
            y: anchor.y - tfs * 1.45 / 2 - originY,
            w: approxW,
            h: tfs * 1.45,
            angle: rotationOf(m),
            text: content,
            fontSize: tfs,
            color: parseColor(style.fill) || '#FFFFFF'
          });
        }
        case 'image': {
          var href = node.getAttribute('href') || node.getAttribute('xlink:href');
          if (!href) return null;
          var ix = parseNum(node.getAttribute('x'), 0);
          var iy = parseNum(node.getAttribute('y'), 0);
          var iw = parseNum(node.getAttribute('width'), 0);
          var ih = parseNum(node.getAttribute('height'), 0);
          if (iw <= 0 || ih <= 0) return null;
          var ibox = placeBox(m, ix, iy, iw, ih);
          return App.model.create('image', {
            x: ibox.x - originX, y: ibox.y - originY, w: iw, h: ih, angle: ibox.angle,
            dataUrl: href,
            name: 'svg-image'
          });
        }
        default:
          return null;
      }
    }

    walk(root, { fill: null, stroke: null, strokeWidth: 2, fontSize: 16, fontFamily: null }, IDENTITY);

    if (!elements.length) {
      return { ok: false, error: 'SVG 中没有可识别的图形元素', elements: [] };
    }
    return { ok: true, elements: elements, error: null };
  };

  /* 读取 SVG 文件并导入到指定页面 */
  svgImport.importFiles = function (files, targetPage) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return Promise.resolve({ imported: 0, failed: 0, errors: [] });

    var errors = [];
    var imported = 0;
    var chain = Promise.resolve();

    list.forEach(function (file) {
      chain = chain.then(function () {
        return new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () {
            var res = svgImport.parse(String(reader.result || ''));
            if (!res.ok) {
              errors.push(file.name + '：' + res.error);
              resolve();
              return;
            }
            var page = targetPage || App.model.currentPage(App.state.doc, App.state.currentPageId);
            if (!page) {
              errors.push(file.name + '：没有可写入的页面');
              resolve();
              return;
            }
            res.elements.forEach(function (el) {
              page.elements.push(el);
            });
            imported++;
            resolve();
          };
          reader.onerror = function () {
            errors.push(file.name + '：读取失败');
            resolve();
          };
          reader.readAsText(file);
        });
      });
    });

    return chain.then(function () {
      return { imported: imported, failed: errors.length, errors: errors };
    });
  };
})(window);
