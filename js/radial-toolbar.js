/* radial-toolbar.js — 圆盘工具栏（径向菜单）
   在当前鼠标坐标处展开，工具按 360° 环形排布，
   移动鼠标方向即可高亮对应工具，点击 / 释放即选中。

   交互要点：
   1. 菜单原点 = 唤起时的鼠标位置（并夹紧到画布内，保证整圈可见）。
   2. 展开后不再因指针掠过按钮间隙而自动收起 —— 间隙没有元素
      触发 cancelClose，定时器会误触发「一碰就隐藏」。
      仅在显式动作（Esc、点击遮罩、选中工具）时关闭。
   3. 高亮判定依据方位角与半径，无需精确悬停。
   4. 键盘：Tab 唤起，Tab 在工具间移动，Esc 关闭并把焦点交还画布。
*/
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var radial = (App.radialToolbar = {});

  var root = null;        /* 覆盖整块画布的层 */
  var scrim = null;       /* 灰色遮罩 */
  var panel = null;       /* 扇形容器（定位在菜单原点） */
  var launcher = null;    /* 左下角的圆形启动按钮 */
  var open = false;
  var dragMode = false;   /* 是否处于按住拖动选中状态 */
  var dragMoved = false;
  var dragSource = '';
  var dragStartX = 0;
  var dragStartY = 0;
  var hoverItem = null;   /* 当前高亮的工具 */
  var suppressClick = false;

  var originX = 0;        /* 菜单原点（相对画布） */
  var originY = 0;
  var lastPointer = null; /* 最近一次鼠标位置（client 坐标） */

  var RADIUS = 150;       /* 工具中心到原点的距离（屏幕像素） */
  var INNER_R = 30;       /* 判定为「指向某工具」的最小半径 */
  var OUTER_R = 230;      /* 判定为「指向某工具」的最大半径 */
  var EDGE_PAD = 14;      /* 原点距画布边缘的最小距离 */

  var TOOLS = [
    { id: 'select', label: '选择', icon: '<path d="M5 3l14 8-6 1.6-2.4 5.6z"></path>' },
    { id: 'pen', label: '画笔', icon: '<path d="M4 20l4-1 10-10a2.1 2.1 0 0 0-3-3L5 16z"></path><path d="M13.5 6.5l4 4"></path>' },
    { id: 'text', label: '文本', icon: '<path d="M5 6V4h14v2M12 4v16M9 20h6"></path>' },
    { id: 'shape', label: '形状', icon: '<rect x="4" y="5" width="16" height="14" rx="2"></rect>' },
    { id: 'note', label: '便签', icon: '<path d="M4 4h16v11l-5 5H4z"></path><path d="M20 15h-5v5"></path>' },
    { id: 'connector', label: '连线', icon: '<path d="M4 20L20 4"></path><path d="M20 4h-7M20 4v7"></path>' },
    { id: 'image', label: '图片', icon: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><circle cx="8.5" cy="10" r="1.6"></circle><path d="M21 16l-5-5-4.5 4.5L9 13l-6 6"></path>' },
    { id: 'mindNode', label: '思维导图', icon: '<path d="M6 3v18"></path><path d="M6 8h5M6 16h5"></path><rect x="11" y="4" width="9" height="7" rx="1.5"></rect><rect x="11" y="13" width="9" height="7" rx="1.5"></rect>' },
    { id: 'undo', label: '撤销', icon: '<path d="M9 15L4 10l5-5"></path><path d="M4 10h11a4.5 4.5 0 0 1 0 9h-3"></path>' },
    { id: 'redo', label: '重做', icon: '<path d="M15 15l5-5-5-5"></path><path d="M20 10H9a4.5 4.5 0 0 0 0 9h3"></path>' },
    { id: 'settings', label: '设置', icon: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>' }
  ];

  function svg(inner, size) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" width="' + (size || 20) + '" height="' + (size || 20) + '">' +
      inner + '</svg>';
  }

  /* ---------- 几何判定 ---------- */

  function stageRect() {
    var stage = document.getElementById('stage');
    return stage ? stage.getBoundingClientRect() : { left: 0, top: 0, width: 800, height: 600 };
  }

  /* 菜单原点 = 鼠标位置，并夹紧到画布内，保证整圈工具都可见 */
  function computeOrigin(clientX, clientY) {
    var r = stageRect();
    var ox = clientX - r.left;
    var oy = clientY - r.top;
    var maxX = Math.max(EDGE_PAD + RADIUS, r.width - EDGE_PAD - RADIUS);
    var maxY = Math.max(EDGE_PAD + RADIUS, r.height - EDGE_PAD - RADIUS);
    ox = Math.max(EDGE_PAD + RADIUS, Math.min(maxX, ox));
    oy = Math.max(EDGE_PAD + RADIUS, Math.min(maxY, oy));
    return { x: ox, y: oy };
  }

  function itemAtPoint(clientX, clientY) {
    var r = stageRect();
    var dx = clientX - r.left - originX;
    var dy = clientY - r.top - originY;
    var dist = Math.hypot(dx, dy);
    if (dist < INNER_R || dist > OUTER_R) return null;

    /* 方位角：0° 为正上方，顺时针为正 */
    var phi = Math.atan2(dx, -dy) * 180 / Math.PI;
    if (phi < 0) phi += 360;

    var n = TOOLS.length;
    var sector = 360 / n;
    var idx = Math.floor((phi + sector / 2) / sector) % n;
    return panel.querySelectorAll('.radial-item')[idx] || null;
  }

  function setHover(item) {
    if (hoverItem === item) return;
    if (hoverItem) hoverItem.classList.remove('is-highlight');
    hoverItem = item;
    if (hoverItem) hoverItem.classList.add('is-highlight');
  }

  /* ---------- 构建 ---------- */

  function build() {
    if (root) return;

    root = document.getElementById('radial-toolbar');
    if (!root) {
      root = document.createElement('div');
      root.className = 'radial-toolbar';
      root.id = 'radial-toolbar';
      var stage = document.getElementById('stage');
      if (stage) stage.appendChild(root);
    }
    root.classList.add('radial-toolbar');
    root.innerHTML = '';

    scrim = document.createElement('div');
    scrim.className = 'radial-scrim';
    scrim.setAttribute('aria-hidden', 'true');
    root.appendChild(scrim);

    panel = document.createElement('div');
    panel.className = 'radial-items';
    panel.setAttribute('role', 'menu');
    panel.setAttribute('aria-label', '圆盘工具栏');

    var n = TOOLS.length;

    TOOLS.forEach(function (tool, i) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'radial-item';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-label', tool.label);
      item.title = tool.label;
      item.dataset.radialTool = tool.id;

      /* 环形排布：第一个在正上方，其余顺时针均分 360° */
      var angle = -90 + (360 / n) * i;
      item.style.setProperty('--radial-angle', angle + 'deg');
      item.style.setProperty('--radial-radius', RADIUS + 'px');
      item.innerHTML = svg(tool.icon, 20);

      var tip = document.createElement('span');
      tip.className = 'radial-tip';
      tip.textContent = tool.label;
      item.appendChild(tip);

      item.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        radial.activate(tool.id);
      });

      item.addEventListener('focus', function () {
        radial.show();
      });

      panel.appendChild(item);
    });

    launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'radial-center';
    launcher.setAttribute('aria-label', '圆盘工具栏');
    launcher.setAttribute('aria-expanded', 'false');
    launcher.title = '圆盘工具栏（Tab 或右键唤起，按方向选择）';
    launcher.innerHTML = svg(
      '<circle cx="12" cy="12" r="3.2"></circle>' +
      '<path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"></path>',
      22
    );

    /* 点击启动按钮 → 在鼠标处展开 */
    launcher.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      radial.showAt(e.clientX, e.clientY);
    });

    root.appendChild(panel);
    root.appendChild(launcher);

    /* 遮罩按下 → 记录起点，随后按下移动或释放时选中高亮项 */
    scrim.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      radial.beginDrag('scrim');
    });

    document.addEventListener('pointermove', function (e) {
      if (!open) return;
      lastPointer = { x: e.clientX, y: e.clientY };
      if (dragMode && !dragMoved && Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 8) {
        dragMoved = true;
      }
      /* 无论是否按下，移动鼠标都实时更新方向高亮 */
      setHover(itemAtPoint(e.clientX, e.clientY));
    });

    document.addEventListener('pointerup', function (e) {
      if (!dragMode) return;
      var hit = hoverItem || itemAtPoint(e.clientX, e.clientY);
      var moved = dragMoved;
      var source = dragSource;
      dragMode = false;
      dragMoved = false;
      dragSource = '';
      if (hit) {
        var id = hit.dataset.radialTool;
        setHover(null);
        suppressClick = true;
        global.setTimeout(function () {
          suppressClick = false;
        }, 120);
        radial.activate(id);
      } else if (moved || source === 'scrim') {
        /* 拖到空白处或点击遮罩 → 关闭 */
        setHover(null);
        radial.close();
      }
    });

    /* 记录鼠标位置，供 Tab 唤起时确定菜单原点 */
    var stage = document.getElementById('stage');
    if (stage) {
      stage.addEventListener('pointermove', function (e) {
        lastPointer = { x: e.clientX, y: e.clientY };
      }, true);
      /* 右键唤起圆盘工具栏 */
      stage.addEventListener('contextmenu', function (e) {
        if (document.documentElement.getAttribute('data-toolbar') !== 'disc') return;
        e.preventDefault();
        radial.showAt(e.clientX, e.clientY);
      });
    }
  }

  /* ---------- 行为 ---------- */

  radial.beginDrag = function (source) {
    build();
    radial.show();
    dragMode = true;
    dragMoved = false;
    dragSource = source || 'scrim';
  };

  /**
   * 在指定屏幕坐标处展开圆盘菜单
   */
  radial.showAt = function (clientX, clientY) {
    build();
    var o = computeOrigin(clientX, clientY);
    originX = o.x;
    originY = o.y;
    panel.style.left = originX + 'px';
    panel.style.top = originY + 'px';
    radial.show();
  };

  radial.toggle = function () {
    if (open) radial.close();
    else radial.showAt(lastPointer ? lastPointer.x : 0, lastPointer ? lastPointer.y : 0);
  };

  radial.show = function () {
    build();
    root.hidden = false;
    global.requestAnimationFrame(function () {
      root.classList.add('is-open');
    });
    open = true;
    if (launcher) launcher.setAttribute('aria-expanded', 'true');
  };

  radial.close = function () {
    if (!root) return;
    root.classList.remove('is-open');
    open = false;
    dragMode = false;
    setHover(null);
    if (launcher) launcher.setAttribute('aria-expanded', 'false');
    /* 注意：不能隐藏 root —— 启动按钮必须始终可见，否则无法再次唤起 */
  };

  radial.isOpen = function () {
    return open;
  };

  /* 键盘：在当前鼠标位置展开并聚焦第一个工具 */
  radial.openAndFocus = function () {
    var p = lastPointer;
    if (!p) {
      var r = stageRect();
      p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    radial.showAt(p.x, p.y);
    if (!panel) return;
    var first = panel.querySelector('.radial-item');
    if (first) {
      global.setTimeout(function () {
        try {
          first.focus({ preventScroll: true });
        } catch (err) {
          first.focus();
        }
      }, 60);
    }
  };

  /* 关闭菜单并把焦点交还给画布 */
  radial.closeAndFocusCanvas = function () {
    radial.close();
    var canvas = document.getElementById('canvas');
    if (canvas) {
      try {
        canvas.focus({ preventScroll: true });
      } catch (err) {
        canvas.focus();
      }
    }
  };

  radial.activate = function (toolId) {
    if (toolId === 'undo') App.undo();
    else if (toolId === 'redo') App.redo();
    else if (toolId === 'settings') {
      App.settings.open();
    } else if (toolId === 'image') {
      App.setTool('image');
      App.pickImageAt();
    } else {
      App.setTool(toolId);
    }
    radial.syncActive();
    radial.close();
  };

  /* 同步当前工具的高亮状态 */
  radial.syncActive = function () {
    if (!panel) return;
    var current = App.state.activeTool;
    Array.prototype.forEach.call(panel.querySelectorAll('.radial-item'), function (item) {
      var id = item.dataset.radialTool;
      var isTool = id !== 'undo' && id !== 'redo' && id !== 'settings';
      var active = isTool && id === current;
      item.setAttribute('aria-checked', active ? 'true' : 'false');
      item.classList.toggle('is-active', active);
    });
  };

  radial.init = function () {
    build();
    radial.syncActive();
  };

  radial.setVisible = function (visible) {
    build();
    root.hidden = !visible;
    if (!visible) radial.close();
  };
})(window);
