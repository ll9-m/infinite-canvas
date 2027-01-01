/* elements.js — 元素生命周期：创建 / 修改 / 删除、思维导图、剪贴板、撤销重做 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* 是否在绘制完成后自动选中对象（设置 → 选中与显示） */
  App.shouldAutoSelect = function (tool) {
    if (!App.settings || !App.settings.get) return true;
    if (!App.settings.get('autoSelect')) return false;
    var map = App.settings.get('autoSelectTools');
    var t = tool || App.state.activeTool;
    if (!map) return true;
    return map[t] !== false;
  };

  App.addElement = function (element) {
    var page = App.currentPage();
    if (!page) return;
    /* 归一化：角度字段始终存在 */
    if (element.angle === undefined || element.angle === null) element.angle = 0;
    App.history.execute({
      label: '添加对象',
      apply: function () {
        page.elements.push(element);
      },
      revert: function () {
        var idx = page.elements.indexOf(element);
        if (idx >= 0) page.elements.splice(idx, 1);
      }
    });
    /* 绘制完成后是否自动选中：可在设置里按工具控制 */
    if (App.shouldAutoSelect()) App.interaction.select([element.id], false, true);
    App.onDocumentChanged();
  };

  /* 计算一次删除 /剪切的连带影响：连着被删对象的连线一并删除（否则会留下指向
     不存在对象的悬空连线）；父节点被删的思维导图节点变回根节点。删除与剪切共用。 */
  function collectRemoval(page, ids) {
    var removed = ids.map(function (id) {
      var index = App.model.indexOf(page, id);
      return { id: id, index: index, el: page.elements[index] };
    }).filter(function (r) {
      return r.index >= 0;
    });
    var removedIds = removed.map(function (r) { return r.id; });
    page.elements.forEach(function (e) {
      if (e.type !== 'connector') return;
      var attached = (e.fromId && removedIds.indexOf(e.fromId) >= 0) ||
        (e.toId && removedIds.indexOf(e.toId) >= 0);
      if (attached && removedIds.indexOf(e.id) < 0) {
        removed.push({ id: e.id, index: page.elements.indexOf(e), el: e });
        removedIds.push(e.id);
      }
    });
    var orphans = page.elements.filter(function (e) {
      return e.type === 'mindNode' && e.parentId && removedIds.indexOf(e.parentId) >= 0;
    }).map(function (e) {
      return { el: e, parentId: e.parentId, level: e.level || 0 };
    });
    return { removed: removed, orphans: orphans };
  }

  /* 从页面移除 / 按原层级还原一组对象（撤销后叠放顺序不变） */
  function removalCommands(page, set) {
    return {
      apply: function () {
        set.removed.forEach(function (r) {
          var idx = page.elements.indexOf(r.el);
          if (idx >= 0) page.elements.splice(idx, 1);
        });
        set.orphans.forEach(function (o) {
          o.el.parentId = null;
          o.el.level = 0;
        });
      },
      revert: function () {
        set.removed
          .slice()
          .sort(function (a, b) {
            return a.index - b.index;
          })
          .forEach(function (r) {
            page.elements.splice(Math.min(r.index, page.elements.length), 0, r.el);
          });
        set.orphans.forEach(function (o) {
          o.el.parentId = o.parentId;
          o.el.level = o.level;
        });
      }
    };
  }

  App.deleteSelection = function () {
    var page = App.currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) return;

    var set = collectRemoval(page, ids);
    var ops = removalCommands(page, set);
    App.history.execute({
      label: '删除对象',
      apply: ops.apply,
      revert: ops.revert
    });

    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已删除 ' + set.removed.length + ' 个对象');
  };

  /* 位置快照（用于拖拽/缩放撤销） */
  App.capturePositions = function (ids) {
    var page = App.currentPage();
    var map = {};
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (!e) return;
      map[id] = {
        x: e.x,
        y: e.y,
        w: e.w,
        h: e.h,
        points: e.type === 'ink' ? e.points.map(function (p) {
          return { x: p.x, y: p.y };
        }) : null,
        pathPoints: (e.type === 'shape' && e.kind === 'path' && e.points) ? e.points.map(function (p) {
          return { x: p.x, y: p.y };
        }) : null,
        x1: e.x1,
        y1: e.y1,
        x2: e.x2,
        y2: e.y2,
        angle: e.angle || 0,
        layer: e.layer || 0
      };
    });
    return map;
  };

  /* 两份位置快照是否完全一致 */
  function positionsEqual(a, b) {
    if (!a || !b) return false;
    var keys = Object.keys(a);
    for (var i = 0; i < keys.length; i++) {
      var va = a[keys[i]];
      var vb = b[keys[i]];
      if (va === vb) continue;
      if (va && vb && typeof va === 'object' && typeof vb === 'object') {
        if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
        continue;
      }
      return false;
    }
    return true;
  }

  App.restorePositions = function (ids, snapshot) {
    var page = App.currentPage();
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      var s = snapshot[id];
      if (!e || !s) return;
      if (s.points) {
        e.points = s.points.map(function (p) {
          return { x: p.x, y: p.y };
        });
      }
      if (s.pathPoints && e.points) {
        e.points = s.pathPoints.map(function (p) {
          return { x: p.x, y: p.y };
        });
      }
      if (e.type !== 'ink') {
        e.x = s.x;
        e.y = s.y;
        if (e.w !== undefined) e.w = s.w;
        if (e.h !== undefined) e.h = s.h;
      }
      if (e.type === 'connector' && !e.fromId && !e.toId) {
        e.x1 = s.x1;
        e.y1 = s.y1;
        e.x2 = s.x2;
        e.y2 = s.y2;
      }
      e.angle = s.angle || 0;
      if (s.layer !== undefined) e.layer = s.layer;
    });
  };

  /* 吸附连线的端点由两端对象决定，元素上的 x1..y2 一直没人维护（默认 0,0）。
     把解析出的端点写回元素，包围盒、选中框、吸附参考线、缩略图与导出
     才拿得到真实位置，而不是画在原点。 */
  App.syncConnectorEndpoints = function () {
    var doc = App.state && App.state.doc;
    if (!doc || !App.render || !App.render.connectorEndpoints) return;
    doc.pages.forEach(function (page) {
      page.elements.forEach(function (el) {
        if (el.type !== 'connector' || (!el.fromId && !el.toId)) return;
        var p = App.render.connectorEndpoints(el, page);
        el.x1 = p.x1;
        el.y1 = p.y1;
        el.x2 = p.x2;
        el.y2 = p.y2;
      });
    });
  };

  /* ---------- 锚点编辑（拖锚点改形状） ---------- */

  /* 路径形状的包围盒由锚点决定 */
  App.syncPathBounds = function (el) {
    if (!el || !el.points || !el.points.length) return;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    el.points.forEach(function (p) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    });
    el.x = minX;
    el.y = minY;
    el.w = maxX - minX;
    el.h = maxY - minY;
  };

  /* 进入锚点编辑：把矩形 / 三角形 / 菱形转成自由路径 */
  App.editAnchors = function (id) {
    var page = App.currentPage();
    var el = App.model.findInPage(page, id);
    if (!el || el.type !== 'shape') return false;

    var pts = null;
    if (el.kind === 'path' && el.points) {
      pts = el.points.map(function (p) { return { x: p.x, y: p.y }; });
    } else if (el.kind === 'rect') {
      pts = [
        { x: el.x, y: el.y },
        { x: el.x + el.w, y: el.y },
        { x: el.x + el.w, y: el.y + el.h },
        { x: el.x, y: el.y + el.h }
      ];
    } else if (el.kind === 'triangle') {
      pts = [
        { x: el.x + el.w / 2, y: el.y },
        { x: el.x + el.w, y: el.y + el.h },
        { x: el.x, y: el.y + el.h }
      ];
    } else if (el.kind === 'diamond') {
      pts = [
        { x: el.x + el.w / 2, y: el.y },
        { x: el.x + el.w, y: el.y + el.h / 2 },
        { x: el.x + el.w / 2, y: el.y + el.h },
        { x: el.x, y: el.y + el.h / 2 }
      ];
    } else {
      App.toast('该形状暂不支持锚点编辑（可用矩形 / 三角形 / 菱形）', true);
      return false;
    }

    el.kind = 'path';
    el.points = pts;
    App.syncPathBounds(el);
    App.state.anchorEdit = id;
    App.onDocumentChanged();
    if (App.syncInspector) App.syncInspector(true);
    App.toast('已进入锚点编辑：拖动圆点改变形状，Esc 退出');
    return true;
  };

  App.exitAnchorEdit = function () {
    if (!App.state.anchorEdit) return false;
    App.state.anchorEdit = null;
    App.onDocumentChanged();
    if (App.syncInspector) App.syncInspector(true);
    App.toast('已退出锚点编辑');
    return true;
  };

  /* 绕中心旋转一组对象：位置绕中心转，角度同步增加 */
  App.rotatePositions = function (ids, center, deg) {
    var page = App.currentPage();
    var rad = deg * Math.PI / 180;
    var cos = Math.cos(rad);
    var sin = Math.sin(rad);
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (!e || !App.model.canRotate(e)) return;
      var g = App.model.geomBounds(e);
      if (!g) return;
      var cx = g.x + g.w / 2;
      var cy = g.y + g.h / 2;
      var dx = cx - center.x;
      var dy = cy - center.y;
      var nx = center.x + dx * cos - dy * sin;
      var ny = center.y + dx * sin + dy * cos;
      App.interaction.translateElement(e, nx - cx, ny - cy);
      e.angle = (((e.angle || 0) + deg) % 360 + 360) % 360;
    });
  };

  /* 直接设置旋转角度（属性面板输入） */
  App.setRotation = function (ids, deg) {
    var page = App.currentPage();
    var origin = App.capturePositions(ids);
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (!e || !App.model.canRotate(e)) return;
      e.angle = ((deg % 360) + 360) % 360;
    });
    var final = App.capturePositions(ids);
    App.history.execute({
      label: '旋转对象',
      apply: function () {
        App.restorePositions(ids, final);
      },
      revert: function () {
        App.restorePositions(ids, origin);
      }
    });
    App.onDocumentChanged();
  };

  /* 旋转提交（拖拽旋转手柄结束时） */
  App.commitRotate = function (ids, origin) {
    var final = App.capturePositions(ids);
    var changed = false;
    ids.forEach(function (id) {
      var o = origin[id];
      var f = final[id];
      if (o && f && Math.abs((o.angle || 0) - (f.angle || 0)) > 0.001) changed = true;
    });
    if (!changed) return;
    App.history.execute({
      label: '旋转对象',
      apply: function () {
        App.restorePositions(ids, final);
      },
      revert: function () {
        App.restorePositions(ids, origin);
      }
    });
    App.onDocumentChanged();
  };

  App.translatePositions = function (ids, dx, dy) {
    var page = App.currentPage();
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (e) App.interaction.translateElement(e, dx, dy);
    });
  };

  App.commitMove = function (ids, origin) {
    var final = App.capturePositions(ids);
    /* 只是点了一下手柄 / 拖回原位：没有实际变化就不该占一格撤销步 */
    if (positionsEqual(origin, final)) return;
    App.history.execute({
      label: '移动对象',
      apply: function () {
        App.restorePositions(ids, final);
      },
      revert: function () {
        App.restorePositions(ids, origin);
      }
    });
    App.onDocumentChanged();
  };

  App.applyResize = function (ids, origin, newBox) {
    var page = App.currentPage();
    var originBox = origin.box;
    if (!originBox || !originBox.w || !originBox.h) return;
    var sx = newBox.w / originBox.w;
    var sy = newBox.h / originBox.h;

    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      var o = origin.positions[id];
      if (!e || !o) return;

      if (e.type === 'ink') {
        e.points = o.points.map(function (p) {
          return {
            x: newBox.x + (p.x - originBox.x) * sx,
            y: newBox.y + (p.y - originBox.y) * sy
          };
        });
        return;
      }
      if (e.type === 'connector') {
        /* 吸附在对象上的连线位置由两端对象决定，这里只动自由连线 */
        if (!e.fromId && !e.toId) {
          e.x1 = newBox.x + (o.x1 - originBox.x) * sx;
          e.y1 = newBox.y + (o.y1 - originBox.y) * sy;
          e.x2 = newBox.x + (o.x2 - originBox.x) * sx;
          e.y2 = newBox.y + (o.y2 - originBox.y) * sy;
        }
        return;
      }
      /* 锚点编辑过的形状按绝对坐标 points 绘制：缩放要映射每个锚点 */
      if (e.type === 'shape' && e.kind === 'path' && o.pathPoints && e.points) {
        e.points = o.pathPoints.map(function (p) {
          return {
            x: newBox.x + (p.x - originBox.x) * sx,
            y: newBox.y + (p.y - originBox.y) * sy
          };
        });
        App.syncPathBounds(e);
        return;
      }
      e.x = newBox.x + (o.x - originBox.x) * sx;
      e.y = newBox.y + (o.y - originBox.y) * sy;
      /* 直线的 w/h 带符号表示方向（右上 → 左下为负），缩放时保留符号，
         否则负值会被最小尺寸夹成 8，整条线塌成一个小点 */
      var keepSign = e.type === 'shape' && e.kind === 'line';
      var ow = typeof o.w === 'number' ? o.w : 0;
      var oh = typeof o.h === 'number' ? o.h : 0;
      e.w = Math.max(8, Math.abs(ow) * sx) * (keepSign && ow < 0 ? -1 : 1);
      e.h = Math.max(8, Math.abs(oh) * sy) * (keepSign && oh < 0 ? -1 : 1);
    });
  };

  App.commitResize = function (ids, origin) {
    var final = App.capturePositions(ids);
    if (positionsEqual(origin.positions, final)) return;
    App.history.execute({
      label: '缩放对象',
      apply: function () {
        App.restorePositions(ids, final);
      },
      revert: function () {
        App.restorePositions(ids, origin.positions);
      }
    });
    App.onDocumentChanged();
  };

  App.nudgeSelection = function (dx, dy) {
    var ids = App.state.selection.slice();
    if (!ids.length) return;
    var origin = App.capturePositions(ids);
    App.translatePositions(ids, dx, dy);
    App.commitMove(ids, origin);
  };


  /* ---------- 创建元素 ---------- */

  App.createTextAt = function (wx, wy) {
    var el = App.model.create('text', {
      x: wx,
      y: wy,
      w: 240,
      h: 40,
      text: '',
      fontSize: 20
    });
    App.addElement(el);
    App.editElement(el.id);
  };

  App.createNoteAt = function (wx, wy) {
    var note = App.model.create('note', {
      x: wx - 95,
      y: wy - 75,
      w: 190,
      h: 150,
      text: '',
      bg: '#F5D76E'
    });
    App.addElement(note);
    App.editElement(note.id);
  };


  /* ---------- 思维导图：父子 / 兄弟关系 ---------- */

  /* 计算某节点的子节点（按创建顺序） */
  App.mindChildren = function (page, nodeId) {
    if (!page) return [];
    return page.elements.filter(function (e) {
      return e.type === 'mindNode' && e.parentId === nodeId;
    });
  };

  /* 计算某节点的父节点 */
  App.mindParent = function (page, nodeId) {
    if (!page) return null;
    var node = App.model.findInPage(page, nodeId);
    if (!node || !node.parentId) return null;
    return App.model.findInPage(page, node.parentId);
  };

  /* 为父节点找到下一个可用位置（垂直排布兄弟节点） */
  function nextChildSlot(page, parent) {
    var children = App.mindChildren(page, parent.id);
    if (!children.length) {
      return { x: parent.x + parent.w + 60, y: parent.y };
    }
    /* 兄弟节点自上而下排列，最后一个之下继续 */
    var last = children[children.length - 1];
    return { x: parent.x + parent.w + 60, y: last.y + last.h + 24 };
  }

  /* 一次操作加入多个对象（如「节点 + 连线」）：只占一条撤销记录 */
  function addAsOne(elements, selectId, label) {
    var page = App.currentPage();
    if (!page) return;
    elements.forEach(function (el) {
      if (el.angle === undefined || el.angle === null) el.angle = 0;
    });
    App.history.execute({
      label: label || '添加对象',
      apply: function () {
        elements.forEach(function (el) {
          page.elements.push(el);
        });
      },
      revert: function () {
        elements.forEach(function (el) {
          var idx = page.elements.indexOf(el);
          if (idx >= 0) page.elements.splice(idx, 1);
        });
      }
    });
    /* 添加完成后选中的是新节点（而不是随之而来的连线），属性面板才显示节点 */
    if (selectId && App.shouldAutoSelect()) App.interaction.select([selectId], false, true);
    App.onDocumentChanged();
  }

  /* 在指定父节点下创建子节点 */
  App.createMindChild = function (parentId) {
    var page = App.currentPage();
    if (!page) return null;
    var parent = App.model.findInPage(page, parentId);
    if (!parent || parent.type !== 'mindNode') return null;

    var slot = nextChildSlot(page, parent);
    var node = App.model.create('mindNode', {
      x: slot.x,
      y: slot.y,
      w: 170,
      h: 46,
      text: '子节点',
      parentId: parent.id,
      level: (parent.level || 0) + 1
    });
    var link = App.model.create('connector', {
      fromId: parent.id,
      toId: node.id,
      style: 'arrow',
      color: '#8B5CF6',
      strokeWidth: 2
    });
    addAsOne([node, link], node.id, '添加子节点');
    App.editElement(node.id);
    return node;
  };

  /* 创建与指定节点同级的兄弟节点（共享父节点） */
  App.createMindSibling = function (siblingId) {
    var page = App.currentPage();
    if (!page) return null;
    var sibling = App.model.findInPage(page, siblingId);
    if (!sibling || sibling.type !== 'mindNode') return null;

    var parent = sibling.parentId ? App.model.findInPage(page, sibling.parentId) : null;

    /* 无父节点时，兄弟节点排在根节点之后，纵向顺延 */
    if (!parent) {
      var roots = page.elements.filter(function (e) {
        return e.type === 'mindNode' && !e.parentId;
      });
      var last = roots.length ? roots[roots.length - 1] : null;
      var node = App.model.create('mindNode', {
        x: last ? last.x : sibling.x,
        y: last ? last.y + last.h + 24 : sibling.y + sibling.h + 24,
        w: 170,
        h: 46,
        text: '同级节点',
        parentId: null,
        level: 0
      });
      addAsOne([node], node.id, '添加同级节点');
      App.editElement(node.id);
      return node;
    }

    var slot = nextChildSlot(page, parent);
    var node = App.model.create('mindNode', {
      x: slot.x,
      y: slot.y,
      w: 170,
      h: 46,
      text: '同级节点',
      parentId: parent.id,
      level: (parent.level || 0) + 1
    });
    var link = App.model.create('connector', {
      fromId: parent.id,
      toId: node.id,
      style: 'arrow',
      color: '#8B5CF6',
      strokeWidth: 2
    });
    addAsOne([node, link], node.id, '添加同级节点');
    App.editElement(node.id);
    return node;
  };

  /* 画布点击创建思维导图根节点：
     节点落在点击处；只有当点击处与现有根节点重叠时，才顺延到该根节点正下方。 */
  App.createMindNodeAt = function (wx, wy) {
    var page = App.currentPage();
    var W = 170;
    var H = 46;
    var nx = wx - W / 2;
    var ny = wy - H / 2;
    var roots = page.elements.filter(function (e) {
      return e.type === 'mindNode' && !e.parentId;
    });
    var hitRoot = null;
    roots.forEach(function (r) {
      if (nx < r.x + r.w && nx + W > r.x && ny < r.y + r.h && ny + H > r.y) hitRoot = r;
    });
    if (hitRoot) {
      nx = hitRoot.x;
      ny = hitRoot.y + hitRoot.h + 24;
    }
    var node = App.model.create('mindNode', {
      x: nx,
      y: ny,
      w: W,
      h: H,
      text: '新节点',
      parentId: null,
      level: 0
    });
    App.addElement(node);
    App.editElement(node.id);
  };

  /* 删除思维导图节点及其全部后代 */
  App.deleteMindSubtree = function (nodeId) {
    var page = App.currentPage();
    if (!page) return 0;
    var nodeIds = [nodeId];
    var guard = 0;
    while (guard++ < 500) {
      var grew = false;
      page.elements.forEach(function (e) {
        if (e.parentId && nodeIds.indexOf(e.parentId) >= 0 && nodeIds.indexOf(e.id) === -1) {
          nodeIds.push(e.id);
          grew = true;
        }
      });
      if (!grew) break;
    }
    /* 连着这些节点的连线一并删除，否则会留下指向不存在对象的悬空连线 */
    var ids = nodeIds.slice();
    page.elements.forEach(function (e) {
      if (e.type !== 'connector') return;
      var attached = (e.fromId && nodeIds.indexOf(e.fromId) >= 0) ||
        (e.toId && nodeIds.indexOf(e.toId) >= 0);
      if (attached && ids.indexOf(e.id) < 0) ids.push(e.id);
    });
    var removed = [];
    ids.forEach(function (id) {
      var el = App.model.findInPage(page, id);
      if (el) removed.push(el);
    });
    if (!removed.length) return 0;

    App.history.execute({
      label: '删除思维导图分支',
      apply: function () {
        page.elements = page.elements.filter(function (e) {
          return ids.indexOf(e.id) === -1;
        });
      },
      revert: function () {
        removed.forEach(function (e) {
          page.elements.push(e);
        });
      }
    });
    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已删除节点及其 ' + (nodeIds.length - 1) + ' 个子节点');
    return removed.length;
  };

  App.editElement = function (id) {
    var e = App.model.findElement(App.state.doc, id);
    if (!e) return;
    if (e.type === 'text' || e.type === 'note' || e.type === 'mindNode') {
      App.overlay.openEditor(e);
    }
  };

  App.insertAtViewCenter = function () {
    var vp = App.viewport;
    var c = vp.toWorld(vp.width / 2, vp.height / 2);
    var tool = App.state.activeTool;
    if (tool === 'text') App.createTextAt(c.x, c.y);
    else if (tool === 'note') App.createNoteAt(c.x, c.y);
    else if (tool === 'mindNode') App.createMindNodeAt(c.x, c.y);
    else App.toast('当前工具不支持键盘插入，请先用鼠标在画布上创建');
  };


  /* ---------- 复制粘贴 ---------- */

  /* 内部剪贴板（仅存于内存，不写入本地存储） */
  var clipboard = [];

  /* 复制时把吸附连线的实际端点一并记进剪贴板副本：
     粘贴时若两端对象没被一起复制，就退化成自由连线，而不是留下一条指向原件的线。 */
  function cloneForClipboard(el, page) {
    var copy = App.model.clone(el);
    if (copy.type === 'connector' && (copy.fromId || copy.toId)) {
      var p = App.render.connectorEndpoints(el, page);
      copy.x1 = p.x1;
      copy.y1 = p.y1;
      copy.x2 = p.x2;
      copy.y2 = p.y2;
    }
    return copy;
  }

  App.copySelection = function () {
    var page = App.currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) {
      App.toast('没有选中对象');
      return;
    }
    var items = [];
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (e) items.push(cloneForClipboard(e, page));
    });
    clipboard = items;
    App.toast('已复制 ' + items.length + ' 个对象');
  };

  /* 剪切：复制到剪贴板并删除原对象（可跨页）。
     与删除一样处理连带影响：连着被剪对象的连线一并移除、失去父节点的子节点变回根节点，
     否则页面上会留下一条指向已移除对象的幽灵连线和悬空的 parentId。 */
  App.cutSelection = function () {
    var page = App.currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) {
      App.toast('没有选中对象');
      return;
    }
    var items = [];
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (e) items.push(cloneForClipboard(e, page));
    });
    if (!items.length) return;
    clipboard = items;

    var set = collectRemoval(page, ids);
    var ops = removalCommands(page, set);
    App.history.execute({
      label: '剪切对象',
      apply: function () {
        ops.apply();
        App.state.selection = [];
      },
      revert: function () {
        ops.revert();
        App.state.selection = ids.slice();
      }
    });
    App.onDocumentChanged();
    App.toast('已剪切 ' + items.length + ' 个对象');
  };

  App.pasteClipboard = function () {
    if (!clipboard || !clipboard.length) {
      App.toast('剪贴板为空');
      return;
    }
    var page = App.currentPage();
    var newIds = [];
    var OFFSET = 16;
    /* 目标页的图层上限：超出范围的图层号收敛到最顶层 */
    var maxLayer = App.model.maxLayer(page);

    /* 旧 id → 新 id：思维导图的父子关系与连线两端要按它重映射，
       否则粘贴出来的副本仍然指向原件（连线重复、节点挂到旧父节点上）。 */
    var idMap = {};
    var created = clipboard.map(function (src) {
      var copy = App.model.clone(src);
      idMap[src.id] = App.model.uid(src.type);
      copy.id = idMap[src.id];
      newIds.push(copy.id);
      return copy;
    });

    created.forEach(function (copy, i) {
      var src = clipboard[i];
      if (copy.type === 'ink') {
        copy.points = (copy.points || []).map(function (p) {
          return { x: p.x + OFFSET, y: p.y + OFFSET };
        });
      } else if (copy.type === 'connector') {
        copy.fromId = src.fromId ? (idMap[src.fromId] || null) : null;
        copy.toId = src.toId ? (idMap[src.toId] || null) : null;
        /* 两端对象没有一起复制到位（只复制了一端或都没复制）：退化成自由连线并偏移。
           只有一端映射时若保留吸附，副本连线会留在原位与原件重叠，而且无法移动。 */
        if (!copy.fromId || !copy.toId) {
          copy.fromId = null;
          copy.toId = null;
          copy.x1 += OFFSET;
          copy.y1 += OFFSET;
          copy.x2 += OFFSET;
          copy.y2 += OFFSET;
        }
      } else {
        copy.x = (copy.x || 0) + OFFSET;
        copy.y = (copy.y || 0) + OFFSET;
        /* 锚点编辑过的形状按绝对坐标 points 绘制，偏移要落到每个锚点上 */
        if (copy.type === 'shape' && copy.kind === 'path' && copy.points) {
          copy.points = copy.points.map(function (p) {
            return { x: p.x + OFFSET, y: p.y + OFFSET };
          });
        }
        if (copy.type === 'mindNode' && src.parentId) {
          copy.parentId = idMap[src.parentId] || null;
          if (!copy.parentId) copy.level = 0;   /* 父节点不在剪贴板里：成为根节点 */
        }
      }
      copy.layer = Math.min(Math.max(copy.layer || 0, 0), maxLayer);
    });

    App.history.execute({
      label: '粘贴对象',
      apply: function () {
        created.forEach(function (c) {
          page.elements.push(c);
        });
      },
      revert: function () {
        created.forEach(function (c) {
          var idx = page.elements.indexOf(c);
          if (idx >= 0) page.elements.splice(idx, 1);
        });
      }
    });
    App.interaction.select(newIds, false);
    App.onDocumentChanged();
  };

  App.selectAll = function () {
    var page = App.currentPage();
    if (!page) return;
    App.interaction.select(page.elements.map(function (e) {
      return e.id;
    }), false);
  };


  /* ---------- 清空当前页 ---------- */

  App.clearCurrentPage = function () {
    var page = App.currentPage();
    if (!page) return;
    if (!page.elements.length) {
      App.toast('当前页已是空白');
      return;
    }
    var count = page.elements.length;
    var removed = page.elements.slice();
    var pageId = page.id;

    App.history.execute({
      label: '清空页面',
      apply: function () {
        var p = App.model.findPage(App.state.doc, pageId);
        if (p) p.elements = [];
      },
      revert: function () {
        var p = App.model.findPage(App.state.doc, pageId);
        if (p) p.elements = removed.slice();
      }
    });

    App.state.selection = [];
    App.overlay.closeEditor();
    App.onDocumentChanged();
    App.toast('已清空当前页（' + count + ' 个对象）');
  };

  /* ---------- 撤销重做 ---------- */

  App.undo = function () {
    var cmd = App.history.undo();
    if (!cmd) {
      App.toast('没有可撤销的操作');
      return;
    }
    App.onDocumentChanged();
    App.updateHistoryUI();
    App.toast('已撤销：' + cmd.label);
  };

  App.redo = function () {
    var cmd = App.history.redo();
    if (!cmd) {
      App.toast('没有可重做的操作');
      return;
    }
    App.onDocumentChanged();
    App.updateHistoryUI();
    App.toast('已重做：' + cmd.label);
  };


  /* ---------- 笔迹简化（RDP，实现在 model 层） ---------- */

  App.simplifyPoints = function (points, tolerance) {
    return App.model.simplifyPoints(points, tolerance);
  };

})(window);
