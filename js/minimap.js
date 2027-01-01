/* minimap.js — 小地图：显示当前页内容轮廓与视口位置，支持点击/拖动跳转 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var minimap = (App.minimap = {});

  var canvas = null;
  var ctx = null;
  var dragging = false;
  var mapBounds = null;  /* {x,y,w,h} 内容包围盒（世界坐标） */
  var mapScale = 1;
  var mapOffsetX = 0;    /* 内容在短边方向的居中留白（像素） */
  var mapOffsetY = 0;

  minimap.init = function (canvasEl) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');

    canvas.addEventListener('pointerdown', function (e) {
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      jumpTo(e);
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', function (e) {
      if (dragging) jumpTo(e);
    });
    canvas.addEventListener('pointerup', function (e) {
      dragging = false;
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    });
    canvas.addEventListener('pointercancel', function () {
      dragging = false;
    });
  };

  function jumpTo(e) {
    if (!mapBounds) return;
    var rect = canvas.getBoundingClientRect();
    var mx = e.clientX - rect.left;
    var my = e.clientY - rect.top;
    /* 与 draw 的映射保持一致：内容按 mapScale 等比缩放并在短边方向居中，
       点击坐标要先扣掉居中留白再除以比例。原先按整幅线性映射，内容与小地图
       长宽比不同时点击会偏到别处。 */
    var wx = mapBounds.x + (mx - mapOffsetX) / mapScale;
    var wy = mapBounds.y + (my - mapOffsetY) / mapScale;
    var vp = App.viewport;
    vp.offsetX = wx - vp.width / 2 / vp.scale;
    vp.offsetY = wy - vp.height / 2 / vp.scale;
    App.onViewportChanged();
  }

  minimap.draw = function () {
    if (!ctx) return;
    var rect = canvas.getBoundingClientRect();
    var dpr = Math.min(3, global.devicePixelRatio || 1);
    if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = App.render.canvasBackground();
    ctx.fillRect(0, 0, rect.width, rect.height);

    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    if (!page) return;

    /* 内容包围盒：并入当前视口，保证始终有内容可显示 */
    var content = App.model.boundsOf(page, page.elements.map(function (e) {
      return e.id;
    }));
    var view = App.viewport.visibleWorld();
    var box;
    if (content) {
      box = {
        x: Math.min(content.x, view.x),
        y: Math.min(content.y, view.y),
        w: Math.max(content.x + content.w, view.x + view.w) - Math.min(content.x, view.x),
        h: Math.max(content.y + content.h, view.y + view.h) - Math.min(content.y, view.y)
      };
    } else {
      box = view;
    }
    if (!box.w || !box.h) return;

    mapBounds = box;
    mapScale = Math.min(rect.width / box.w, rect.height / box.h);
    mapOffsetX = (rect.width - box.w * mapScale) / 2;
    mapOffsetY = (rect.height - box.h * mapScale) / 2;

    /* 内容缩略 */
    ctx.save();
    ctx.translate(mapOffsetX - box.x * mapScale, mapOffsetY - box.y * mapScale);
    ctx.scale(mapScale, mapScale);
    ctx.globalAlpha = 0.85;
    App.render.drawPageTo(ctx, page, { scale: 1, offsetX: 0, offsetY: 0 });
    ctx.restore();

    /* 视口框 */
    var vp = App.viewport;
    var vs = {
      x: (view.x - box.x) * mapScale + (rect.width - box.w * mapScale) / 2,
      y: (view.y - box.y) * mapScale + (rect.height - box.h * mapScale) / 2,
      w: view.w * mapScale,
      h: view.h * mapScale
    };
    ctx.save();
    ctx.strokeStyle = App.render.selectionColor();
    ctx.lineWidth = 1.5;
    ctx.strokeRect(vs.x, vs.y, vs.w, vs.h);
    ctx.restore();
  };

  minimap.refresh = function () {
    if (App.state.minimapOn) minimap.draw();
  };
})(window);
