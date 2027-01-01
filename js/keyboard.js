/* keyboard.js — 全键盘操作：平移、缩放、选择、移动、创建、删除、复制、撤销 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var keyboard = (App.keyboard = {});

  var TOOL_KEYS = {
    v: 'select',
    p: 'pen',
    t: 'text',
    n: 'note',
    s: 'shape',
    c: 'connector',
    i: 'image',
    m: 'mindNode'
  };

  var PAN_STEP = 40;
  var MOVE_STEP = 1;

  function isTypingTarget(target) {
    if (!target) return false;
    var tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  /* 空格在按钮 / 链接上要留给浏览器原生激活，否则键盘用户按空格点不动按钮 */
  function isActivatable(target) {
    if (!target || !target.tagName) return false;
    var tag = target.tagName;
    return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' ||
      target.getAttribute('role') === 'button';
  }

  keyboard.init = function () {
    document.addEventListener('keydown', keyboard.onKeyDown);
    document.addEventListener('keyup', keyboard.onKeyUp);
  };

  keyboard.onKeyUp = function (e) {
    if (e.key === ' ' && !isTypingTarget(e.target)) {
      App.tools.setSpaceDown(false);
    }
  };

  keyboard.onKeyDown = function (e) {
    var state = App.state;
    var typing = isTypingTarget(e.target);
    var ctrl = e.ctrlKey || e.metaKey;

    /* 模态对话框打开时，画布快捷键一律让位：对话框自己处理 Esc / Tab。
       否则按 Delete 会删掉面板背后的对象、Esc 会重置工具与选中、字母会切工具。 */
    if (App.dialog && App.dialog.isOpen && App.dialog.isOpen()) return;

    /* 空格：临时平移模式 */
    if (e.key === ' ' && !typing && !isActivatable(e.target)) {
      App.tools.setSpaceDown(true);
      e.preventDefault();
      return;
    }

    /* 输入框内让位全部快捷键 */
    if (typing) return;

    /* 撤销 / 重做 */
    if (ctrl && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) App.redo();
      else App.undo();
      return;
    }
    if (ctrl && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      App.redo();
      return;
    }

    /* 缩放 */
    if (ctrl && (e.key === '0' || e.key === ')')) {
      e.preventDefault();
      App.resetZoom();
      return;
    }
    if (ctrl && (e.key === '1' || e.key === '!')) {
      e.preventDefault();
      App.fitContent();
      return;
    }
    if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
      e.preventDefault();
      App.zoomStep(1.25);
      return;
    }
    if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
      e.preventDefault();
      App.zoomStep(1 / 1.25);
      return;
    }

    /* 复制 / 粘贴 */
    if (ctrl && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      App.copySelection();
      return;
    }
    if (ctrl && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault();
      App.cutSelection();
      return;
    }
    if (ctrl && (e.key === 'v' || e.key === 'V')) {
      e.preventDefault();
      App.pasteClipboard();
      return;
    }
    if (ctrl && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      App.selectAll();
      return;
    }

    /* 小地图 */
    if (e.altKey && (e.key === '0' || e.key === ')')) {
      e.preventDefault();
      App.toggleMinimap();
      return;
    }

    /* 删除 */
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (state.selection.length) {
        e.preventDefault();
        App.deleteSelection();
      }
      return;
    }

    /* Enter：在当前焦点位置插入元素 */
    if (e.key === 'Enter' && !ctrl) {
      var focusedId = App.overlay.focusedId();
      if (focusedId) {
        e.preventDefault();
        App.editElement(focusedId);
        return;
      }
      if (state.activeTool !== 'select') {
        e.preventDefault();
        App.insertAtViewCenter();
        return;
      }
    }

    /* Tab 交给浏览器原生焦点顺序处理（画布 → 覆盖层对象 → 其余区域）。
       若在此处拦截会造成键盘陷阱（WCAG 2.1.2），因此不阻止默认行为。 */

    /* Tab：圆盘工具栏模式下用 Tab 展开工具组 */
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var isDisc = App.state.toolbarStyle === 'disc' ||
        document.documentElement.getAttribute('data-toolbar') === 'disc';
      if (isDisc && App.radialToolbar) {
        if (App.radialToolbar.isOpen()) {
          /* 菜单已打开：让原生 Tab 在工具之间移动，不拦截 */
          return;
        }
        /* 从画布按 Tab → 展开圆盘工具组并聚焦第一个工具 */
        var canvas = document.getElementById('canvas');
        if (canvas && document.activeElement === canvas) {
          e.preventDefault();
          App.radialToolbar.openAndFocus();
          return;
        }
      }
      return;
    }

    /* Escape：圆盘工具栏打开时先关闭菜单并把焦点交还画布 */
    if (e.key === 'Escape') {
      if (App.radialToolbar && App.radialToolbar.isOpen()) {
        e.preventDefault();
        App.radialToolbar.closeAndFocusCanvas();
        return;
      }
    }

    /* Escape：锚点编辑模式下先退出编辑 */
    if (e.key === 'Escape' && App.state && App.state.anchorEdit) {
      e.preventDefault();
      App.exitAnchorEdit();
      return;
    }

    /* Escape：取消选择 / 回到选择工具 */
    if (e.key === 'Escape') {
      App.interaction.clearSelection();
      App.setTool('select');
      return;
    }

    /* 方向键：平移画布 或 移动选中对象 */
    var arrows = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1]
    };
    if (arrows[e.key]) {
      var dir = arrows[e.key];
      if (state.selection.length) {
        e.preventDefault();
        var step = MOVE_STEP * (e.shiftKey ? 5 : 1);
        App.nudgeSelection(dir[0] * step, dir[1] * step);
      } else {
        e.preventDefault();
        var panStep = PAN_STEP * (e.shiftKey ? 5 : 1);
        App.viewport.panBy(-dir[0] * panStep, -dir[1] * panStep);
        App.onViewportChanged();
      }
      return;
    }

    /* 单字母工具切换 */
    if (!ctrl && !e.altKey && TOOL_KEYS[e.key.toLowerCase()] && e.key.length === 1) {
      e.preventDefault();
      App.setTool(TOOL_KEYS[e.key.toLowerCase()]);
    }
  };
})(window);
