/* radial-toolbar.js — 圆盘工具栏：圆形按钮 + 径向展开 + 按住拖动方向选中

   交互要点：
   1. 容器为整块画布的覆盖层（0×0 的定位基准已改为 inset:0），
      展开时显示灰色遮罩，圆盘之外不可穿透点击画布。
   2. 展开后不再因指针掠过按钮间隙而自动收起 —— 间隙没有元素
      触发 cancelClose，定时器会误触发「一碰就隐藏」。
      改为：菜单展开后保持，由 Esc / 点击遮罩 / 选中工具 / 拖到空白处释放 才关闭。
   3. 支持「按住圆盘按钮向某方向拖动」选中对应工具（径向菜单经典交互），
      判定依据是方位角而非精确悬停。
   4. 键盘：Tab 唤起，Tab 在工具间移动，Esc 关闭并把焦点交还画布。
*/
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var radial = (App.radialToolbar = {});

  var root = null;        /* 整块画布覆盖层 */
  var scrim = null;       /* 灰色遮罩 */
  var panel = null;       /* 扇形容器 */
  var centerBtn = null;   /* 中心圆形按钮 */
  var open = false;
  var dragMode = false;   /* 是否处于按住拖动选中状态 */
  var dragMoved = false;  /* 拖动过程中是否真的移动过 */
  var dragSource = '';   /* 'center' | 'scrim' */
  var dragStartX = 0;
  var dragStartY = 0;
  var hoverItem = null;   /* 当前高亮的工具 */
  var suppressClick = false; /* 拖动释放后抑制随后的 click */

  /* 扇形参数：中心按钮在画布左下角，工具沿「上 → 右」象限铺开 */
  var START_ANGLE = -90;   /* CSS 角度：-90° 指向正上方 */
  var SPAN = 90;           /* 弧度跨度（度） */
  var RADIUS = 168;        /* 展开半径（屏幕像素） */
  var INNER_R = 34;        /* 判定为「指向某工具」的最小半径 */
  var OUTER_R = 230;       /* 判定为「指向某工具」的最大半径 */
  var PRESS_HOLD_MS = 260; /* 中心按钮按住多久后进入拖动选中 */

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

  function centerPoint() {
    var r = centerBtn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  /* 依据方位角与半径判定指针指向的工具（径向菜单的核心判定） */
  function itemAtPoint(clientX, clientY) {
    var c = centerPoint();
    var dx = clientX - c.x;
    var dy = clientY - c.y;
    var r = Math.hypot(dx, dy);
    if (r < INNER_R || r > OUTER_R) return null;

    /* 方位角：0° 为正上方，顺时针为正 */
    var phi = Math.atan2(dx, -dy) * 180 / Math.PI;
    if (phi < 0) phi += 360;

    /* 工具分布在 [START_ANGLE+90, START_ANGLE+90+SPAN] 之间 */
    var start = START_ANGLE + 90;
    var sector = SPAN / TOOLS.length;
    if (phi < start || phi > start + SPAN) return null;
    var idx = Math.floor((phi - start) / sector);
    if (idx < 0 || idx >= TOOLS.length) return null;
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

      var angle = START_ANGLE + (SPAN / n) * i;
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
        /* 拖动释放后浏览器还会派发 click，避免重复触发 */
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

    centerBtn = document.createElement('button');
    centerBtn.type = 'button';
    centerBtn.className = 'radial-center';
    centerBtn.setAttribute('aria-label', '圆盘工具栏');
    centerBtn.setAttribute('aria-expanded', 'false');
    centerBtn.title = '圆盘工具栏（Tab 展开，或按住向某方向拖动选中）';
    centerBtn.innerHTML = svg(
      '<circle cx="12" cy="12" r="3.2"></circle>' +
      '<path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"></path>',
      22
    );

    /* 按住中心按钮 → 进入拖动选中模式（点击则展开菜单） */
    centerBtn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      radial.beginDrag('center');
    });

    /* 键盘聚焦中心按钮时展开 */
    centerBtn.addEventListener('focus', function (e) {
      if (e.target.matches && e.target.matches(':focus-visible')) {
        radial.show();
      }
    });

    /* DOM 顺序：中心按钮在前，工具项在后 —— 使 Tab 顺序为
       中心按钮 → 各工具 → 页面其余部分 */
    root.appendChild(centerBtn);
    root.appendChild(panel);

    /* 遮罩上的按下 → 拖动选中；点击（未移动）则关闭菜单 */
    scrim.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      radial.beginDrag('scrim');
    });

    document.addEventListener('pointermove', function (e) {
      if (!dragMode) return;
      if (!dragMoved && Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 8) {
        dragMoved = true;
      }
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
      } else if (moved) {
        /* 拖动到空白处释放 → 关闭 */
        setHover(null);
        radial.close();
      } else if (source === 'scrim') {
        /* 点击遮罩 → 关闭 */
        setHover(null);
        radial.close();
      } else {
        /* 点击中心按钮 → 保持展开，等待用户点击工具或再次拖动 */
        setHover(null);
      }
    });
  }

  /* ---------- 行为 ---------- */

  /**
   * 开始一次「按住拖动」交互
   * @param {string} source 'center'（从中心按钮按下：点击展开、拖动选中）
   *                   'scrim'（从遮罩按下：点击关闭、拖动选中）
   */
  radial.beginDrag = function (source) {
    build();
    radial.show();
    dragMode = true;
    dragMoved = false;
    dragSource = source || 'center';
    dragStartX = 0;
    dragStartY = 0;
  };

  radial.toggle = function () {
    if (open) radial.close();
    else radial.show();
  };

  radial.show = function () {
    build();
    root.hidden = false;
    global.requestAnimationFrame(function () {
      root.classList.add('is-open');
    });
    open = true;
    centerBtn.setAttribute('aria-expanded', 'true');
  };

  radial.close = function () {
    if (!root) return;
    root.classList.remove('is-open');
    open = false;
    dragMode = false;
    setHover(null);
    if (centerBtn) centerBtn.setAttribute('aria-expanded', 'false');
    /* 注意：不能隐藏 root —— 圆盘中心按钮必须始终可见，否则无法再次展开 */
  };

  radial.isOpen = function () {
    return open;
  };

  /* 键盘：打开菜单并把焦点移到第一个工具 */
  radial.openAndFocus = function () {
    radial.show();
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
