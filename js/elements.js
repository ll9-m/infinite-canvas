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

  App.deleteSelection = function () {
    var page = App.currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) return;

    var removed = ids.map(function (id) {
      var index = App.model.indexOf(page, id);
      return { id: id, index: index, el: page.elements[index] };
    }).filter(function (r) {
      return r.index >= 0;
    });

    App.history.execute({
      label: '删除对象',
      apply: function () {
        removed.forEach(function (r) {
          var idx = page.elements.indexOf(r.el);
          if (idx >= 0) page.elements.splice(idx, 1);
        });
      },
      revert: function () {
        removed
          .slice()
          .sort(function (a, b) {
            return a.index - b.index;
          })
          .forEach(function (r) {
            page.elements.splice(Math.min(r.index, page.elements.length), 0, r.el);
          });
      }
    });

    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已删除 ' + removed.length + ' 个对象');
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
    var page = App.currentPage();
    var final = App.capturePositions(ids);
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
        e.x1 = newBox.x + (o.x1 - originBox.x) * sx;
        e.y1 = newBox.y + (o.y1 - originBox.y) * sy;
        e.x2 = newBox.x + (o.x2 - originBox.x) * sx;
        e.y2 = newBox.y + (o.y2 - originBox.y) * sy;
        return;
      }
      e.x = newBox.x + (o.x - originBox.x) * sx;
      e.y = newBox.y + (o.y - originBox.y) * sy;
      e.w = Math.max(8, o.w * sx);
      e.h = Math.max(8, o.h * sy);
    });
  };

  App.commitResize = function (ids, origin) {
    var page = App.currentPage();
    var final = App.capturePositions(ids);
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
    App.addElement(node);

    var link = App.model.create('connector', {
      fromId: parent.id,
      toId: node.id,
      style: 'arrow',
      color: '#8B5CF6',
      strokeWidth: 2
    });
    App.addElement(link);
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
      App.addElement(node);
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
    App.addElement(node);

    var link = App.model.create('connector', {
      fromId: parent.id,
      toId: node.id,
      style: 'arrow',
      color: '#8B5CF6',
      strokeWidth: 2
    });
    App.addElement(link);
    App.editElement(node.id);
    return node;
  };

  /* 画布点击创建思维导图节点：
     若点在已有节点上 → 建立父子关系（该节点成为父级）
     若当前选中了节点 → 也建立父子关系
     否则创建根节点 */
  App.createMindNodeAt = function (wx, wy) {
    var page = App.currentPage();

    /* 不再自动推断父子关系：
       子节点 / 同级节点统一由节点上的「+」按钮添加，
       在画布上点击只创建根节点。 */
    var roots = page.elements.filter(function (e) {
      return e.type === 'mindNode' && !e.parentId;
    });
    var lastRoot = roots.length ? roots[roots.length - 1] : null;
    var node = App.model.create('mindNode', {
      x: wx - 85,
      y: lastRoot ? lastRoot.y + lastRoot.h + 24 : wy - 23,
      w: 170,
      h: 46,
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
    var ids = [nodeId];
    var guard = 0;
    while (guard++ < 500) {
      var grew = false;
      page.elements.forEach(function (e) {
        if (e.parentId && ids.indexOf(e.parentId) >= 0 && ids.indexOf(e.id) === -1) {
          ids.push(e.id);
          grew = true;
        }
      });
      if (!grew) break;
    }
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
    App.toast('已删除节点及其 ' + (removed.length - 1) + ' 个子节点');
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
      if (e) items.push(App.model.clone(e));
    });
    clipboard = items;
    App.toast('已复制 ' + items.length + ' 个对象');
  };

  /* 剪切：复制到剪贴板并删除原对象（可跨页） */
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
      if (e) items.push(App.model.clone(e));
    });
    if (!items.length) return;
    clipboard = items;

    var removedEls = ids.map(function (id) {
      return App.model.findInPage(page, id);
    }).filter(Boolean);

    /* 删除选中对象（记录到历史，可撤销） */
    App.history.execute({
      label: '剪切对象',
      apply: function () {
        removedEls.forEach(function (e) {
          var idx = page.elements.indexOf(e);
          if (idx >= 0) page.elements.splice(idx, 1);
        });
        App.state.selection = [];
        App.onDocumentChanged();
      },
      revert: function () {
        removedEls.forEach(function (e) {
          if (page.elements.indexOf(e) < 0) page.elements.push(e);
        });
        App.state.selection = ids.slice();
        App.onDocumentChanged();
      }
    });
    App.toast('已剪切 ' + items.length + ' 个对象');
  };

  App.pasteClipboard = function () {
    if (!clipboard || !clipboard.length) {
      App.toast('剪贴板为空');
      return;
    }
    var page = App.currentPage();
    var newIds = [];
    /* 目标页的图层上限：超出范围的图层号收敛到最顶层 */
    var maxLayer = App.model.maxLayer(page);
    var created = clipboard.map(function (src) {
      var copy = App.model.clone(src);
      copy.id = App.model.uid(src.type);
      copy.x = (copy.x || 0) + 16;
      copy.y = (copy.y || 0) + 16;
      if (copy.type === 'ink' && copy.points) {
        copy.points = copy.points.map(function (p) {
          return { x: p.x + 16, y: p.y + 16 };
        });
      }
      if (copy.type === 'connector' && !copy.fromId && !copy.toId) {
        copy.x1 += 16;
        copy.y1 += 16;
        copy.x2 += 16;
        copy.y2 += 16;
      }
      copy.layer = Math.min(Math.max(copy.layer || 0, 0), maxLayer);
      newIds.push(copy.id);
      return copy;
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
