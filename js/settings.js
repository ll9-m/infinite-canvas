/* settings.js — 设置：偏好存储、设置面板（外观 / 画笔 / 关于） */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var settings = (App.settings = {});

  var KEY = 'seewo-canvas:settings';

  var DEFAULTS = {
    theme: 'dark',          /* dark | light | system */
    toolbarStyle: 'bar',    /* bar（长条）| disc（圆盘） */
    gridOn: true,
    snapOn: true,
    minimapOn: false,
    panelCollapsed: false,  /* 页面列表是否收起 */
    penType: 'hard',
    penWidth: 4,
    penColor: '#7C3AED',
    shapeKind: 'rect',
    reduceMotion: false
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
      case 'gridOn':
        if (App.render) App.render.request();
        break;
      case 'snapOn':
        break;
      case 'minimapOn':
        if (App.toggleMinimap) {
          if (App.state.minimapOn !== value) App.toggleMinimap();
        }
        break;
      case 'panelCollapsed':
        settings.applyPanelCollapsed();
        break;
      case 'penType':
        App.state.penType = value;
        break;
      case 'penWidth':
        App.state.penWidth = value;
        break;
      case 'penColor':
        App.state.penColor = value;
        break;
      case 'shapeKind':
        App.state.shapeKind = value;
        break;
      default:
        break;
    }
  };

  settings.applyAll = function () {
    var v = read();
    App.state.gridOn = v.gridOn;
    App.state.snapOn = v.snapOn;
    App.state.penType = v.penType;
    App.state.penWidth = v.penWidth;
    App.state.penColor = v.penColor;
    App.state.shapeKind = v.shapeKind;
    settings.applyTheme();
    settings.applyToolbarStyle();
    settings.applyPanelCollapsed();
    if (App.state.minimapOn !== v.minimapOn && App.toggleMinimap) App.toggleMinimap();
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
    if (App.setToolbarStyle) App.setToolbarStyle(style);
  };

  settings.applyPanelCollapsed = function () {
    var collapsed = settings.get('panelCollapsed');
    var workspace = document.getElementById('workspace');
    if (workspace) workspace.classList.toggle('panel-collapsed', !!collapsed);
    var btn = document.querySelector('[data-action="toggle-panel"]');
    if (btn) {
      btn.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
      btn.setAttribute('aria-label', collapsed ? '展开页面列表' : '收起页面列表');
      btn.title = collapsed ? '展开页面列表' : '收起页面列表';
    }
  };

  /* ---------- 设置面板 ---------- */

  var TABS = [
    { id: 'appearance', label: '外观' },
    { id: 'pen', label: '画笔' },
    { id: 'about', label: '关于' }
  ];

  var activeTab = 'appearance';

  function row(labelText, control) {
    var row = document.createElement('div');
    row.className = 'set-row';
    var label = document.createElement('span');
    label.className = 'set-label';
    label.textContent = labelText;
    row.appendChild(label);
    row.appendChild(control);
    return row;
  }

  function select(options, value, onChange) {
    var sel = document.createElement('select');
    sel.className = 'set-select';
    options.forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === value) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', function () {
      onChange(sel.value);
    });
    return sel;
  }

  function toggle(checked, onChange) {
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'set-toggle';
    input.checked = !!checked;
    input.addEventListener('change', function () {
      onChange(input.checked);
    });
    return input;
  }

  function buildAppearance() {
    var frag = document.createDocumentFragment();

    frag.appendChild(row('主题', select([
      { value: 'dark', label: '深色' },
      { value: 'light', label: '浅色' },
      { value: 'system', label: '跟随系统' }
    ], settings.get('theme'), function (v) {
      settings.set('theme', v);
      settings.applyTheme();
    })));

    frag.appendChild(row('工具栏样式', select([
      { value: 'bar', label: '长条工具栏' },
      { value: 'disc', label: '圆盘工具栏' }
    ], settings.get('toolbarStyle'), function (v) {
      settings.set('toolbarStyle', v);
      settings.applyToolbarStyle();
    })));

    frag.appendChild(row('显示网格', toggle(settings.get('gridOn'), function (v) {
      settings.set('gridOn', v);
      App.state.gridOn = v;
      App.render.request();
    })));

    frag.appendChild(row('吸附对齐', toggle(settings.get('snapOn'), function (v) {
      settings.set('snapOn', v);
      App.state.snapOn = v;
    })));

    frag.appendChild(row('显示小地图', toggle(settings.get('minimapOn'), function (v) {
      settings.set('minimapOn', v);
      if (App.state.minimapOn !== v) App.toggleMinimap();
    })));

    frag.appendChild(row('收起页面列表', toggle(settings.get('panelCollapsed'), function (v) {
      settings.set('panelCollapsed', v);
      settings.applyPanelCollapsed();
    })));

    var tip = document.createElement('p');
    tip.className = 'set-hint';
    tip.textContent = '「圆盘工具栏」把工具收进画布右下角的圆形按钮，悬停即可扇形展开；「长条工具栏」为顶部的横排工具条。两者可随时在此切换。';
    frag.appendChild(tip);

    return frag;
  }

  function buildPen() {
    var frag = document.createDocumentFragment();

    frag.appendChild(row('默认笔型', select([
      { value: 'hard', label: '硬笔' },
      { value: 'brush', label: '毛笔' },
      { value: 'highlighter', label: '荧光笔' }
    ], settings.get('penType'), function (v) {
      settings.set('penType', v);
      App.state.penType = v;
      var sel = document.getElementById('pen-type');
      if (sel) sel.value = v;
    })));

    var widthWrap = document.createElement('div');
    widthWrap.className = 'set-inline';
    var width = document.createElement('input');
    width.type = 'range';
    width.min = '1';
    width.max = '16';
    width.step = '1';
    width.className = 'set-range';
    width.value = String(settings.get('penWidth'));
    var widthVal = document.createElement('span');
    widthVal.className = 'set-value';
    widthVal.textContent = settings.get('penWidth') + ' px';
    width.addEventListener('input', function () {
      widthVal.textContent = width.value + ' px';
    });
    width.addEventListener('change', function () {
      settings.set('penWidth', parseInt(width.value, 10));
      App.state.penWidth = parseInt(width.value, 10);
      var input = document.getElementById('pen-width');
      if (input) input.value = width.value;
    });
    widthWrap.appendChild(width);
    widthWrap.appendChild(widthVal);
    frag.appendChild(row('默认粗细', widthWrap));

    var colorWrap = document.createElement('div');
    colorWrap.className = 'set-inline';
    var color = document.createElement('input');
    color.type = 'color';
    color.className = 'set-color';
    color.value = settings.get('penColor');
    color.addEventListener('change', function () {
      settings.set('penColor', color.value);
      App.state.penColor = color.value;
      var input = document.getElementById('pen-color');
      if (input) input.value = color.value;
    });
    colorWrap.appendChild(color);
    frag.appendChild(row('默认颜色', colorWrap));

    var shapeRow = row('默认形状', select([
      { value: 'rect', label: '矩形' },
      { value: 'ellipse', label: '椭圆' },
      { value: 'triangle', label: '三角形' },
      { value: 'diamond', label: '菱形' },
      { value: 'line', label: '直线' }
    ], settings.get('shapeKind'), function (v) {
      settings.set('shapeKind', v);
      App.state.shapeKind = v;
      var sel = document.getElementById('shape-kind');
      if (sel) sel.value = v;
    }));
    frag.appendChild(shapeRow);

    return frag;
  }

  function buildAbout() {
    var frag = document.createDocumentFragment();

    var info = document.createElement('div');
    info.className = 'set-about';

    var title = document.createElement('div');
    title.className = 'set-about-title';
    title.textContent = '无限画布 · 希沃式白板原型';
    info.appendChild(title);

    var version = document.createElement('div');
    version.className = 'set-about-line';
    version.textContent = '版本 1.1.0 · 本地原型，无后端、无网络请求';
    info.appendChild(version);

    var desc = document.createElement('p');
    desc.className = 'set-hint';
    desc.textContent = '仿照希沃白板（Seewo EasiNote）无限画布板书功能的交互原型：无限画布、多页板书、思维导图、SVG 导入导出。仅借鉴空间模型与交互骨架，未复制其素材与代码。';
    info.appendChild(desc);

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
    info.appendChild(links);

    var shortcut = document.createElement('p');
    shortcut.className = 'set-hint';
    shortcut.textContent = '快捷键：V 选择 / P 画笔 / T 文本 / N 便签 / S 形状 / C 连线 / I 图片 / M 思维导图；方向键平移或移动选中对象；+/- 缩放；Ctrl+Z 撤销。';
    info.appendChild(shortcut);

    frag.appendChild(info);
    return frag;
  }

  var BUILDERS = {
    appearance: buildAppearance,
    pen: buildPen,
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
