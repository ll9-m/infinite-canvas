/* tools.js — 指针交互状态机：绘制、选择、拖拽、缩放手柄、框选、缩放平移 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var tools = (App.tools = {});

  var canvas = null;
  var mode = 'idle'; /* idle | draw | move | resize | marquee | pan */
  var spaceDown = false;

  var drawPoints = [];
  var drawElement = null;

  var dragStart = null;   /* 世界坐标起点 */
  var dragCurrent = null;
  var dragOrigin = null;  /* {box, positions} */
  var dragOriginBox = null; /* 拖拽起点的包围盒（吸附计算基准） */
  var dragMoved = false;

  var marqueeStart = null;
  var resizeHandle = null;
  var resizeOrigin = null;
  var rotateStart = null;   /* 旋转起始信息 {center, startAngle, origin} */
  var anchorDrag = null;    /* 锚点拖动信息 {id, index, origin, snapshot} */

  var pointerId = null;

  tools.init = function (canvasEl) {
    canvas = canvasEl;

    canvas.addEventListener('pointerdown', tools.onPointerDown);
    canvas.addEventListener('pointermove', tools.onPointerMove);
    canvas.addEventListener('pointerup', tools.onPointerUp);
    canvas.addEventListener('pointercancel', tools.onPointerCancel);
    canvas.addEventListener('dblclick', tools.onDoubleClick);
    canvas.addEventListener('wheel', tools.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', function (e) {
      e.preventDefault();
    });
    /* 窗口失焦（切窗、系统弹窗）时鼠标松开事件会丢：若不取消，回到页面后对象会一直
       粘着指针走，松开时还提交一条错误的位移。按 pointercancel 的方式回滚。 */
    global.addEventListener('blur', function () {
      if (mode !== 'idle') tools.onPointerCancel({ pointerId: pointerId });
    });
  };

  /* 双击文本 / 便签 / 思维导图节点进入编辑 */
  tools.onDoubleClick = function (e) {
    var wp = worldPos(e);
    var hit = App.interaction.hitTest(wp.x, wp.y);
    if (hit && (hit.type === 'text' || hit.type === 'note' || hit.type === 'mindNode')) {
      App.interaction.select([hit.id], false);
      App.editElement(hit.id);
      e.preventDefault();
    }
  };

  tools.setSpaceDown = function (down) {
    spaceDown = down;
    if (canvas) {
      canvas.style.cursor = down ? 'grab' : '';
    }
  };

  tools.isDrawing = function () {
    return mode === 'draw';
  };

  function eventPos(e) {
    var rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function worldPos(e) {
    var p = eventPos(e);
    return App.viewport.toWorld(p.x, p.y);
  }

  /* ---------- 指针事件 ---------- */

  /* 移动按下：记录起点、位置快照与起始包围盒（吸附以它为基准） */
  function beginMove(e, wp) {
    mode = 'move';
    pointerId = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    dragStart = wp;
    dragCurrent = wp;
    dragMoved = false;
    dragOrigin = App.capturePositions(App.state.selection);
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    dragOriginBox = App.model.boundsOf(page, App.state.selection);
    e.preventDefault();
    return true;
  }

  /* 旋转手柄按下：记录旋转中心与起始角度 */
  function beginRotate(e, wp) {
    mode = 'rotate';
    pointerId = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    var frame = App.model.selectionFrame(page, App.state.selection);
    if (frame) {
      rotateStart = {
        center: { x: frame.cx, y: frame.cy },
        startAngle: Math.atan2(wp.y - frame.cy, wp.x - frame.cx),
        origin: App.capturePositions(App.state.selection)
      };
    }
    e.preventDefault();
  }

  /* 缩放手柄按下：记录起始框（含旋转角度）与位置快照 */
  function beginResize(e, handle) {
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    var frame = App.model.selectionFrame(page, App.state.selection);
    if (!frame) return false;
    /* 吸附连线的端点跟着两端对象走，缩放它只会写脏数据 */
    if (App.state.selection.length === 1) {
      var only = App.model.findInPage(page, App.state.selection[0]);
      if (only && !App.model.canResize(only)) return false;
    }
    mode = 'resize';
    pointerId = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    resizeHandle = handle;
    resizeOrigin = {
      box: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      angle: frame.angle || 0,
      center: { x: frame.cx, y: frame.cy },
      positions: App.capturePositions(App.state.selection)
    };
    e.preventDefault();
    return true;
  }

  /* 每个手柄对面那个「锚点」：缩放时它应该原地不动 */
  var ANCHOR_OF = { nw: 'se', n: 's', ne: 'sw', e: 'w', se: 'nw', s: 'n', sw: 'ne', w: 'e' };

  function boxPoint(box, id) {
    var mx = box.x + box.w / 2;
    var my = box.y + box.h / 2;
    var map = {
      nw: [box.x, box.y], n: [mx, box.y], ne: [box.x + box.w, box.y], e: [box.x + box.w, my],
      se: [box.x + box.w, box.y + box.h], s: [mx, box.y + box.h], sw: [box.x, box.y + box.h], w: [box.x, my]
    };
    var p = map[id] || [mx, my];
    return { x: p[0], y: p[1] };
  }

  function rotatePoint(p, c, deg) {
    if (!deg) return { x: p.x, y: p.y };
    var a = deg * Math.PI / 180;
    var cs = Math.cos(a), sn = Math.sin(a);
    var dx = p.x - c.x, dy = p.y - c.y;
    return { x: c.x + dx * cs - dy * sn, y: c.y + dx * sn + dy * cs };
  }

  /* 旋转过的对象缩放后，对象会绕新中心旋转，
     这里补一段平移，把被拖手柄的对角拉回原来的世界位置 */
  function keepResizeAnchor(newBox) {
    var id = ANCHOR_OF[resizeHandle];
    if (!id || !resizeOrigin) return;
    var oldBox = resizeOrigin.box;
    var oldC = { x: oldBox.x + oldBox.w / 2, y: oldBox.y + oldBox.h / 2 };
    var newC = { x: newBox.x + newBox.w / 2, y: newBox.y + newBox.h / 2 };
    var before = rotatePoint(boxPoint(oldBox, id), oldC, resizeOrigin.angle);
    var after = rotatePoint(boxPoint(newBox, id), newC, resizeOrigin.angle);
    var dx = before.x - after.x;
    var dy = before.y - after.y;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return;
    App.translatePositions(App.state.selection, dx, dy);
  }

  tools.onPointerDown = function (e) {
    if (e.button === 2) return;
    var state = App.state;

    /* 平移：中键 或 空格+左键 */
    if (e.button === 1 || (spaceDown && e.button === 0)) {
      mode = 'pan';
      pointerId = e.pointerId;
      dragStart = eventPos(e);
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
      e.preventDefault();
      return;
    }

    if (e.button !== 0) return;
    canvas.focus({ preventScroll: true });

    var sp = eventPos(e);
    var wp = worldPos(e);
    var tool = state.activeTool;

    /* 添加类工具（画笔 / 形状 / 文本 / 便签 / 图片 / 连线 / 思维导图）下的优先级：
       1. 旋转 / 缩放手柄
       2. 已选中对象内部 —— 先移动，不再新建
       3. 其余情况才真正落笔建对象 */
    if (tool !== 'select' && state.selection.length && !state.anchorEdit) {
      var grabHandle = App.interaction.hitHandle(sp.x, sp.y);
      if (grabHandle === 'rotate') {
        beginRotate(e, wp);
        return;
      }
      if (grabHandle) {
        if (beginResize(e, grabHandle)) return;
      }

      /* 画笔刚画完会自动选中那一笔：此时指针往往还落在它身上，
         若也走「移动优先」就没法连着画了，所以这一种情况仍然落笔。
         按住 Alt 可以强制新建，方便在被选中的对象上继续画。 */
      var penJustDrew = tool === 'pen' && state.selectionFromDraw;
      var selHit = App.interaction.hitTest(wp.x, wp.y);
      if (selHit && state.selection.indexOf(selHit.id) >= 0 && !penJustDrew && !e.altKey) {
        if (beginMove(e, wp)) return;
      }
    }

    if (tool === 'pen') {
      mode = 'draw';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      drawPoints = [{ x: wp.x, y: wp.y }];
      drawElement = App.model.create('ink', {
        penType: state.penType,
        color: state.penColor,
        width: state.penWidth,
        points: drawPoints
      });
      App.render.pending = drawElement;
      App.render.request();
      e.preventDefault();
      return;
    }

    if (tool === 'text') {
      App.createTextAt(wp.x, wp.y);
      e.preventDefault();
      return;
    }

    if (tool === 'note') {
      App.createNoteAt(wp.x, wp.y);
      e.preventDefault();
      return;
    }

    if (tool === 'image') {
      /* 图片工具：点击画布后从剪贴板/文件选择器插入，以点击位置落图 */
      App.pickImageAt(wp.x, wp.y);
      e.preventDefault();
      return;
    }

    if (tool === 'mindNode') {
      App.createMindNodeAt(wp.x, wp.y);
      e.preventDefault();
      return;
    }

    if (tool === 'shape') {
      mode = 'draw';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      dragStart = wp;
      dragCurrent = wp;
      drawElement = App.model.create('shape', {
        kind: state.shapeKind,
        x: wp.x,
        y: wp.y,
        w: 0,
        h: 0,
        fill: state.shapeFill,
        stroke: state.penColor,
        strokeWidth: 2
      });
      App.render.pending = drawElement;
      App.render.request();
      e.preventDefault();
      return;
    }

    if (tool === 'connector') {
      mode = 'draw';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      dragStart = wp;
      dragCurrent = wp;
      drawElement = App.model.create('connector', {
        x1: wp.x,
        y1: wp.y,
        x2: wp.x,
        y2: wp.y,
        style: 'arrow',
        color: state.penColor,
        strokeWidth: 2
      });
      App.render.pending = drawElement;
      App.render.request();
      e.preventDefault();
      return;
    }

    /* 锚点编辑模式：优先命中锚点 */
    var anchorIdx = App.interaction.hitAnchor(sp.x, sp.y);
    if (anchorIdx >= 0) {
      mode = 'anchor';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      var aePage = App.model.currentPage(state.doc, state.currentPageId);
      var aeEl = aePage ? App.model.findInPage(aePage, App.state.anchorEdit) : null;
      anchorDrag = {
        id: App.state.anchorEdit,
        index: anchorIdx,
        origin: aeEl && aeEl.points ? aeEl.points.map(function (p) { return { x: p.x, y: p.y }; }) : [],
        snapshot: App.capturePositions([App.state.anchorEdit])
      };
      e.preventDefault();
      return;
    }

    /* 选择工具 */
    var handle = App.interaction.hitHandle(sp.x, sp.y);
    if (handle === 'rotate') {
      beginRotate(e, wp);
      return;
    }
    if (handle) {
      if (beginResize(e, handle)) return;
    }

    var hit = App.interaction.hitTest(wp.x, wp.y);
    if (hit) {
      if (e.shiftKey) {
        App.interaction.select([hit.id], true);
      } else if (state.selection.indexOf(hit.id) === -1) {
        App.interaction.select([hit.id], false);
      }
      beginMove(e, wp);
      return;
    }

    /* 空白处：框选 */
    if (!e.shiftKey) App.interaction.clearSelection();
    mode = 'marquee';
    pointerId = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    marqueeStart = wp;
    dragCurrent = wp;
    App.render.overlay.marquee = { x: wp.x, y: wp.y, w: 0, h: 0 };
    App.render.request();
    e.preventDefault();
  };

  tools.onPointerMove = function (e) {
    if (mode === 'idle') {
      updateCursor(e);
      return;
    }
    if (e.pointerId !== pointerId) return;

    /* 鼠标拖拽过程中已没有任何按键：说明松开事件丢了（窗口外释放等），取消本次手势 */
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      tools.onPointerCancel(e);
      return;
    }

    var sp = eventPos(e);
    var wp = worldPos(e);

    if (mode === 'pan') {
      var dx = sp.x - dragStart.x;
      var dy = sp.y - dragStart.y;
      App.viewport.panBy(dx, dy);
      dragStart = sp;
      App.onViewportChanged();
      return;
    }

    if (mode === 'draw') {
      if (drawElement.type === 'ink') {
        var last = drawPoints[drawPoints.length - 1];
        if (Math.hypot(wp.x - last.x, wp.y - last.y) >= 2 / App.viewport.scale) {
          drawPoints.push({ x: wp.x, y: wp.y });
        }
      } else if (drawElement.type === 'shape') {
        dragCurrent = wp;
        if (drawElement.kind === 'line') {
          /* 直线要保留方向：允许任意方向（左上→右下、右上→左下…） */
          drawElement.x = dragStart.x;
          drawElement.y = dragStart.y;
          drawElement.w = wp.x - dragStart.x;
          drawElement.h = wp.y - dragStart.y;
        } else {
          drawElement.x = Math.min(dragStart.x, wp.x);
          drawElement.y = Math.min(dragStart.y, wp.y);
          drawElement.w = Math.abs(wp.x - dragStart.x);
          drawElement.h = Math.abs(wp.y - dragStart.y);
        }
      } else if (drawElement.type === 'connector') {
        dragCurrent = wp;
        drawElement.x2 = wp.x;
        drawElement.y2 = wp.y;
      }
      App.render.request();
      return;
    }

    if (mode === 'move') {
      var rawDx = wp.x - dragStart.x;
      var rawDy = wp.y - dragStart.y;
      if (!dragMoved && Math.hypot(rawDx, rawDy) * App.viewport.scale < 3) return;
      dragMoved = true;

      /* 吸附必须以「拖拽起点」为基准计算：
         若用当前包围盒（已含上一帧的吸附位移）叠加，会造成来回抖动 */
      var curPage = App.model.currentPage(App.state.doc, App.state.currentPageId);
      var box = dragOriginBox || App.model.boundsOf(curPage, App.state.selection);
      if (!box) return;

      var movingBox = {
        x: box.x + rawDx,
        y: box.y + rawDy,
        w: box.w,
        h: box.h
      };

      var snap = App.interaction.computeSnap(
        movingBox,
        App.state.selection,
        App.state.snapOn && !e.altKey
      );

      App.render.overlay.guides = snap.guides;

      var totalDx = rawDx + snap.dx;
      var totalDy = rawDy + snap.dy;
      App.restorePositions(App.state.selection, dragOrigin);
      App.translatePositions(App.state.selection, totalDx, totalDy);
      /* 文本 / 便签 / 思维导图节点由 DOM 覆盖层绘制，
         拖动时必须同步覆盖层，否则它们会停留在原地不跟随。 */
      App.onGeometryChanged();
      return;
    }

    if (mode === 'anchor') {
      if (!anchorDrag) return;
      var apage = App.model.currentPage(App.state.doc, App.state.currentPageId);
      var ael = apage ? App.model.findInPage(apage, anchorDrag.id) : null;
      if (ael && ael.points && ael.points[anchorDrag.index]) {
        ael.points[anchorDrag.index] = { x: wp.x, y: wp.y };
        App.syncPathBounds(ael);
      }
      App.onGeometryChanged();
      return;
    }

    if (mode === 'rotate') {
      if (!rotateStart) return;
      var cur = Math.atan2(wp.y - rotateStart.center.y, wp.x - rotateStart.center.x);
      var deg = (cur - rotateStart.startAngle) * 180 / Math.PI;
      App.restorePositions(App.state.selection, rotateStart.origin);
      App.rotatePositions(App.state.selection, rotateStart.center, deg);
      App.onGeometryChanged();
      return;
    }

    if (mode === 'resize') {
      var newBox;
      if (resizeOrigin.angle) {
        /* 旋转过的对象：把指针换算到未旋转的局部坐标再算新框 */
        var ra = -resizeOrigin.angle * Math.PI / 180;
        var rc = resizeOrigin.center;
        var rdx = wp.x - rc.x;
        var rdy = wp.y - rc.y;
        var lx = rc.x + rdx * Math.cos(ra) - rdy * Math.sin(ra);
        var ly = rc.y + rdx * Math.sin(ra) + rdy * Math.cos(ra);
        newBox = App.interaction.computeResize(resizeHandle, resizeOrigin.box, lx, ly);
      } else {
        newBox = App.interaction.computeResize(resizeHandle, resizeOrigin.box, wp.x, wp.y);
      }
      App.applyResize(App.state.selection, resizeOrigin, newBox);
      if (resizeOrigin.angle) keepResizeAnchor(newBox);
      App.onGeometryChanged();
      return;
    }

    if (mode === 'marquee') {
      dragCurrent = wp;
      App.render.overlay.marquee = {
        x: Math.min(marqueeStart.x, wp.x),
        y: Math.min(marqueeStart.y, wp.y),
        w: Math.abs(wp.x - marqueeStart.x),
        h: Math.abs(wp.y - marqueeStart.y)
      };
      App.render.request();
      return;
    }
  };

  tools.onPointerUp = function (e) {
    if (e.pointerId !== pointerId) return;
    var state = App.state;

    if (mode === 'draw') {
      App.render.pending = null;
      if (drawElement.type === 'ink') {
        if (drawElement.penType === 'straight' && App.model.polylinePoints) {
          /* 「曲线转直线」：把笔迹折线化 —— 保留转角，每段拉成直线。
             手画的正方形会变成 4 条直边，而不是原来的圆弧轨迹。 */
          drawElement.points = App.model.polylinePoints(drawPoints);
        } else {
          var simplified = App.simplifyPoints(drawPoints, 0.6);
          drawElement.points = simplified.length ? simplified : drawPoints;
        }
        if (drawElement.points.length) {
          App.addElement(drawElement);
        }
      } else if (drawElement.type === 'shape') {
        if (drawElement.kind === 'line') {
          /* 直线的 w/h 带符号（表示方向），不能用 w<4 判断尺寸，
             否则往左上/左下画的负宽高会被当成「过小」而重置成默认对角线。 */
          var len = Math.hypot(drawElement.w, drawElement.h);
          if (len >= 4) App.addElement(drawElement);   /* 太短则视为误触，不建对象 */
        } else {
          if (drawElement.w < 4 && drawElement.h < 4) {
            drawElement.w = 180;
            drawElement.h = 120;
          }
          App.addElement(drawElement);
        }
      } else if (drawElement.type === 'connector') {
        var d = Math.hypot(drawElement.x2 - drawElement.x1, drawElement.y2 - drawElement.y1);
        if (d > 6) App.addElement(drawElement);
      }
      drawElement = null;
      drawPoints = [];
    } else if (mode === 'move') {
      if (dragMoved) {
        App.commitMove(App.state.selection, dragOrigin);
      }
      dragOrigin = null;
      dragMoved = false;
      App.render.overlay.guides = [];
    } else if (mode === 'resize') {
      App.commitResize(App.state.selection, resizeOrigin);
      resizeOrigin = null;
      resizeHandle = null;
    } else if (mode === 'rotate') {
      if (rotateStart) App.commitRotate(App.state.selection, rotateStart.origin);
      rotateStart = null;
    } else if (mode === 'anchor') {
      if (anchorDrag) {
        /* 注意：闭包里不能引用随后被置空的 anchorDrag */
        var aId = anchorDrag.id;
        var aSnap = anchorDrag.snapshot;
        var fin = App.capturePositions([aId]);
        App.history.execute({
          label: '编辑锚点',
          apply: function () {
            App.restorePositions([aId], fin);
          },
          revert: function () {
            App.restorePositions([aId], aSnap);
          }
        });
        App.onDocumentChanged();
      }
      anchorDrag = null;
    } else if (mode === 'marquee') {
      var m = App.render.overlay.marquee;
      if (m && (m.w > 2 || m.h > 2)) {
        var page = App.model.currentPage(state.doc, state.currentPageId);
        var ids = page.elements
          .filter(function (el) {
            var b = App.model.bounds(el);
            if (!b) return false;
            return !(
              b.x + b.w < m.x ||
              b.x > m.x + m.w ||
              b.y + b.h < m.y ||
              b.y > m.y + m.h
            );
          })
          .map(function (el) {
            return el.id;
          });
        App.interaction.select(ids, e.shiftKey);
      }
      App.render.overlay.marquee = null;
    } else if (mode === 'pan') {
      canvas.style.cursor = spaceDown ? 'grab' : '';
    }

    mode = 'idle';
    pointerId = null;
    if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    App.render.request();
    App.onViewportChanged();
  };

  tools.onPointerCancel = function (e) {
    if (e.pointerId !== pointerId) return;

    /* 回滚未提交操作 */
    if (mode === 'draw') {
      drawElement = null;
      drawPoints = [];
      App.render.pending = null;
    } else if (mode === 'move' && dragOrigin) {
      App.restorePositions(App.state.selection, dragOrigin);
      dragOrigin = null;
      dragOriginBox = null;
    } else if (mode === 'resize' && resizeOrigin) {
      App.restorePositions(App.state.selection, resizeOrigin.positions);
      resizeOrigin = null;
    } else if (mode === 'rotate' && rotateStart) {
      App.restorePositions(App.state.selection, rotateStart.origin);
      rotateStart = null;
    } else if (mode === 'anchor' && anchorDrag) {
      App.restorePositions([anchorDrag.id], anchorDrag.snapshot);
      anchorDrag = null;
    } else if (mode === 'marquee') {
      App.render.overlay.marquee = null;
    }

    mode = 'idle';
    pointerId = null;
    App.render.overlay.guides = [];
    App.render.request();
    App.onViewportChanged();
  };

  /* ---------- 滚轮缩放 ---------- */

  tools.onWheel = function (e) {
    e.preventDefault();
    var p = eventPos(e);
    var factor;
    if (e.ctrlKey || e.metaKey) {
      factor = e.deltaY > 0 ? 0.92 : 1.08;
    } else {
      factor = e.deltaY > 0 ? 0.92 : 1.08;
    }
    if (App.viewport.zoomBy(factor, p.x, p.y)) {
      App.onViewportChanged();
    }
  };

  /* ---------- 光标 ---------- */

  function updateCursor(e) {
    if (spaceDown) {
      canvas.style.cursor = 'grab';
      return;
    }
    var tool = App.state.activeTool;
    if (tool === 'pen') canvas.style.cursor = 'crosshair';
    else if (tool === 'text' || tool === 'note' || tool === 'mindNode') canvas.style.cursor = 'copy';
    else if (tool === 'shape' || tool === 'connector') canvas.style.cursor = 'crosshair';
    else {
      var sp = eventPos(e);
      var hit = App.interaction.hitHandle(sp.x, sp.y);
      if (hit === 'rotate') {
        canvas.style.cursor = 'grab';
      } else if (hit) {
        canvas.style.cursor = 'nwse-resize';
      } else {
        canvas.style.cursor = 'default';
      }
    }
  }
})(window);
