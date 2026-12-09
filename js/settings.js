/* settings.js — 设置：偏好存储与设置面板
   面板布局：每一项为独立的卡片区块，垂直排列，点击标题可展开 / 折叠。
   原则：不放与顶栏按钮重复的项（网格 / 吸附 / 小地图 / 收起面板 / 笔型 / 颜色 /
   粗细 / 形状等均已由工具栏直接控制），只保留工具栏无法直接设置的内容。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var settings = (App.settings = {});

  var KEY = 'seewo-canvas:settings';

  var DEFAULTS = {
    theme: 'dark',          /* dark | light | system */
    toolbarStyle: 'bar',    /* bar（长条）| disc（圆盘） */
    autoSave: true,         /* 自动保存 */
    undoLimit: 200,         /* 撤销步数上限 */
    panelCollapsed: false   /* 页面列表是否收起（供初始态恢复） */
  };

  var values = null;

  function read() {
    if (values) return values;
    values = Object.assign({}, DEFAULTS);
    try {
      var raw = global.localStorage.getItem(KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        Object.keys(DEFAULTS).forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(parsed, k)) {
            values[k] = parsed[k];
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
    if (values[key] === value) return;
    values[key] = value;
    write();
    settings.apply(key, value);
  };

  settings.reset = function () {
    values = Object.assign({}, DEFAULTS);
    write();
    settings.applyAll();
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
      btn.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
    });
  };

  /* ---------- 设置面板 ---------- */

  var TABS = [
    { id: 'appearance', label: '外观' },
    { id: 'about', label: '关于' }
  ];

  var activeTab = 'appearance';
  var openItems = {};   /* 记录各区块的展开状态，切换分类时保持 */

  /* 创建一个可展开 / 折叠的独立区块 */
  function item(id, title, valueText, buildBody) {
    var section = document.createElement('section');
    section.className = 'set-item';
    if (openItems[id] === undefined) openItems[id] = true;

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

  function buildAppearance() {
    var frag = document.createDocumentFragment();

    /* ① 主题 */
    frag.appendChild(item('theme', '主题', themeLabel(settings.get('theme')), function (body) {
      body.appendChild(radioGroup('设置-主题', [
        { value: 'dark', label: '深色', hint: '适合暗光环境与投影演示' },
        { value: 'light', label: '浅色', hint: '适合明亮教室与打印' },
        { value: 'system', label: '跟随系统', hint: '随操作系统的深浅色设置自动切换' }
      ], settings.get('theme'), function (v) {
        settings.set('theme', v);
        settings.applyTheme();
        settings.open();
      }));
    }));

    /* ② 工具栏样式 */
    frag.appendChild(item('toolbar', '工具栏样式', toolbarLabel(settings.get('toolbarStyle')), function (body) {
      body.appendChild(radioGroup('设置-工具栏', [
        { value: 'bar', label: '长条工具栏', hint: '顶部横排的 3D 色片工具条' },
        { value: 'disc', label: '圆盘工具栏', hint: '左下角圆形按钮，悬停或按 Tab 扇形展开' }
      ], settings.get('toolbarStyle'), function (v) {
        settings.set('toolbarStyle', v);
        settings.applyToolbarStyle();
        settings.open();
      }));
    }));

    /* ③ 自动保存（工具栏中没有对应按钮，不重复） */
    frag.appendChild(item('autosave', '自动保存', settings.get('autoSave') ? '开启' : '关闭', function (body) {
      body.appendChild(toggleRow('保存草稿到本地', settings.get('autoSave'), function (v) {
        settings.set('autoSave', v);
        settings.open();
      }, '关闭后需手动导出 JSON 才会保留内容'));
    }));

    /* ④ 撤销步数上限（工具栏中没有对应按钮，不重复） */
    frag.appendChild(item('undo', '撤销步数上限', settings.get('undoLimit') + ' 步', function (body) {
      var wrap = document.createElement('div');
      wrap.className = 'set-inline';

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

      function commit() {
        var v = parseInt(input.value, 10);
        if (!isFinite(v)) return;
        settings.set('undoLimit', v);
        if (App.history) App.history.setLimit(v);
        settings.open();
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

      wrap.appendChild(input);
      wrap.appendChild(unit);
      body.appendChild(wrap);

      var tip = document.createElement('p');
      tip.className = 'set-hint';
      tip.textContent = '可撤销的操作数量上限，数值越大占用内存越多。';
      body.appendChild(tip);
    }));

    return frag;
  }

  function themeLabel(v) {
    return v === 'light' ? '浅色' : v === 'system' ? '跟随系统' : '深色';
  }

  function toolbarLabel(v) {
    return v === 'disc' ? '圆盘工具栏' : '长条工具栏';
  }

  function buildAbout() {
    var frag = document.createDocumentFragment();

    frag.appendChild(item('about', '关于无限画布', 'v1.2.0', function (body) {
      var desc = document.createElement('p');
      desc.className = 'set-about-desc';
      desc.textContent = '仿照希沃白板（Seewo EasiNote）无限画布板书功能的可交互 Web 原型。无限画布、多页板书、思维导图、SVG 导入导出。零构建、零依赖，可离线运行。';
      body.appendChild(desc);

      var links = document.createElement('div');
      links.className = 'set-about-links';
      [
        { label: '希沃白板官网', href: 'https://easinote.seewo.com/' },
        { label: '视源股份产品页', href: 'https://www.cvtapi.com/product/xwbb' }
      ].forEach(function (item) {
        var a = document.createElement('a');
        a.href = item.href;
        a.textContent = item.label;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        links.appendChild(a);
      });
      body.appendChild(links);

      var shortcut = document.createElement('p');
      shortcut.className = 'set-hint';
      shortcut.textContent = '快捷键：V 选择 / P 画笔 / T 文本 / N 便签 / S 形状 / C 连线 / I 图片 / M 思维导图；方向键平移或移动选中对象；+/- 缩放；Ctrl+Z 撤销。圆盘工具栏下按 Tab 可展开工具组。';
      body.appendChild(shortcut);
    }));

    return frag;
  }

  var BUILDERS = {
    appearance: buildAppearance,
    about: buildAbout
  };

  function buildPanel() {
    var wrap = document.createElement('div');
    wrap.className = 'settings-panel';

    var tabs = document.createElement('div');
    tabs.className = 'settings-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '设置分类');

    TABS.forEach(function (tab) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'settings-tab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', tab.id === activeTab ? 'true' : 'false');
      btn.textContent = tab.label;
      btn.addEventListener('click', function () {
        activeTab = tab.id;
        settings.open();
      });
      tabs.appendChild(btn);
    });

    var content = document.createElement('div');
    content.className = 'settings-content';
    content.setAttribute('role', 'tabpanel');
    content.appendChild(BUILDERS[activeTab]());

    wrap.appendChild(tabs);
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
          label: '恢复默认',
          onClick: function () {
            settings.reset();
            settings.applyAll();
            App.toast('已恢复默认设置');
          }
        },
        { label: '关闭', primary: true }
      ]
    });
  };
})(window);
