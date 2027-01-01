/* layers.js — 图层顺序与等间距排列 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* ---------- z 顺序 ---------- */

  function reorder(mode) {
    var page = App.currentPage();
    if (!page) return;
    var ids = App.state.selection.slice();
    if (!ids.length) return;

    /* 生效顺序 = 按图层排序后的顺序。渲染按图层排序，
       所以「上移 / 下移」必须在这个顺序上交换；只改数组顺序的话，
       被置顶过（layer 更大）的对象压不下去，操作看起来毫无反应。 */
    var order = App.model.sortedElements(page).map(function (e) {
      return e.id;
    });
    var before = order.slice();

    /* 选中的元素按 z 序从高到低排列，便于逐个交换 */
    var selectedByZ = order.filter(function (id) {
      return ids.indexOf(id) >= 0;
    });

    if (mode === 'front') {
      var rest = order.filter(function (id) {
        return ids.indexOf(id) === -1;
      });
      order = rest.concat(selectedByZ);
    } else if (mode === 'back') {
      var rest2 = order.filter(function (id) {
        return ids.indexOf(id) === -1;
      });
      order = selectedByZ.concat(rest2);
    } else if (mode === 'forward') {
      /* 从最上层往下逐个与「上方未选中的元素」交换 */
      for (var i = selectedByZ.length - 1; i >= 0; i--) {
        var id = selectedByZ[i];
        var idx = order.indexOf(id);
        if (idx < 0 || idx >= order.length - 1) continue;
        var nextId = order[idx + 1];
        if (ids.indexOf(nextId) !== -1) continue;   /* 下一个也是选中的，整体上移 */
        order.splice(idx, 1);
        order.splice(idx + 1, 0, id);
      }
    } else if (mode === 'backward') {
      /* 从最下层往上逐个与「下方未选中的元素」交换 */
      for (var j = 0; j < selectedByZ.length; j++) {
        var id2 = selectedByZ[j];
        var idx2 = order.indexOf(id2);
        if (idx2 <= 0) continue;
        var prevId = order[idx2 - 1];
        if (ids.indexOf(prevId) !== -1) continue;
        order.splice(idx2, 1);
        order.splice(idx2 - 1, 0, id2);
      }
    }

    var after = order.slice();

    /* 生效顺序没有变化（已在最底层还往下移 / 最顶层还往上移）：不入撤销栈、不触发保存。
       也不能靠比较图层号判断 —— 上移 / 下移会把整页图层号归一化成 0..n-1，
       顺序没变时图层号仍可能变，但画面上什么都没发生。 */
    if (after.join(',') === before.join(',')) return;

    /* 置于顶层 / 底层时同步调整图层号；
       上移 / 下移则把图层号整体重排成新的生效顺序 */
    var layerBefore = {};
    var layerAfter = {};
    page.elements.forEach(function (el) {
      layerBefore[el.id] = el.layer || 0;
      layerAfter[el.id] = layerBefore[el.id];
    });
    if (mode === 'front') {
      var topLayer = App.model.maxLayer(page) + 1;
      ids.forEach(function (id) { layerAfter[id] = topLayer; });
    } else if (mode === 'back') {
      ids.forEach(function (id) { layerAfter[id] = 0; });
    } else {
      after.forEach(function (id, i) { layerAfter[id] = i; });
    }

    function applyLayers(map2) {
      page.elements.forEach(function (el) {
        if (map2[el.id] !== undefined) el.layer = map2[el.id];
      });
    }

    App.history.execute({
      label: '调整层级',
      apply: function () {
        applyOrder(page, after);
        applyLayers(layerAfter);
      },
      revert: function () {
        applyOrder(page, before);
        applyLayers(layerBefore);
      }
    });
    App.onDocumentChanged();
  }

  function applyOrder(page, order) {
    var map = {};
    page.elements.forEach(function (e) {
      map[e.id] = e;
    });
    var next = [];
    order.forEach(function (id) {
      if (map[id]) {
        next.push(map[id]);
        delete map[id];
      }
    });
    page.elements.forEach(function (e) {
      if (map[e.id]) next.push(e);
    });
    page.elements = next;
  }

  App.reorder = reorder;

  /* ---------- 等间距 ---------- */

  App.distributeSelection = function (mode) {
    var page = App.currentPage();
    if (!page) return;
    /* 吸附在对象上的连线跟随两端对象，不参与分布 */
    var ids = App.state.selection.slice().filter(function (id) {
      var el = App.model.findInPage(page, id);
      return el && !(el.type === 'connector' && (el.fromId || el.toId));
    });
    if (ids.length < 3) {
      App.toast('至少选择 3 个对象才能等间距分布');
      return;
    }
    var snapshot = App.capturePositions(ids);
    var origin = App.model.clone(snapshot);

    App.history.execute({
      label: '等间距分布',
      apply: function () {
        App.interaction.distribute(ids, mode);
      },
      revert: function () {
        App.restorePositions(ids, origin);
      }
    });
    App.onDocumentChanged();
    App.toast('已按' + (mode === 'h' ? '水平' : mode === 'v' ? '垂直' : '网格') + '等间距排列');
  };

})(window);
