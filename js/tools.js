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

  /* 形状类型的中文名（用于识别提示） */
  function shapeLabel(kind) {
    switch (kind) {
      case 'line': return '直线';
      case 'rect': return '矩形';
      case 'ellipse': return '椭圆';
      case 'triangle': return '三角形';
      default: return '形状';
    }
  }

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
      mode = 'rotate';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      var rpage = App.model.currentPage(state.doc, state.currentPageId);
      var rbox = App.model.boundsOf(rpage, state.selection);
      if (rbox) {
        var rcx = rbox.x + rbox.w / 2;
        var rcy = rbox.y + rbox.h / 2;
        rotateStart = {
          center: { x: rcx, y: rcy },
          startAngle: Math.atan2(wp.y - rcy, wp.x - rcx),
          origin: App.capturePositions(state.selection)
        };
      }
      e.preventDefault();
      return;
    }
    if (handle) {
      mode = 'resize';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      resizeHandle = handle;
      var page = App.model.currentPage(state.doc, state.currentPageId);
      resizeOrigin = {
        box: App.model.boundsOf(page, state.selection),
        positions: App.capturePositions(state.selection)
      };
      e.preventDefault();
      return;
    }

    var hit = App.interaction.hitTest(wp.x, wp.y);
    if (hit) {
      if (e.shiftKey) {
        App.interaction.select([hit.id], true);
      } else if (state.selection.indexOf(hit.id) === -1) {
        App.interaction.select([hit.id], false);
      }
      mode = 'move';
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      dragStart = wp;
      dragCurrent = wp;
      dragMoved = false;
      dragOrigin = App.capturePositions(state.selection);
      var mpage = App.model.currentPage(state.doc, state.currentPageId);
      dragOriginBox = App.model.boundsOf(mpage, state.selection);
      e.preventDefault();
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
      var pageR = App.model.currentPage(App.state.doc, App.state.currentPageId);
      var newBox = App.interaction.computeResize(resizeHandle, resizeOrigin.box, wp.x, wp.y);
      App.applyResize(App.state.selection, resizeOrigin, newBox);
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
        var simplified = App.simplifyPoints(drawPoints, 0.6);
        drawElement.points = simplified.length ? simplified : drawPoints;
        if (drawElement.points.length) {
          /* 「手写转标准」笔型：试图识别，识别出来就用标准对象替代原笔迹 */
          if (drawElement.penType === 'standard' && App.handwriting) {
            var std = App.handwriting.toElement(drawElement.points, {
              color: drawElement.color,
              width: drawElement.width
            });
            if (std) {
              App.addElement(std);
              App.toast(std.type === 'text'
                ? '已识别为字符 「' + std.text + '」'
                : '已识别为' + shapeLabel(std.kind));
              drawElement = null;
              drawPoints = [];
              return;
            }
            App.toast('未识别出标准图形，保留原笔迹');
          }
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
