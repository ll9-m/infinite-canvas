/* app.js — 应用装配：状态、命令、工具条、页面列表、属性面板、快捷键接线 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* ---------- 全局状态 ---------- */

  App.state = {
    doc: null,
    currentPageId: null,
    selection: [],
    activeTool: 'select',
    penType: 'hard',
    penColor: '#7C3AED',
    penWidth: 4,
    shapeKind: 'rect',
    shapeFill: 'rgba(124,58,237,0.16)',
    pendingImagePos: null,
    gridOn: true,
    snapOn: true,
    minimapOn: false,
    theme: 'dark'
  };

  var clipboard = null;
  var inspectorSignature = '';   /* 属性面板当前渲染的选中集合签名 */

  var el = {};   /* DOM 引用 */
  var toastTimer = null;

  /* ---------- 工具函数 ---------- */

  function $(id) {
    return document.getElementById(id);
  }

  App.fileStamp = function () {
    var d = new Date();
    function p(n) {
      return String(n).padStart(2, '0');
    }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  };

  App.toast = function (message, isError) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.classList.toggle('is-error', !!isError);
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.hidden = true;
    }, isError ? 6000 : 2600);
  };

  App.setStatusError = function (message) {
    if (el.stSave) {
      el.stSave.textContent = message;
      el.stSave.style.color = 'var(--color-danger)';
    }
  };

  /* ---------- 变更通知 ---------- */

  App.onViewportChanged = function () {
    App.render.request();
    App.overlay.sync();
    App.minimap.refresh();
    updateZoomUI();
  };

  App.onSelectionChanged = function () {
    App.render.request();
    App.overlay.sync();
    /* 仅当选中集合真的变化时才重建面板 DOM：
       拖动过程中会重复触发选中事件，若每次重建，
       输入框会失焦并触发 change，产生额外位移与历史记录。 */
    var sig = App.state.selection.slice().sort().join(',');
    if (sig !== inspectorSignature) {
      inspectorSignature = sig;
      renderInspector();
    } else {
      updateInspectorValues();
    }
    updateStatus();
  };

  /* 几何变化（拖动 / 缩放过程中的中间态）：
     只刷新渲染与面板数值，不重建面板 DOM，避免输入框失焦与多余历史记录 */
  App.onGeometryChanged = function () {
    App.render.request();
    App.overlay.sync();
    updateInspectorValues();
  };

  App.onDocumentChanged = function () {
    /* 撤销/重做可能使选中的对象失效，先清理无效选中，
       避免属性面板与几何计算拿到空引用。 */
    pruneSelection();
    App.render.request();
    App.overlay.sync();
    App.minimap.refresh();
    /* 面板结构不变时只更新数值，避免重建 DOM 导致输入框失焦 */
    var sig = App.state.selection.slice().sort().join(',');
    if (sig !== inspectorSignature) {
      inspectorSignature = sig;
      renderInspector();
    } else {
      updateInspectorValues();
    }
    updateStatus();
    renderPageStrip();
    App.storage.scheduleSave(function () {
      return App.state.doc;
    });
  };

  /* 移除当前页中已不存在的选中 id */
  function pruneSelection() {
    if (!App.state.selection.length) return;
    var page = currentPage();
    if (!page) {
      App.state.selection = [];
      return;
    }
    App.state.selection = App.state.selection.filter(function (id) {
      return !!App.model.findInPage(page, id);
    });
  }

  /* ---------- 命令 ---------- */

  function currentPage() {
    return App.model.currentPage(App.state.doc, App.state.currentPageId);
  }

  App.currentPage = currentPage;

  App.addElement = function (element) {
    var page = currentPage();
    if (!page) return;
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
    App.interaction.select([element.id], false);
    App.onDocumentChanged();
  };

  App.deleteSelection = function () {
    var page = currentPage();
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
    var page = currentPage();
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
        x1: e.x1,
        y1: e.y1,
        x2: e.x2,
        y2: e.y2
      };
    });
    return map;
  };

  App.restorePositions = function (ids, snapshot) {
    var page = currentPage();
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      var s = snapshot[id];
      if (!e || !s) return;
      if (s.points) {
        e.points = s.points.map(function (p) {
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
    });
  };

  App.translatePositions = function (ids, dx, dy) {
    var page = currentPage();
    ids.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (e) App.interaction.translateElement(e, dx, dy);
    });
  };

  App.commitMove = function (ids, origin) {
    var page = currentPage();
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
    var page = currentPage();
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
    var page = currentPage();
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

  App.createMindNodeAt = function (wx, wy) {
    var node = App.model.create('mindNode', {
      x: wx - 85,
      y: wy - 23,
      w: 170,
      h: 46,
      text: '新节点'
    });

    /* 若当前选中了一个思维导图节点，则建立父子关系并自动连线 */
    var page = currentPage();
    var parent = null;
    App.state.selection.forEach(function (id) {
      var e = App.model.findInPage(page, id);
      if (e && e.type === 'mindNode') parent = e;
    });
    if (parent) {
      node.parentId = parent.id;
      node.level = (parent.level || 0) + 1;
      node.x = parent.x + parent.w + 60;
      node.y = parent.y;
    }

    App.addElement(node);

    if (parent) {
      var link = App.model.create('connector', {
        fromId: parent.id,
        toId: node.id,
        style: 'arrow',
        color: '#8B5CF6',
        strokeWidth: 2
      });
      App.addElement(link);
    }
    App.editElement(node.id);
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

  App.copySelection = function () {
    var page = currentPage();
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

  App.pasteClipboard = function () {
    if (!clipboard || !clipboard.length) {
      App.toast('剪贴板为空');
      return;
    }
    var page = currentPage();
    var newIds = [];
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
    var page = currentPage();
    if (!page) return;
    App.interaction.select(page.elements.map(function (e) {
      return e.id;
    }), false);
  };

  /* ---------- 撤销重做 ---------- */

  App.undo = function () {
    var cmd = App.history.undo();
    if (!cmd) {
      App.toast('没有可撤销的操作');
      return;
    }
    App.onDocumentChanged();
    updateHistoryUI();
    App.toast('已撤销：' + cmd.label);
  };

  App.redo = function () {
    var cmd = App.history.redo();
    if (!cmd) {
      App.toast('没有可重做的操作');
      return;
    }
    App.onDocumentChanged();
    updateHistoryUI();
    App.toast('已重做：' + cmd.label);
  };

  /* ---------- 缩放 ---------- */

  App.zoomStep = function (factor) {
    var vp = App.viewport;
    var cx = vp.width / 2;
    var cy = vp.height / 2;
    if (vp.zoomBy(factor, cx, cy)) App.onViewportChanged();
  };

  App.resetZoom = function () {
    App.viewport.setScaleAt(1, App.viewport.width / 2, App.viewport.height / 2);
    App.onViewportChanged();
  };

  App.fitContent = function () {
    var page = currentPage();
    if (!page) return;
    var box = App.model.boundsOf(page, page.elements.map(function (e) {
      return e.id;
    }));
    if (!box) {
      App.viewport.reset();
    } else {
      App.viewport.fitBox(box, 64);
    }
    App.onViewportChanged();
  };

  function updateZoomUI() {
    var pct = Math.round(App.viewport.scale * 100);
    if (el.zoomInput && document.activeElement !== el.zoomInput) {
      el.zoomInput.value = String(pct);
    }
    if (el.stZoom) el.stZoom.textContent = '缩放 ' + pct + '%';
  }

  /* ---------- 工具与主题 ---------- */

  App.setTool = function (tool) {
    App.state.activeTool = tool;
    var buttons = document.querySelectorAll('[data-tool]');
    Array.prototype.forEach.call(buttons, function (btn) {
      var active = btn.getAttribute('data-tool') === tool;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (el.canvas) {
      el.canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    }
    updateHint();
  };

  App.toggleMinimap = function () {
    App.state.minimapOn = !App.state.minimapOn;
    if (el.minimap) el.minimap.hidden = !App.state.minimapOn;
    var btn = document.querySelector('[data-action="toggle-minimap"]');
    if (btn) btn.setAttribute('aria-pressed', App.state.minimapOn ? 'true' : 'false');
    if (App.state.minimapOn) App.minimap.refresh();
  };

  App.toggleTheme = function () {
    var next = App.state.theme === 'dark' ? 'light' : 'dark';
    App.state.theme = next;
    document.documentElement.setAttribute('data-theme', next);
    var icon = document.getElementById('theme-icon');
    if (icon) {
      icon.innerHTML = next === 'dark'
        ? '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"></path>'
        : '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"></path>';
    }
    App.render.request();
    App.overlay.sync();
    App.minimap.refresh();
    renderPageStrip();   /* 缩略图背景随主题变化，需重绘 */
    try {
      global.localStorage.setItem('seewo-canvas:theme', next);
    } catch (err) {
      /* 忽略存储异常 */
    }
  };

  /* ---------- z 顺序 ---------- */

  function reorder(mode) {
    var page = currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) return;
    var order = page.elements.map(function (e) {
      return e.id;
    });
    var before = order.slice();

    /* 选中的元素按 z 序从高到低排列，便于逐个交换 */
    var selectedByZ = ids.filter(function (id) {
      return order.indexOf(id) >= 0;
    }).sort(function (a, b) {
      return order.indexOf(a) - order.indexOf(b);
    });

    if (mode === 'front') {
      var rest = order.filter(function (id) {
        return ids.indexOf(id) === -1;
      });
      order = rest.concat(selectedByZ);
    } else if (mode === 'back') {
      var rest2 = order.filter(function (id) {
        return ids.indexOf(id) === -1;
      });
      order = selectedByZ.concat(rest2);
    } else if (mode === 'forward') {
      /* 从最上层往下逐个与「上方未选中的元素」交换 */
      for (var i = selectedByZ.length - 1; i >= 0; i--) {
        var id = selectedByZ[i];
        var idx = order.indexOf(id);
        if (idx < 0 || idx >= order.length - 1) continue;
        var nextId = order[idx + 1];
        if (ids.indexOf(nextId) !== -1) continue;   /* 下一个也是选中的，整体上移 */
        order.splice(idx, 1);
        order.splice(idx + 1, 0, id);
      }
    } else if (mode === 'backward') {
      /* 从最下层往上逐个与「下方未选中的元素」交换 */
      for (var j = 0; j < selectedByZ.length; j++) {
        var id2 = selectedByZ[j];
        var idx2 = order.indexOf(id2);
        if (idx2 <= 0) continue;
        var prevId = order[idx2 - 1];
        if (ids.indexOf(prevId) !== -1) continue;
        order.splice(idx2, 1);
        order.splice(idx2 - 1, 0, id2);
      }
    }

    var after = order.slice();

    App.history.execute({
      label: '调整层级',
      apply: function () {
        applyOrder(page, after);
      },
      revert: function () {
        applyOrder(page, before);
      }
    });
    App.onDocumentChanged();
  }

  function applyOrder(page, order) {
    var map = {};
    page.elements.forEach(function (e) {
      map[e.id] = e;
    });
    var next = [];
    order.forEach(function (id) {
      if (map[id]) {
        next.push(map[id]);
        delete map[id];
      }
    });
    page.elements.forEach(function (e) {
      if (map[e.id]) next.push(e);
    });
    page.elements = next;
  }

  App.reorder = reorder;

  /* ---------- 等间距 ---------- */

  App.distributeSelection = function (mode) {
    var ids = App.state.selection.slice();
    if (ids.length < 3) {
      App.toast('至少选择 3 个对象才能等间距分布');
      return;
    }
    var page = currentPage();
    var snapshot = App.capturePositions(ids);
    var origin = App.model.clone(snapshot);

    App.history.execute({
      label: '等间距分布',
      apply: function () {
        App.interaction.distribute(ids, mode);
      },
      revert: function () {
        App.restorePositions(ids, origin);
      }
    });
    App.onDocumentChanged();
    App.toast('已按' + (mode === 'h' ? '水平' : mode === 'v' ? '垂直' : '网格') + '等间距排列');
  };

  /* ---------- 页面管理 ---------- */

  App.addPage = function () {
    var doc = App.state.doc;
    var page = App.model.createPage('页面 ' + (doc.pages.length + 1));
    var index = doc.pages.indexOf(currentPage());
    var insertAt = index >= 0 ? index + 1 : doc.pages.length;

    App.history.execute({
      label: '新建页面',
      apply: function () {
        doc.pages.splice(insertAt, 0, page);
      },
      revert: function () {
        var i = doc.pages.indexOf(page);
        if (i >= 0) doc.pages.splice(i, 1);
      }
    });

    App.state.currentPageId = page.id;
    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已新建页面');
  };

  App.removePage = function (pageId) {
    var doc = App.state.doc;
    if (doc.pages.length <= 1) {
      App.toast('至少保留一个页面', true);
      return;
    }
    var page = App.model.findPage(doc, pageId);
    if (!page) return;
    var index = doc.pages.indexOf(page);

    App.history.execute({
      label: '删除页面',
      apply: function () {
        var i = doc.pages.indexOf(page);
        if (i >= 0) doc.pages.splice(i, 1);
        if (App.state.currentPageId === pageId) {
          App.state.currentPageId = doc.pages[Math.max(0, i - 1)].id;
        }
      },
      revert: function () {
        doc.pages.splice(index, 0, page);
        App.state.currentPageId = pageId;
      }
    });

    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已删除页面');
  };

  App.renamePage = function (pageId, name) {
    var page = App.model.findPage(App.state.doc, pageId);
    if (!page) return;
    var old = page.name;
    if (old === name) return;
    App.history.execute({
      label: '重命名页面',
      apply: function () {
        page.name = name;
      },
      revert: function () {
        page.name = old;
      }
    });
    App.onDocumentChanged();
  };

  App.switchPage = function (pageId) {
    if (App.state.currentPageId === pageId) return;
    App.state.currentPageId = pageId;
    App.state.selection = [];
    App.overlay.closeEditor();
    App.render.overlay.marquee = null;
    App.render.overlay.guides = [];
    App.onDocumentChanged();
  };

  /* ---------- 页面列表渲染 ---------- */

  function renderThumb(canvasEl, page) {
    var ctx = canvasEl.getContext('2d');
    var rect = canvasEl.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(2, global.devicePixelRatio || 1);
    canvasEl.width = w * dpr;
    canvasEl.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = App.render.canvasBackground();
    ctx.fillRect(0, 0, w, h);

    var ids = page.elements.map(function (e) {
      return e.id;
    });
    var box = App.model.boundsOf(page, ids);
    if (!box || !box.w || !box.h) return;

    var scale = Math.min(w / box.w, h / box.h) * 0.92;
    ctx.save();
    ctx.translate((w - box.w * scale) / 2 - box.x * scale, (h - box.h * scale) / 2 - box.y * scale);
    ctx.scale(scale, scale);
    App.render.drawPageTo(ctx, page, { scale: 1, offsetX: 0, offsetY: 0 });
    ctx.restore();
  }

  function renderPageStrip() {
    if (!el.pageStrip) return;
    var doc = App.state.doc;
    var existing = el.pageStrip.querySelectorAll('.page-thumb');
    var wanted = doc.pages.length;

    /* 数量变化时重建结构 */
    if (existing.length !== wanted) {
      el.pageStrip.innerHTML = '';
      doc.pages.forEach(function (page, index) {
        var thumb = document.createElement('div');
        thumb.className = 'page-thumb';
        thumb.setAttribute('role', 'option');
        thumb.dataset.pageId = page.id;
        thumb.tabIndex = 0;

        var idx = document.createElement('span');
        idx.className = 'page-thumb-index';
        idx.textContent = String(index + 1);
        thumb.appendChild(idx);

        var canvasEl = document.createElement('canvas');
        canvasEl.setAttribute('aria-hidden', 'true');
        thumb.appendChild(canvasEl);

        var name = document.createElement('span');
        name.className = 'page-thumb-name';
        name.textContent = page.name;
        name.title = '双击重命名';
        thumb.appendChild(name);

        var actions = document.createElement('div');
        actions.className = 'page-thumb-actions';
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'tb-btn tb-btn-danger';
        del.setAttribute('aria-label', '删除页面 ' + page.name);
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v6M14 11v6"></path></svg>';
        del.addEventListener('click', function (e) {
          e.stopPropagation();
          App.removePage(page.id);
        });
        actions.appendChild(del);
        thumb.appendChild(actions);

        thumb.addEventListener('click', function () {
          App.switchPage(page.id);
        });
        thumb.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            App.switchPage(page.id);
          }
        });
        name.addEventListener('dblclick', function (e) {
          e.stopPropagation();
          name.contentEditable = 'true';
          name.focus();
          document.execCommand('selectAll');
        });
        name.addEventListener('blur', function () {
          if (name.contentEditable === 'true') {
            name.contentEditable = 'false';
            var v = name.textContent.trim();
            if (v) App.renamePage(page.id, v);
            else name.textContent = page.name;
          }
        });
        name.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            name.blur();
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            name.textContent = page.name;
            name.blur();
          }
        });

        el.pageStrip.appendChild(thumb);
      });
    }

    /* 更新状态与缩略图 */
    var thumbs = el.pageStrip.querySelectorAll('.page-thumb');
    Array.prototype.forEach.call(thumbs, function (thumb, index) {
      var page = doc.pages[index];
      if (!page) return;
      var selected = page.id === App.state.currentPageId;
      thumb.setAttribute('aria-selected', selected ? 'true' : 'false');
      var nameEl = thumb.querySelector('.page-thumb-name');
      if (nameEl && nameEl.contentEditable !== 'true' && nameEl.textContent !== page.name) {
        nameEl.textContent = page.name;
      }
      var canvasEl = thumb.querySelector('canvas');
      if (canvasEl) renderThumb(canvasEl, page);
    });
  }

  /* ---------- 属性面板 ---------- */

  function renderInspector() {
    if (!el.inspector) return;
    var ids = App.state.selection.slice();
    var page = currentPage();

    if (!ids.length || !page) {
      el.inspector.hidden = true;
      el.inspector.innerHTML = '';
      el.workspace.classList.remove('has-inspector');
      inspectorSignature = '';
      return;
    }

    /* 属性面板以浮层显示，不会改变画布尺寸 —— 这一点很关键：
       若面板挤压画布，canvas 的 CSS 尺寸与 backing store 会不一致，
       导致画面被拉伸，进而使「按下位置」与「绘制起点」错位、
       缩放手柄也无法命中。 */
    el.inspector.hidden = false;
    el.workspace.classList.add('has-inspector');

    var box = App.model.boundsOf(page, ids);
    var single = ids.length === 1 ? App.model.findInPage(page, ids[0]) : null;

    /* 选中对象可能已被撤销移除，此时退回为无选中状态 */
    if (!box) {
      el.inspector.hidden = true;
      el.inspector.innerHTML = '';
      el.workspace.classList.remove('has-inspector');
      inspectorSignature = '';
      App.state.selection = [];
      return;
    }

    var html = '';

    html += '<section class="insp-section"><h3 class="insp-title">选中对象</h3>';
    html += '<p class="insp-meta">' + (single ? App.overlay.describe(single) : ids.length + ' 个对象') + '</p>';
    html += '</section>';

    html += '<section class="insp-section"><h3 class="insp-title">位置与尺寸</h3>';
    html += '<div class="insp-row">';
    html += '<div class="insp-field"><label for="insp-x">X</label><input id="insp-x" type="number" step="1" value="' +
      Math.round(box.x) + '"></div>';
    html += '<div class="insp-field"><label for="insp-y">Y</label><input id="insp-y" type="number" step="1" value="' +
      Math.round(box.y) + '"></div>';
    html += '</div>';
    html += '<div class="insp-row">';
    html += '<div class="insp-field"><label for="insp-w">W</label><input id="insp-w" type="number" step="1" min="8" value="' +
      Math.round(box.w) + '"></div>';
    html += '<div class="insp-field"><label for="insp-h">H</label><input id="insp-h" type="number" step="1" min="8" value="' +
      Math.round(box.h) + '"></div>';
    html += '</div>';
    html += '<p class="insp-meta">直接输入数值即可移动或缩放，无需拖拽。</p>';
    html += '</section>';

    html += '<section class="insp-section"><h3 class="insp-title">层级顺序</h3><div class="insp-actions">';
    html += '<button type="button" class="insp-btn" data-insp="z-front">置于顶层</button>';
    html += '<button type="button" class="insp-btn" data-insp="z-forward">上移一层</button>';
    html += '<button type="button" class="insp-btn" data-insp="z-backward">下移一层</button>';
    html += '<button type="button" class="insp-btn" data-insp="z-back">置于底层</button>';
    html += '</div></section>';

    html += '<section class="insp-section"><h3 class="insp-title">对齐与分布</h3><div class="insp-actions">';
    html += '<button type="button" class="insp-btn" data-insp="dist-h">水平等间距</button>';
    html += '<button type="button" class="insp-btn" data-insp="dist-v">垂直等间距</button>';
    html += '<button type="button" class="insp-btn" data-insp="dist-grid">网格对齐</button>';
    html += '</div></section>';

    if (single && (single.type === 'text' || single.type === 'note' || single.type === 'mindNode')) {
      html += '<section class="insp-section"><h3 class="insp-title">文字</h3><div class="insp-row">';
      html += '<div class="insp-field"><label for="insp-fs">字号</label><input id="insp-fs" type="number" step="1" min="8" max="120" value="' +
        (single.fontSize || 16) + '"></div>';
      var colorValue = single.type === 'note'
        ? (single.color || '#1C1917')
        : (single.color || App.render.resolveTextColor(single));
      html += '<div class="insp-field"><label for="insp-color">颜色</label><input id="insp-color" type="color" value="' +
        colorValue + '"></div>';
      html += '</div></section>';
    }

    html += '<section class="insp-section"><h3 class="insp-title">操作</h3><div class="insp-actions">';
    html += '<button type="button" class="insp-btn" data-insp="edit">编辑内容</button>';
    html += '<button type="button" class="insp-btn is-danger" data-insp="delete">删除对象</button>';
    html += '</div></section>';

    el.inspector.innerHTML = html;

    bindInspectorEvents(ids, box, single);
  }

  /* 仅更新属性面板中的数值，不重建 DOM。
     拖动过程中每帧都会调用，若重建 HTML 会导致：
     1) 输入框失焦（用户正在输入时被中断）
     2) 触发 change 事件 → 产生多余的历史记录与额外位移 */
  function updateInspectorValues() {
    if (!el.inspector || el.inspector.hidden) return;
    var page = currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) return;
    var box = App.model.boundsOf(page, ids);
    if (!box) return;

    var fields = [
      ['insp-x', box.x],
      ['insp-y', box.y],
      ['insp-w', box.w],
      ['insp-h', box.h]
    ];
    fields.forEach(function (f) {
      var input = $(f[0]);
      if (!input) return;
      if (document.activeElement === input) return;   /* 正在编辑时不要覆盖 */
      var next = String(Math.round(f[1]));
      if (input.value !== next) input.value = next;
    });

    var meta = el.inspector.querySelector('.insp-meta');
    if (meta) {
      var single = ids.length === 1 ? App.model.findInPage(page, ids[0]) : null;
      var label = single ? App.overlay.describe(single) : ids.length + ' 个对象';
      if (meta.textContent !== label) meta.textContent = label;
    }
  }

  function bindInspectorEvents(ids, box, single) {
    var xInput = $('insp-x');
    var yInput = $('insp-y');
    var wInput = $('insp-w');
    var hInput = $('insp-h');

    function applyGeometry() {
      var page = currentPage();
      var nx = parseFloat(xInput.value);
      var ny = parseFloat(yInput.value);
      var nw = parseFloat(wInput.value);
      var nh = parseFloat(hInput.value);
      if (!isFinite(nx) || !isFinite(ny) || !isFinite(nw) || !isFinite(nh)) return;
      nw = Math.max(8, nw);
      nh = Math.max(8, nh);

      var origin = App.capturePositions(ids);
      var target = { x: nx, y: ny, w: nw, h: nh };

      /* 位置偏移 */
      var dx = nx - box.x;
      var dy = ny - box.y;
      ids.forEach(function (id) {
        var e = App.model.findInPage(page, id);
        if (e) App.interaction.translateElement(e, dx, dy);
      });

      /* 尺寸缩放（仅对单选或同类型生效时按包围盒缩放） */
      if (box.w > 0 && box.h > 0) {
        var sx = nw / box.w;
        var sy = nh / box.h;
        ids.forEach(function (id) {
          var e = App.model.findInPage(page, id);
          var o = origin[id];
          if (!e || !o) return;
          if (e.type === 'ink') {
            e.points = o.points.map(function (p) {
              return { x: nx + (p.x - box.x) * sx, y: ny + (p.y - box.y) * sy };
            });
            return;
          }
          e.w = Math.max(8, o.w * sx);
          e.h = Math.max(8, o.h * sy);
        });
      }

      var final = App.capturePositions(ids);
      App.history.execute({
        label: '修改位置尺寸',
        apply: function () {
          App.restorePositions(ids, final);
        },
        revert: function () {
          App.restorePositions(ids, origin);
        }
      });
      App.onDocumentChanged();
    }

    [xInput, yInput, wInput, hInput].forEach(function (input) {
      if (!input) return;
      input.addEventListener('change', applyGeometry);
      input.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          applyGeometry();
          input.blur();
        }
      });
    });

    var fsInput = $('insp-fs');
    if (fsInput && single) {
      fsInput.addEventListener('change', function () {
        var v = parseFloat(fsInput.value);
        if (!isFinite(v)) return;
        var old = single.fontSize;
        App.history.execute({
          label: '修改字号',
          apply: function () {
            single.fontSize = v;
          },
          revert: function () {
            single.fontSize = old;
          }
        });
        App.onDocumentChanged();
      });
    }

    var colorInput = $('insp-color');
    if (colorInput && single) {
      colorInput.addEventListener('change', function () {
        var v = colorInput.value;
        var old = single.color;
        App.history.execute({
          label: '修改颜色',
          apply: function () {
            single.color = v;
          },
          revert: function () {
            single.color = old;
          }
        });
        App.onDocumentChanged();
      });
    }

    Array.prototype.forEach.call(el.inspector.querySelectorAll('[data-insp]'), function (btn) {
      btn.addEventListener('click', function () {
        var action = btn.getAttribute('data-insp');
        if (action === 'z-front') reorder('front');
        else if (action === 'z-back') reorder('back');
        else if (action === 'z-forward') reorder('forward');
        else if (action === 'z-backward') reorder('backward');
        else if (action === 'dist-h') App.distributeSelection('h');
        else if (action === 'dist-v') App.distributeSelection('v');
        else if (action === 'dist-grid') App.distributeSelection('grid');
        else if (action === 'delete') App.deleteSelection();
        else if (action === 'edit' && single) App.editElement(single.id);
      });
    });
  }

  /* ---------- 状态条 ---------- */

  function updateStatus() {
    var doc = App.state.doc;
    var pageIndex = doc.pages.findIndex(function (p) {
      return p.id === App.state.currentPageId;
    });
    if (el.stPages) el.stPages.textContent = '第 ' + (pageIndex + 1) + ' / ' + doc.pages.length + ' 页';
    if (el.stSelection) {
      var n = App.state.selection.length;
      el.stSelection.textContent = n ? '已选中 ' + n + ' 个对象' : '未选中对象';
    }
    updateZoomUI();
    updateHistoryUI();
  }

  function updateHistoryUI() {
    var undoBtn = document.querySelector('[data-action="undo"]');
    var redoBtn = document.querySelector('[data-action="redo"]');
    if (undoBtn) {
      undoBtn.disabled = !App.history.canUndo();
      undoBtn.title = App.history.canUndo() ? '撤销：' + App.history.undoLabel() : '撤销 (Ctrl+Z)';
    }
    if (redoBtn) {
      redoBtn.disabled = !App.history.canRedo();
      redoBtn.title = App.history.canRedo() ? '重做：' + App.history.redoLabel() : '重做 (Ctrl+Shift+Z)';
    }
  }

  /* ---------- 提示 ---------- */

  var HINTS = {
    select: '拖拽移动 · 框选多个 · 方向键微调 · Tab 循环选择',
    pen: '按住左键书写 · 选择笔型与粗细',
    text: '点击画布插入文本',
    note: '点击画布插入便签',
    shape: '在画布上拖拽绘制形状',
    connector: '在画布上拖拽绘制连线',
    image: '点击画布选择图片插入位置',
    mindNode: '点击插入思维导图节点（选中节点后再插入可建立父子关系）'
  };

  function updateHint() {
    if (!el.stageHint) return;
    var hint = HINTS[App.state.activeTool];
    if (!hint) {
      el.stageHint.hidden = true;
      return;
    }
    el.stageHint.textContent = hint;
    el.stageHint.hidden = false;
  }

  /* ---------- 笔迹简化（RDP，实现在 model 层） ---------- */

  App.simplifyPoints = function (points, tolerance) {
    return App.model.simplifyPoints(points, tolerance);
  };

  /* ---------- 图片插入 ---------- */

  /* 记录待插入位置，图片选择完成后据此落图 */
  function insertImageData(dataUrl, width, height, name) {
    var vp = App.viewport;
    var pos = App.state.pendingImagePos;
    if (!pos) {
      pos = vp.toWorld(vp.width / 2, vp.height / 2);
    }
    App.state.pendingImagePos = null;

    var maxW = 360;
    var ratio = width && height ? width / height : 1;
    var w = Math.min(maxW, width || maxW);
    var h = w / ratio;

    var img = App.model.create('image', {
      x: pos.x - w / 2,
      y: pos.y - h / 2,
      w: w,
      h: h,
      dataUrl: dataUrl,
      name: name || 'image'
    });
    App.addElement(img);
  }

  /* 请求选择图片文件；可选传入期望落图的世界坐标 */
  App.pickImageAt = function (wx, wy) {
    App.state.pendingImagePos = (wx !== undefined && wy !== undefined)
      ? { x: wx, y: wy }
      : null;
    if (el.imageInput) el.imageInput.click();
  };

  App.insertImageFile = function (file) {
    App.storage.readImageAsDataUrl(file, 2 * 1024 * 1024).then(function (res) {
      insertImageData(res.dataUrl, res.width, res.height, res.name);
      App.toast('已插入图片');
    }).catch(function (err) {
      App.state.pendingImagePos = null;
      App.toast(err.message || '插入图片失败', true);
    });
  };

  /* ---------- 工具条事件 ---------- */

  function bindToolbar() {
    var buttons = document.querySelectorAll('[data-action]');
    Array.prototype.forEach.call(buttons, function (btn) {
      btn.addEventListener('click', function () {
        var action = btn.getAttribute('data-action');
        handleAction(action);
      });
    });

    var toolButtons = document.querySelectorAll('[data-tool]');
    Array.prototype.forEach.call(toolButtons, function (btn) {
      btn.addEventListener('click', function () {
        var tool = btn.getAttribute('data-tool');
        App.setTool(tool);
        if (tool === 'image') {
          /* 从工具条插入时落在视口中心 */
          App.pickImageAt();
        }
      });
    });

    el.penType.addEventListener('change', function () {
      App.state.penType = el.penType.value;
    });
    el.penColor.addEventListener('input', function () {
      App.state.penColor = el.penColor.value;
    });
    el.penWidth.addEventListener('input', function () {
      App.state.penWidth = parseInt(el.penWidth.value, 10) || 4;
    });
    el.shapeKind.addEventListener('change', function () {
      App.state.shapeKind = el.shapeKind.value;
    });

    el.zoomInput.addEventListener('change', function () {
      var v = parseFloat(el.zoomInput.value);
      if (!isFinite(v)) return;
      var target = Math.min(8, Math.max(0.05, v / 100));
      App.viewport.setScaleAt(target, App.viewport.width / 2, App.viewport.height / 2);
      App.onViewportChanged();
    });

    el.jsonInput.addEventListener('change', function () {
      var file = el.jsonInput.files && el.jsonInput.files[0];
      if (file) importJSONFile(file);
      el.jsonInput.value = '';
    });

    el.imageInput.addEventListener('change', function () {
      var file = el.imageInput.files && el.imageInput.files[0];
      if (file) App.insertImageFile(file);
      el.imageInput.value = '';
    });
  }

  function handleAction(action) {
    switch (action) {
      case 'new-doc':
        newDocument();
        break;
      case 'import-json':
        el.jsonInput.click();
        break;
      case 'export-json':
        App.exporter.exportJSON();
        break;
      case 'export-png':
        App.exporter.exportPNG();
        break;
      case 'export-svg':
        App.exporter.exportSVG();
        break;
      case 'undo':
        App.undo();
        break;
      case 'redo':
        App.redo();
        break;
      case 'z-front':
        reorder('front');
        break;
      case 'z-back':
        reorder('back');
        break;
      case 'z-forward':
        reorder('forward');
        break;
      case 'z-backward':
        reorder('backward');
        break;
      case 'toggle-snap':
        App.state.snapOn = !App.state.snapOn;
        btnSetPressed('toggle-snap', App.state.snapOn);
        App.toast('吸附对齐已' + (App.state.snapOn ? '开启' : '关闭'));
        break;
      case 'toggle-grid':
        App.state.gridOn = !App.state.gridOn;
        btnSetPressed('toggle-grid', App.state.gridOn);
        App.render.request();
        break;
      case 'toggle-minimap':
        App.toggleMinimap();
        break;
      case 'toggle-theme':
        App.toggleTheme();
        break;
      case 'add-page':
        App.addPage();
        break;
      case 'zoom-in':
        App.zoomStep(1.25);
        break;
      case 'zoom-out':
        App.zoomStep(1 / 1.25);
        break;
      case 'zoom-fit':
        App.fitContent();
        break;
      case 'zoom-reset':
        App.resetZoom();
        break;
      default:
        break;
    }
  }

  function btnSetPressed(action, pressed) {
    var btn = document.querySelector('[data-action="' + action + '"]');
    if (btn) btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  }

  function newDocument() {
    var doc = App.model.createDoc();
    App.state.doc = doc;
    App.state.currentPageId = doc.pages[0].id;
    App.state.selection = [];
    App.history.clear();
    App.overlay.clear();
    App.viewport.reset();
    App.onDocumentChanged();
    App.toast('已新建草稿');
  }

  function importJSONFile(file) {
    App.storage.readFileAsText(file).then(function (text) {
      var parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        App.toast('导入失败：文件不是合法 JSON', true);
        return;
      }
      var check = App.model.validate(parsed);
      if (!check.ok) {
        App.toast('导入失败：' + check.error, true);
        return;
      }
      App.state.doc = check.doc;
      App.state.currentPageId = check.doc.pages[0].id;
      App.state.selection = [];
      App.history.clear();
      App.overlay.clear();
      App.onDocumentChanged();
      App.toast('已导入草稿：' + file.name);
    }).catch(function (err) {
      App.toast('导入失败：' + (err.message || '未知错误'), true);
    });
  }

  /* ---------- 拖拽图片 / 粘贴 ---------- */

  function bindGlobalEvents() {
    el.stage.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    el.stage.addEventListener('drop', function (e) {
      e.preventDefault();
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (/^image\//.test(f.type)) {
          App.insertImageFile(f);
        } else if (/json$/i.test(f.name)) {
          importJSONFile(f);
        }
      }
    });

    document.addEventListener('paste', function (e) {
      var target = e.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            App.insertImageFile(file);
            return;
          }
        }
      }
    });

    global.addEventListener('resize', function () {
      App.render.resize();
      App.overlay.sync();
    });

    /* 画布容器尺寸变化时同步 backing store。
       若 CSS 尺寸与 canvas.width/height 不一致，画面会被拉伸，
       导致「按下位置」与实际绘制坐标错位。 */
    if (typeof global.ResizeObserver === 'function' && el.stage) {
      var resizeObserver = new global.ResizeObserver(function () {
        App.render.resize();
        App.overlay.sync();
      });
      resizeObserver.observe(el.stage);
    }
  }

  /* ---------- 启动 ---------- */

  App.init = function () {
    el.canvas = $('canvas');
    el.stage = $('stage');
    el.workspace = $('workspace');
    el.overlay = $('overlay');
    el.pageStrip = $('page-strip');
    el.inspector = $('inspector');
    el.toast = $('toast');
    el.zoomInput = $('zoom-input');
    el.stPages = $('st-pages');
    el.stSelection = $('st-selection');
    el.stZoom = $('st-zoom');
    el.stSave = $('st-save');
    el.stageHint = $('stage-hint');
    el.jsonInput = $('json-input');
    el.imageInput = $('image-input');
    el.penType = $('pen-type');
    el.penColor = $('pen-color');
    el.penWidth = $('pen-width');
    el.shapeKind = $('shape-kind');
    el.minimap = $('minimap');

    /* 主题偏好 */
    try {
      var savedTheme = global.localStorage.getItem('seewo-canvas:theme');
      if (savedTheme === 'light' || savedTheme === 'dark') {
        App.state.theme = savedTheme;
        document.documentElement.setAttribute('data-theme', savedTheme);
      }
    } catch (err) {
      /* 忽略存储异常 */
    }

    /* 文档：优先从 localStorage 恢复 */
    var restored = App.storage.load();
    if (restored) {
      App.state.doc = restored;
      App.state.currentPageId = restored.pages[0].id;
    } else {
      App.state.doc = App.model.createDoc();
      App.state.currentPageId = App.state.doc.pages[0].id;
    }

    App.render.init(el.canvas);
    App.overlay.init(el.overlay);
    App.tools.init(el.canvas);
    App.keyboard.init();
    App.minimap.init($('minimap-canvas'));

    App.overlay.setChangeHandler(function (id, value, original) {
      var e = App.model.findElement(App.state.doc, id);
      if (!e) return;
      /* 实时预览已改写了 e.text，撤销需回到打开编辑框时的原始内容 */
      var old = original !== undefined ? original : App.overlay.originalText();
      if (old === value) {
        App.onDocumentChanged();
        return;
      }
      App.history.execute({
        label: '编辑内容',
        apply: function () {
          e.text = value;
        },
        revert: function () {
          e.text = old;
        }
      });
      App.onDocumentChanged();
    });

    /* 编辑过程中的实时预览：只更新渲染与缩略图，不写历史、不落盘，
       待提交（回车或失焦）时再生成一条完整的撤销记录。 */
    App.onEditorPreview = function (id, text) {
      App.render.request();
      renderPageStrip();
    };

    bindToolbar();
    bindGlobalEvents();

    App.storage.onStatus = function (text, isError) {
      if (!el.stSave) return;
      el.stSave.textContent = text;
      el.stSave.style.color = isError ? 'var(--color-danger)' : '';
    };

    App.setTool('select');
    updateHint();
    App.onDocumentChanged();
    updateHistoryUI();
    App.render.resize();

    /* 首帧后隐藏提示条 */
    setTimeout(function () {
      if (el.stageHint) el.stageHint.hidden = true;
    }, 4000);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', App.init);
  } else {
    App.init();
  }
})(window);
