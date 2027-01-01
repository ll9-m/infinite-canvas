/* viewport.js — 视口矩阵：世界坐标 ↔ 屏幕坐标、缩放锚点、平移、可见区域 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var viewport = (App.viewport = {});

  var MIN_SCALE = 0.05;
  var MAX_SCALE = 8;

  viewport.MIN_SCALE = MIN_SCALE;   /* 默认下限 */
  viewport.MAX_SCALE = MAX_SCALE;   /* 默认上限 */

  /* 当前生效的缩放范围：可在「设置 → 缩放范围」里自定义 */
  viewport.limits = function () {
    var lo = MIN_SCALE;
    var hi = MAX_SCALE;
    if (App.settings && App.settings.get) {
      var mn = parseFloat(App.settings.get('zoomMin'));
      var mx = parseFloat(App.settings.get('zoomMax'));
      if (isFinite(mn) && mn > 0) lo = mn / 100;
      if (isFinite(mx) && mx > 0) hi = mx / 100;
    }
    if (hi <= lo) hi = lo * 2;
    return { min: lo, max: hi };
  };

  viewport.scale = 1;
  viewport.offsetX = 0;
  viewport.offsetY = 0;

  /* 画布元素尺寸（CSS 像素） */
  viewport.width = 0;
  viewport.height = 0;

  viewport.setSize = function (w, h) {
    viewport.width = w;
    viewport.height = h;
  };

  viewport.toWorld = function (sx, sy) {
    return {
      x: sx / viewport.scale + viewport.offsetX,
      y: sy / viewport.scale + viewport.offsetY
    };
  };

  viewport.toScreen = function (wx, wy) {
    return {
      x: (wx - viewport.offsetX) * viewport.scale,
      y: (wy - viewport.offsetY) * viewport.scale
    };
  };

  /* 以屏幕点为锚点设置缩放：锚点下的世界坐标保持不动 */
  viewport.setScaleAt = function (newScale, sx, sy) {
    var lim = viewport.limits();
    var s = Math.min(lim.max, Math.max(lim.min, newScale));
    if (s === viewport.scale) return false;
    var anchor = viewport.toWorld(sx, sy);
    viewport.scale = s;
    viewport.offsetX = anchor.x - sx / s;
    viewport.offsetY = anchor.y - sy / s;
    return true;
  };

  viewport.zoomBy = function (factor, sx, sy) {
    return viewport.setScaleAt(viewport.scale * factor, sx, sy);
  };

  viewport.panBy = function (dxScreen, dyScreen) {
    viewport.offsetX -= dxScreen / viewport.scale;
    viewport.offsetY -= dyScreen / viewport.scale;
  };

  viewport.panByWorld = function (dxWorld, dyWorld) {
    viewport.offsetX += dxWorld;
    viewport.offsetY += dyWorld;
  };

  /* 复位到 100%、原点：缩放范围可在设置里自定义且可能不含 100%，按 limits() 钳制，
     否则新建草稿 / 空页适配后会停在一个下一次滚轮就会跳走的越界值上 */
  viewport.reset = function () {
    var lim = viewport.limits();
    viewport.scale = Math.min(lim.max, Math.max(lim.min, 1));
    viewport.offsetX = 0;
    viewport.offsetY = 0;
  };

  /* 可见世界区域 */
  viewport.visibleWorld = function (padding) {
    var pad = padding || 0;
    return {
      x: viewport.offsetX - pad,
      y: viewport.offsetY - pad,
      w: viewport.width / viewport.scale + pad * 2,
      h: viewport.height / viewport.scale + pad * 2
    };
  };

  viewport.visibleIntersects = function (box) {
    if (!box) return false;
    var v = viewport.visibleWorld();
    return !(
      box.x + box.w < v.x ||
      box.x > v.x + v.w ||
      box.y + box.h < v.y ||
      box.y > v.y + v.h
    );
  };

  /* 将世界包围盒适配到视口 */
  viewport.fitBox = function (box, padding) {
    if (!box || box.w <= 0 || box.h <= 0) {
      viewport.reset();
      return;
    }
    var pad = padding == null ? 48 : padding;
    var availW = Math.max(1, viewport.width - pad * 2);
    var availH = Math.max(1, viewport.height - pad * 2);
    var s = Math.min(availW / box.w, availH / box.h);
    var lim = viewport.limits();
    s = Math.min(lim.max, Math.max(lim.min, s));
    viewport.scale = s;
    viewport.offsetX = box.x - (viewport.width / s - box.w) / 2;
    viewport.offsetY = box.y - (viewport.height / s - box.h) / 2;
  };

  /* 网格步长：取 base 的 2 的幂次倍数，使「步长 × 缩放」≈ 40 屏幕像素，
     从而在 8~64px 的视觉区间内自适应，避免摩尔纹。 */
  viewport.gridStep = function (base) {
    var target = base || 40;
    var s = viewport.scale;
    if (!s || s <= 0) return target;
    var ideal = target / s;                    /* 理想世界步长 */
    var k = Math.round(Math.log(ideal / target) / Math.LN2);
    if (!isFinite(k)) k = 0;
    var step = target * Math.pow(2, k);
    var screenStep = step * s;
    /* 兜底：确保屏幕间距落在 8~64 px */
    while (screenStep < 8 && step < target * 4096) {
      step *= 2;
      screenStep = step * s;
    }
    while (screenStep > 64 && step > target / 4096) {
      step /= 2;
      screenStep = step * s;
    }
    return step;
  };
})(window);
