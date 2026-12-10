/* zoom.js — 缩放与视口适配 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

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
    var page = App.currentPage();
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

  /* 应用自定义的缩放范围：更新输入框的 min/max，并把当前缩放夹回区间 */
  App.applyZoomLimits = function () {
    var lim = App.viewport.limits();
    if (App.el.zoomInput) {
      App.el.zoomInput.min = String(Math.round(lim.min * 100));
      App.el.zoomInput.max = String(Math.round(lim.max * 100));
    }
    var vp = App.viewport;
    if (vp.scale > lim.max || vp.scale < lim.min) {
      vp.setScaleAt(Math.min(lim.max, Math.max(lim.min, vp.scale)), vp.width / 2, vp.height / 2);
      App.onViewportChanged();
    }
    updateZoomUI();
  };

  function updateZoomUI() {
    var pct = Math.round(App.viewport.scale * 100);
    if (App.el.zoomInput && document.activeElement !== App.el.zoomInput) {
      App.el.zoomInput.value = String(pct);
    }
    if (App.el.stZoom) App.el.stZoom.textContent = '缩放 ' + pct + '%';
  }

/* 供其它模块调用 */
App.updateZoomUI = updateZoomUI;

})(window);
