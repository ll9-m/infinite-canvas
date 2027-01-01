/* inspector.js — 属性面板（对象检查器） */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  var inspectorSignature = '';   /* 属性面板当前渲染的选中集合签名 */
  var manualOpen = false;        /* 用户手动打开过属性面板 */
  var suppressed = false;        /* 用户手动关闭过属性面板 */

  /* 属性面板是否应当显示：设置允许自动展开，或用户手动打开过，且没有被手动关闭 */
  function shouldShowInspector() {
    var autoOpen = !App.settings || App.settings.get('inspectorAutoOpen') !== false;
    if (suppressed) return false;
    return autoOpen || manualOpen;
  }

  /* 状态栏「属性」按钮的按下状态 */
  function updateInspectorButton() {
    var btn = App.el.stInspector;
    if (!btn) return;
    var visible = !!(App.el.inspector && !App.el.inspector.hidden);
    btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
  }

  /* 手动展开 / 收起属性面板 */
  App.toggleInspector = function () {
    if (!App.state.selection.length) {
      App.toast('请先选中一个对象');
      return;
    }
    var visible = !!(App.el.inspector && !App.el.inspector.hidden);
    if (visible) {
      suppressed = true;
      manualOpen = false;
    } else {
      suppressed = false;
      manualOpen = true;
    }
    inspectorSignature = '';
    renderInspector();
  };

  /* 设置里的「自动展开」开关变化后立即生效 */
  App.onInspectorPrefChanged = function () {
    suppressed = false;
    inspectorSignature = '';
    renderInspector();
  };

  /* 绑定状态栏的「属性」按钮 */
  App.initInspector = function () {
    var btn = App.el.stInspector;
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function () {
      App.toggleInspector();
    });
    updateInspectorButton();
  };

  /* 仅当选中集合真的变化时才重建面板 DOM：
     拖动过程中会重复触发选中事件，若每次重建，
     输入框会失焦并触发 change，产生额外位移与历史记录。 */
  App.syncInspector = function (force) {
    var sig = App.state.selection.slice().sort().join(',');
    if (force || sig !== inspectorSignature) {
      inspectorSignature = sig;
      renderInspector();
    } else {
      updateInspectorValues();
    }
  };

  /* ---------- 属性面板 ---------- */

  function renderInspector() {
    if (!App.el.inspector) return;
    var ids = App.state.selection.slice();
    var page = App.currentPage();

    if (!ids.length || !page || !shouldShowInspector()) {
      App.el.inspector.hidden = true;
      App.el.inspector.innerHTML = '';
      App.el.workspace.classList.remove('has-inspector');
      inspectorSignature = '';
      updateInspectorButton();
      return;
    }

    /* 属性面板以浮层显示，不会改变画布尺寸 —— 这一点很关键：
       若面板挤压画布，canvas 的 CSS 尺寸与 backing store 会不一致，
       导致画面被拉伸，进而使「按下位置」与「绘制起点」错位、
       缩放手柄也无法命中。 */
    App.el.inspector.hidden = false;
    App.el.workspace.classList.add('has-inspector');
    updateInspectorButton();

    var box = App.model.boundsOf(page, ids);
    var single = ids.length === 1 ? App.model.findInPage(page, ids[0]) : null;

    /* 选中对象可能已被撤销移除，此时退回为无选中状态 */
    if (!box) {
      App.el.inspector.hidden = true;
      App.el.inspector.innerHTML = '';
      App.el.workspace.classList.remove('has-inspector');
      inspectorSignature = '';
      App.state.selection = [];
      updateInspectorButton();
      return;
    }

    var html = '';

    html += '<section class="insp-section"><h3 class="insp-title">选中对象</h3>';
    html += '<p class="insp-meta">' + (single ? App.overlay.describe(single) : ids.length + ' 个对象') + '</p>';
    html += '</section>';

    /* 思维导图：父子 / 兄弟关系操作 */
    if (single && single.type === 'mindNode') {
      var parentNode = App.mindParent(page, single.id);
      var childCount = App.mindChildren(page, single.id).length;
      html += '<section class="insp-section"><h3 class="insp-title">思维导图关系</h3>';
      html += '<p class="insp-meta">父级：' +
        (parentNode ? App.escapeHtml(parentNode.text || '未命名') : '无（根节点）') +
        ' · 子节点：' + childCount + ' 个</p>';
      html += '<div class="insp-actions" style="margin-top:var(--space-2)">';
      html += '<button type="button" class="insp-btn" data-insp="mind-child">添加子节点</button>';
      html += '<button type="button" class="insp-btn" data-insp="mind-sibling">添加同级节点</button>';
      html += '<button type="button" class="insp-btn is-danger" data-insp="mind-delete">删除本分支</button>';
      html += '</div></section>';
    }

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
    /* 图层：仅单选时可调 */
    if (single) {
      var maxLayer = App.model.maxLayer(page);
      html += '<div class="insp-row">';
      html += '<div class="insp-field"><label for="insp-layer">图层</label><input id="insp-layer" type="number" step="1" min="0" max="' +
        maxLayer + '" value="' + Math.round(single.layer || 0) + '"></div>';
      html += '</div>';
    }

    /* 旋转：仅当选中的对象可旋转时显示 */
    var rotatable = ids.some(function (id) {
      var e = App.model.findInPage(page, id);
      return !!(e && App.model.canRotate(e));
    });
    if (rotatable) {
      html += '<div class="insp-row">';
      html += '<div class="insp-field"><label for="insp-angle">旋转</label><input id="insp-angle" type="number" step="1" min="-360" max="360" value="' +
        Math.round(single ? (single.angle || 0) : 0) + '"></div>';
      html += '</div>';
    }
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

    /* 自由变换：锚点编辑 */
    if (single && single.type === 'shape') {
      html += '<section class="insp-section"><h3 class="insp-title">自由变换</h3><div class="insp-actions">';
      if (App.state.anchorEdit === single.id) {
        html += '<button type="button" class="insp-btn" data-insp="anchor-done">完成锚点编辑</button>';
      } else {
        html += '<button type="button" class="insp-btn" data-insp="anchor-edit">编辑锚点（拖圆点改形状）</button>';
      }
      html += '</div></section>';
    }

    /* 组合：只有当前选中集就是这个组合时才显示「取消组合」
       （组合会一直保留到用户显式解散，选中别的对象时不应误显示） */
    var grouped = App.interaction.isGroupSelected ? App.interaction.isGroupSelected() :
      !!(App.interaction.isGrouped && App.interaction.isGrouped());
    html += '<section class="insp-section"><h3 class="insp-title">组合</h3><div class="insp-actions">';
    if (grouped) {
      html += '<button type="button" class="insp-btn" data-insp="ungroup">取消组合</button>';
    } else if (ids.length >= 2) {
      html += '<button type="button" class="insp-btn" data-insp="group">组合这 ' + ids.length + ' 个对象</button>';
    }
    html += '</div></section>';

    html += '<section class="insp-section"><h3 class="insp-title">操作</h3><div class="insp-actions">';
    html += '<button type="button" class="insp-btn" data-insp="edit">编辑内容</button>';
    html += '<button type="button" class="insp-btn is-danger" data-insp="delete">删除对象</button>';
    html += '</div></section>';

    App.el.inspector.innerHTML = html;

    bindInspectorEvents(ids, single);
  }

  /* 仅更新属性面板中的数值，不重建 DOM。
     拖动过程中每帧都会调用，若重建 HTML 会导致：
     1) 输入框失焦（用户正在输入时被中断）
     2) 触发 change 事件 → 产生多余的历史记录与额外位移 */
  function updateInspectorValues() {
    if (!App.el.inspector || App.el.inspector.hidden) return;
    var page = App.currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) return;
    var box = App.model.boundsOf(page, ids);
    if (!box) return;
    var single = ids.length === 1 ? App.model.findInPage(page, ids[0]) : null;

    function refresh(id, value) {
      var input = App.$(id);
      if (!input || document.activeElement === input) return;   /* 正在编辑时不要覆盖 */
      var next = String(value);
      if (input.value !== next) input.value = next;
    }

    refresh('insp-x', Math.round(box.x));
    refresh('insp-y', Math.round(box.y));
    refresh('insp-w', Math.round(box.w));
    refresh('insp-h', Math.round(box.h));
    /* 撤销 / 重做也会走到这里：图层、旋转、字号、颜色要跟着文档一起刷新 */
    if (single) {
      refresh('insp-angle', Math.round(single.angle || 0));
      refresh('insp-layer', Math.round(single.layer || 0));
      if (single.type === 'text' || single.type === 'note' || single.type === 'mindNode') {
        refresh('insp-fs', single.fontSize || 16);
        var colorValue = single.type === 'note'
          ? (single.color || '#1C1917')
          : (single.color || App.render.resolveTextColor(single));
        refresh('insp-color', colorValue);
      }
    } else {
      refresh('insp-angle', 0);
    }

    var meta = App.el.inspector.querySelector('.insp-meta');
    if (meta) {
      var label = single ? App.overlay.describe(single) : ids.length + ' 个对象';
      if (meta.textContent !== label) meta.textContent = label;
    }
  }

  function bindInspectorEvents(ids, single) {
    var xInput = App.$('insp-x');
    var yInput = App.$('insp-y');
    var wInput = App.$('insp-w');
    var hInput = App.$('insp-h');
    function applyGeometry() {
      var page = App.currentPage();
      var nx = parseFloat(xInput.value);
      var ny = parseFloat(yInput.value);
      var nw = parseFloat(wInput.value);
      var nh = parseFloat(hInput.value);
      if (!isFinite(nx) || !isFinite(ny) || !isFinite(nw) || !isFinite(nh)) return;
      nw = Math.max(8, nw);
      nh = Math.max(8, nh);

      /* 以「此刻」的真实包围盒为基准：面板渲染之后对象可能已被拖动、撤销或缩放，
       再用渲染时的快照算偏移，位移会按原位置累加（拖到 500 后输入 520 会跑到 920） */
      var box = App.model.boundsOf(page, ids);
      if (!box) return;
      /* W/H 没改（仍是面板显示的整数值）时只移动，避免四舍五入带来细微缩放 */
      var resized = Math.abs(nw - Math.round(box.w)) > 0.5 || Math.abs(nh - Math.round(box.h)) > 0.5;
      var target = { x: nx, y: ny, w: resized ? nw : box.w, h: resized ? nh : box.h };

      var origin = App.capturePositions(ids);
      if (box.w > 0 && box.h > 0) {
        App.applyResize(ids, { positions: origin, box: box }, target);
      } else {
        ids.forEach(function (id) {
          var e = App.model.findInPage(page, id);
          if (e) App.interaction.translateElement(e, nx - box.x, ny - box.y);
        });
      }
      /* 吸附连线的端点由两端对象决定：先同步再比较，没实际变化就不占撤销步 */
      App.syncConnectorEndpoints();
      var final = App.capturePositions(ids);
      if (JSON.stringify(final) === JSON.stringify(origin)) return;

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

    /* Enter 只负责移开焦点：输入框失焦时浏览器会补发 change，由 change 统一提交一次。
       若在这里也应用一次，blur 触发的 change 会再应用一次（位移翻倍、多一条撤销记录）。 */
    function commitOnEnter(input) {
      return function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
        }
      };
    }

    [xInput, yInput, wInput, hInput].forEach(function (input) {
      if (!input) return;
      input.addEventListener('change', applyGeometry);
      input.addEventListener('keydown', commitOnEnter(input));
    });

    var angleInput = App.$('insp-angle');
    if (angleInput) {
      function applyAngle() {
        var v = parseFloat(angleInput.value);
        if (!isFinite(v)) return;
        App.setRotation(ids, v);
      }
      angleInput.addEventListener('change', applyAngle);
      angleInput.addEventListener('keydown', commitOnEnter(angleInput));
    }

    var layerInput = App.$('insp-layer');
    if (layerInput && single) {
      function applyLayer() {
        var v = parseInt(layerInput.value, 10);
        if (!isFinite(v)) return;
        var pg = App.currentPage();
        var el = App.model.findInPage(pg, single.id);
        if (!el) return;
        var max = App.model.maxLayer(pg);
        v = Math.max(0, Math.min(max, v));
        if ((el.layer || 0) === v) { layerInput.value = String(v); return; }
        var origin = App.capturePositions([single.id]);
        el.layer = v;
        var final = App.capturePositions([single.id]);
        App.history.execute({
          label: '调整图层',
          apply: function () {
            App.restorePositions([single.id], final);
          },
          revert: function () {
            App.restorePositions([single.id], origin);
          }
        });
        App.onDocumentChanged();
        if (App.syncInspector) App.syncInspector(true);
      }
      layerInput.addEventListener('change', applyLayer);
      layerInput.addEventListener('keydown', commitOnEnter(layerInput));
    }

    var fsInput = App.$('insp-fs');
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

    var colorInput = App.$('insp-color');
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

    Array.prototype.forEach.call(App.el.inspector.querySelectorAll('[data-insp]'), function (btn) {
      btn.addEventListener('click', function () {
        var action = btn.getAttribute('data-insp');
        if (action === 'z-front') App.reorder('front');
        else if (action === 'z-back') App.reorder('back');
        else if (action === 'z-forward') App.reorder('forward');
        else if (action === 'z-backward') App.reorder('backward');
        else if (action === 'dist-h') App.distributeSelection('h');
        else if (action === 'dist-v') App.distributeSelection('v');
        else if (action === 'dist-grid') App.distributeSelection('grid');
        else if (action === 'group') App.interaction.group();
        else if (action === 'ungroup') App.interaction.ungroup();
        else if (action === 'anchor-edit' && single) App.editAnchors(single.id);
        else if (action === 'anchor-done') App.exitAnchorEdit();
        else if (action === 'delete') App.deleteSelection();
        else if (action === 'edit' && single) App.editElement(single.id);
        else if (action === 'mind-child' && single) App.createMindChild(single.id);
        else if (action === 'mind-sibling' && single) App.createMindSibling(single.id);
        else if (action === 'mind-delete' && single) App.deleteMindSubtree(single.id);
      });
    });
  }

/* 供其它模块调用 */
App.renderInspector = renderInspector;

/* 供其它模块调用 */
App.updateInspectorValues = updateInspectorValues;

})(window);
