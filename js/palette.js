/* palette.js — 画笔调色板：实心色块交互（交互风格参考 TAPIN 站点）
   交互要点：色片为实心圆角色块，悬停时抬起并提亮、弹出颜色名，
   相邻色片只略亮不跳动，保持整排色块的整齐感。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var palette = (App.palette = {});

  /* 画笔预设色（与原示例同色系，便于对照） */
  var COLORS = [
    { value: '#1C1917', name: '黑色' },
    { value: '#E11D48', name: '玫红' },
    { value: '#FB923C', name: '橙' },
    { value: '#FACC15', name: '黄' },
    { value: '#84CC16', name: '青柠' },
    { value: '#10B981', name: '翠绿' },
    { value: '#0EA5E9', name: '天蓝' },
    { value: '#3B82F6', name: '蓝' },
    { value: '#8B5CF6', name: '紫' },
    { value: '#A78BFA', name: '淡紫' }
  ];

  var containers = [];

  palette.COLORS = COLORS;

  palette.build = function (host, onChange) {
    host.innerHTML = '';
    host.classList.add('palette-items');

    COLORS.forEach(function (c) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'palette-chip';
      btn.style.setProperty('--color', c.value);
      btn.setAttribute('data-color', c.value);
      btn.setAttribute('aria-label', '画笔颜色 ' + c.name);
      btn.setAttribute('data-tip', c.name);
      btn.title = c.name;

      btn.addEventListener('click', function () {
        palette.select(c.value);
        if (onChange) onChange(c.value);
      });

      /* 长按（或右键）打开原生取色器，自定义任意颜色 */
      btn.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        palette.openCustomPicker();
      });

      host.appendChild(btn);
    });

    /* 末尾的自定义颜色：点一下直接开原生取色器，不用再右键 */
    var custom = document.createElement('button');
    custom.type = 'button';
    custom.className = 'palette-chip palette-chip-custom';
    custom.setAttribute('data-custom', '1');
    custom.setAttribute('aria-label', '自定义颜色');
    custom.setAttribute('aria-pressed', 'false');
    custom.setAttribute('data-tip', '自定义颜色');
    custom.title = '自定义颜色';
    custom.addEventListener('click', function () {
      palette.openCustomPicker();
    });
    host.appendChild(custom);

    if (containers.indexOf(host) < 0) containers.push(host);
    return host;
  };

  /* 调出原生取色器（保留自定义颜色的能力） */
  palette.openCustomPicker = function () {
    var input = document.getElementById('pen-color');
    if (!input) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
        return;
      } catch (err) {
        /* 降级：直接点击隐藏的输入框 */
      }
    }
    input.click();
  };

  /* 同步所有调色板容器（长条工具栏与圆盘中心各有一份） */
  palette.select = function (value) {
    var preset = COLORS.some(function (c) {
      return c.value === value;
    });
    containers.forEach(function (container) {
      if (!container || !container.parentNode) return;
      Array.prototype.forEach.call(container.querySelectorAll('.palette-chip'), function (chip) {
        if (chip.getAttribute('data-custom') === '1') {
          /* 自定义色片：当前颜色不在预设里时高亮，色环本身保持不变 */
          var onCustom = !preset;
          chip.setAttribute('aria-pressed', onCustom ? 'true' : 'false');
          chip.classList.toggle('is-active', onCustom);
          return;
        }
        var on = chip.getAttribute('data-color') === value;
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        chip.classList.toggle('is-active', on);
      });
    });
  };

  /* 容器被重建后清掉失效引用 */
  palette.prune = function () {
    containers = containers.filter(function (c) {
      return c && c.parentNode;
    });
  };

  palette.current = function () {
    return App.state.penColor;
  };
})(window);
