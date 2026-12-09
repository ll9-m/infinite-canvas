/* history.js — 撤销 / 重做命令栈 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var history = (App.history = {});

  var MAX = 200;

  var undoStack = [];
  var redoStack = [];

  history.canUndo = function () {
    return undoStack.length > 0;
  };

  history.canRedo = function () {
    return redoStack.length > 0;
  };

  history.push = function (cmd) {
    undoStack.push(cmd);
    /* MAX 可在设置中调整 */
    var limit = typeof MAX === 'number' && MAX > 0 ? MAX : 200;
    if (undoStack.length > limit) undoStack.shift();
    redoStack.length = 0;
  };

  /* 执行命令：apply → 入栈 */
  history.execute = function (cmd) {
    cmd.apply();
    history.push(cmd);
    return cmd;
  };

  history.undo = function () {
    var cmd = undoStack.pop();
    if (!cmd) return null;
    cmd.revert();
    redoStack.push(cmd);
    return cmd;
  };

  history.redo = function () {
    var cmd = redoStack.pop();
    if (!cmd) return null;
    cmd.apply();
    undoStack.push(cmd);
    return cmd;
  };

  history.clear = function () {
    undoStack.length = 0;
    redoStack.length = 0;
  };

  history.undoLabel = function () {
    var cmd = undoStack[undoStack.length - 1];
    return cmd ? cmd.label : '';
  };

  history.redoLabel = function () {
    var cmd = redoStack[redoStack.length - 1];
    return cmd ? cmd.label : '';
  };

  /* 读取当前历史栈上限 */
  Object.defineProperty(history, 'MAX', {
    get: function () {
      return MAX;
    },
    enumerable: true
  });

  /* 调整历史栈上限（设置面板可改） */
  history.setLimit = function (n) {
    var v = parseInt(n, 10);
    if (!isFinite(v) || v < 10) v = 200;
    if (v > 1000) v = 1000;
    MAX = v;
    while (undoStack.length > MAX) undoStack.shift();
    return MAX;
  };
})(window);
