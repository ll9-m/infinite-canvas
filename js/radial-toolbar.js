/* radial-toolbar.js — 圆盘工具栏：圆形按钮 + 悬停/键盘扇形展开
   交互效果参考 Uiverse.io（by Tsiangana）的 tooltip-container 径向展开样式，
   改写为可承载多个工具按钮的扇形菜单。

   注意：容器为 0×0（按钮与展开项绝对定位在容器外），
   因此不能依赖容器的 mouseenter/mouseleave —— 指针一旦移向展开项
   就会立刻离开容器而误触发收起。改为逐个元素监听 + 延时关闭。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var radial = (App.radialToolbar = {});

  var root = null;
  var panel = null;
  var centerBtn = null;
  var open = false;
  var closeTimer = null;

  /* 扇形参数：按钮在画布左下角，工具沿「上 → 右」象限铺开。
     CSS 中 rotate(-90deg) 指向正上方，rotate(0deg) 指向正右，
     故角度取 [-90°, 0°]，保证所有按钮都落在画布可视区域内。 */
  var START_ANGLE = -90;   /* 正上方 */
  var SPAN = 90;           /* 弧度跨度（度） */
  var RADIUS = 168;        /* 展开半径（屏幕像素） */
  var CLOSE_DELAY = 320;   /* 指针移开后延时收起（毫秒） */

  /* 圆盘上的工具（顺序即扇形排列顺序） */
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
    { id: 'redo', label: '重做', icon: '<path d="M15 15l5-5-5-5"></path><path d="M20 10H9a4.5 4.5 0 0 0 0 9h3"></path>' }
  ];

  function svg(inner, size) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" width="' + (size || 20) + '" height="' + (size || 20) + '">' +
      inner + '</svg>';
  }

  function cancelClose() {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function scheduleClose() {
    cancelClose();
    closeTimer = setTimeout(function () {
      closeTimer = null;
      radial.close();
    }, CLOSE_DELAY);
  }

  /* 指针进入任一元素：展开并取消待执行的收起 */
  function bindHover(el) {
    el.addEventListener('mouseenter', function () {
      cancelClose();
      radial.show();
    });
    el.addEventListener('mouseleave', function () {
      scheduleClose();
    });
  }

  function build() {
    if (root) return;

    /* 复用 HTML 中已存在的容器，避免重复创建 */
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
      /* 用独立的属性名，避免与顶栏工具按钮的 [data-tool] 选择器冲突 */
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
        radial.activate(tool.id);
      });

      /* 键盘聚焦时展开，便于 Tab 操作 */
      item.addEventListener('focus', function () {
        cancelClose();
        radial.show();
      });

      bindHover(item);
      panel.appendChild(item);
    });

    centerBtn = document.createElement('button');
    centerBtn.type = 'button';
    centerBtn.className = 'radial-center';
    centerBtn.setAttribute('aria-label', '圆盘工具栏');
    centerBtn.setAttribute('aria-expanded', 'false');
    centerBtn.title = '圆盘工具栏（Tab 键展开）';
    centerBtn.innerHTML = svg(
      '<circle cx="12" cy="12" r="3.2"></circle>' +
      '<path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"></path>',
      22
    );

    centerBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      radial.toggle();
    });

    /* 键盘聚焦圆盘按钮时展开菜单（鼠标点击不触发，避免与 toggle 冲突） */
    centerBtn.addEventListener('focus', function (e) {
      if (e.target.matches && e.target.matches(':focus-visible')) {
        cancelClose();
        radial.show();
      }
    });

    bindHover(centerBtn);

    root.appendChild(panel);
    root.appendChild(centerBtn);

    /* 点击外部关闭 */
    document.addEventListener('pointerdown', function (e) {
      if (!open) return;
      if (root && root.contains(e.target)) return;
      radial.close();
    });
  }

  radial.toggle = function () {
    if (open) radial.close();
    else radial.show();
  };

  radial.show = function () {
    build();
    cancelClose();
    root.hidden = false;
    /* 下一帧加类，触发展开动画 */
    global.requestAnimationFrame(function () {
      root.classList.add('is-open');
    });
    open = true;
    centerBtn.setAttribute('aria-expanded', 'true');
  };

  radial.close = function () {
    if (!root) return;
    cancelClose();
    root.classList.remove('is-open');
    open = false;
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
    else if (toolId === 'image') {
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
      var isTool = id !== 'undo' && id !== 'redo';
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
