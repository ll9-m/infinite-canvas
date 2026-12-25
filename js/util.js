/* util.js — 通用小工具：DOM 查询与 HTML 转义（各模块共用） */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* 应用版本号：设置里的「关于」与「应用与更新」共用这一处。
     每次发布都要 +1 —— sw.js 的缓存版本由它派生，两处不会漏改。 */
  App.VERSION = '1.3.7';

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
