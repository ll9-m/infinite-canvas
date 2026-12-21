/* interaction.js — 命中测试、选择、拖拽、缩放手柄、吸附参考线、等间距分布 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var interaction = (App.interaction = {});

  var SNAP_THRESHOLD_PX = 6;
  var HANDLE_HIT_PX = 8;

  /* ---------- 命中测试 ---------- */

  /* 线条类对象（笔迹 / 连线 / 直线形状）改用包围盒判定：
     指针落在对象框内即可选中并拖动，不再要求精确压在线条上 */
  function inBox(x, y, box, pad) {
    if (!box) return false;
    var p = pad || 0;
    return x >= box.x - p && x <= box.x + box.w + p &&
      y >= box.y - p && y <= box.y + box.h + p;
  }

  function hitShape(el, wx, wy) {
    var x = Math.min(el.x, el.x + el.w);
    var y = Math.min(el.y, el.y + el.h);
    var w = Math.abs(el.w);
    var h = Math.abs(el.h);
    switch (el.kind) {
      case 'line':
        return inBox(wx, wy, { x: x, y: y, w: w, h: h }, 2);
      case 'ellipse': {
        var rx = w / 2;
        var ry = h / 2;
        if (rx <= 0 || ry <= 0) return false;
        var nx = (wx - (x + rx)) / rx;
        var ny = (wy - (y + ry)) / ry;
        return nx * nx + ny * ny <= 1;
      }
      case 'triangle': {
        var pts = [
          [x + w / 2, y],
          [x + w, y + h],
          [x, y + h]
        ];
        return pointInTriangle(wx, wy, pts);
      }
      case 'diamond': {
        var cx = x + w / 2;
        var cy = y + h / 2;
        return Math.abs(wx - cx) / (w / 2) + Math.abs(wy - cy) / (h / 2) <= 1;
      }
      case 'path': {
        var ppts = el.points || [];
        if (ppts.length < 3) return false;
        var inside = false;
        for (var i = 0, j = ppts.length - 1; i < ppts.length; j = i++) {
          var xi = ppts[i].x, yi = ppts[i].y, xj = ppts[j].x, yj = ppts[j].y;
          if ((yi > wy) !== (yj > wy) && wx < ((xj - xi) * (wy - yi)) / (yj - yi + 1e-9) + xi) {
            inside = !inside;
          }
        }
        return inside;
      }
      case 'rect':
      default:
        return wx >= x && wx <= x + w && wy >= y && wy <= y + h;
    }
  }

  function pointInTriangle(px, py, pts) {
    function sign(ax, ay, bx, by, cx, cy) {
      return (ax - cx) * (by - cy) - (bx - cx) * (ay - cy);
    }
    var d1 = sign(px, py, pts[0][0], pts[0][1], pts[1][0], pts[1][1]);
    var d2 = sign(px, py, pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
    var d3 = sign(px, py, pts[2][0], pts[2][1], pts[0][0], pts[0][1]);
    var hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    var hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
  }

  /* 命中优先级：text/note/mindNode > shape > connector > ink */
  var PRIORITY = { text: 5, note: 5, mindNode: 5, shape: 4, image: 3, connector: 2, ink: 1 };

  interaction.hitTest = function (wx, wy) {
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    if (!page) return null;
    var tol = 6 / App.viewport.scale;
    /* 按图层顺序遍历：上层（层号大）的对象优先被命中 */
    var elements = App.model.sortedElements(page);
    var best = null;
    var bestScore = -1;

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var hit = false;
      /* 旋转过的对象：先把世界坐标换算到对象自身坐标再判断 */
      var lp = App.model.toLocal(el, wx, wy);
      switch (el.type) {
        case 'ink':
          hit = inBox(lp.x, lp.y, App.model.geomBounds(el), tol);
          break;
        case 'shape':
          hit = hitShape(el, lp.x, lp.y);
          break;
        case 'connector': {
          var p = App.render.connectorEndpoints(el, page);
          hit = inBox(lp.x, lp.y, {
            x: Math.min(p.x1, p.x2),
            y: Math.min(p.y1, p.y2),
            w: Math.abs(p.x2 - p.x1),
            h: Math.abs(p.y2 - p.y1)
          }, Math.max(tol, 2));
          break;
        }
        case 'image':
          hit = lp.x >= el.x && lp.x <= el.x + el.w && lp.y >= el.y && lp.y <= el.y + el.h;
          break;
        case 'text':
        case 'note':
        case 'mindNode':
          hit = lp.x >= el.x && lp.x <= el.x + el.w && lp.y >= el.y && lp.y <= el.y + el.h;
          break;
        default:
          hit = false;
      }
      if (!hit) continue;
      var score = (PRIORITY[el.type] || 0) + i * 0.001;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  };

  /* 命中缩放手柄（屏幕坐标） */
  interaction.hitHandle = function (sx, sy) {
    /* 旋转手柄优先 */
    var rot = App.render.overlay.rotate;
    if (rot) {
      var rp = App.viewport.toScreen(rot.x, rot.y);
      if (Math.abs(sx - rp.x) <= HANDLE_HIT_PX && Math.abs(sy - rp.y) <= HANDLE_HIT_PX) {
        return 'rotate';
      }
    }
    var handles = App.render.overlay.handles;
    if (!handles || !handles.length) return null;
    for (var i = 0; i < handles.length; i++) {
      var h = handles[i];
      var p = App.viewport.toScreen(h.x, h.y);
      if (Math.abs(sx - p.x) <= HANDLE_HIT_PX && Math.abs(sy - p.y) <= HANDLE_HIT_PX) {
        return h.id;
      }
    }
    return null;
  };

  /* ---------- 选择 ---------- */

  interaction.select = function (ids, additive, fromDraw) {
    var state = App.state;
    state.selectionFromDraw = !!fromDraw;

    /* 组合：点击组内任一成员即选中整组 */
    if (state.group && state.group.length && !additive) {
      var member = false;
      ids.forEach(function (id) {
        if (state.group.indexOf(id) >= 0) member = true;
      });
      if (member) {
        state.selection = state.group.slice();
        App.onSelectionChanged();
        return;
      }
    }

    if (!additive) {
      state.selection = ids.slice();
    } else {
      var next = state.selection.slice();
      ids.forEach(function (id) {
        var idx = next.indexOf(id);
        if (idx >= 0) next.splice(idx, 1);
        else next.push(id);
      });
      state.selection = next;
    }
    /* 选中集合不再是整组时解散组合 */
    if (state.group && state.group.length) {
      var all = state.group.every(function (id) {
        return state.selection.indexOf(id) >= 0;
      });
      if (!all) state.group = null;
    }
    App.onSelectionChanged();
  };

  interaction.clearSelection = function () {
    App.state.selectionFromDraw = false;
    if (!App.state.selection.length) return;
    App.state.selection = [];
    App.onSelectionChanged();
  };

  /* ---------- 组合 ---------- */

  /* 把当前选中的多个对象冻结成一组：之后整体移动 / 缩放 / 旋转 */
  interaction.group = function () {
    var ids = App.state.selection.slice();
    if (ids.length < 2) {
      App.toast('至少选中两个对象才能组合');
      return false;
    }
    App.state.group = ids;
    App.onSelectionChanged();
    if (App.syncInspector) App.syncInspector(true);
    App.toast('已组合 ' + ids.length + ' 个对象');
    return true;
  };

  interaction.ungroup = function () {
    if (!App.state.group) return false;
    App.state.group = null;
    App.onSelectionChanged();
    if (App.syncInspector) App.syncInspector(true);
    App.toast('已取消组合');
    return true;
  };

  interaction.isGrouped = function () {
    return !!(App.state.group && App.state.group.length);
  };

  /* 命中锚点（锚点编辑模式），返回索引，-1 表示没命中 */
  interaction.hitAnchor = function (sx, sy) {
    var anchors = App.render.overlay.anchors;
    if (!anchors || !anchors.length) return -1;
    for (var i = 0; i < anchors.length; i++) {
      var p = App.viewport.toScreen(anchors[i].x, anchors[i].y);
      if (Math.abs(sx - p.x) <= 9 && Math.abs(sy - p.y) <= 9) return i;
    }
    return -1;
  };

  /* ---------- 吸附 ---------- */

  function collectSnapTargets(page, excludeIds) {
    var targets = { x: [], y: [] };
    page.elements.forEach(function (el) {
      if (excludeIds.indexOf(el.id) >= 0) return;
      var b = App.model.bounds(el);
      if (!b) return;
      targets.x.push(b.x, b.x + b.w / 2, b.x + b.w);
      targets.y.push(b.y, b.y + b.h / 2, b.y + b.h);
    });
    return targets;
  }

  /* 返回 { dx, dy, guides } —— 世界坐标下的吸附修正 */
  interaction.computeSnap = function (movingBox, excludeIds, enabled) {
    var empty = { dx: 0, dy: 0, guides: [] };
    if (!enabled) return empty;
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    if (!page) return empty;

    var threshold = SNAP_THRESHOLD_PX / App.viewport.scale;
    var targets = collectSnapTargets(page, excludeIds);

    var movingXs = [movingBox.x, movingBox.x + movingBox.w / 2, movingBox.x + movingBox.w];
    var movingYs = [movingBox.y, movingBox.y + movingBox.h / 2, movingBox.y + movingBox.h];

    var bestX = null;
    var bestY = null;

    targets.x.forEach(function (tx) {
      movingXs.forEach(function (mx) {
        var d = tx - mx;
        if (Math.abs(d) <= threshold && (bestX === null || Math.abs(d) < Math.abs(bestX.d))) {
          bestX = { d: d, pos: tx };
        }
      });
    });
    targets.y.forEach(function (ty) {
      movingYs.forEach(function (my) {
        var d = ty - my;
        if (Math.abs(d) <= threshold && (bestY === null || Math.abs(d) < Math.abs(bestY.d))) {
          bestY = { d: d, pos: ty };
        }
      });
    });

    var guides = [];
    var dx = 0;
    var dy = 0;
    if (bestX) {
      dx = bestX.d;
      guides.push({
        axis: 'x',
        pos: bestX.pos,
        from: Math.min(movingBox.y + dy, bestX.pos),
        to: Math.max(movingBox.y + movingBox.h + dy, bestX.pos)
      });
    }
    if (bestY) {
      dy = bestY.d;
      guides.push({
        axis: 'y',
        pos: bestY.pos,
        from: Math.min(movingBox.x + dx, bestY.pos),
        to: Math.max(movingBox.x + movingBox.w + dx, bestY.pos)
      });
    }
    return { dx: dx, dy: dy, guides: guides };
  };

  /* ---------- 等间距分布 ---------- */

  interaction.distribute = function (ids, mode) {
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    if (!page) return null;
    var items = ids
      .map(function (id) {
        var el = App.model.findInPage(page, id);
        if (!el) return null;
        /* 吸附在对象上的连线由两端对象决定位置，不参与分布 */
        if (el.type === 'connector' && (el.fromId || el.toId)) return null;
        var b = App.model.bounds(el);
        return b ? { id: id, el: el, b: b } : null;
      })
      .filter(Boolean);

    if (items.length < 3) return null;

    /* 沿某轴平移：笔迹要动点列、自由连线要动两端，
       直接写 el.x / el.y 对它们无效（还会留下无用的脏字段） */
    function shiftAxis(it, axis, delta) {
      if (!delta) return;
      interaction.translateElement(it.el, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0);
    }

    /* 沿某轴等间距：
       先求该轴上的整体跨度与元素总尺寸。
       - 若总尺寸 ≤ 跨度：保持首尾贴合，等分间隙（间隙相等且端点不变）。
       - 若总尺寸 > 跨度（元素在该轴上重叠）：间隙取 0，自最小位置依次排列，
         保证元素不重叠且不出现负间隙导致的塌缩。 */
    function distributeAxis(axis) {
      var lead = axis === 'x' ? 'x' : 'y';
      var size = axis === 'x' ? 'w' : 'h';
      var sorted = items.slice().sort(function (a, b) {
        return a.b[lead] - b.b[lead];
      });

      var minLead = sorted[0].b[lead];
      var maxEnd = minLead;
      var total = 0;
      sorted.forEach(function (it) {
        maxEnd = Math.max(maxEnd, it.b[lead] + it.b[size]);
        total += it.b[size];
      });

      var span = maxEnd - minLead;
      var gap = total <= span ? (span - total) / (sorted.length - 1) : 0;
      var cursor = minLead;

      sorted.forEach(function (it) {
        shiftAxis(it, axis, cursor - it.b[lead]);
        cursor += it.b[size] + gap;
      });
    }

    if (mode === 'h' || mode === 'grid') distributeAxis('x');
    if (mode === 'v' || mode === 'grid') distributeAxis('y');

    /* 网格对齐：统一左上角基准线与统一宽高（笔迹 / 连线没有宽高字段，只对齐左上角） */
    if (mode === 'grid') {
      var gridItems = items.slice().sort(function (a, b) {
        return a.b.y - b.b.y || a.b.x - b.b.x;
      });
      var baseX = gridItems[0].b.x;
      var baseY = gridItems[0].b.y;
      var maxW = gridItems.reduce(function (m, it) {
        return Math.max(m, it.b.w);
      }, 0);
      var maxH = gridItems.reduce(function (m, it) {
        return Math.max(m, it.b.h);
      }, 0);
      gridItems.forEach(function (it) {
        shiftAxis(it, 'x', baseX - it.b.x);
        shiftAxis(it, 'y', baseY - it.b.y);
        if (typeof it.el.w === 'number' && typeof it.el.h === 'number') {
          it.el.w = maxW;
          it.el.h = maxH;
        }
      });
    }

    return true;
  };

  /* ---------- 缩放（8 手柄） ---------- */

  interaction.computeResize = function (handleId, startBox, wx, wy) {
    var box = {
      x: startBox.x,
      y: startBox.y,
      w: startBox.w,
      h: startBox.h
    };
    var minSize = 8;
    var fixedRight = startBox.x + startBox.w;
    var fixedBottom = startBox.y + startBox.h;

    switch (handleId) {
      case 'e':
        box.w = Math.max(minSize, wx - startBox.x);
        break;
      case 'w':
        box.w = Math.max(minSize, fixedRight - wx);
        box.x = fixedRight - box.w;
        break;
      case 's':
        box.h = Math.max(minSize, wy - startBox.y);
        break;
      case 'n':
        box.h = Math.max(minSize, fixedBottom - wy);
        box.y = fixedBottom - box.h;
        break;
      case 'ne':
        box.w = Math.max(minSize, wx - startBox.x);
        box.h = Math.max(minSize, wy - startBox.y);
        break;
      case 'nw':
        box.w = Math.max(minSize, fixedRight - wx);
        box.h = Math.max(minSize, fixedBottom - wy);
        box.x = fixedRight - box.w;
        box.y = fixedBottom - box.h;
        break;
      case 'se':
        box.w = Math.max(minSize, wx - startBox.x);
        box.h = Math.max(minSize, wy - startBox.y);
        break;
      case 'sw':
        box.w = Math.max(minSize, fixedRight - wx);
        box.h = Math.max(minSize, wy - startBox.y);
        box.x = fixedRight - box.w;
        break;
      default:
        break;
    }
    return box;
  };

  /* ---------- 几何操作（供命令调用） ---------- */

  interaction.translateElement = function (el, dx, dy) {
    if (!el) return;
    if (el.type === 'ink') {
      el.points.forEach(function (p) {
        p.x += dx;
        p.y += dy;
      });
    } else if (el.type === 'connector') {
      if (!el.fromId && !el.toId) {
        el.x1 += dx;
        el.y1 += dy;
        el.x2 += dx;
        el.y2 += dy;
      }
    } else {
      el.x += dx;
      el.y += dy;
    }
  };

  interaction.SNAP_THRESHOLD_PX = SNAP_THRESHOLD_PX;
})(window);
