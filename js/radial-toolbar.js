/* radial-toolbar.js — 圆盘工具栏（分页径向菜单）

   交互要点：
   1. 菜单原点 = 唤起时的鼠标位置（并夹紧到画布内，保证整圈可见）。
   2. 工具按 360° 环形排布，每页最多 PAGE_SIZE 个；
      **鼠标滚轮切换目录（页）**，页数随「设置 → 工具排序」变化。
   3. 移动鼠标方向即高亮对应工具（方位角 + 半径判定），点击 / 松开即选中。
   4. 圆盘中心显示属性选项：画笔（笔型 / 颜色 / 粗细）、形状（形状类型），
      与长条工具栏共用同一份状态。
   5. 展开后不再因指针掠过按钮间隙而自动收起 —— 间隙没有元素，
      触发 cancelClose 会误触发「一碰就隐藏」。仅在显式动作时关闭。
*/
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var radial = (App.radialToolbar = {});

  var root = null;        /* 覆盖整块画布的层 */
  var scrim = null;       /* 灰色遮罩 */
  var panel = null;       /* 环形容器（定位在菜单原点） */
  var hub = null;         /* 中心属性面板 */
  var hubTitle = null;
  var hubBody = null;
  var hubPages = null;
  var launcher = null;    /* 左下角的圆形启动按钮 */
  var built = false;

  var open = false;
  var dragMode = false;   /* 是否处于按住拖动选中状态 */
  var dragMoved = false;
  var dragSource = '';
  var dragStartX = 0;
  var dragStartY = 0;
  var hoverItem = null;   /* 当前高亮的工具 */
  var hubCtxCmd = null;    /* 中心面板当前展示属性的命令（粘性上下文） */
  var suppressClick = false; /* 拖动释放后抑制随后的 click */

  var originX = 0;        /* 菜单原点（相对画布） */
  var originY = 0;
  var lastPointer = null; /* 最近一次鼠标位置（client 坐标） */

  var page = 0;           /* 当前目录（页） */
  var pages = [];         /* 每个目录里的命令 */
  var hubCtxId = null;    /* 中心面板当前展示的命令 */

  var PAGE_SIZE = 8;      /* 每个目录的工具数 */
  var RADIUS = 190;       /* 工具中心到原点的距离（屏幕像素） */
  var ITEM = 54;          /* 工具按钮尺寸 */
  var ICON = 28;          /* 工具图标尺寸 */
  var INNER_R = 100;      /* 判定为「指向某工具」的最小半径 */
  var OUTER_R = 280;      /* 判定为「指向某工具」的最大半径 */
  var EDGE_PAD = 14;      /* 原点距画布边缘的最小距离 */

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
    var need = EDGE_PAD + RADIUS + ITEM / 2;
    var maxX = Math.max(need, r.width - need);
    var maxY = Math.max(need, r.height - need);
    ox = Math.max(need, Math.min(maxX, ox));
    oy = Math.max(need, Math.min(maxY, oy));
    return { x: ox, y: oy };
  }

  /* 指针到菜单原点的距离 */
  function distanceToOrigin(clientX, clientY) {
    var r = stageRect();
    var dx = clientX - r.left - originX;
    var dy = clientY - r.top - originY;
    return Math.hypot(dx, dy);
  }

  function itemAtPoint(clientX, clientY) {
    var dist = distanceToOrigin(clientX, clientY);
    if (dist < INNER_R || dist > OUTER_R) return null;
    var r = stageRect();
    var dx = clientX - r.left - originX;
    var dy = clientY - r.top - originY;

    /* 方位角：0° 为正上方，顺时针为正 */
    var phi = Math.atan2(dx, -dy) * 180 / Math.PI;
    if (phi < 0) phi += 360;

    var items = panel.querySelectorAll('.radial-item');
    if (!items.length) return null;
    var n = items.length;
    var sector = 360 / n;
    var idx = Math.floor((phi + sector / 2) / sector) % n;
    return items[idx] || null;
  }

  function setHover(item) {
    if (hoverItem === item) return;
    if (hoverItem) hoverItem.classList.remove('is-highlight');
    hoverItem = item;
    if (hoverItem) hoverItem.classList.add('is-highlight');
    /* 只有指向「带属性」的工具时，中心面板才切换到它；
       指向没有属性的工具时保持原上下文，避免属性面板来回跳变。 */
    if (hoverItem) {
      var cmd = App.commands.byId(hoverItem.getAttribute('data-radial-cmd'));
      if (cmd && cmd.props) hubCtxCmd = cmd;
    }
    syncProps();
  }

  /* ---------- 分页 ---------- */

  /* 依据当前排序把命令切成若干目录；
     收藏夹（常用工具）单独成页，固定排在最前面 */
  function computePages() {
    var order = App.settings.get('toolbarOrder');
    var cmds = App.commands.resolve(order);
    var favs = App.commands.pick(App.settings.get('favorites') || []);
    var out = [];

    if (favs.length) {
      for (var j = 0; j < favs.length; j += PAGE_SIZE) {
        out.push({ type: 'fav', items: favs.slice(j, j + PAGE_SIZE) });
      }
    }
    for (var i = 0; i < cmds.length; i += PAGE_SIZE) {
      out.push({ type: 'page', items: cmds.slice(i, i + PAGE_SIZE) });
    }
    if (!out.length) out.push({ type: 'page', items: cmds });
    return out;
  }

  function pageCount() {
    return pages.length;
  }

  /* 渲染当前目录的环形条目 */
  function layoutItems() {
    if (!panel) return;
    Array.prototype.forEach.call(panel.querySelectorAll('.radial-item'), function (el) {
      el.remove();
    });
    hoverItem = null;
    var list = pages[page] || { items: [] };
    var items = list.items;
    var n = items.length;
    items.forEach(function (cmd, i) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'radial-item';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('aria-label', cmd.label);
      item.title = cmd.label;
      item.setAttribute('data-radial-cmd', cmd.id);

      /* 环形排布：第一个在正上方，其余顺时针均分 360° */
      var angle = -90 + (360 / n) * i;
      item.style.setProperty('--radial-angle', angle + 'deg');
      item.style.setProperty('--radial-radius', RADIUS + 'px');
      item.style.transitionDelay = (i * 18) + 'ms';
      item.innerHTML = App.commands.svg(cmd, ICON);

      var tip = document.createElement('span');
      tip.className = 'radial-tip';
      tip.textContent = cmd.label;
      item.appendChild(tip);

      item.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        radial.activate(cmd.id);
      });

      item.addEventListener('focus', function () {
        radial.show();
      });

      /* 条目排在中心面板之前，键盘 Tab 顺序即为「工具 → 属性面板」 */
      if (hub && hub.parentNode === panel) panel.insertBefore(item, hub);
      else panel.appendChild(item);
    });
    radial.syncActive();
  }

  function setPage(next) {
    if (!pages.length) return;
    var p = ((next % pages.length) + pages.length) % pages.length;
    if (p === page && panel.querySelector('.radial-item')) return;
    page = p;
    layoutItems();
    updatePageDots();
    syncProps();
  }

  /* 目录指示器：圆点 + 页码 */
  function updatePageDots() {
    if (!hubPages) return;
    hubPages.innerHTML = '';
    for (var i = 0; i < pages.length; i++) {
      var dot = document.createElement('button');
      dot.type = 'button';
      var isFav = pages[i] && pages[i].type === 'fav';
      dot.className = 'radial-page-dot' + (i === page ? ' is-current' : '') + (isFav ? ' is-fav' : '');
      dot.setAttribute('aria-label', (isFav ? '收藏夹 ' : '目录 ') + (i + 1));
      dot.title = (isFav ? '收藏夹 ' : '目录 ') + (i + 1) + ' / ' + pages.length;
      dot.setAttribute('data-page', String(i));
      hubPages.appendChild(dot);
    }
    var count = document.createElement('span');
    count.className = 'radial-page-count';
    count.textContent = (pages[page] && pages[page].type === 'fav' ? '收藏夹 ' : '') + (page + 1) + ' / ' + pages.length;
    hubPages.appendChild(count);
  }

  /* ---------- 中心属性面板 ---------- */

  /* 当前该展示谁的属性：高亮的命令优先，其次是当前工具 */
  function contextCommand() {
    if (hubCtxCmd) return hubCtxCmd;
    var active = App.commands.byId(App.state.activeTool);
    if (active && active.props) return active;
    return null;
  }

  function buildHubBody(cmd) {
    if (!hubBody) return;
    hubBody.innerHTML = '';
    if (!cmd) {
      var hint = document.createElement('p');
      hint.className = 'radial-hub-hint';
      hint.textContent = '移动鼠标选择工具 · 滚轮切换目录';
      hubBody.appendChild(hint);
      return;
    }

    if (cmd.props === 'pen') {
      /* 笔型 */
      var types = document.createElement('div');
      types.className = 'radial-hub-row';
      types.setAttribute('role', 'group');
      types.setAttribute('aria-label', '笔型');
      [['hard', '硬笔'], ['brush', '毛笔'], ['highlighter', '荧光笔'], ['straight', '曲线转直线'], ['standard', '手写转标准']].forEach(function (o) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'radial-hub-pill';
        b.setAttribute('data-pen-type', o[0]);
        b.textContent = o[1];
        b.addEventListener('click', function () {
          applyPenType(o[0]);
        });
        types.appendChild(b);
      });
      hubBody.appendChild(types);

      /* 颜色 */
      var colors = document.createElement('div');
      colors.className = 'radial-hub-row palette-items';
      colors.id = 'radial-palette';
      colors.setAttribute('role', 'group');
      colors.setAttribute('aria-label', '画笔预设颜色');
      hubBody.appendChild(colors);
      App.palette.build(colors, function (value) {
        applyPenColor(value);
      });

      /* 粗细 */
      var width = document.createElement('div');
      width.className = 'radial-hub-row';
      var range = document.createElement('input');
      range.type = 'range';
      range.className = 'radial-hub-range';
      range.min = '1';
      range.max = '16';
      range.step = '1';
      range.value = String(App.state.penWidth);
      range.setAttribute('aria-label', '画笔粗细');
      range.addEventListener('input', function () {
        applyPenWidth(parseInt(range.value, 10) || 4);
      });
      width.appendChild(range);
      hubBody.appendChild(width);
      return;
    }

    if (cmd.props === 'shape') {
      var kinds = document.createElement('div');
      kinds.className = 'radial-hub-row';
      kinds.setAttribute('role', 'group');
      kinds.setAttribute('aria-label', '形状类型');
      [['rect', '矩形'], ['ellipse', '椭圆'], ['triangle', '三角'], ['diamond', '菱形'], ['line', '直线']].forEach(function (o) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'radial-hub-pill';
        b.setAttribute('data-shape-kind', o[0]);
        b.textContent = o[1];
        b.addEventListener('click', function () {
          applyShapeKind(o[0]);
        });
        kinds.appendChild(b);
      });
      hubBody.appendChild(kinds);
      return;
    }
  }

  /* 把当前状态同步到中心面板（不重建 DOM，避免焦点丢失） */
  function updateHubValues() {
    if (!hubBody) return;
    Array.prototype.forEach.call(hubBody.querySelectorAll('[data-pen-type]'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-pen-type') === App.state.penType);
      b.setAttribute('aria-pressed', b.getAttribute('data-pen-type') === App.state.penType ? 'true' : 'false');
    });
    Array.prototype.forEach.call(hubBody.querySelectorAll('[data-shape-kind]'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-shape-kind') === App.state.shapeKind);
      b.setAttribute('aria-pressed', b.getAttribute('data-shape-kind') === App.state.shapeKind ? 'true' : 'false');
    });
    var range = hubBody.querySelector('.radial-hub-range');
    if (range && document.activeElement !== range) range.value = String(App.state.penWidth);
    App.palette.select(App.state.penColor);
  }

  function syncProps() {
    if (!hub) return;
    var cmd = contextCommand();
    if ((cmd && cmd.id) !== hubCtxId) {
      hubCtxId = cmd ? cmd.id : null;
      buildHubBody(cmd);
    }
    var title = cmd ? cmd.label : (App.commands.byId(App.state.activeTool) || {}).label || '工具';
    if (hubTitle) hubTitle.textContent = title;
    updateHubValues();
    updatePageDots();
  }

  /* ---------- 状态回写 ---------- */

  function applyPenType(v) {
    App.state.penType = v;
    App.settings.set('penType', v);
    var sel = document.getElementById('pen-type');
    if (sel) sel.value = v;
    updateHubValues();
  }

  function applyPenColor(v) {
    App.state.penColor = v;
    App.settings.set('penColor', v);
    var input = document.getElementById('pen-color');
    if (input) input.value = v;
    App.palette.select(v);
    updateHubValues();
  }

  function applyPenWidth(v) {
    App.state.penWidth = v;
    App.settings.set('penWidth', v);
    var range = document.getElementById('pen-width');
    if (range) range.value = String(v);
    updateHubValues();
  }

  function applyShapeKind(v) {
    App.state.shapeKind = v;
    App.settings.set('shapeKind', v);
    var sel = document.getElementById('shape-kind');
    if (sel) sel.value = v;
    updateHubValues();
  }

  /* ---------- 构建 ---------- */

  function build() {
    if (built) return;
    built = true;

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
    root.appendChild(panel);

    /* 中心属性面板 */
    hub = document.createElement('div');
    hub.className = 'radial-hub';
    hubTitle = document.createElement('div');
    hubTitle.className = 'radial-hub-title';
    hubBody = document.createElement('div');
    hubBody.className = 'radial-hub-body';
    hubPages = document.createElement('div');
    hubPages.className = 'radial-hub-pages';
    hub.appendChild(hubTitle);
    hub.appendChild(hubBody);
    hub.appendChild(hubPages);
    panel.appendChild(hub);

    launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'radial-center';
    launcher.setAttribute('aria-label', '圆盘工具栏');
    launcher.setAttribute('aria-expanded', 'false');
    launcher.title = '圆盘工具栏（Tab 或右键唤起，滚轮切换目录）';
    launcher.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="12" cy="12" r="3.2"></circle>' +
      '<path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"></path></svg>';

    /* 点击启动按钮 → 在鼠标处展开 */
    launcher.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      radial.showAt(e.clientX, e.clientY);
    });

    root.appendChild(launcher);

    /* 遮罩按下 → 记录起点，随后按下移动或释放时选中高亮项 */
    scrim.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      radial.beginDrag('scrim');
    });

    /* 滚轮切换目录（菜单在鼠标处展开，光标通常就在中心面板上，
       因此除滑杆外均视为翻页手势） */
    root.addEventListener('wheel', function (e) {
      if (!open) return;
      if (e.target && e.target.classList && e.target.classList.contains('radial-hub-range')) return;
      e.preventDefault();
      e.stopPropagation();
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      setPage(page + (e.deltaY > 0 ? 1 : -1));
    }, { passive: false });

    /* 点击目录圆点切换页 */
    hubPages.addEventListener('click', function (e) {
      var dot = e.target.closest ? e.target.closest('[data-page]') : null;
      if (!dot) return;
      e.preventDefault();
      e.stopPropagation();
      setPage(parseInt(dot.getAttribute('data-page'), 10) || 0);
    });

    document.addEventListener('pointermove', function (e) {
      if (!open) return;
      lastPointer = { x: e.clientX, y: e.clientY };
      if (hub && hub.contains(e.target)) return; /* 指针在属性面板上：保持高亮 */
      if (dragMode && !dragMoved && Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 8) {
        dragMoved = true;
      }
      /* 无论是否按下，移动鼠标都实时更新方向高亮。
         向圆盘中心移动时（进入内侧判定区）保持当前高亮，
         否则属性面板会在途中回退到当前工具的属性。 */
      var hit = itemAtPoint(e.clientX, e.clientY);
      if (hit) {
        setHover(hit);
      } else if (distanceToOrigin(e.clientX, e.clientY) > OUTER_R) {
        setHover(null);   /* 远离圆盘才清除高亮 */
      }
    });

    document.addEventListener('pointerup', function (e) {
      if (!dragMode) return;
      /* 命中判定：优先取指针下的真实条目；只有「按住拖动」过才用方向高亮兜底，
         这样在遮罩上单击即可关闭菜单，而朝某方向拖动仍能选中工具。 */
      var el = e.target && e.target.closest ? e.target.closest('.radial-item') : null;
      var hit = el || (dragMoved ? (hoverItem || itemAtPoint(e.clientX, e.clientY)) : null);
      var moved = dragMoved;
      var source = dragSource;
      dragMode = false;
      dragMoved = false;
      dragSource = '';
      if (hit) {
        var id = hit.getAttribute('data-radial-cmd');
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

  radial.page = function () {
    return page;
  };

  radial.pageCount = function () {
    return pageCount();
  };

  /* 跳到指定目录（0 起） */
  radial.goToPage = function (i) {
    setPage(i);
  };

  /* 排序变化后重建目录 */
  radial.rebuild = function () {
    build();
    pages = computePages();
    if (page >= pages.length) page = 0;
    layoutItems();
    updatePageDots();
    syncProps();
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

  radial.activate = function (cmdId) {
    radial.close();
    /* 换工具后，中心面板回到新工具的属性 */
    hubCtxCmd = null;
    App.runCommand(cmdId);
  };

  /* 同步当前工具的高亮状态 */
  radial.syncActive = function () {
    if (!panel) return;
    var current = App.state.activeTool;
    Array.prototype.forEach.call(panel.querySelectorAll('.radial-item'), function (item) {
      var cmd = App.commands.byId(item.getAttribute('data-radial-cmd'));
      var isTool = cmd && cmd.kind === 'tool';
      var active = isTool && cmd.tool === current;
      item.setAttribute('aria-checked', active ? 'true' : 'false');
      item.classList.toggle('is-active', active);
    });
  };

  radial.syncProps = function () {
    if (!built) return;
    syncProps();
  };

  radial.init = function () {
    build();
    pages = computePages();
    layoutItems();
    updatePageDots();
    syncProps();
    radial.syncActive();
  };

  radial.setVisible = function (visible) {
    build();
    root.hidden = !visible;
    if (!visible) radial.close();
  };
})(window);
