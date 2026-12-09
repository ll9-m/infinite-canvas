/* status.js — 状态条与画布提示 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* ---------- 状态条 ---------- */

  function updateStatus() {
    var doc = App.state.doc;
    var pageIndex = doc.pages.findIndex(function (p) {
      return p.id === App.state.currentPageId;
    });
    if (App.el.stPages) App.el.stPages.textContent = '第 ' + (pageIndex + 1) + ' / ' + doc.pages.length + ' 页';
    if (App.el.stSelection) {
      var n = App.state.selection.length;
      App.el.stSelection.textContent = n ? '已选中 ' + n + ' 个对象' : '未选中对象';
    }
    App.updateZoomUI();
    App.updateHistoryUI();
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
    if (!App.el.stageHint) return;
    var hint = HINTS[App.state.activeTool];
    if (!hint) {
      App.el.stageHint.hidden = true;
      return;
    }
    App.el.stageHint.textContent = hint;
    App.el.stageHint.hidden = false;
  }

/* 供其它模块调用 */
App.updateStatus = updateStatus;

/* 供其它模块调用 */
App.updateHistoryUI = updateHistoryUI;

/* 供其它模块调用 */
App.updateHint = updateHint;

})(window);
