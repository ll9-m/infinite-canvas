/* handwriting.js — 手写转标准：把手写笔迹识别成标准形状或标准字符
   两级判定：
   ① 几何形状（直线 / 矩形 / 三角形 / 椭圆）—— 用闭合性、角点数、角度与长宽比判定
   ② 字符（0-9 / A-Z）—— 把笔迹与模板字形归一化到同一网格后比对，
      再用「笔画端点位置」做二次校验，避免把「7」判成「P」这类误配
   识别成功后由调用方（tools.js）用标准对象替换掉笔迹元素，只产生一条撤销记录。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  var GRID = 32;          /* 归一化网格边长 */
  var NORM = 24;          /* 比对网格边长 */
  var FONT = 'bold 24px system-ui, -apple-system, "Segoe UI", sans-serif';
  var CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

  var templates = null;   /* 字符模板缓存 */

  /* ---------- 通用几何 ---------- */

  function bboxOf(pts) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < pts.length; i++) {
      if (pts[i].x < minX) minX = pts[i].x;
      if (pts[i].y < minY) minY = pts[i].y;
      if (pts[i].x > maxX) maxX = pts[i].x;
      if (pts[i].y > maxY) maxY = pts[i].y;
    }
    if (!isFinite(minX)) return null;
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  function pathLength(pts) {
    var total = 0;
    for (var i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return total;
  }

  /* 按弧长重采样为 n 个等距点（开放曲线） */
  function resample(pts, n) {
    if (pts.length < 2) return pts.slice();
    var total = pathLength(pts);
    if (total <= 0) return pts.slice();
    var step = total / (n - 1);
    var out = [{ x: pts[0].x, y: pts[0].y }];
    var acc = 0;
    var prev = pts[0];
    var i = 1;
    var cur = pts[1];
    while (i < pts.length) {
      var d = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      if (acc + d >= step && d > 0) {
        var t = (step - acc) / d;
        var np = { x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t };
        out.push(np);
        prev = np;
        acc = 0;
      } else {
        acc += d;
        prev = cur;
        i++;
        cur = pts[i];
      }
      if (out.length >= n) break;
    }
    while (out.length < n) out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
    return out;
  }

  /* 闭合曲线的循环重采样：
     采样点均匀分布在整个周长上，接缝位于一条边的中部，
     因而不会在接缝处产生假折角（与顶点复合的情况不同）。 */
  function resampleClosed(pts, n) {
    if (pts.length < 3) return resample(pts, n);
    var total = pathLength(pts);
    if (total <= 0) return resample(pts, n);
    var step = total / n;
    var out = [];
    var acc = 0;
    var prev = pts[0];
    var i = 1;
    var cur = pts[1];
    while (i <= pts.length && out.length < n) {
      var d = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      if (d > 0 && acc + d >= step) {
        var t = (step - acc) / d;
        out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t });
        prev = out[out.length - 1];
        acc = 0;
      } else {
        acc += d;
        prev = cur;
        i++;
        cur = pts[i] || pts[pts.length - 1];
      }
    }
    while (out.length < n) out.push({ x: pts[0].x, y: pts[0].y });
    return out;
  }

  /* 端点连线上的最大偏离（越小越直） */
  function straightness(pts) {
    if (pts.length < 2) return 0;
    var a = pts[0];
    var b = pts[pts.length - 1];
    var len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) return 1;
    var ux = (b.x - a.x) / len;
    var uy = (b.y - a.y) / len;
    var max = 0;
    for (var i = 0; i < pts.length; i++) {
      var dx = pts[i].x - a.x;
      var dy = pts[i].y - a.y;
      var t = dx * ux + dy * uy;
      var px = dx - ux * t;
      var py = dy - uy * t;
      var d = Math.hypot(px, py);
      if (d > max) max = d;
    }
    return max / len;
  }

  /* 闭合度：首尾距离相对包围盒对角线（越小越闭合） */
  function closedness(pts, box) {
    var diag = Math.hypot(box.w, box.h);
    if (diag < 1e-6) return 1;
    var chord = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
    return chord / diag;
  }

  /* 圆度：各点到重心的距离是否一致 */
  function roundness(pts) {
    if (pts.length < 8) return { ratio: 0, spread: 1 };
    var cx = 0, cy = 0;
    for (var i = 0; i < pts.length; i++) { cx += pts[i].x; cy += pts[i].y; }
    cx /= pts.length;
    cy /= pts.length;
    var sum = 0, sum2 = 0;
    for (var j = 0; j < pts.length; j++) {
      var d = Math.hypot(pts[j].x - cx, pts[j].y - cy);
      sum += d;
      sum2 += d * d;
    }
    var mean = sum / pts.length;
    if (mean < 1e-6) return { ratio: 0, spread: 1 };
    var variance = Math.max(0, sum2 / pts.length - mean * mean);
    return { ratio: mean / Math.sqrt(variance), spread: Math.sqrt(variance) / mean };
  }

  /* ---------- 折角检测 ---------- */

  /* Ramer–Douglas–Peucker 简化：把曲线折凸成多边形顶点 */
  function simplify(pts, tol) {
    if (pts.length < 3) return pts.slice();
    var keep = new Uint8Array(pts.length);
    keep[0] = 1;
    keep[pts.length - 1] = 1;
    var stack = [[0, pts.length - 1]];
    while (stack.length) {
      var range = stack.pop();
      var first = range[0], last = range[1];
      if (last <= first + 1) continue;
      var a = pts[first], b = pts[last];
      var dx = b.x - a.x, dy = b.y - a.y;
      var lenSq = dx * dx + dy * dy;
      var maxDist = -1, idx = -1;
      for (var i = first + 1; i < last; i++) {
        var p = pts[i];
        var t = lenSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));
        var cx = a.x + dx * t, cy = a.y + dy * t;
        var d = Math.hypot(p.x - cx, p.y - cy);
        if (d > maxDist) { maxDist = d; idx = i; }
      }
      if (maxDist > tol && idx > 0) {
        keep[idx] = 1;
        stack.push([first, idx], [idx, last]);
      }
    }
    var out = [];
    for (var k = 0; k < pts.length; k++) if (keep[k]) out.push(pts[k]);
    return out;
  }

  /* 返回按弧长顺序排列的折角点（每个折角含位置与转向角）
     closed = true 时按环形计算（首尾相邻），否则不拱回，避免在接口处伪出折角。 */
  function findCorners(pts, closed) {
    var n = pts.length;
    var corners = [];
    if (n < 9) return corners;

    var win = Math.max(2, Math.round(n / 20));
    var lo = closed ? 0 : 1;
    var hi = closed ? n : n - 1;
    for (var i = lo; i < hi; i++) {
      var prev = closed ? pts[(i - win + n) % n] : pts[Math.max(0, i - win)];
      var next = closed ? pts[(i + win) % n] : pts[Math.min(n - 1, i + win)];
      var ax = pts[i].x - prev.x;
      var ay = pts[i].y - prev.y;
      var bx = next.x - pts[i].x;
      var by = next.y - pts[i].y;
      var la = Math.hypot(ax, ay);
      var lb = Math.hypot(bx, by);
      if (la < 1e-6 || lb < 1e-6) continue;
      var cos = (ax * bx + ay * by) / (la * lb);
      var turn = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
      /* 折角处转向明显（>50°）；直线上不会有 */
      if (turn > 50) {
        corners.push({ i: i, turn: turn, x: pts[i].x, y: pts[i].y });
      }
    }

    /* 合并相邻折角（同一顶点被连续多个采样点命中） */
    var merged = [];
    var minGap = Math.max(2, Math.round(n / 12));
    for (var k = 0; k < corners.length; k++) {
      var last = merged.length ? merged[merged.length - 1] : null;
      if (last) {
        var gap = closed ? (corners[k].i - last.i + n) % n : (corners[k].i - last.i);
        if (gap < minGap) {
          /* 保留转向更大的那个 */
          if (corners[k].turn > last.turn) merged[merged.length - 1] = corners[k];
          continue;
        }
      }
      merged.push(corners[k]);
    }

    return merged;
  }

  /* 顶点处两条边的夹角（度，0-180） */
  function cornerAngle(corners, k) {
    var n = corners.length;
    var a = corners[(k - 1 + n) % n];
    var b = corners[k];
    var c = corners[(k + 1) % n];
    var v1x = a.x - b.x, v1y = a.y - b.y;
    var v2x = c.x - b.x, v2y = c.y - b.y;
    var l1 = Math.hypot(v1x, v1y);
    var l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) return 180;
    var cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  }

  /* ---------- 手写笔画参考模板 ----------
     不用字体渲染的字形做比对：字体字形与手写笔迹差异太大，
     会把「7」误判成「P」。改用「参考笔画」做比对（$1 手势识别思路）：
     把手写笔迹与参考笔画都重采样成同量点，比较平均点距。 */

  /* 参考笔画：单连线，坐标归一化到 [0,1] 方块（y 向下） */
  function C(cx, cy, r) { return [cx, cy, r]; }
  function arc(cx, cy, rx, ry, a0, a1, n) {
    var out = [];
    for (var i = 0; i <= n; i++) {
      var a = a0 + (a1 - a0) * (i / n);
      out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
    return out;
  }
  function ellipse(cx, cy, rx, ry, n) {
    return arc(cx, cy, rx, ry, 0, Math.PI * 2, n || 20).slice(0, -1);
  }

  var REF = {
    /* 数字：一笔画出的常见写法 */
    '0': ellipse(0.5, 0.5, 0.32, 0.48, 24),
    '1': [[0.32, 0.20], [0.50, 0.03], [0.50, 0.98]],
    '2': [[0.08, 0.24], [0.16, 0.08], [0.42, 0.02], [0.72, 0.08], [0.82, 0.28], [0.62, 0.52],
          [0.16, 0.86], [0.06, 0.96], [0.94, 0.96]],
    '3': [[0.10, 0.12], [0.34, 0.02], [0.68, 0.05], [0.78, 0.22], [0.52, 0.44], [0.76, 0.58],
          [0.86, 0.78], [0.56, 0.96], [0.14, 0.92]],
    '4': [[0.72, 0.02], [0.08, 0.64], [0.96, 0.64]],
    '5': [[0.84, 0.04], [0.26, 0.04], [0.20, 0.42], [0.52, 0.36], [0.80, 0.50], [0.82, 0.74],
          [0.50, 0.95], [0.14, 0.90]],
    '6': [[0.80, 0.04], [0.44, 0.14], [0.20, 0.42], [0.14, 0.72], [0.36, 0.94], [0.66, 0.90],
          [0.72, 0.66], [0.50, 0.54], [0.24, 0.62]],
    '7': [[0.08, 0.06], [0.90, 0.06], [0.34, 0.98]],
    '8': [[0.52, 0.46], [0.28, 0.34], [0.26, 0.12], [0.50, 0.02], [0.74, 0.12], [0.72, 0.34],
          [0.48, 0.46], [0.22, 0.58], [0.20, 0.82], [0.50, 0.96], [0.80, 0.82], [0.78, 0.58],
          [0.48, 0.46]],
    '9': [[0.72, 0.52], [0.42, 0.56], [0.22, 0.42], [0.26, 0.18], [0.52, 0.06], [0.72, 0.22],
          [0.68, 0.52], [0.50, 0.80], [0.28, 0.96]],
    /* 字母：常见单笔连写写法 */
    'A': [[0.06, 0.96], [0.50, 0.04], [0.94, 0.96], [0.24, 0.66], [0.76, 0.66]],
    'B': [[0.16, 0.96], [0.16, 0.04], [0.62, 0.10], [0.72, 0.28], [0.52, 0.48], [0.20, 0.48],
          [0.68, 0.52], [0.80, 0.74], [0.56, 0.94], [0.16, 0.96]],
    'C': arc(0.54, 0.50, 0.36, 0.46, -Math.PI * 0.35, Math.PI * 1.35, 16),
    'D': [[0.16, 0.04], [0.16, 0.96], [0.50, 0.92], [0.76, 0.66], [0.76, 0.34], [0.50, 0.08], [0.16, 0.04]],
    'E': [[0.84, 0.04], [0.18, 0.04], [0.18, 0.96], [0.86, 0.96], [0.18, 0.50], [0.70, 0.50]],
    'F': [[0.86, 0.04], [0.18, 0.04], [0.18, 0.96], [0.18, 0.50], [0.72, 0.50]],
    'G': arc(0.54, 0.50, 0.36, 0.46, -Math.PI * 0.35, Math.PI * 1.25, 16).concat([[0.90, 0.56], [0.56, 0.56]]),
    'H': [[0.16, 0.04], [0.16, 0.96], [0.84, 0.04], [0.84, 0.96], [0.16, 0.50], [0.84, 0.50]],
    'I': [[0.50, 0.04], [0.50, 0.96]],
    'J': [[0.74, 0.04], [0.74, 0.72], [0.52, 0.96], [0.24, 0.86], [0.18, 0.66]],
    'K': [[0.18, 0.04], [0.18, 0.96], [0.82, 0.04], [0.18, 0.52], [0.84, 0.96]],
    'L': [[0.20, 0.04], [0.20, 0.96], [0.86, 0.96]],
    'M': [[0.10, 0.96], [0.10, 0.04], [0.50, 0.72], [0.90, 0.04], [0.90, 0.96]],
    'N': [[0.14, 0.96], [0.14, 0.04], [0.86, 0.96], [0.86, 0.04]],
    'O': ellipse(0.5, 0.5, 0.34, 0.47, 24),
    'P': [[0.18, 0.96], [0.18, 0.04], [0.64, 0.10], [0.76, 0.30], [0.54, 0.50], [0.18, 0.50]],
    'Q': ellipse(0.5, 0.48, 0.34, 0.45, 24).concat([[0.62, 0.72], [0.88, 0.98]]),
    'R': [[0.18, 0.96], [0.18, 0.04], [0.64, 0.10], [0.76, 0.30], [0.54, 0.50], [0.18, 0.50], [0.84, 0.96]],
    'S': [[0.84, 0.14], [0.50, 0.03], [0.20, 0.14], [0.24, 0.38], [0.56, 0.50], [0.80, 0.64],
          [0.76, 0.86], [0.44, 0.96], [0.14, 0.86]],
    'T': [[0.08, 0.06], [0.92, 0.06], [0.50, 0.06], [0.50, 0.96]],
    'U': [[0.14, 0.04], [0.14, 0.66], [0.34, 0.94], [0.66, 0.94], [0.86, 0.66], [0.86, 0.04]],
    'V': [[0.10, 0.04], [0.50, 0.96], [0.90, 0.04]],
    'W': [[0.06, 0.04], [0.28, 0.96], [0.50, 0.30], [0.72, 0.96], [0.94, 0.04]],
    'X': [[0.12, 0.04], [0.88, 0.96], [0.88, 0.04], [0.12, 0.96]],
    'Y': [[0.12, 0.04], [0.50, 0.48], [0.88, 0.04], [0.50, 0.48], [0.50, 0.96]],
    'Z': [[0.12, 0.06], [0.88, 0.06], [0.14, 0.94], [0.90, 0.94]]
  };

  /* 参考笔画重采样后的缓存 */
  var refCache = null;
  function refTemplates() {
    if (refCache) return refCache;
    refCache = {};
    for (var ch in REF) {
      if (!Object.prototype.hasOwnProperty.call(REF, ch)) continue;
      var pts = REF[ch].map(function (p) {
        return { x: p[0], y: p[1] };
      });
      refCache[ch] = resample(pts, 32);
    }
    return refCache;
  }

  /* 平均点距（两个等量点集合之间的平均距离） */
  function meanDistance(a, b) {
    var sum = 0;
    for (var i = 0; i < a.length; i++) {
      var best = Infinity;
      for (var j = 0; j < b.length; j++) {
        var d = Math.hypot(a[i].x - b[j].x, a[i].y - b[j].y);
        if (d < best) best = d;
      }
      sum += best;
    }
    return sum / a.length;
  }

  /* 无序点云比对：只看「笔画覆盖了哪些位置」，
     不考虑笔顺与方向 —— 手写时笔顺差异很大，但覆盖区域大致相同。 */
  function cloudScore(a, b) {
    var hitAB = 0, cntA = 0, hitBA = 0, cntB = 0;
    var i, j;
    for (i = 0; i < a.length; i++) {
      cntA++;
      var best = Infinity;
      for (j = 0; j < b.length; j++) {
        var d = Math.hypot(a[i].x - b[j].x, a[i].y - b[j].y);
        if (d < best) best = d;
      }
      if (best <= 0.16) hitAB++;
    }
    for (j = 0; j < b.length; j++) {
      cntB++;
      var best2 = Infinity;
      for (i = 0; i < a.length; i++) {
        var d2 = Math.hypot(a[i].x - b[j].x, a[i].y - b[j].y);
        if (d2 < best2) best2 = d2;
      }
      if (best2 <= 0.16) hitBA++;
    }
    if (!cntA || !cntB) return 0;
    return 0.5 * (hitAB / cntA + hitBA / cntB);
  }

  /* 参考笔画匹配：同时比较正向与反向（人写符号方向不一定） */
  function matchRefStroke(pts) {
    var tpl = refTemplates();
    var sample = resample(pts, 32);
    var box = bboxOf(sample);
    if (!box) return null;
    /* 归一化到单位方块，使不同大小的手写可以比较 */
    var span = Math.max(box.w, box.h);
    if (span < 1e-6) return null;
    var norm = sample.map(function (p) {
      return { x: (p.x - box.x) / span, y: (p.y - box.y) / span };
    });
    var normTpl = {};
    for (var ch in tpl) {
      if (!Object.prototype.hasOwnProperty.call(tpl, ch)) continue;
      var tb = bboxOf(tpl[ch]);
      var ts = Math.max(tb.w, tb.h);
      normTpl[ch] = tpl[ch].map(function (p) {
        return { x: (p.x - tb.x) / ts, y: (p.y - tb.y) / ts };
      });
    }
    var scored = [];
    for (var c in normTpl) {
      if (!Object.prototype.hasOwnProperty.call(normTpl, c)) continue;
      var fwd = meanDistance(norm, normTpl[c]);
      var rev = meanDistance(norm, normTpl[c].slice().reverse());
      var d = Math.min(fwd, rev);
      /* 顺序比对（保留笔轨信息） */
      var sOrder = Math.max(0, 1 - d / 0.30);
      /* 无序点云比对（对笔顺不敏感） */
      var sCloud = cloudScore(norm, normTpl[c]);
      /* 两者取大：顺序能匹配就信顺序，否则用点云 */
      var s = Math.max(sOrder, sCloud * 0.98);
      scored.push({ char: c, dist: d, score: s, order: sOrder, cloud: sCloud });
    }
    /* 按综合分数降序（score 已综合了顺序比对与点云比对） */
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored;
  }

  /* ---------- 字体模板 ---------- */

  function makeCanvas(size) {
    var c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    return c;
  }

  function maskFromCanvas(c) {
    var ctx = c.getContext('2d');
    var data = ctx.getImageData(0, 0, c.width, c.height).data;
    var mask = new Uint8Array(c.width * c.height);
    for (var i = 0; i < mask.length; i++) {
      mask[i] = data[i * 4 + 3] > 110 ? 1 : 0;
    }
    return mask;
  }

  /* 裁到墨迹外接框后再缩放到 NORM×NORM */
  function normalizeMask(mask, size) {
    var minX = size, minY = size, maxX = -1, maxY = -1;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (mask[y * size + x]) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    var bw = maxX - minX + 1;
    var bh = maxY - minY + 1;
    var out = new Uint8Array(NORM * NORM);
    for (var yy = 0; yy < NORM; yy++) {
      for (var xx = 0; xx < NORM; xx++) {
        var sx = minX + Math.floor(xx * bw / NORM);
        var sy = minY + Math.floor(yy * bh / NORM);
        if (sx > maxX) sx = maxX;
        if (sy > maxY) sy = maxY;
        out[yy * NORM + xx] = mask[sy * size + sx];
      }
    }
    return out;
  }

  function buildTemplates() {
    if (templates) return templates;
    templates = {};
    var c = makeCanvas(GRID);
    var ctx = c.getContext('2d');
    for (var i = 0; i < CHARS.length; i++) {
      ctx.clearRect(0, 0, GRID, GRID);
      ctx.fillStyle = '#000';
      ctx.font = FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(CHARS[i], GRID / 2, GRID / 2);
      var norm = normalizeMask(maskFromCanvas(c), GRID);
      if (norm) templates[CHARS[i]] = norm;
    }
    return templates;
  }

  /* 笔迹 → 归一化掩膜 */
  function inkMask(pts) {
    var box = bboxOf(pts);
    if (!box) return null;
    if (box.w <= 0 && box.h <= 0) return null;
    var c = makeCanvas(GRID);
    var ctx = c.getContext('2d');
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    var span = Math.max(box.w, box.h);
    var scale = (GRID - 4) / span;
    var offX = (GRID - box.w * scale) / 2;
    var offY = (GRID - box.h * scale) / 2;
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var x = offX + (pts[i].x - box.x) * scale;
      var y = offY + (pts[i].y - box.y) * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    return normalizeMask(maskFromCanvas(c), GRID);
  }

  /* 双向重叠比对（带 1 像素容差，对笔画粗细与轻微错位不敏感） */
  function score(a, b) {
    var hitAB = 0, cntA = 0, hitBA = 0, cntB = 0;
    var i, j;
    for (i = 0; i < NORM; i++) {
      for (j = 0; j < NORM; j++) {
        if (a[i * NORM + j]) {
          cntA++;
          for (var dx = -1; dx <= 1; dx++) {
            for (var dy = -1; dy <= 1; dy++) {
              var x = i + dx, y = j + dy;
              if (x < 0 || y < 0 || x >= NORM || y >= NORM) continue;
              if (b[y * NORM + x]) { hitAB++; dx = 2; dy = 2; }
            }
          }
        }
        if (b[i * NORM + j]) {
          cntB++;
          for (var ex = -1; ex <= 1; ex++) {
            for (var ey = -1; ey <= 1; ey++) {
              var bx = i + ex, by = j + ey;
              if (bx < 0 || by < 0 || bx >= NORM || by >= NORM) continue;
              if (a[by * NORM + bx]) { hitBA++; ex = 2; ey = 2; }
            }
          }
        }
      }
    }
    if (!cntA || !cntB) return 0;
    return 0.5 * (hitAB / cntA + hitBA / cntB);
  }

  /* ---------- 字符几何特征（用于二次校验） ---------- */

  /* 提取笔画骨架的端点（起笔/收笔）与整体分布 */
  function strokeFeatures(pts, box) {
    var n = pts.length;
    var f = {
      start: { x: pts[0].x, y: pts[0].y },
      end: { x: pts[n - 1].x, y: pts[n - 1].y },
      closed: closedness(pts, box) < 0.32,
      aspect: box.h > 0 ? box.w / box.h : 1,
      topFrac: 0, bottomFrac: 0, leftFrac: 0, rightFrac: 0,
      turnTotal: 0
    };
    var sumX = 0, sumY = 0;
    for (var i = 0; i < n; i++) { sumX += pts[i].x; sumY += pts[i].y; }
    f.cx = sumX / n;
    f.cy = sumY / n;
    if (box.h > 0) {
      f.topFrac = (f.cy - box.y) / box.h;    /* 重心相对高度（0 顶 1 底） */
    }
    if (box.w > 0) {
      f.leftFrac = (f.cx - box.x) / box.w;
    }
    /* 左侧是否为直线（用于区分 D / 0） */
    var leftXs = [];
    for (var li = 0; li < n; li++) {
      if (pts[li].x <= box.x + box.w * 0.12) leftXs.push(pts[li]);
    }
    f.leftEdgeStraight = false;
    if (leftXs.length >= 3) {
      var ly0 = leftXs[0].y, ly1 = leftXs[leftXs.length - 1].y;
      var lspan = Math.abs(ly1 - ly0);
      var ldev = 0;
      for (var lj = 0; lj < leftXs.length; lj++) {
        var t2 = lspan < 1e-6 ? 0 : (leftXs[lj].y - ly0) / (ly1 - ly0);
        t2 = Math.max(0, Math.min(1, t2));
        var expect = ly0 + (ly1 - ly0) * t2;
        ldev = Math.max(ldev, Math.abs(leftXs[lj].y - expect));
      }
      f.leftEdgeStraight = lspan > box.h * 0.4 && ldev < box.h * 0.12;
    }

    /* 是否有尾巴（用于区分 Q / 0）：收笔点偏离主体轨迹 */
    f.hasTail = false;
    if (n >= 4) {
      var tailLen = 0;
      for (var ti = n - 1; ti > n - 1 - Math.floor(n * 0.2); ti--) {
        tailLen += Math.hypot(pts[ti].x - pts[ti - 1].x, pts[ti].y - pts[ti - 1].y);
      }
      f.hasTail = tailLen > pathLength(pts) * 0.25;
    }

    /* 总转向量：笔画弯了多少 */
    var acc = 0;
    for (var k = 1; k < n; k++) {
      var a1 = Math.atan2(pts[k].y - pts[k - 1].y, pts[k].x - pts[k - 1].x);
      var a2 = Math.atan2(pts[(k + 1) % n].y - pts[k].y, pts[(k + 1) % n].x - pts[k].x);
      var d = a2 - a1;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      acc += Math.abs(d);
    }
    f.turnTotal = acc * 180 / Math.PI;
    return f;
  }

  /* 某个字符模板的期望特征 */
  function templateFeatures(char) {
    var tpl = buildTemplates();
    var m = tpl[char];
    if (!m) return null;
    var minX = NORM, minY = NORM, maxX = -1, maxY = -1;
    var sumX = 0, sumY = 0, cnt = 0;
    for (var y = 0; y < NORM; y++) {
      for (var x = 0; x < NORM; x++) {
        if (m[y * NORM + x]) {
          cnt++;
          sumX += x; sumY += y;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (!cnt) return null;
    var bw = maxX - minX + 1;
    var bh = maxY - minY + 1;
    return {
      aspect: bw / bh,
      /* 墨迹重心：横向（左→右）与纵向（上→下） */
      gx: (sumX / cnt - minX) / bw,
      gy: (sumY / cnt - minY) / bh,
      fill: cnt / (bw * bh)
    };
  }

  var featureCache = null;
  function allTemplateFeatures() {
    if (featureCache) return featureCache;
    featureCache = {};
    for (var i = 0; i < CHARS.length; i++) {
      var f = templateFeatures(CHARS[i]);
      if (f) featureCache[CHARS[i]] = f;
    }
    return featureCache;
  }

  /* ---------- 识别 ---------- */

  var CHAR_MIN = 0.80;    /* 字符匹配的最低分（只转高置信结果） */
  var CHAR_MARGIN = 0.05; /* 与次优字符的最小差距 */

  function matchChar(pts, box) {
    var scored = matchRefStroke(pts);
    if (!scored || !scored.length) return null;

    /* ---------- 拓扑特征：统计笔迹里的封闭区域数 ----------

     这是区分形近字符最可靠的特征：
       0 / O / D / Q → 1 个封闭区（圆圈），8 / B → 2 个，3 / 2 / 7 → 0 个
       6 → 圆圈在下半（9 在上半）
     实现：把笔迹光渍到网格，从四周洪堵填，填不到的区域就是封闭区。 */
  function countHoles(pts) {
    var box = bboxOf(pts);
    if (!box || box.w <= 0 || box.h <= 0) return 0;
    var G2 = 32;
    var span = Math.max(box.w, box.h);
    var scale = (G2 - 4) / span;
    var offX = (G2 - box.w * scale) / 2;
    var offY = (G2 - box.h * scale) / 2;

    /* 光渍：将笔迹所在格子标记为墙 */
    var wall = new Uint8Array(G2 * G2);
    function stamp(x, y) {
      var ix = Math.round(x), iy = Math.round(y);
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          var nx = ix + dx, ny = iy + dy;
          if (nx < 0 || ny < 0 || nx >= G2 || ny >= G2) continue;
          wall[ny * G2 + nx] = 1;
        }
      }
    }
    for (var i = 0; i < pts.length; i++) {
      var px = offX + (pts[i].x - box.x) * scale;
      var py = offY + (pts[i].y - box.y) * scale;
      stamp(px, py);
      if (i > 0) {
        var qx = offX + (pts[i - 1].x - box.x) * scale;
        var qy = offY + (pts[i - 1].y - box.y) * scale;
        var steps = Math.max(1, Math.ceil(Math.hypot(px - qx, py - qy)));
        for (var st = 1; st <= steps; st++) {
          stamp(qx + (px - qx) * st / steps, qy + (py - qy) * st / steps);
        }
      }
    }

    /* 外部洪堵：从四周开始标记可达区域 */
    var seen = new Uint8Array(G2 * G2);
    var stack = [];
    function push(x, y) {
      if (x < 0 || y < 0 || x >= G2 || y >= G2) return;
      var idx = y * G2 + x;
      if (wall[idx] || seen[idx]) return;
      seen[idx] = 1;
      stack.push(idx);
    }
    for (var x0 = 0; x0 < G2; x0++) { push(x0, 0); push(x0, G2 - 1); }
    for (var y0 = 0; y0 < G2; y0++) { push(0, y0); push(G2 - 1, y0); }
    while (stack.length) {
      var cur = stack.pop();
      var cx = cur % G2, cy = (cur - cx) / G2;
      push(cx + 1, cy); push(cx - 1, cy); push(cx, cy + 1); push(cx, cy - 1);
    }

    /* 剩下未被标记的空格就是封闭区（连通区才算一个） */
    var free = new Uint8Array(G2 * G2);
    for (var q = 0; q < free.length; q++) free[q] = (!wall[q] && !seen[q]) ? 1 : 0;
    var holes = 0;
    var fseen = new Uint8Array(G2 * G2);
    for (var yy = 0; yy < G2; yy++) {
      for (var xx = 0; xx < G2; xx++) {
        var id = yy * G2 + xx;
        if (!free[id] || fseen[id]) continue;
        holes++;
        var st2 = [id];
        fseen[id] = 1;
        while (st2.length) {
          var c2 = st2.pop();
          var fx = c2 % G2, fy = (c2 - fx) / G2;
          var nb = [[fx + 1, fy], [fx - 1, fy], [fx, fy + 1], [fx, fy - 1]];
          for (var t = 0; t < 4; t++) {
            var nx2 = nb[t][0], ny2 = nb[t][1];
            if (nx2 < 0 || ny2 < 0 || nx2 >= G2 || ny2 >= G2) continue;
            var id2 = ny2 * G2 + nx2;
            if (!free[id2] || fseen[id2]) continue;
            fseen[id2] = 1;
            st2.push(id2);
          }
        }
      }
    }
    return holes;
  }

  /* 形近字符的结构化消歧：
     用手写笔迹的特征判断它更像哪个，而不是靠分数。
     返回胜出的字符，或 null（null = 无法分辨）。 */
  function disambiguate(sample, box, charA, charB) {
    var sf = strokeFeatures(sample, box);
    var pair = {};
    pair[charA] = templateFeatures(charA);
    pair[charB] = templateFeatures(charB);
    if (!pair[charA] || !pair[charB]) return null;

    var holes = countHoles(sample);

    /* 封闭区数量是最可靠的拓扑判别，命中即定案：
       8 两个、3/2/7 没有、6/9/0 一个 */
    if ((charA === '8' && charB === '3') || (charA === '3' && charB === '8')) {
      if (holes >= 2) return '8';
      if (holes === 0) return '3';
      return null;
    }
    if ((charA === '6' && charB === '9') || (charA === '9' && charB === '6')) {
      if (holes !== 1) return null;
      return sf.topFrac < 0.5 ? '9' : '6';
    }

    /* 形近对：依赖于具体字符 */
    if ((charA === '0' && charB === 'D') || (charA === 'D' && charB === '0')) {
      /* 0 两侧都圆，D 左侧是直线 */
      return sf.leftEdgeStraight ? 'D' : '0';
    }
    if ((charA === '0' && charB === 'Q') || (charA === 'Q' && charB === '0')) {
      /* Q 有尾巴 */
      return sf.hasTail ? 'Q' : '0';
    }
    if ((charA === '0' && charB === 'O') || (charA === 'O' && charB === '0')) {
      /* 数字 0 细长，字母 O 圆 */
      return sf.aspect < 0.78 ? '0' : (sf.aspect > 0.9 ? 'O' : null);
    }
    if ((charA === '1' && charB === 'I') || (charA === 'I' && charB === '1')) {
      /* 数字 1 带回勾，字母 I 是纯竖线 */
      return nearTopLeftAmount(sample) > 0.25 ? '1' : 'I';
    }
    if ((charA === '2' && charB === 'Z') || (charA === 'Z' && charB === '2')) {
      /* 数字 2 顶部是弧，字母 Z 顶部是直线 */
      return topArcAmount(sample) > 0.5 ? '2' : 'Z';
    }
    if ((charA === '5' && charB === 'S') || (charA === 'S' && charB === '5')) {
      /* 数字 5 顶部是直角，字母 S 整体弧形 */
      return topFlatAmount(sample) > 0.5 ? '5' : 'S';
    }
    return null;
  }

  function ptsMinX(pts) {
    var m = Infinity;
    for (var i = 0; i < pts.length; i++) if (pts[i].x < m) m = pts[i].x;
    return m;
  }
  function ptsMinY(pts) {
    var m = Infinity;
    for (var i = 0; i < pts.length; i++) if (pts[i].y < m) m = pts[i].y;
    return m;
  }
  /* 起笔处在左上角的比例（用于区分 1 与 I） */
  function nearTopLeftAmount(pts) {
    var box = bboxOf(pts);
    if (!box) return 0;
    var x0 = ptsMinX(pts), y0 = ptsMinY(pts);
    var span = Math.max(box.w, box.h);
    if (span < 1e-6) return 0;
    /* 取前 25% 段笔迹的左上位置 */
    var n = Math.max(2, Math.floor(pts.length * 0.25));
    var cnt = 0;
    for (var i = 0; i < n; i++) {
      var p = pts[i];
      if ((p.x - x0) / span < 0.35 && (p.y - y0) / span < 0.35) cnt++;
    }
    return cnt / n;
  }
  /* 顶部是否为弧形（用于区分 2 与 Z） */
  function topArcAmount(pts) {
    var box = bboxOf(pts);
    if (!box || box.h < 1e-6) return 0;
    var n = pts.length;
    var head = Math.max(3, Math.floor(n * 0.35));
    /* 顶部部分的曲率：用三点拟合的偏离度 */
    var p0 = pts[0], p1 = pts[Math.floor(head / 2)], p2 = pts[head - 1];
    var cross = Math.abs((p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x));
    var len = Math.max(1e-6, Math.hypot(p2.x - p0.x, p2.y - p0.y));
    return Math.min(1, (cross / len) / (box.w * 0.25 + 1e-6));
  }
  /* 顶部是否为直角（用于区分 5 与 S） */
  function topFlatAmount(pts) {
    var box = bboxOf(pts);
    if (!box) return 0;
    var n = pts.length;
    var head = Math.max(3, Math.floor(n * 0.3));
    var p0 = pts[0], p2 = pts[head - 1];
    /* 顶部两点的连线与水平方向的偏离 */
    var dx = p2.x - p0.x, dy = p2.y - p0.y;
    var len = Math.hypot(dx, dy);
    if (len < 1e-6) return 0;
    var vert = Math.abs(dx) / len;   /* 1 = 竖直下落，0 = 水平 */
    return vert;
  }

  /* 候选采样：先取分数最高的几个，再做二次判定 */
    var top = scored.slice(0, 5);
    var best = top[0];
    if (best.score < CHAR_MIN) return null;

    /* 与次优的差距太小就不猜（拉不出差别）。
       形近对（如 9/3、0/O）由后面的结构特征来分，不在这里一弩否决。 */
    var second = null;
    for (var i = 1; i < top.length; i++) {
      if (!second || top[i].score > second.score) second = top[i];
    }
    if (second && (best.score - second.score) < CHAR_MARGIN) {
      /* 形近对（如 9/3、0/O）由后面的结构特征来分，不在这里一弩否决 */
      var shapeLike = { '9': '3', '3': '9', '0': 'O', 'O': '0', '1': 'I', 'I': '1', '2': 'Z', 'Z': '2', '5': 'S', 'S': '5', '8': '3', '6': '9', 'D': '0', 'Q': '0' };
      if (!shapeLike[best.char] || best.char !== second.char) return null;
    }

    /* 形近字符（0/O、1/I、2/Z、5/S）用结构特征消歧。
       只在最佳项与其形近对形之间分数几乎相等时才消歧，
       否则直接用最佳项。 */
    /* 形近对清单：每个字符可能与多个字符形近 */
    var MATE = {
      '0': ['O', 'D', 'Q'],
      'O': ['0', 'D', 'Q'],
      '1': ['I'],
      'I': ['1'],
      '2': ['Z'],
      'Z': ['2'],
      '5': ['S'],
      'S': ['5'],
      '8': ['3', 'B'],
      '3': ['8', '9'],
      '9': ['3', '6'],
      '6': ['9'],
      'D': ['0', 'O'],
      'Q': ['0', 'O']
    };
    var mates = MATE[best.char];
    if (mates) {
      for (var mi = 0; mi < mates.length; mi++) {
        var mateChar = mates[mi];
        var other = null;
        /* 形近对可能已经落出 top5（分数较低），因此在全部候选中查找 */
        for (var oj = 0; oj < scored.length; oj++) {
          if (scored[oj].char === mateChar) { other = scored[oj]; break; }
        }
        /* 形近对方没进候选列表 → 没有真正的竞争，直接认定 */
        if (!other) continue;
        if (Math.abs(best.score - other.score) > 0.12) continue;
        var verdict = disambiguate(pts, box, best.char, mateChar);
        if (!verdict) return null;   /* 分不出就不转 */
        var pick = null;
        for (var ok = 0; ok < scored.length; ok++) {
          if (scored[ok].char === verdict) { pick = scored[ok]; break; }
        }
        if (!pick) return null;
        best = pick;
        break;
      }
    }
    return best;
  }

  /* 闭合形状的探测前先去掉重复的收笔点，
     否则接口处会多出一个假折角。 */
  function dropDuplicateEnd(pts) {
    if (pts.length < 3) return pts;
    var a = pts[0];
    var b = pts[pts.length - 1];
    var span = Math.hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y);
    var box = bboxOf(pts);
    var tol = Math.max(1e-6, Math.min(box.w, box.h) * 0.02);
    if (span <= tol) return pts.slice(0, pts.length - 1);
    return pts;
  }

  /* 识别几何形状（仅处理闭合形状） */
  function matchShape(pts, box) {
    if (!box) return null;
    var close = closedness(pts, box);
    var round = roundness(pts);
    var aspect = box.h > 0 ? box.w / box.h : 1;

    /* 开放笔画不属于闭合形状（closedness 越小越闭合） */
    if (close >= 0.34) return null;

    pts = dropDuplicateEnd(pts);
    /* 用 RDP 把曲线简化成多边形顶点：直角会形成一个顶点，
       圆形只会留下几个近似点。 */
    var diag = Math.hypot(box.w, box.h);
    var tol = Math.max(1.5, diag * 0.06);
    var poly = simplify(pts, tol);
    /* 去掉重复的收笔点 */
    if (poly.length > 2) {
      var f0 = poly[0], fl = poly[poly.length - 1];
      if (Math.hypot(f0.x - fl.x, f0.y - fl.y) < diag * 0.06) poly.pop();
    }
    var nv = poly.length;

    if (nv === 3) {
      /* 三角形：三个顶点，且各边长度相近（不像细长箭头） */
      var lens = [];
      for (var i = 0; i < 3; i++) {
        var a = poly[i], b = poly[(i + 1) % 3];
        lens.push(Math.hypot(a.x - b.x, a.y - b.y));
      }
      var minL = Math.min(lens[0], lens[1], lens[2]);
      var maxL = Math.max(lens[0], lens[1], lens[2]);
      if (maxL > 0 && minL / maxL > 0.35) return { kind: 'triangle' };
      return null;
    }

    if (nv === 4) {
      /* 矩形：四个顶点且接近直角 */
      var allRight = true;
      for (var k = 0; k < 4; k++) {
        var v1 = poly[(k - 1 + 4) % 4], v2 = poly[k], v3 = poly[(k + 1) % 4];
        var e1x = v1.x - v2.x, e1y = v1.y - v2.y;
        var e2x = v3.x - v2.x, e2y = v3.y - v2.y;
        var l1 = Math.hypot(e1x, e1y), l2 = Math.hypot(e2x, e2y);
        if (l1 < 1e-6 || l2 < 1e-6) { allRight = false; break; }
        var cos = (e1x * e2x + e1y * e2y) / (l1 * l2);
        var ang = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
        if (ang < 70 || ang > 110) { allRight = false; break; }
      }
      if (allRight) return { kind: 'rect' };
      return null;
    }

    /* 顶点很多、圆度好 → 椭圆 */
    if (nv >= 5 && round.ratio > 3.0 && round.spread < 0.32 && aspect > 0.6 && aspect < 1.7) {
      return { kind: 'ellipse' };
    }
    return null;
  }

  /* ---------- 对外接口 ---------- */

  var handwriting = (App.handwriting = {});

  /* 识别笔迹：返回 {type:'shape'|'text', ...} 或 null */
  handwriting.recognize = function (rawPts) {
    if (!rawPts || rawPts.length < 2) return null;
    var pts = rawPts.map(function (p) {
      return { x: p.x, y: p.y };
    });
    var box = bboxOf(pts);
    if (!box) return null;

    var sampled = resample(pts, 64);
    var close = closedness(sampled, box);

    /* closedness 越小越闭合（首尾距离越近） */
    var isClosed = close < 0.34;

    if (isClosed) {
      /* 闭合形状：圆 / 矩形 / 三角形意图明确，优先当形状 */
      var shape2 = matchShape(sampled, box);
      if (shape2) {
        return { type: 'shape', kind: shape2.kind, box: box };
      }
      /* 其余闭合笔画：可能是手写的 0 / O，再当字符 */
      var ch2 = matchChar(sampled, box);
      if (ch2) {
        return { type: 'text', char: ch2.char, box: box };
      }
      return null;
    }

    /* 开放笔画：如果很直（近乎一条直线）就当直线，
       直线意图比字符更明确，不应该被判成 I / T 等字符。 */
    if (sampled.length >= 2 && straightness(sampled) < 0.10) {
      return { type: 'shape', kind: 'line', box: box };
    }
    /* 否则当字符（数字 / 字母） */
    var ch = matchChar(sampled, box);
    if (ch) {
      return { type: 'text', char: ch.char, box: box };
    }
    return null;
  };

  /* 调试接口：暴露形状检测的中间结果 */
  handwriting.debugShape = function (rawPts) {
    var pts = rawPts.map(function (p) { return { x: p.x, y: p.y }; });
    var box = bboxOf(pts);
    var sampled = resample(pts, 64);
    var close = closedness(sampled, box);
    var trimmed = dropDuplicateEnd(sampled);
    var corners = findCorners(trimmed, true);
    var angles = corners.map(function (c, i) { return Math.round(cornerAngle(corners, i)); });
    var round = roundness(trimmed);
    return {
      close: Math.round(close * 1000) / 1000,
      len: sampled.length,
      trimmedLen: trimmed.length,
      corners: corners.length,
      angles: angles,
      roundRatio: Math.round(round.ratio * 100) / 100,
      roundSpread: Math.round(round.spread * 1000) / 1000,
      shape: matchShape(sampled, box)
    };
  };

  /* 调试接口：返回候选字符与分数 */
  handwriting.debug = function (rawPts) {
    var pts = rawPts.map(function (p) { return { x: p.x, y: p.y }; });
    var box = bboxOf(pts);
    var sampled = resample(pts, 64);
    var sf = strokeFeatures(sampled, box);
    var scored = matchRefStroke(sampled) || [];
    var list = scored.slice(0, 8).map(function (x) {
      return { char: x.char, score: Math.round(x.score * 1000) / 1000, dist: Math.round(x.dist * 1000) / 1000 };
    });
    return {
      box: box,
      closed: closedness(sampled, box) < 0.34,
      aspect: Math.round(sf.aspect * 100) / 100,
      gx: Math.round(sf.leftFrac * 100) / 100,
      gy: Math.round(sf.topFrac * 100) / 100,
      top: list
    };
  };

  /* 把识别结果转成一个标准元素（未识别时返回 null） */
  handwriting.toElement = function (rawPts, opts) {
    var rec = handwriting.recognize(rawPts);
    if (!rec) return null;
    var o = opts || {};
    var color = o.color || '#7C3AED';
    var width = o.width || 4;
    var box = rec.box;

    if (rec.type === 'shape') {
      var props = {
        kind: rec.kind,
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        fill: 'none',
        stroke: color,
        strokeWidth: Math.max(2, Math.min(width, 8))
      };
      if (rec.kind === 'line') {
        /* 直线保留方向：终点相对起点的有向宽高 */
        var a = rawPts[0];
        var b = rawPts[rawPts.length - 1];
        props.x = a.x;
        props.y = a.y;
        props.w = b.x - a.x;
        props.h = b.y - a.y;
      }
      return App.model.create('shape', props);
    }

    /* 文本：用字形高度反推字号，让字看起来与手写大小一致 */
    var fontSize = Math.max(12, Math.round(box.h / 0.72));
    return App.model.create('text', {
      x: box.x,
      y: box.y,
      w: Math.max(box.w, fontSize * 0.6),
      h: Math.max(box.h, fontSize * 1.2),
      text: rec.char,
      fontSize: fontSize,
      color: color
    });
  };

  /* 供测试与调试：字符模板是否可用 */
  handwriting.hasTemplates = function () {
    return !!buildTemplates();
  };
})(window);
