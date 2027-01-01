/* settings.js — 设置：偏好存储与设置面板
   面板布局：每一项为独立的卡片区块，垂直排列，点击标题可展开 / 折叠。
   原则：不放与顶栏按钮重复的项（网格 / 吸附 / 小地图 / 收起面板 / 笔型 / 颜色 /
   粗细 / 形状等均已由工具栏直接控制），只保留工具栏无法直接设置的内容。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var settings = (App.settings = {});

  var KEY = 'infinite-canvas:settings';
  var LEGACY_KEY = 'seewo-canvas:settings';   /* 旧版键，仅用于读取迁移 */

  var DEFAULTS = {
    theme: 'dark',          /* dark | light | system */
    toolbarStyle: 'bar',    /* bar（长条）| disc（圆盘） */
    autoSave: true,         /* 自动保存 */
    undoLimit: 200,         /* 撤销步数上限 */
    panelCollapsed: false,  /* 页面列表是否收起（供初始态恢复） */
    penType: 'hard',        /* 笔型 */
    penColor: '#8B5CF6',    /* 画笔颜色（取调色板预设里的紫，避免默认就落在自定义色上） */
    penWidth: 4,            /* 画笔粗细 */
    shapeKind: 'rect',      /* 形状类型 */
    toolbarOrder: null,     /* 工具排序（null = 默认顺序） */
    inspectorAutoOpen: true,/* 选中对象时是否自动展开属性面板 */
    selectionBox: 'always', /* always | off：是否显示选中框与手柄 */
    autoSelect: true,       /* 绘制完成后是否自动选中对象 */
    autoSelectTools: null,  /* 按工具的自动选中偏好（null = 全部自动） */
    favorites: [],          /* 圆盘工具栏收藏夹（命令 id 列表） */
    storageMode: 'auto',    /* 草稿库存储后端：auto | idb | local | files */
    zoomMin: 5,             /* 最小缩放（百分比） */
    zoomMax: 800            /* 最大缩放（百分比） */
  };

  var values = null;

  /* 设置值的合法性校验：读取与导入共用同一套规则。
     toolbarOrder / favorites 必须是「字符串数组」或 null —— 默认值为 null 的键原先接受任意对象，
     一个 {} 就会让工具栏重建抛 TypeError，而且值已经写进了 localStorage，之后每次启动都崩。 */
  function isValidValue(key, v) {
    var def = DEFAULTS[key];
    var stringArray = function (list) {
      return Array.isArray(list) && list.every(function (id) { return typeof id === 'string'; });
    };
    if (def === null) {
      if (v === null) return true;
      if (key === 'toolbarOrder' || key === 'favorites') return stringArray(v);
      return typeof v === 'object';
    }
    if (Array.isArray(def)) return stringArray(v);
    return typeof v === typeof def;
  }

  /* 撤销步数上限的合法区间（与 README 一致） */
  function clampUndoLimit(v) {
    if (typeof v !== 'number' || !isFinite(v)) return DEFAULTS.undoLimit;
    return Math.max(10, Math.min(1000, Math.round(v)));
  }

  function read() {
    if (values) return values;
    values = Object.assign({}, DEFAULTS);
    try {
      var raw = global.localStorage.getItem(KEY);
      if (!raw) raw = global.localStorage.getItem(LEGACY_KEY);   /* 迁移旧键 */
      if (raw) {
        var parsed = JSON.parse(raw);
        Object.keys(DEFAULTS).forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(parsed, k) && isValidValue(k, parsed[k])) {
            values[k] = k === 'undoLimit' ? clampUndoLimit(parsed[k]) : parsed[k];
          }
        });
      }
    } catch (err) {
      /* 忽略存储异常，使用默认值 */
    }
    return values;
  }

  function write() {
    try {
      global.localStorage.setItem(KEY, JSON.stringify(values));
    } catch (err) {
      /* 忽略存储异常 */
    }
  }

  settings.all = function () {
    return Object.assign({}, read());
  };

  settings.get = function (key) {
    return read()[key];
  };

  settings.set = function (key, value) {
    read();
    if (!isValidValue(key, value)) return;
    if (key === 'undoLimit') value = clampUndoLimit(value);
    if (values[key] === value) return;
    values[key] = value;
    write();
    settings.apply(key, value);
  };

  /* 存储后端偏好被整体改写（恢复默认 / 导入备份）后，让实际后端跟着切换：
     switchMode 会把当前草稿库迁移过去；只改偏好不切后端，下次启动会直接读到另一个后端里的旧库。 */
  function syncStorageMode(previous) {
    var next = values.storageMode || 'auto';
    if (next === previous || !App.storage || !App.storage.switchMode) return;
    App.storage.switchMode(next).then(function () {
      App.toast('存储后端已切换为' + App.storage.backendLabel());
    });
  }

  settings.reset = function () {
    var previousMode = read().storageMode || 'auto';
    values = Object.assign({}, DEFAULTS);
    write();
    settings.applyAll();
    syncStorageMode(previousMode);
  };

  /* ---------- 应用到界面 ---------- */

  settings.apply = function (key, value) {
    switch (key) {
      case 'theme':
        settings.applyTheme();
        break;
      case 'toolbarStyle':
        settings.applyToolbarStyle();
        break;
      case 'undoLimit':
        if (App.history) App.history.setLimit(value);
        break;
      case 'autoSave':
        break;
      case 'panelCollapsed':
        settings.applyPanelCollapsed();
        break;
      default:
        break;
    }
  };

  settings.applyAll = function () {
    var v = read();
    if (App.history) App.history.setLimit(v.undoLimit);
    settings.applyTheme();
    settings.applyToolbarStyle();
    settings.applyPanelCollapsed();
    if (App.render) App.render.request();
    if (App.overlay) App.overlay.sync();
  };

  /* 把画笔 / 形状偏好从存储同步到运行态。
     绘制时读的是 App.state，而不是设置本身：导入备份、恢复默认设置后
     必须走这里，否则新偏好要等下次重载才生效。 */
  settings.syncToolState = function () {
    if (!App.state) return;
    App.state.penType = settings.get('penType');
    App.state.penColor = settings.get('penColor');
    App.state.penWidth = settings.get('penWidth');
    App.state.shapeKind = settings.get('shapeKind');
  };

  /* 偏好被整体替换（导入备份 / 恢复默认）后，让界面立刻跟上 */
  settings.refreshRuntime = function () {
    settings.applyAll();
    settings.syncToolState();
    if (App.applyZoomLimits) App.applyZoomLimits();
  };

  settings.applyTheme = function () {
    var theme = settings.get('theme');
    var resolved = theme;
    if (theme === 'system') {
      var prefersDark = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches;
      resolved = prefersDark ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', resolved);
    App.state.theme = resolved;
    if (App.updateThemeIcon) App.updateThemeIcon();
    if (App.render) App.render.request();
    if (App.overlay) App.overlay.sync();
    if (App.minimap) App.minimap.refresh();
    if (App.renderPageStrip) App.renderPageStrip();
  };

  settings.applyToolbarStyle = function () {
    var style = settings.get('toolbarStyle');
    document.documentElement.setAttribute('data-toolbar', style);
    App.state.toolbarStyle = style;
    if (App.setToolbarStyle) App.setToolbarStyle(style);
  };

  settings.applyPanelCollapsed = function () {
    var collapsed = settings.get('panelCollapsed');
    var workspace = document.getElementById('workspace');
    if (workspace) workspace.classList.toggle('panel-collapsed', !!collapsed);
    var btns = document.querySelectorAll('[data-action="toggle-panel"]');
    Array.prototype.forEach.call(btns, function (btn) {
      /* 状态栏按钮的按下态表示「页面列表已展开」，与「属性」按钮语义一致；
         面板内的收起按钮沿用「已收起」语义 */
      var isStatus = btn.classList.contains('status-btn');
      btn.setAttribute('aria-pressed', (isStatus ? !collapsed : !!collapsed) ? 'true' : 'false');
    });
  };

  /* ---------- 设置面板 ---------- */
  /* 面板为一张纵向列表，每一项都是独立的可展开 / 折叠卡片，
     不再分「外观 / 关于」等分类标签 —— 分类标签会打断纵向阅读节奏。 */

  var openItems = {};   /* 记录各区块的展开状态 */
  var itemValueEls = {}; /* 各区块标题右侧的当前值文本 */

  /* 就地更新某一项的当前值显示（避免整体重建导致滚动位置与折叠状态丢失） */
  function setItemValue(id, text) {
    var el = itemValueEls[id];
    if (el) el.textContent = text;
  }
  settings.setItemValue = setItemValue;

  /* 创建一个可展开 / 折叠的独立区块 */
  function item(id, title, valueText, buildBody) {
    var section = document.createElement('section');
    section.className = 'set-item';
    /* 默认全部折叠，由用户手动点击标题展开 */
    if (openItems[id] === undefined) openItems[id] = false;

    var head = document.createElement('button');
    head.type = 'button';
    head.className = 'set-item-head';
    head.setAttribute('aria-expanded', openItems[id] ? 'true' : 'false');
    head.setAttribute('aria-controls', 'set-body-' + id);

    var titleEl = document.createElement('span');
    titleEl.className = 'set-item-title';
    titleEl.textContent = title;
    head.appendChild(titleEl);

    var valueEl = document.createElement('span');
    valueEl.className = 'set-item-value';
    valueEl.textContent = valueText || '';
    head.appendChild(valueEl);
    itemValueEls[id] = valueEl;

    var caret = document.createElement('span');
    caret.className = 'set-item-caret';
    caret.setAttribute('aria-hidden', 'true');
    caret.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"></path></svg>';
    head.appendChild(caret);

    var body = document.createElement('div');
    body.className = 'set-item-body';
    body.id = 'set-body-' + id;

    function apply(open) {
      openItems[id] = open;
      section.classList.toggle('is-open', open);
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    apply(openItems[id]);

    head.addEventListener('click', function () {
      apply(head.getAttribute('aria-expanded') !== 'true');
    });

    section.appendChild(head);
    section.appendChild(body);
    if (buildBody) buildBody(body);
    return section;
  }

  /* 垂直排列的单选组 */
  function radioGroup(name, options, current, onChange) {
    var group = document.createElement('div');
    group.className = 'set-options';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', name);
    options.forEach(function (opt) {
      var label = document.createElement('label');
      label.className = 'set-option';
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = name;
      input.value = opt.value;
      input.checked = opt.value === current;
      input.addEventListener('change', function () {
        if (input.checked) onChange(opt.value);
      });
      var text = document.createElement('span');
      text.className = 'set-option-text';
      text.textContent = opt.label;
      if (opt.hint) {
        var hint = document.createElement('span');
        hint.className = 'set-option-hint';
        hint.textContent = opt.hint;
        text.appendChild(hint);
      }
      label.appendChild(input);
      label.appendChild(text);
      group.appendChild(label);
    });
    return group;
  }

  function toggleRow(labelText, checked, onChange, hint) {
    var wrap = document.createElement('div');
    wrap.className = 'set-switch';

    var text = document.createElement('span');
    text.className = 'set-switch-text';
    text.textContent = labelText;
    if (hint) {
      var h = document.createElement('span');
      h.className = 'set-option-hint';
      h.textContent = hint;
      text.appendChild(h);
    }

    var input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'set-toggle';
    input.checked = !!checked;
    input.setAttribute('aria-label', labelText);
    input.addEventListener('change', function () {
      onChange(input.checked);
    });

    wrap.appendChild(text);
    wrap.appendChild(input);
    return wrap;
  }

  /* ---------- 缩放范围 ---------- */

  function zoomLabel() {
    return (settings.get('zoomMin') || 5) + '% – ' + (settings.get('zoomMax') || 800) + '%';
  }


  function subGroup(label, node, hint) {
    var wrap = document.createElement('div');
    wrap.className = 'set-sub';
    var title = document.createElement('div');
    title.className = 'set-sub-title';
    title.textContent = label;
    wrap.appendChild(title);
    if (node) wrap.appendChild(node);
    if (hint) {
      var h = document.createElement('p');
      h.className = 'set-hint';
      h.textContent = hint;
      wrap.appendChild(h);
    }
    return wrap;
  }

  /* ---------- ① 外观与视图 ---------- */

  function buildViewPref() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('view', '外观与视图', viewLabel(), function (body) {
      var themeBox = document.createElement('div');
      themeBox.appendChild(radioGroup('设置-主题', [
        { value: 'dark', label: '深色', hint: '适合暗光环境与投影演示' },
        { value: 'light', label: '浅色', hint: '适合明亮教室与打印' },
        { value: 'system', label: '跟随系统', hint: '随操作系统的深浅色设置自动切换' }
      ], settings.get('theme'), function (v) {
        settings.set('theme', v);
        settings.applyTheme();
        setItemValue('view', viewLabel());
      }));
      body.appendChild(subGroup('主题', themeBox));

      var tbBox = document.createElement('div');
      tbBox.appendChild(radioGroup('设置-工具栏', [
        { value: 'bar', label: '长条工具栏', hint: '顶部横排的色块工具条' },
        { value: 'disc', label: '圆盘工具栏', hint: '在鼠标处展开的环形菜单，滚轮切换目录' }
      ], settings.get('toolbarStyle'), function (v) {
        settings.set('toolbarStyle', v);
        settings.applyToolbarStyle();
        setItemValue('view', viewLabel());
      }));
      body.appendChild(subGroup('工具栏样式', tbBox));

      body.appendChild(subGroup('缩放范围', buildZoomControls(), '画布缩放的上下限：滚轮、+/-、百分比输入都受其约束。'));
    }));

    return frag;
  }

  function themeLabel(v) {
    return v === 'light' ? '浅色' : v === 'system' ? '跟随系统' : '深色';
  }

  function toolbarLabel(v) {
    return v === 'disc' ? '圆盘工具栏' : '长条工具栏';
  }

  function viewLabel() {
    return themeLabel(settings.get('theme')) + ' · ' + toolbarLabel(settings.get('toolbarStyle'));
  }

  /* 缩放范围控件（不再单独成卡） */
  function buildZoomControls() {
    var wrap = document.createElement('div');
    wrap.className = 'set-inline set-inline-zoom';

    var minBox = document.createElement('label');
    minBox.className = 'set-field';
    var minText = document.createElement('span');
    minText.textContent = '最小';
    var minIn = document.createElement('input');
    minIn.type = 'number';
    minIn.className = 'set-number';
    minIn.min = '1';
    minIn.max = '100';
    minIn.step = '1';
    minIn.value = String(settings.get('zoomMin') || 5);
    minIn.setAttribute('aria-label', '最小缩放百分比');
    minBox.appendChild(minText);
    minBox.appendChild(minIn);

    var maxBox = document.createElement('label');
    maxBox.className = 'set-field';
    var maxText = document.createElement('span');
    maxText.textContent = '最大';
    var maxIn = document.createElement('input');
    maxIn.type = 'number';
    maxIn.className = 'set-number';
    maxIn.min = '100';
    maxIn.max = '8000';
    maxIn.step = '10';
    maxIn.value = String(settings.get('zoomMax') || 800);
    maxIn.setAttribute('aria-label', '最大缩放百分比');
    maxBox.appendChild(maxText);
    maxBox.appendChild(maxIn);

    wrap.appendChild(minBox);
    wrap.appendChild(maxBox);

    function commit() {
      var lo = parseInt(minIn.value, 10);
      var hi = parseInt(maxIn.value, 10);
      if (!isFinite(lo) || !isFinite(hi)) return;
      lo = Math.max(1, Math.min(100, lo));
      hi = Math.max(lo + 1, Math.min(8000, hi));
      minIn.value = String(lo);
      maxIn.value = String(hi);
      settings.set('zoomMin', lo);
      settings.set('zoomMax', hi);
      if (App.applyZoomLimits) App.applyZoomLimits();
    }
    minIn.addEventListener('change', commit);
    maxIn.addEventListener('change', commit);
    minIn.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commit(); minIn.blur(); }
    });
    maxIn.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commit(); maxIn.blur(); }
    });

    return wrap;
  }

  /* ---------- ② 编辑与保存 ---------- */

  function buildEditPref() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('edit', '编辑与保存', editLabel(), function (body) {
      var autoBox = document.createElement('div');
      autoBox.appendChild(toggleRow('保存草稿到本地', settings.get('autoSave'), function (v) {
        settings.set('autoSave', v);
        setItemValue('edit', editLabel());
      }, '关闭后需手动导出 JSON 才会保留内容'));
      body.appendChild(subGroup('自动保存', autoBox));

      var undoBox = document.createElement('div');
      undoBox.className = 'set-inline';
      var input = document.createElement('input');
      input.type = 'number';
      input.className = 'set-number';
      input.min = '10';
      input.max = '1000';
      input.step = '10';
      input.value = String(settings.get('undoLimit'));
      input.setAttribute('aria-label', '撤销步数上限');
      var unit = document.createElement('span');
      unit.className = 'set-value';
      unit.textContent = '步';
      undoBox.appendChild(input);
      undoBox.appendChild(unit);
      function commit() {
        var v = parseInt(input.value, 10);
        if (!isFinite(v)) return;
        /* 钳到 10–1000 并回写输入框：原先显示 5 实际按 200 生效，面板与行为对不上 */
        v = clampUndoLimit(v);
        input.value = String(v);
        settings.set('undoLimit', v);
        if (App.history) App.history.setLimit(v);
        setItemValue('edit', editLabel());
      }
      input.addEventListener('change', commit);
      input.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          input.blur();
        }
      });
      body.appendChild(subGroup('撤销步数上限', undoBox, '可撤销的操作数量上限，数值越大占用内存越多。'));
    }));

    return frag;
  }

  function editLabel() {
    return (settings.get('autoSave') ? '自动保存' : '手动保存') + ' · ' + (settings.get('undoLimit') || 200) + ' 步';
  }

  /* ---------- ③ 画布显示 ---------- */

  /* 参与「绘制后自动选中」的工具 */
  var DRAW_TOOLS = [
    { id: 'pen', label: '画笔' },
    { id: 'shape', label: '形状' },
    { id: 'text', label: '文本' },
    { id: 'note', label: '便签' },
    { id: 'connector', label: '连线' },
    { id: 'image', label: '图片' },
    { id: 'mindNode', label: '思维导图' }
  ];

  function buildCanvasPref() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('canvas', '画布显示', canvasLabel(), function (body) {
      var inspBox = document.createElement('div');
      inspBox.appendChild(toggleRow('选中时自动展开属性面板', settings.get('inspectorAutoOpen'), function (v) {
        settings.set('inspectorAutoOpen', v);
        setItemValue('canvas', canvasLabel());
        if (App.onInspectorPrefChanged) App.onInspectorPrefChanged();
      }, '关闭后不再自动弹出，可用状态栏右侧的「属性」按钮手动打开'));
      body.appendChild(subGroup('属性面板', inspBox));

      var selBox = document.createElement('div');
      selBox.appendChild(toggleRow('绘制后自动选中对象', settings.get('autoSelect'), function (v) {
        settings.set('autoSelect', v);
        setItemValue('canvas', canvasLabel());
      }, '关闭后画完一笔不会自动出现选中框'));
      selBox.appendChild(toggleRow('显示选中框与手柄', settings.get('selectionBox') !== 'off', function (v) {
        settings.set('selectionBox', v ? 'always' : 'off');
        setItemValue('canvas', canvasLabel());
        if (App.render) App.render.request();
      }, '关闭后隐藏选中对象的方框与缩放手柄（对象仍可操作）'));
      body.appendChild(subGroup('选中与显示', selBox));

      /* 按工具细分 */
      var sub = document.createElement('div');
      var map = settings.get('autoSelectTools') || {};
      DRAW_TOOLS.forEach(function (t) {
        var wrap = document.createElement('label');
        wrap.className = 'set-check';
        var input2 = document.createElement('input');
        input2.type = 'checkbox';
        input2.checked = map[t.id] !== false;
        input2.setAttribute('aria-label', t.label + ' 绘制后自动选中');
        input2.addEventListener('change', function () {
          var next = Object.assign({}, settings.get('autoSelectTools') || {});
          next[t.id] = input2.checked;
          settings.set('autoSelectTools', next);
        });
        var text = document.createElement('span');
        text.textContent = t.label;
        wrap.appendChild(input2);
        wrap.appendChild(text);
        sub.appendChild(wrap);
      });
      body.appendChild(subGroup('按工具自动选中', sub, '在总开关打开的前提下，勾选的工具画完后会自动选中；取消勾选的工具保持画布干净。'));
    }));

    return frag;
  }

  function canvasLabel() {
    if (!settings.get('autoSelect') && settings.get('selectionBox') === 'off') return '全部隐藏';
    if (!settings.get('autoSelect')) return '不自动选中';
    if (settings.get('selectionBox') === 'off') return '不画选中框';
    return '默认';
  }

  function buildAbout() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('about', '关于无限画布 · 草稿', 'v' + App.VERSION, function (body) {
      var desc = document.createElement('p');
      desc.className = 'set-about-desc';
      desc.textContent = '零构建、零依赖、可离线运行的 Web 板书工具。画布无限延展，草稿与页数均不设上限。';
      body.appendChild(desc);

      var feats = document.createElement('div');
      feats.className = 'set-about-links';
      [
        '无限延展画布', '无限草稿 · 每份草稿无限页', '思维导图',
        'SVG 矢量导入导出', '圆盘 / 长条双工具栏', '图层与自由变换',
        '多草稿库', '三种存储后端', '本地自动保存'
      ].forEach(function (text) {
        var span = document.createElement('span');
        span.className = 'set-about-tag';
        span.textContent = text;
        feats.appendChild(span);
      });
      body.appendChild(feats);

      var tech = document.createElement('p');
      tech.className = 'set-about-line';
      tech.textContent = '原生 JavaScript + Canvas 2D，无框架、无打包、无外部请求。';
      body.appendChild(tech);

      var shortcut = document.createElement('p');
      shortcut.className = 'set-hint';
      shortcut.textContent = '快捷键：V 选择 / P 画笔 / T 文本 / N 便签 / S 形状 / C 连线 / I 图片 / M 思维导图；Tab 唤起圆盘工具栏；Ctrl+Z 撤销。';
      body.appendChild(shortcut);
    }));

    return frag;
  }

  /* ---------- 重置 ---------- */

  /* 恢复默认设置：仅重置偏好，草稿内容不变 */
  function restoreDefaults() {
    settings.reset();
    settings.refreshRuntime();
    if (App.renderToolbar) App.renderToolbar();
    if (App.radialToolbar) App.radialToolbar.rebuild();
    if (App.setTool) App.setTool(App.state.activeTool);
    /* 面板控件是打开时按旧值生成的：关掉重开才会显示默认值（与导入备份后的处理一致），
       否则面板仍选中「浅色」、缩放范围仍是旧数字，用户照着过期的显示去改反而写回旧值 */
    if (App.dialog && App.dialog.isOpen()) {
      App.dialog.close();
      settings.open();
    }
    App.toast('已恢复默认设置');
  }

  /* 恢复出厂设置：清空所有草稿与偏好，回到初始状态 */
  function factoryReset() {
    App.dialog.confirm({
      title: '恢复出厂设置',
      message: '将删除所有草稿与全部设置，并恢复为初始状态。\n此操作不可撤销，请先导出需要的内容。',
      okLabel: '确认重置',
      danger: true
    }).then(function (yes) {
      if (!yes) return;
      App.factoryReset(function () {
        App.dialog.close();
        App.toast('已恢复出厂设置');
      });
    });
  }

  /* ---------- 设置备份（导出 / 导入偏好） ---------- */

  settings.exportFile = function () {
    var payload = {
      app: 'infinite-canvas',
      kind: 'settings',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings: settings.all()
    };
    App.storage.downloadText('设置备份-' + App.fileStamp() + '.json', JSON.stringify(payload, null, 2));
    App.toast('已导出设置备份');
  };

  /* 导入设置：只认已知字段，逐项做类型校验，避免把面板弄坏 */
  settings.importFile = function (text) {
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return { ok: false, error: '文件不是合法的 JSON' };
    }
    var src = parsed && parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : parsed;
    if (!src || typeof src !== 'object' || Array.isArray(src)) {
      return { ok: false, error: '文件里没有设置数据' };
    }

    read();
    var previousMode = values.storageMode || 'auto';
    var applied = 0;
    var rejected = [];
    Object.keys(DEFAULTS).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) return;
      var v = src[k];
      /* 非法值直接丢弃：绝不把坏值写进存储 —— 之前 toolbarOrder:{} 就是先落盘再崩 */
      if (!isValidValue(k, v)) {
        rejected.push(k);
        return;
      }
      values[k] = k === 'undoLimit' ? clampUndoLimit(v) : v;
      applied += 1;
    });
    if (!applied) {
      return { ok: false, error: rejected.length ? '设置值格式不正确：' + rejected.join('、') : '没有可识别的设置项' };
    }

    write();
    settings.refreshRuntime();
    if (App.renderToolbar) App.renderToolbar();
    if (App.radialToolbar) App.radialToolbar.rebuild();
    syncStorageMode(previousMode);
    return { ok: true, applied: applied, rejected: rejected };
  };

  function buildBackup() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('backup', '备份与恢复', '导出 / 导入', function (body) {
      var tip = document.createElement('p');
      tip.className = 'set-hint';
      tip.textContent = '备份文件含主题、工具栏样式与排序、画笔、缩放范围、收藏夹等全部偏好，不含草稿内容' +
        '（草稿请用「导出草稿库备份」）。换机器时导出再导入即可还原。';
      body.appendChild(tip);

      var exp = document.createElement('button');
      exp.type = 'button';
      exp.className = 'tb-btn tb-btn-text';
      exp.textContent = '导出设置备份';
      exp.title = '把当前全部设置保存成一个 JSON 文件';
      exp.addEventListener('click', function () {
        settings.exportFile();
      });
      body.appendChild(exp);

      var imp = document.createElement('button');
      imp.type = 'button';
      imp.className = 'tb-btn tb-btn-text';
      imp.textContent = '导入设置备份';
      imp.title = '从设置备份 JSON 还原全部设置';
      body.appendChild(imp);

      var input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.hidden = true;
      body.appendChild(input);

      imp.addEventListener('click', function () {
        input.value = '';
        input.click();
      });

      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        if (!file) return;
        App.storage.readFileAsText(file).then(function (text) {
          var res = settings.importFile(text);
          if (!res.ok) {
            App.toast('导入失败：' + res.error, true);
            return;
          }
          App.toast('已导入 ' + res.applied + ' 项设置');
          /* 面板里的「当前值」需要重建：关掉再打开 */
          App.dialog.close();
          setTimeout(function () {
            settings.open();
          }, 80);
        }).catch(function () {
          App.toast('读取文件失败', true);
        });
      });
    }));

    return frag;
  }

  function buildReset() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('reset', '重置', '', function (body) {
      var defBtn = document.createElement('button');
      defBtn.type = 'button';
      defBtn.className = 'tb-btn tb-btn-text';
      defBtn.textContent = '恢复默认设置';
      defBtn.title = '把主题、工具栏样式、缩放范围等偏好恢复为默认值（草稿内容不变）';
      defBtn.addEventListener('click', function () {
        restoreDefaults();
      });
      body.appendChild(defBtn);

      var facBtn = document.createElement('button');
      facBtn.type = 'button';
      facBtn.className = 'tb-btn tb-btn-text is-danger';
      facBtn.textContent = '恢复出厂设置';
      facBtn.title = '删除所有草稿与全部设置，回到初始状态（不可撤销）';
      facBtn.addEventListener('click', function () {
        factoryReset();
      });
      body.appendChild(facBtn);

      var tip = document.createElement('p');
      tip.className = 'set-hint';
      tip.textContent = '「恢复默认设置」只重置偏好，草稿内容保留；「恢复出厂设置」会清空全部草稿与设置。';
      body.appendChild(tip);
    }));

    return frag;
  }

  /* ---------- 工具排序 ---------- */

  /* 当前生效的顺序（未设置时用默认顺序） */
  function currentOrder() {
    var saved = settings.get('toolbarOrder');
    if (!saved || !saved.length) return App.commands.defaultOrder();
    return App.commands.resolve(saved).map(function (c) {
      return c.id;
    });
  }

  /* 移动某个命令的位置，并同步长条工具栏与圆盘工具栏 */
  function moveCommand(id, delta) {
    var order = currentOrder();
    var i = order.indexOf(id);
    if (i < 0) return false;
    var j = i + delta;
    if (j < 0 || j >= order.length) return false;
    order.splice(j, 0, order.splice(i, 1)[0]);
    settings.set('toolbarOrder', order);
    if (App.renderToolbar) App.renderToolbar();
    if (App.radialToolbar) App.radialToolbar.rebuild();
    return true;
  }
  settings.moveCommand = moveCommand;

  function resetOrder() {
    settings.set('toolbarOrder', App.commands.defaultOrder());
    if (App.renderToolbar) App.renderToolbar();
    if (App.radialToolbar) App.radialToolbar.rebuild();
  }

  /* 把某个命令移动到目标命令之前 / 之后 */
  function moveCommandTo(fromId, toId, before) {
    var order = currentOrder();
    var fi = order.indexOf(fromId);
    if (fi < 0) return false;
    order.splice(fi, 1);
    var ti = order.indexOf(toId);
    if (ti < 0) {
      order.splice(Math.min(fi, order.length), 0, fromId);
      return false;
    }
    order.splice(before ? ti : ti + 1, 0, fromId);
    settings.set('toolbarOrder', order);
    if (App.renderToolbar) App.renderToolbar();
    if (App.radialToolbar) App.radialToolbar.rebuild();
    return true;
  }
  settings.moveCommandTo = moveCommandTo;

  /* 收藏 / 取消收藏（圆盘工具栏收藏夹） */
  function toggleFavorite(id) {
    var list = (settings.get('favorites') || []).slice();
    var i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    else list.push(id);
    settings.set('favorites', list);
    if (App.radialToolbar) App.radialToolbar.rebuild();
  }
  settings.toggleFavorite = toggleFavorite;

  /* 排序列表：每行一个命令，可拖拽排序 / 上移 / 下移 / 收藏 */
  function buildOrderList() {
    var wrap = document.createElement('div');
    wrap.className = 'set-order-list';

    function arrow(dir) {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"></path></svg>';
    }

    var dragId = null;

    function render() {
      wrap.innerHTML = '';
      var favs = settings.get('favorites') || [];
      currentOrder().forEach(function (id) {
        var cmd = App.commands.byId(id);
        if (!cmd) return;

        var row = document.createElement('div');
        row.className = 'set-order-row';
        row.setAttribute('data-cmd', cmd.id);
        row.setAttribute('draggable', 'true');

        /* 拖拽手柄 */
        var handle = document.createElement('span');
        handle.className = 'set-order-drag';
        handle.setAttribute('aria-hidden', 'true');
        handle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01"></path></svg>';
        row.appendChild(handle);

        var icon = document.createElement('span');
        icon.className = 'set-order-icon';
        if (cmd.color) icon.style.setProperty('--color', cmd.color);
        icon.innerHTML = App.commands.svg(cmd, 16);

        var label = document.createElement('span');
        label.className = 'set-order-label';
        label.textContent = cmd.label;

        /* 收藏（圆盘收藏夹） */
        var isFav = favs.indexOf(cmd.id) >= 0;
        var fav = document.createElement('button');
        fav.type = 'button';
        fav.className = 'set-order-fav' + (isFav ? ' is-active' : '');
        fav.setAttribute('aria-label', (isFav ? '取消收藏 ' : '收藏 ') + cmd.label);
        fav.title = isFav ? '取消收藏（圆盘收藏夹）' : '收藏到圆盘收藏夹';
        fav.setAttribute('aria-pressed', isFav ? 'true' : 'false');
        fav.textContent = '★';
        fav.addEventListener('click', function () {
          toggleFavorite(cmd.id);
          render();
        });
        row.appendChild(fav);

        var up = document.createElement('button');
        up.type = 'button';
        up.className = 'set-order-move';
        up.setAttribute('aria-label', '上移 ' + cmd.label);
        up.title = '上移';
        up.innerHTML = arrow(-1);
        up.addEventListener('click', function () {
          if (moveCommand(cmd.id, -1)) render();
        });

        var down = document.createElement('button');
        down.type = 'button';
        down.className = 'set-order-move';
        down.setAttribute('aria-label', '下移 ' + cmd.label);
        down.title = '下移';
        down.innerHTML = arrow(1).replace('M6 15l6-6 6 6', 'M6 9l6 6 6-6');
        down.addEventListener('click', function () {
          if (moveCommand(cmd.id, 1)) render();
        });

        row.appendChild(icon);
        row.appendChild(label);
        row.appendChild(up);
        row.appendChild(down);

        /* 拖拽排序 */
        row.addEventListener('dragstart', function (e) {
          dragId = cmd.id;
          row.classList.add('is-dragging');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            try { e.dataTransfer.setData('text/plain', cmd.id); } catch (err) { }
          }
        });
        row.addEventListener('dragend', function () {
          dragId = null;
          row.classList.remove('is-dragging');
          clearDropMarks();
        });
        row.addEventListener('dragover', function (e) {
          if (!dragId || dragId === cmd.id) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          var r = row.getBoundingClientRect();
          var before = e.clientY < r.top + r.height / 2;
          row.classList.toggle('is-drop-before', before);
          row.classList.toggle('is-drop-after', !before);
        });
        row.addEventListener('dragleave', function () {
          row.classList.remove('is-drop-before', 'is-drop-after');
        });
        row.addEventListener('drop', function (e) {
          e.preventDefault();
          var before = row.classList.contains('is-drop-before');
          var from = dragId;
          clearDropMarks();
          if (from && from !== cmd.id && moveCommandTo(from, cmd.id, before)) {
            render();
          }
        });

        wrap.appendChild(row);
      });
    }

    function clearDropMarks() {
      Array.prototype.forEach.call(wrap.querySelectorAll('.set-order-row'), function (r) {
        r.classList.remove('is-drop-before', 'is-drop-after');
      });
    }

    render();
    return wrap;
  }

  function buildOrder() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('order', '工具排序', currentOrder().length + ' 个', function (body) {
      body.appendChild(buildOrderList());

      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'tb-btn tb-btn-text set-order-reset';
      reset.textContent = '恢复默认顺序';
      reset.addEventListener('click', function () {
        resetOrder();
        var list = body.querySelector('.set-order-list');
        if (list) {
          var fresh = buildOrderList();
          body.replaceChild(fresh, list);
        }
        setItemValue('order', currentOrder().length + ' 个');
        App.toast('已恢复默认工具顺序');
      });
      body.appendChild(reset);

      var tip = document.createElement('p');
      tip.className = 'set-hint';
      tip.textContent = '拖动行即可调整顺序（也可用上下按钮）；顺序同时作用于长条工具栏与圆盘工具栏。点 ★ 可把工具收进圆盘工具栏的「收藏夹」页，收藏夹固定排在最前面。';
      body.appendChild(tip);
    }));

    return frag;
  }

  /* ---------- 存储 ---------- */

  function storageModeLabel() {
    var m = settings.get('storageMode') || 'auto';
    if (m === 'idb') return 'IndexedDB';
    if (m === 'local') return '浏览器存储';
    if (m === 'files') return '本地文件夹';
    return '自动';
  }

  function formatBytes(n) {
    if (!n) return '0 MB';
    if (n > 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function updateStorageUsage(el) {
    if (!el) return;
    el.textContent = '正在读取容量…';
    App.storage.usage().then(function (info) {
      var txt = '当前后端：' + info.label;
      if (info.quota) txt += ' · 已用 ' + formatBytes(info.used) + ' / 可用 ' + formatBytes(info.quota);
      else txt += ' · 容量由浏览器决定';
      el.textContent = txt;
    }).catch(function () {
      el.textContent = '无法读取容量信息';
    });
  }

  function buildStoragePref() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('storage', '存储', storageModeLabel(), function (body) {
      body.appendChild(radioGroup('设置-存储', [
        { value: 'auto', label: '自动（推荐）', hint: '优先 IndexedDB，不可用时回落到浏览器存储' },
        { value: 'idb', label: 'IndexedDB', hint: '容量通常可达数 GB，速度最快' },
        { value: 'local', label: '浏览器本地存储', hint: '约 5MB，兼容性最好' },
        { value: 'files', label: '本地文件夹', hint: '草稿直接写进你选的硬盘文件夹，容量只受磁盘限制' }
      ], settings.get('storageMode') || 'auto', function (v) {
        settings.set('storageMode', v);
        App.storage.switchMode(v).then(function () {
          setItemValue('storage', storageModeLabel());
          updateStorageUsage(usage);
          App.toast('已切换到' + App.storage.backendLabel());
        });
      }));

      var usage = document.createElement('div');
      usage.className = 'set-usage';
      body.appendChild(usage);
      updateStorageUsage(usage);

      var pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'tb-btn tb-btn-text';
      pick.textContent = '选择本地文件夹…';
      pick.addEventListener('click', function () {
        App.storage.pickFolder().then(function (ok) {
          if (!ok) return;
          settings.set('storageMode', 'files');
          App.storage.switchMode('files').then(function () {
            setItemValue('storage', storageModeLabel());
            updateStorageUsage(usage);
          });
        });
      });
      body.appendChild(pick);

      /* 浏览器重启后文件夹权限会失效（设置里显示「需要重新授权」），这里给一个不用重选的入口 */
      var reconnect = document.createElement('button');
      reconnect.type = 'button';
      reconnect.className = 'tb-btn tb-btn-text';
      reconnect.textContent = '重新授权本地文件夹';
      reconnect.addEventListener('click', function () {
        App.storage.reconnectFolder().then(function (ok) {
          if (!ok) return;
          settings.set('storageMode', 'files');
          App.storage.switchMode('files').then(function () {
            setItemValue('storage', storageModeLabel());
            updateStorageUsage(usage);
          });
        });
      });
      body.appendChild(reconnect);

      var tip = document.createElement('p');
      tip.className = 'set-hint';
      tip.textContent = '本地文件夹模式需要通过 http://localhost 打开页面（双击 index.html 时浏览器会禁用文件访问 API）；' +
        '浏览器会记住你选择的文件夹，下次打开自动恢复；权限失效（重启浏览器后常见）时点「重新授权本地文件夹」即可，不用重选。' +
        '切换后端时当前草稿库会一并迁移，不会丢内容。';
      body.appendChild(tip);
    }));

    return frag;
  }

  /* ---------- 应用与更新（PWA） ---------- */

  function pwaLabel() {
    var s = App.pwa ? App.pwa.status() : { updateAvailable: false };
    if (s.updateAvailable) return '有新版本';
    if (s.registered && s.controlled) return '离线可用';
    if (s.supported && s.secure) return '就绪';
    return '需 http 环境';
  }

  function updatePwaStatus(el) {
    var s = App.pwa ? App.pwa.status() : {};
    var txt = '版本 v' + App.VERSION;
    if (s.updateAvailable) txt += ' · 有新版本待安装';
    else if (s.controlled) txt += ' · 离线缓存已就绪';
    else if (s.supported && s.secure) txt += ' · 正在准备离线缓存';
    else txt += ' · 当前环境不支持离线缓存（需 http://localhost）';
    if (el) el.textContent = txt;
    setItemValue('app', pwaLabel());
  }

  function buildAppPref() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('app', '应用与更新', pwaLabel(), function (body) {
      var status = document.createElement('div');
      status.className = 'set-usage';
      body.appendChild(status);
      updatePwaStatus(status);

      var check = document.createElement('button');
      check.type = 'button';
      check.className = 'tb-btn tb-btn-text';
      check.textContent = '检查更新';
      check.addEventListener('click', function () {
        check.disabled = true;
        check.textContent = '检查中…';
        App.pwa.checkUpdate().then(function () {
          check.disabled = false;
          check.textContent = '检查更新';
          updatePwaStatus(status);
        });
      });
      body.appendChild(check);

      var install = document.createElement('button');
      install.type = 'button';
      install.className = 'tb-btn tb-btn-text';
      install.textContent = '安装到桌面';
      install.addEventListener('click', function () {
        App.pwa.promptInstall().then(function () {
          updatePwaStatus(status);
        });
      });
      body.appendChild(install);

      var tip = document.createElement('p');
      tip.className = 'set-hint';
      tip.textContent = '离线缓存需要在 http://localhost 或 https 下打开页面（浏览器只在安全上下文启用 Service Worker）。' +
        '已缓存时秒开；运行期缓存只读不回写，避免新旧版本文件混在一起；无网络时直接使用已缓存的版本，绘制内容照常保存在本地。' +
        '应用启动后会在后台自动检查新版本，发现后弹窗提示，由你选择是否立即更新，页面不会在无确认时自动切换。' +
        '也可以在这里点「检查更新」手动触发一次检查。';
      body.appendChild(tip);
    }));

    return frag;
  }

  /* 构建面板：所有区块纵向排列，互不嵌套 */
  function buildPanel() {
    var wrap = document.createElement('div');
    wrap.className = 'settings-panel';

    var content = document.createElement('div');
    content.className = 'settings-content';
    content.setAttribute('role', 'group');
    content.setAttribute('aria-label', '设置项');

    var tip = document.createElement('p');
    tip.className = 'set-hint set-top-tip';
    tip.textContent = '点击各项标题展开或折叠。';
    content.appendChild(tip);

    content.appendChild(buildViewPref());
    content.appendChild(buildEditPref());
    content.appendChild(buildCanvasPref());
    content.appendChild(buildStoragePref());
    content.appendChild(buildAppPref());
    content.appendChild(buildOrder());
    content.appendChild(buildBackup());
    content.appendChild(buildReset());
    content.appendChild(buildAbout());

    wrap.appendChild(content);
    return wrap;
  }

  settings.open = function () {
    App.dialog.open({
      title: '设置',
      content: buildPanel(),
      width: '520px',
      actions: [
        {
          label: '恢复默认设置',
          onClick: function () {
            restoreDefaults();
          }
        },
        { label: '关闭', primary: true }
      ]
    });
  };
})(window);
