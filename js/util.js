/* util.js — 通用小工具：DOM 查询与 HTML 转义（各模块共用） */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* 按 id 取元素 */
  App.$ = function (id) {
    return document.getElementById(id);
  };

  /* HTML 转义 */
  App.escapeHtml = function (str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };
})(window);
