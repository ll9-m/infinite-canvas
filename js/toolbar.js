/* toolbar.js — 长条工具栏：构建、工具与主题切换、命令分发 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* ---------- 工具条构建（由 commands.js 驱动） ---------- */

  function makeDivider() {
    var div = document.createElement('div');
    div.className = 'tb-div';
    div.setAttribute('role', 'separator');
    div.setAttribute('aria-hidden', 'true');
    div.textContent = '|';
    return div;
  }

  /* 生成一个工具条目：按钮 + 随附的属性控件（画笔 / 形状） */
  function makeUnit(cmd) {
    var unit = document.createElement('div');
    unit.className = 'tb-unit tb-group';
    unit.setAttribute('data-cmd', cmd.id);
    unit.setAttribute('data-section', cmd.section);
    unit.setAttribute('role', 'group');
    unit.setAttribute('aria-label', cmd.label);

    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'tb-chip';
    if (cmd.toggle) chip.classList.add('toggle-btn');
    if (cmd.danger) chip.classList.add('tb-chip-danger');
    if (cmd.kind === 'tool') {
      chip.setAttribute('data-tool', cmd.tool);
      chip.setAttribute('aria-pressed', cmd.tool === App.state.activeTool ? 'true' : 'false');
    } else {
      chip.setAttribute('data-action', cmd.action);
      if (cmd.toggle) chip.setAttribute('aria-pressed', toggleState(cmd) ? 'true' : 'false');
    }
    chip.setAttribute('aria-label', cmd.label);
    chip.setAttribute('data-tip', cmd.tip || cmd.label);
    if (cmd.color) chip.style.setProperty('--color', cmd.color);
    chip.innerHTML = App.commands.svg(cmd, 19);
    unit.appendChild(chip);

    if (cmd.props === 'pen') {
      unit.appendChild(makePenType());
      unit.appendChild(makePenColor());
      unit.appendChild(makePenPalette());
      unit.appendChild(makePenWidth());
    } else if (cmd.props === 'shape') {
      unit.appendChild(makeShapeKind());
    }
    return unit;
  }

  /* 开关型按钮的初始状态 */
  function toggleState(cmd) {
    if (cmd.id === 'toggle-snap') return !!App.state.snapOn;
    if (cmd.id === 'toggle-grid') return !!App.state.gridOn;
    if (cmd.id === 'toggle-minimap') return !!App.state.minimapOn;
    return false;
  }

  function makeOption(value, text) {
    var op = document.createElement('option');
    op.value = value;
    op.textContent = text;
    return op;
  }

  function makePenType() {
    var sel = document.createElement('select');
    sel.id = 'pen-type';
    sel.className = 'tb-select tb-select-3d';
    sel.setAttribute('aria-label', '笔型');
    sel.setAttribute('data-tip', '笔型');
    sel.appendChild(makeOption('hard', '硬笔'));
    sel.appendChild(makeOption('brush', '毛笔'));
    sel.appendChild(makeOption('highlighter', '荧光笔'));
    sel.appendChild(makeOption('straight', '曲线转直线'));
    sel.appendChild(makeOption('standard', '手写转标准'));
    sel.value = App.state.penType;
    return sel;
  }

  function makePenColor() {
    var input = document.createElement('input');
    input.type = 'color';
    input.id = 'pen-color';
    input.className = 'tb-color tb-color-hidden';
    input.value = App.state.penColor;
    input.setAttribute('aria-label', '画笔颜色（自定义）');
    input.tabIndex = -1;
    return input;
  }

  function makePenPalette() {
    var box = document.createElement('div');
    box.className = 'palette-items';
    box.id = 'pen-palette';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', '画笔预设颜色');
    return box;
  }

  function makePenWidth() {
    var input = document.createElement('input');
    input.type = 'range';
    input.id = 'pen-width';
    input.className = 'tb-range tb-range-3d';
    input.min = '1';
    input.max = '16';
    input.step = '1';
    input.value = String(App.state.penWidth);
    input.setAttribute('aria-label', '画笔粗细');
    input.setAttribute('data-tip', '画笔粗细');
    return input;
  }

  function makeShapeKind() {
    var sel = document.createElement('select');
    sel.id = 'shape-kind';
    sel.className = 'tb-select tb-select-3d';
    sel.setAttribute('aria-label', '形状类型');
    sel.setAttribute('data-tip', '形状类型');
    sel.appendChild(makeOption('rect', '矩形'));
    sel.appendChild(makeOption('ellipse', '椭圆'));
    sel.appendChild(makeOption('triangle', '三角形'));
    sel.appendChild(makeOption('diamond', '菱形'));
    sel.appendChild(makeOption('line', '直线'));
    sel.value = App.state.shapeKind;
    return sel;
  }

  /* 按「设置 → 工具排序」的顺序重建长条工具栏 */
  function buildToolbar() {
    var host = App.$('tb-units');
    if (!host) return;
    host.innerHTML = '';
    var cmds = App.commands.resolve(App.settings.get('toolbarOrder'));
    var lastSection = null;
    cmds.forEach(function (cmd) {
      if (cmd.section !== lastSection) {
        host.appendChild(makeDivider());
        lastSection = cmd.section;
      }
      host.appendChild(makeUnit(cmd));
    });
  }

  /* 重建后重新解析属性控件的引用 */
  function resolvePropEls() {
    App.el.penType = App.$('pen-type');
    App.el.penColor = App.$('pen-color');
    App.el.penWidth = App.$('pen-width');
    App.el.penPalette = App.$('pen-palette');
    App.el.shapeKind = App.$('shape-kind');
  }

  /* 公开的重建入口：排序变化后由设置面板调用 */
  App.renderToolbar = function () {
    buildToolbar();
    resolvePropEls();
    bindPropWidgets();
    if (App.palette.prune) App.palette.prune();
    if (App.el.penPalette) {
      App.palette.build(App.el.penPalette, function (value) {
        App.state.penColor = value;
        if (App.el.penColor) App.el.penColor.value = value;
        App.settings.set('penColor', value);
      });
      App.palette.select(App.state.penColor);
    }
    if (App.radialToolbar) App.radialToolbar.syncProps();
    if (App.updateThemeIcon) App.updateThemeIcon();
    App.updateHistoryUI();
  };

  /* 执行一个注册表里的命令（长条按钮与圆盘条目共用） */
  App.runCommand = function (id) {
    var cmd = App.commands.byId(id);
    if (!cmd) return;
    if (cmd.kind === 'tool') {
      App.setTool(cmd.tool);
      if (cmd.tool === 'image') App.pickImageAt();
    } else {
      handleAction(cmd.action);
    }
  };


  /* ---------- 工具与主题 ---------- */

  App.setTool = function (tool) {
    App.state.activeTool = tool;
    var buttons = document.querySelectorAll('[data-tool]');
    Array.prototype.forEach.call(buttons, function (btn) {
      var active = btn.getAttribute('data-tool') === tool;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (App.el.canvas) {
      App.el.canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    }
    if (App.radialToolbar) App.radialToolbar.syncActive();
    App.updateHint();
  };

  /* 切换工具栏样式：bar（长条）| disc（圆盘） */
  App.setToolbarStyle = function (style) {
    var mode = style === 'disc' ? 'disc' : 'bar';
    App.state.toolbarStyle = mode;
    document.documentElement.setAttribute('data-toolbar', mode);
    if (App.radialToolbar) {
      App.radialToolbar.setVisible(mode === 'disc');
      if (mode === 'disc') App.radialToolbar.syncActive();
    }
    /* 圆盘模式下顶栏隐藏，状态提示需给出替代入口 */
    if (mode === 'disc') {
      App.toast('已切换为圆盘工具栏：按 Tab 或在画布右键即可在鼠标处展开，按方向选择工具');
    }
  };

  App.toggleMinimap = function () {
    App.state.minimapOn = !App.state.minimapOn;
    if (App.el.minimap) App.el.minimap.hidden = !App.state.minimapOn;
    var btn = document.querySelector('[data-action="toggle-minimap"]');
    if (btn) btn.setAttribute('aria-pressed', App.state.minimapOn ? 'true' : 'false');
    if (App.state.minimapOn) App.minimap.refresh();
  };

  App.toggleTheme = function () {
    var current = App.settings.get('theme');
    var next;
    if (current === 'dark') next = 'light';
    else if (current === 'light') next = 'system';
    else next = 'dark';
    App.settings.set('theme', next);
    App.settings.applyTheme();
    App.updateThemeIcon();
    App.toast('主题：' + (next === 'dark' ? '深色' : next === 'light' ? '浅色' : '跟随系统'));
  };

  /* 主题图标跟随当前主题 */
  App.updateThemeIcon = function () {
    var icon = document.getElementById('theme-icon');
    if (!icon) return;
    var theme = document.documentElement.getAttribute('data-theme');
    icon.innerHTML = theme === 'light'
      ? '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"></path>'
      : '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"></path>';
  };


  /* 属性控件：工具栏会因排序而重建，这些控件随之重建，需要重新绑定 */
  function bindPropWidgets() {
    if (App.el.penType) {
      App.el.penType.addEventListener('change', function () {
        App.state.penType = App.el.penType.value;
        App.settings.set('penType', App.el.penType.value);
        if (App.radialToolbar) App.radialToolbar.syncProps();
      });
    }
    if (App.el.penColor) {
      App.el.penColor.addEventListener('input', function () {
        App.state.penColor = App.el.penColor.value;
        App.settings.set('penColor', App.el.penColor.value);
        App.palette.select(App.el.penColor.value);
        if (App.radialToolbar) App.radialToolbar.syncProps();
      });
    }
    if (App.el.penWidth) {
      App.el.penWidth.addEventListener('input', function () {
        App.state.penWidth = parseInt(App.el.penWidth.value, 10) || 4;
        App.settings.set('penWidth', App.state.penWidth);
        if (App.radialToolbar) App.radialToolbar.syncProps();
      });
    }
    if (App.el.shapeKind) {
      App.el.shapeKind.addEventListener('change', function () {
        App.state.shapeKind = App.el.shapeKind.value;
        App.settings.set('shapeKind', App.el.shapeKind.value);
        if (App.radialToolbar) App.radialToolbar.syncProps();
      });
    }
  }

  function bindToolbar() {
    /* 事件委托：工具条会因排序而整体重建，绑定在元素上会失效 */
    document.addEventListener('click', function (e) {
      var chip = e.target && e.target.closest ? e.target.closest('[data-action], [data-tool]') : null;
      if (!chip) return;
      if (chip.hasAttribute('data-action')) {
        handleAction(chip.getAttribute('data-action'));
        return;
      }
      var tool = chip.getAttribute('data-tool');
      App.setTool(tool);
      if (tool === 'image') {
        /* 从工具条插入时落在视口中心 */
        App.pickImageAt();
      }
    });

    /* 属性控件在 App.renderToolbar() 中随工具条重建时绑定 */

    App.el.zoomInput.addEventListener('change', function () {
      var v = parseFloat(App.el.zoomInput.value);
      if (!isFinite(v)) return;
      var lim = App.viewport.limits();
      var target = Math.min(lim.max, Math.max(lim.min, v / 100));
      App.viewport.setScaleAt(target, App.viewport.width / 2, App.viewport.height / 2);
      App.onViewportChanged();
    });

    App.el.jsonInput.addEventListener('change', function () {
      var files = App.el.jsonInput.files ? Array.prototype.slice.call(App.el.jsonInput.files) : [];
      if (files.length) App.importJSONFiles(files);
      App.el.jsonInput.value = '';
    });

    App.el.svgInput.addEventListener('change', function () {
      var files = App.el.svgInput.files ? Array.prototype.slice.call(App.el.svgInput.files) : [];
      if (files.length) {
        App.svgImport.importFiles(files, App.currentPage()).then(function (res) {
          App.onDocumentChanged();
          if (res.imported) {
            App.toast('已导入 ' + res.imported + ' 个 SVG 文件');
          }
          if (res.errors.length) {
            App.toast(res.errors[0], true);
          }
        });
      }
      App.el.svgInput.value = '';
    });

    App.el.imageInput.addEventListener('change', function () {
      var file = App.el.imageInput.files && App.el.imageInput.files[0];
      if (file) App.insertImageFile(file);
      App.el.imageInput.value = '';
    });
  }

  function handleAction(action) {
    switch (action) {
      case 'new-doc':
        App.requestNewDocument();
        break;
      case 'open-settings':
        App.settings.open();
        break;
      case 'toggle-panel':
        App.settings.set('panelCollapsed', !App.settings.get('panelCollapsed'));
        App.settings.applyPanelCollapsed();
        break;
      case 'import-json':
        App.el.jsonInput.click();
        break;
      case 'import-svg':
        App.el.svgInput.click();
        break;
      case 'export-json':
        App.exporter.exportJSON();
        break;
      case 'export-png':
        App.exporter.exportPNG();
        break;
      case 'export-svg':
        App.exporter.exportSVG();
        break;
      case 'clear-page':
        App.clearCurrentPage();
        break;
      case 'page-select-mode':
        App.setMultiSelectMode(!App.isMultiSelectMode());
        break;
      case 'page-delete-selected':
        App.deleteSelectedPages();
        break;
      case 'page-export-selected':
        App.exportSelectedPages();
        break;
      case 'page-clear-selection':
        App.setMultiSelectMode(false);
        break;
      case 'undo':
        App.undo();
        break;
      case 'redo':
        App.redo();
        break;
      case 'z-front':
        App.reorder('front');
        break;
      case 'z-back':
        App.reorder('back');
        break;
      case 'z-forward':
        App.reorder('forward');
        break;
      case 'z-backward':
        App.reorder('backward');
        break;
      case 'toggle-snap':
        App.state.snapOn = !App.state.snapOn;
        btnSetPressed('toggle-snap', App.state.snapOn);
        App.toast('吸附对齐已' + (App.state.snapOn ? '开启' : '关闭'));
        break;
      case 'toggle-grid':
        App.state.gridOn = !App.state.gridOn;
        btnSetPressed('toggle-grid', App.state.gridOn);
        App.render.request();
        break;
      case 'toggle-minimap':
        App.toggleMinimap();
        break;
      case 'toggle-theme':
        App.toggleTheme();
        break;
      case 'add-page':
        App.addPage();
        break;
      case 'zoom-in':
        App.zoomStep(1.25);
        break;
      case 'zoom-out':
        App.zoomStep(1 / 1.25);
        break;
      case 'zoom-fit':
        App.fitContent();
        break;
      case 'zoom-reset':
        App.resetZoom();
        break;
      default:
        break;
    }
  }

  function btnSetPressed(action, pressed) {
    var btn = document.querySelector('[data-action="' + action + '"]');
    if (btn) btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  }

/* 供其它模块调用 */
App.bindToolbar = bindToolbar;

})(window);
