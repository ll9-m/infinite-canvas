/* dom-overlay.js — DOM 覆盖层：文本 / 便签 / 思维导图节点的实时呈现、可编辑代理、键盘可达焦点 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var overlay = (App.overlay = {});

  var root = null;
  var nodes = {};          /* id -> { el, kind } */
  var editor = null;       /* 当前编辑框 */
  var editingId = null;
  var onChange = null;     /* function(id, text) */
  var lastOrder = '';      /* 上次同步时的 DOM 顺序（用于避免无谓重排） */

  overlay.init = function (rootEl) {
    root = rootEl;
    root.addEventListener('mousedown', function (e) {
      /* 覆盖层元素不拦截指针交互（画布统一处理命中测试），
         仅编辑中的文本框需要保留指针事件。
         思维导图的「+」按钮也需要保留指针事件（否则点击会穿透到画布），
         但要放行其默认行为，否则按钮无法获得焦点。 */
      if (e.target === editor) return;
      var t = e.target;
      if (t && t.classList && t.classList.contains('ov-mind-add')) return;
      e.preventDefault();
    });

    /* 键盘焦点进入某个对象代理时，同步更新选中状态，
       使 Tab 遍历与选择状态保持一致。
       聚焦的对象已在选中集里（例如多选后按 Tab）则不动 —— 否则多选会被折叠成单选。 */
    root.addEventListener('focusin', function (e) {
      var id = e.target && e.target.dataset ? e.target.dataset.id : null;
      if (!id) return;
      var state = App.state;
      if (state.selection.indexOf(id) >= 0) return;
      App.interaction.select([id], false);
    });
  };

  overlay.setChangeHandler = function (fn) {
    onChange = fn;
  };

  overlay.isEditing = function () {
    return !!editor;
  };

  overlay.editingId = function () {
    return editingId;
  };

  function describe(el) {
    switch (el.type) {
      case 'text':
        return '文本：' + (el.text || '空文本');
      case 'note':
        return '便签：' + (el.text || '空便签');
      case 'mindNode':
        return '思维导图节点：' + (el.text || '空节点');
      case 'ink':
        return '手写笔迹';
      case 'shape':
        return '形状：' + el.kind;
      case 'image':
        return '图片：' + (el.name || '未命名');
      case 'connector':
        return '连线';
      default:
        return '对象';
    }
  }

  overlay.describe = describe;

  /* 取出承载文字的元素：
     普通文本 / 便签直接用节点本身；思维导图节点额外有「+」按钮子节点，
     必须用独立 span 承载文字，否则同步时会连按钮一起清掉。 */
  function textHolder(entry) {
    if (!entry) return null;
    if (entry.textEl) return entry.textEl;
    entry.textEl = entry.el._ovTextEl || entry.el;
    return entry.textEl;
  }

  /* ---------- 节点创建 ---------- */

  function createNode(el) {
    var node = document.createElement('div');
    node.className = 'ov-item';
    node.dataset.id = el.id;
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', describe(el));

    /* 显示由 Canvas 绘制，这里的节点只作为透明代理（可聚焦、可编辑、可读为无障碍） */
    node.classList.add('ov-ghost');

    if (el.type === 'text') {
      node.classList.add('ov-text');
      node.style.fontSize = (el.fontSize || 20) + 'px';
      node.style.lineHeight = ((el.fontSize || 20) * 1.45) + 'px';
      node.style.fontFamily = App.render.FONT_STACK;
    } else if (el.type === 'note') {
      node.classList.add('ov-note');
      node.style.background = el.bg || '#F5D76E';
      node.style.color = el.color || '#1C1917';
      node.style.fontSize = (el.fontSize || 16) + 'px';
      node.style.lineHeight = ((el.fontSize || 16) * 1.45) + 'px';
      node.style.fontFamily = App.render.FONT_STACK;
    } else if (el.type === 'mindNode') {
      node.classList.add('ov-mind');
      node.style.background = el.color || '#7C3AED';
      node.style.fontSize = (el.fontSize || 15) + 'px';
      node.style.fontFamily = App.render.FONT_STACK;

      /* 思维导图节点有「+」按钮子节点，文字必须放在独立 span 里 */
      var mindText = document.createElement('span');
      mindText.className = 'ov-mind-text';
      node.appendChild(mindText);
      node._ovTextEl = mindText;

      /* 右侧「+」：添加子节点；下方「+」：添加同级节点 */
      node.appendChild(makeMindAddButton('right', '添加子节点', function () {
        App.createMindChild(el.id);
      }));
      node.appendChild(makeMindAddButton('bottom', '添加同级节点', function () {
        App.createMindSibling(el.id);
      }));
    }
    return node;
  }

  /* 思维导图节点的「+」按钮 */
  function makeMindAddButton(pos, label, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ov-mind-add ov-mind-add-' + pos;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.textContent = '+';
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    b.addEventListener('pointerdown', function (e) {
      e.stopPropagation();
    });
    return b;
  }

  function createProxy(el, box) {
    var node = document.createElement('div');
    node.className = 'ov-item ov-proxy';
    node.dataset.id = el.id;
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', describe(el));
    node.style.pointerEvents = 'none';
    node.style.width = box.w + 'px';
    node.style.height = box.h + 'px';
    return node;
  }

  /* ---------- 同步 ---------- */

  overlay.sync = function () {
    if (!root) return;
    var state = App.state;
    var page = App.model.currentPage(state.doc, state.currentPageId);
    if (!page) return;

    var vp = App.viewport;
    var seen = {};
    /* 与画布一致：按图层顺序排列 */
    var elements = App.model.sortedElements(page);

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var box = App.model.bounds(el);
      if (!box) continue;
      seen[el.id] = true;

      var entry = nodes[el.id];
      var isDom = !!App.render.DOM_TYPES[el.type];

      if (!entry) {
        var node = isDom ? createNode(el) : createProxy(el, box);
        root.appendChild(node);
        entry = { el: node, kind: el.type, isProxy: !isDom, lastText: null, lastW: -1, textEl: node._ovTextEl || null };
        nodes[el.id] = entry;
      }

      /* 代理节点（画布绘制类型）跟随包围盒 */
      if (entry.isProxy) {
        var p = vp.toScreen(box.x, box.y);
        entry.el.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)';
        entry.el.style.width = box.w * vp.scale + 'px';
        entry.el.style.height = box.h * vp.scale + 'px';
        continue;
      }

      /* DOM 类型节点：跟随世界坐标定位（旋转绕自身中心） */
      var sp = vp.toScreen(el.x, el.y);
      entry.el.style.transform = 'translate(' + sp.x + 'px,' + sp.y + 'px)' +
        (el.angle ? ' rotate(' + el.angle + 'deg)' : '');
      entry.el.style.transformOrigin = '50% 50%';
      entry.el.style.width = el.w * vp.scale + 'px';
      entry.el.style.height = el.h * vp.scale + 'px';

      /* 字号随缩放变化，保证视觉与画布比例一致 */
      var scaledFont = (el.fontSize || 16) * vp.scale;
      entry.el.style.fontSize = scaledFont + 'px';

      /* 用户显式指定颜色时才覆盖，否则交给 CSS 主题变量处理 */
      if (el.type === 'text') {
        entry.el.style.color = el.color ? el.color : '';
      }

      if (entry.lastText !== el.text) {
        var holder = textHolder(entry);
        if (holder) holder.textContent = el.text || '';
        entry.lastText = el.text;
      }

      var label = describe(el);
      if (entry.el.getAttribute('aria-label') !== label) {
        entry.el.setAttribute('aria-label', label);
      }

      entry.el.style.zIndex = String(10 + i);
    }

    /* 清理已删除元素 */
    Object.keys(nodes).forEach(function (id) {
      if (!seen[id]) {
        if (nodes[id].el.parentNode) nodes[id].el.parentNode.removeChild(nodes[id].el);
        delete nodes[id];
      }
    });

    /* 保持 DOM 顺序与 z 序一致，使 Tab 遍历顺序符合视觉顺序。
       仅在顺序真正变化时重排，避免打断当前焦点。 */
    var desired = elements
      .map(function (el) {
        return nodes[el.id] ? el.id : null;
      })
      .filter(Boolean);
    if (desired.join(',') !== lastOrder) {
      var hadFocus = document.activeElement;
      var focusId = hadFocus && hadFocus.dataset ? hadFocus.dataset.id : null;
      desired.forEach(function (id) {
        root.appendChild(nodes[id].el);
      });
      lastOrder = desired.join(',');
      if (focusId && nodes[focusId]) {
        try {
          nodes[focusId].el.focus({ preventScroll: true });
        } catch (err) {
          /* 忽略焦点恢复失败 */
        }
      }
    }

    if (editor) positionEditor();
  };

  /* ---------- 编辑 ---------- */

  function positionEditor() {
    if (!editor || !editingId) return;
    var el = App.model.findElement(App.state.doc, editingId);
    if (!el) {
      overlay.closeEditor();
      return;
    }
    var vp = App.viewport;
    var p = vp.toScreen(el.x, el.y);
    /* 与对象节点一样带旋转：否则编辑框会出现在旋转前的位置，与文字脱节 */
    editor.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)' +
      (el.angle ? ' rotate(' + el.angle + 'deg)' : '');
    editor.style.transformOrigin = '50% 50%';
    editor.style.width = Math.max(80, el.w * vp.scale) + 'px';
    editor.style.height = Math.max(28, el.h * vp.scale) + 'px';
    editor.style.fontSize = (el.fontSize || 16) * vp.scale + 'px';
  }

  overlay.openEditor = function (el) {
    if (!el) return;
    overlay.closeEditor();
    editingId = el.id;
    editingOriginal = el.text || '';

    editor = document.createElement('textarea');
    editor.className = 'ov-editor';
    editor.setAttribute('aria-label', '编辑内容');
    editor.value = el.text || '';
    editor.style.pointerEvents = 'auto';
    /* 编辑框必须位于所有内容节点之上：便签等节点带不透明背景，
       若层级更低会遮挡输入，用户看不到自己输入的字（只在回车后才显示）。 */
    editor.style.zIndex = '9999';
    root.appendChild(editor);

    var vp = App.viewport;
    var p = vp.toScreen(el.x, el.y);
    editor.style.transform = 'translate(' + p.x + 'px,' + p.y + 'px)' +
      (el.angle ? ' rotate(' + el.angle + 'deg)' : '');
    editor.style.transformOrigin = '50% 50%';
    editor.style.width = Math.max(80, el.w * vp.scale) + 'px';
    editor.style.height = Math.max(28, el.h * vp.scale) + 'px';
    editor.style.fontSize = (el.fontSize || 16) * vp.scale + 'px';

    editor.addEventListener('keydown', function (e) {
      e.stopPropagation();
      /* 便签与文本统一：回车提交，Shift+回车换行 */
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        overlay.cancelEditor(true);
      }
    });
    editor.addEventListener('blur', function () {
      commit();
    });

    /* 输入过程中实时回显到元素本体：
       否则用户只能看到编辑框里的文字，而元素内容要等提交后才更新，
       视觉上像是「输入没有生效」。 */
    editor.addEventListener('input', function () {
      if (!editingId) return;
      var target = App.model.findElement(App.state.doc, editingId);
      if (!target) return;
      target.text = editor.value;
      previewed = true;
      /* 同步覆盖层节点（元素本体此时被编辑框遮住，提交后即可见） */
      var entry = nodes[editingId];
      if (entry) {
        entry.lastText = target.text;
        var holder = textHolder(entry);
        if (holder) holder.textContent = target.text;
      }
      if (typeof App.onEditorPreview === 'function') App.onEditorPreview(editingId, target.text);
    });

    editor.focus();
    editor.select();
  };

  /* ---------- 编辑生命周期 ----------
     preview : 输入过程中把文字实时写回元素（可见即所得），但不入历史
     commit  : 提交（回车 / 失焦），生成一条可撤销的记录
     cancel  : 放弃（Esc），回滚到打开编辑框时的内容
     close   : 关闭编辑框；若存在未提交内容，先提交，避免丢失输入          */

  var closing = false;
  var editingOriginal = '';   /* 打开编辑框时的原始内容，用于撤销回退 */
  var previewed = false;      /* 是否发生过实时预览写回 */

  /* 编辑前的原始文本（实时预览会先改写元素内容，撤销需回到这里） */
  overlay.originalText = function () {
    return editingOriginal;
  };

  function destroyEditor() {
    var node = editor;
    editor = null;
    editingId = null;
    previewed = false;
    editingOriginal = '';
    if (node && node.parentNode) {
      node.parentNode.removeChild(node);
    }
  }

  /* 键盘提交 / 取消后把焦点交还给对象代理：编辑框被移除时焦点会落到 body，
     键盘用户得从页面开头重新 Tab；当前若是文本类工具，再按 Enter 还会在视口中心新建对象。 */
  function focusAfterEdit(id) {
    var entry = nodes[id];
    var target = entry && entry.el && entry.el.parentNode ? entry.el : App.el.canvas;
    if (!target) return;
    try {
      target.focus({ preventScroll: true });
    } catch (err) {
      /* 忽略焦点恢复失败 */
    }
  }

  function commit(restoreFocus) {
    if (closing || !editor || !editingId) return;
    var id = editingId;
    var value = editor.value;
    var original = editingOriginal;
    destroyEditor();
    /* 原始值随回调一起传出：销毁编辑框后 editingOriginal 会被重置 */
    if (onChange) onChange(id, value, original);
    if (restoreFocus) focusAfterEdit(id);
  }

  /* 放弃编辑：实时预览已改写了元素内容，需回滚到原始内容。 */
  overlay.cancelEditor = function (restoreFocus) {
    if (closing) return;
    if (!editingId) {
      destroyEditor();
      return;
    }
    var id = editingId;
    var original = editingOriginal;
    destroyEditor();
    var target = App.model.findElement(App.state.doc, id);
    if (target && target.text !== original) {
      target.text = original;
      var entry = nodes[id];
      if (entry) {
        entry.lastText = original;
        var holder = textHolder(entry);
        if (holder) holder.textContent = original;
      }
      if (typeof App.onEditorPreview === 'function') App.onEditorPreview(id, original);
    }
    if (restoreFocus) focusAfterEdit(id);
  };

  /* 关闭编辑框：存在未提交内容时先提交，避免切换页面等情况丢失输入 */
  overlay.closeEditor = function () {
    if (closing) return;
    if (editor && editingId && previewed) {
      commit();
      return;
    }
    closing = true;
    destroyEditor();
    closing = false;
  };
  /* ---------- 键盘可达 ---------- */

  /* 当前获得焦点的对象 id（用于 Enter 进入编辑） */
  overlay.focusedId = function () {
    var active = document.activeElement;
    if (active && active.dataset && active.dataset.id) return active.dataset.id;
    return null;
  };

  overlay.clear = function () {
    Object.keys(nodes).forEach(function (id) {
      if (nodes[id].el.parentNode) nodes[id].el.parentNode.removeChild(nodes[id].el);
    });
    nodes = {};
    lastOrder = '';
    overlay.closeEditor();
  };
})(window);
