/* dialog.js — 通用模态对话框：设置面板、确认提示等 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var dialog = (App.dialog = {});

  var overlay = null;
  var panel = null;
  var titleEl = null;
  var bodyEl = null;
  var footEl = null;
  var lastFocus = null;
  var closeHandler = null;
  var frames = [];   /* 嵌套打开时压栈的父对话框（正文 / 底栏 / 回调），关闭上层后恢复 */

  function build() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.hidden = true;

    panel = document.createElement('div');
    panel.className = 'modal';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');

    var head = document.createElement('header');
    head.className = 'modal-head';

    titleEl = document.createElement('h2');
    titleEl.className = 'modal-title';
    titleEl.id = 'modal-title';

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tb-btn modal-close';
    closeBtn.setAttribute('aria-label', '关闭对话框');
    closeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
    closeBtn.addEventListener('click', function () {
      dialog.close();
    });

    head.appendChild(titleEl);
    head.appendChild(closeBtn);

    bodyEl = document.createElement('div');
    bodyEl.className = 'modal-body';

    footEl = document.createElement('footer');
    footEl.className = 'modal-foot';

    panel.appendChild(head);
    panel.appendChild(bodyEl);
    panel.appendChild(footEl);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    overlay.addEventListener('mousedown', function (e) {
      if (e.target === overlay) dialog.close();
    });

    document.addEventListener('keydown', function (e) {
      if (!overlay || overlay.hidden) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        dialog.close();
      } else if (e.key === 'Tab') {
        trapFocus(e);
      }
    });
  }

  /* 焦点限制在模态内，避免键盘焦点跑到背景 */
  function trapFocus(e) {
    var focusables = panel.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (!focusables.length) return;
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /**
   * 打开对话框
   * @param {Object} opts
   *   title      {string}  标题
   *   content    {Node|string} 正文
   *   actions    {Array}   [{label, primary, danger, onClick(close)}]
   *   onClose    {Function} 关闭回调
   *   width      {string}  面板宽度
   *
   * 已有对话框打开时（如设置面板里弹确认框）：当前内容压栈，关闭新对话框后原样恢复。
   * 否则父面板会被覆盖，「取消」之后设置面板也跟着消失。
   */
  dialog.open = function (opts) {
    build();
    var options = opts || {};
    if (!overlay.hidden) {
      frames.push({
        title: titleEl.textContent,
        width: panel.style.width,
        body: bodyEl,
        foot: footEl,
        lastFocus: lastFocus,
        onClose: closeHandler
      });
      panel.removeChild(bodyEl);
      panel.removeChild(footEl);
      bodyEl = document.createElement('div');
      bodyEl.className = 'modal-body';
      footEl = document.createElement('footer');
      footEl.className = 'modal-foot';
      panel.appendChild(bodyEl);
      panel.appendChild(footEl);
    }
    lastFocus = document.activeElement;
    closeHandler = options.onClose || null;

    titleEl.textContent = options.title || '';
    panel.setAttribute('aria-labelledby', titleEl.id);
    panel.style.width = options.width || '';

    bodyEl.innerHTML = '';
    if (typeof options.content === 'string') {
      bodyEl.innerHTML = options.content;
    } else if (options.content) {
      bodyEl.appendChild(options.content);
    }

    footEl.innerHTML = '';
    (options.actions || []).forEach(function (action) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tb-btn tb-btn-text modal-action' +
        (action.primary ? ' is-primary' : '') +
        (action.danger ? ' is-danger' : '');
      btn.textContent = action.label;
      btn.addEventListener('click', function () {
        if (action.onClick) {
          var keep = action.onClick(dialog.close);
          if (keep === false) return;
        }
        dialog.close();
      });
      footEl.appendChild(btn);
    });
    footEl.hidden = !(options.actions && options.actions.length);

    overlay.hidden = false;
    document.body.classList.add('has-modal');

    /* 聚焦第一个可交互元素 */
    setTimeout(function () {
      var target = panel.querySelector('button, input, select, textarea');
      if (target) target.focus();
    }, 20);
  };

  dialog.close = function () {
    if (!overlay || overlay.hidden) return;
    var cb = closeHandler;
    closeHandler = null;

    /* 关闭的是叠在上层的对话框：恢复父对话框的内容与回调，遮罩保持显示 */
    if (frames.length) {
      var frame = frames.pop();
      panel.removeChild(bodyEl);
      panel.removeChild(footEl);
      bodyEl = frame.body;
      footEl = frame.foot;
      panel.appendChild(bodyEl);
      panel.appendChild(footEl);
      titleEl.textContent = frame.title;
      panel.style.width = frame.width;
      lastFocus = frame.lastFocus;
      closeHandler = frame.onClose;
      if (cb) cb();
      var target = panel.querySelector('button, input, select, textarea');
      if (target) {
        try {
          target.focus({ preventScroll: true });
        } catch (err) {
          target.focus();
        }
      }
      return;
    }

    overlay.hidden = true;
    document.body.classList.remove('has-modal');
    bodyEl.innerHTML = '';
    footEl.innerHTML = '';
    if (lastFocus && lastFocus.focus) {
      try {
        lastFocus.focus({ preventScroll: true });
      } catch (err) {
        lastFocus.focus();
      }
    }
    if (cb) cb();
  };

  dialog.isOpen = function () {
    return !!(overlay && !overlay.hidden);
  };

  /**
   * 确认对话框
   * @returns {Promise<boolean>} 用户选择「确定」为 true，取消为 false
   */
  dialog.confirm = function (opts) {
    var options = opts || {};
    return new Promise(function (resolve) {
      var settled = false;
      dialog.open({
        title: options.title || '请确认',
        content: options.message || '',
        width: options.width || '420px',
        actions: [
          {
            label: options.cancelLabel || '取消',
            onClick: function () {
              settled = true;
              resolve(false);
            }
          },
          {
            label: options.okLabel || '确定',
            primary: !options.danger,
            danger: !!options.danger,
            onClick: function () {
              settled = true;
              resolve(true);
            }
          }
        ],
        onClose: function () {
          if (!settled) resolve(false);
        }
      });
    });
  };

  /**
   * 三选一对话框（如新建草稿：保存并新建 / 直接新建 / 取消）
   * @returns {Promise<string|null>} 选中项的 value，或 null（取消）
   */
  dialog.choose = function (opts) {
    var options = opts || {};
    return new Promise(function (resolve) {
      var settled = false;
      var actions = (options.actions || []).map(function (action) {
        return {
          label: action.label,
          primary: !!action.primary,
          danger: !!action.danger,
          onClick: function () {
            settled = true;
            resolve(action.value);
          }
        };
      });
      dialog.open({
        title: options.title || '请选择',
        content: options.message || '',
        width: options.width || '440px',
        actions: actions,
        onClose: function () {
          if (!settled) resolve(null);
        }
      });
    });
  };
})(window);
