/* svg-import.js — 导入 SVG：解析矢量文件并还原为本应用的可编辑元素
   目标：导出的 SVG 能被重新导入，且导入后仍是可编辑的原生对象
   （笔迹 → ink、矩形/椭圆/多边形 → shape、文本 → text、位图 → image） */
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

    /* 递归遍历顶层节点，处理 g 分组（继承 fill / font-size 等属性） */
    function walk(node, inherited) {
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

        var el = convertElement(child, tag, style);
        if (el) {
          elements.push(el);
          if (el.type === 'note') pendingNote = el;
        }

        if (tag === 'g') walk(child, style);
      }
    }

    function convertElement(node, tag, style) {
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
              return { x: p.x - originX, y: p.y - originY };
            })
          });
        }
        case 'rect': {
          var rx = parseNum(node.getAttribute('x'), 0);
          var ry = parseNum(node.getAttribute('y'), 0);
          var rw = parseNum(node.getAttribute('width'), 0);
          var rh = parseNum(node.getAttribute('height'), 0);
          if (rw <= 0 || rh <= 0) return null;
          /* 带 data-sewo="note" 标记的是便签，需还原为便签元素 */
          if (node.getAttribute('data-sewo') === 'note') {
            return App.model.create('note', {
              x: rx - originX, y: ry - originY, w: rw, h: rh,
              text: '',
              bg: parseColor(style.fill) || '#F5D76E',
              color: '#1C1917',
              fontSize: style.fontSize || 16
            });
          }
          return App.model.create('shape', {
            kind: 'rect',
            x: rx - originX, y: ry - originY, w: rw, h: rh,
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
          return App.model.create('shape', {
            kind: 'ellipse',
            x: cx - ex - originX, y: cy - ey - originY, w: ex * 2, h: ey * 2,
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
            ppts.push({ x: pn[k] - originX, y: pn[k + 1] - originY });
          }
          var minX = Math.min.apply(null, ppts.map(function (p) { return p.x; }));
          var minY = Math.min.apply(null, ppts.map(function (p) { return p.y; }));
          var maxX = Math.max.apply(null, ppts.map(function (p) { return p.x; }));
          var maxY = Math.max.apply(null, ppts.map(function (p) { return p.y; }));
          var kind = ppts.length === 3 ? 'triangle' : (ppts.length === 4 ? 'diamond' : 'rect');
          return App.model.create('shape', {
            kind: kind,
            x: minX, y: minY, w: maxX - minX, h: maxY - minY,
            fill: parseColor(style.fill) || 'rgba(220,38,38,0.12)',
            stroke: parseColor(style.stroke) || '#DC2626',
            strokeWidth: style.strokeWidth || 2
          });
        }
        case 'line': {
          var lx1 = parseNum(node.getAttribute('x1'), 0);
          var ly1 = parseNum(node.getAttribute('y1'), 0);
          var lx2 = parseNum(node.getAttribute('x2'), 0);
          var ly2 = parseNum(node.getAttribute('y2'), 0);
          return App.model.create('shape', {
            kind: 'line',
            x: lx1 - originX, y: ly1 - originY, w: lx2 - lx1, h: ly2 - ly1,
            fill: 'none',
            stroke: parseColor(style.stroke) || '#8B5CF6',
            strokeWidth: style.strokeWidth || 2
          });
        }
        case 'text': {
          var content = (node.textContent || '').trim();
          if (!content) return null;
          var tx = parseNum(node.getAttribute('x'), 0);
          var ty = parseNum(node.getAttribute('y'), 0);
          var tfs = style.fontSize || 16;
          /* 估算文本框尺寸：本应用导出时文本为单行居中 */
          var approxW = Math.max(40, content.length * tfs * 0.62);
          return App.model.create('text', {
            x: tx - approxW / 2 - originX,
            y: ty - tfs * 1.45 / 2 - originY,
            w: approxW,
            h: tfs * 1.45,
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
          return App.model.create('image', {
            x: ix - originX, y: iy - originY, w: iw, h: ih,
            dataUrl: href,
            name: 'svg-image'
          });
        }
        default:
          return null;
      }
    }

    walk(root, { fill: null, stroke: null, strokeWidth: 2, fontSize: 16, fontFamily: null });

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
