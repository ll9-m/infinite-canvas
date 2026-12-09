/* tooltip.js — 共享浮层提示
   顶栏为横向可滚动容器，CSS 伪元素提示会被 overflow 裁切，
   因此统一用 fixed 定位的浮层实现，支持鼠标悬停与键盘聚焦。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var tooltip = (App.tooltip = {});

  var node = null;
  var current = null;

  var SELECTOR = '[data-tip], .tb-chip, .palette-chip';

  function ensure() {
    if (node) return node;
    node = document.createElement('div');
    node.className = 'ui-tip';
    node.setAttribute('role', 'presentation');
    node.hidden = true;
    document.body.appendChild(node);
    return node;
  }

  function textFor(el) {
    if (!el) return '';
    return el.getAttribute('data-tip') || el.getAttribute('aria-label') || '';
  }

  function place(el) {
    var n = ensure();
    var text = textFor(el);
    if (!text) return;
    n.textContent = text;
    n.hidden = false;

    var r = el.getBoundingClientRect();
    var tr = n.getBoundingClientRect();

    /* 水平居中并夹在视口内 */
    var x = r.left + r.width / 2 - tr.width / 2;
    x = Math.max(8, Math.min(x, global.innerWidth - tr.width - 8));

    /* 优先显示在下方；下方空间不足则翻到上方 */
    var y = r.bottom + 8;
    if (y + tr.height > global.innerHeight - 8) {
      y = Math.max(8, r.top - tr.height - 8);
    }
    n.style.left = x + 'px';
    n.style.top = y + 'px';
  }

  function show(el) {
    if (!el || !textFor(el)) return;
    current = el;
    place(el);
  }

  function hide() {
    current = null;
    if (node) node.hidden = true;
  }

  function closestTarget(e) {
    var t = e.target;
    if (!t || !t.closest) return null;
    return t.closest(SELECTOR);
  }

  tooltip.init = function () {
    document.addEventListener('mouseover', function (e) {
      var el = closestTarget(e);
      if (el) show(el);
    });
    document.addEventListener('mouseout', function (e) {
      var el = closestTarget(e);
      if (el && (!e.relatedTarget || !el.contains(e.relatedTarget))) hide();
    });
    document.addEventListener('focusin', function (e) {
      var el = closestTarget(e);
      if (el) show(el);
    });
    document.addEventListener('focusout', hide);
    /* 页面滚动时收起提示，避免位置错乱 */
    global.addEventListener('scroll', hide, true);
    global.addEventListener('resize', hide);
  };

  tooltip.show = show;
  tooltip.hide = hide;
})(window);
