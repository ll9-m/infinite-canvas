/* drafts.js — 草稿库：多个草稿的创建、切换、重命名、复制、删除与持久化
   「无限」的含义：草稿数量不设上限，每个草稿内部页面同样不设上限。
   所有草稿保存在 localStorage 的一个注册表里，切换草稿不丢内容。 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var draft = (App.draft = {});

  var seq = 0;

  function uid() {
    seq += 1;
    return 'd' + Date.now().toString(36) + '-' + seq;
  }

  function now() {
    return Date.now();
  }

  function timeText(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  /* ---------- 数据访问 ---------- */

  draft.list = function () {
    return App.state.drafts;
  };

  draft.active = function () {
    var id = App.state.draftId;
    var list = App.state.drafts;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || null;
  };

  /* 写回 localStorage 的数据 */
  draft.payload = function () {
    return {
      version: 1,
      activeId: App.state.draftId,
      drafts: App.state.drafts.map(function (d) {
        return {
          id: d.id,
          name: d.name,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt,
          doc: App.model.serialize(d.doc)
        };
      })
    };
  };

  /* 当前文档可能被整体替换（新草稿 / 导入），把它写回当前草稿条目 */
  draft.syncDoc = function () {
    var a = draft.active();
    if (a) {
      a.doc = App.state.doc;
      a.updatedAt = now();
    }
  };

  draft.create = function (name, doc) {
    var d = {
      id: uid(),
      name: name || ('草稿 ' + (App.state.drafts.length + 1)),
      createdAt: now(),
      updatedAt: now(),
      doc: doc || App.model.createDoc()
    };
    App.state.drafts.push(d);
    App.state.draftId = d.id;
    App.state.doc = d.doc;
    App.state.currentPageId = d.doc.pages[0] ? d.doc.pages[0].id : null;
    App.state.selection = [];
    if (App.history) App.history.clear();
    draft.renderName();
    App.onDocumentChanged();
    App.renderPageStrip();
    return d;
  };

  draft.switchTo = function (id) {
    var target = null;
    App.state.drafts.forEach(function (d) {
      if (d.id === id) target = d;
    });
    if (!target) return false;
    draft.syncDoc();
    App.state.draftId = target.id;
    App.state.doc = target.doc;
    App.state.currentPageId = target.doc.pages[0] ? target.doc.pages[0].id : null;
    App.state.selection = [];
    if (App.history) App.history.clear();
    draft.renderName();
    App.onDocumentChanged();
    App.renderPageStrip();
    return true;
  };

  draft.rename = function (id, name) {
    App.state.drafts.forEach(function (d) {
      if (d.id === id) d.name = name || '未命名草稿';
    });
    if (id === App.state.draftId) draft.renderName();
  };

  draft.remove = function (id) {
    if (App.state.drafts.length <= 1) return false;
    var idx = -1;
    App.state.drafts.forEach(function (d, i) {
      if (d.id === id) idx = i;
    });
    if (idx < 0) return false;
    var wasActive = id === App.state.draftId;
    App.state.drafts.splice(idx, 1);
    if (wasActive) {
      var next = App.state.drafts[Math.min(idx, App.state.drafts.length - 1)];
      App.state.draftId = next.id;
      App.state.doc = next.doc;
      App.state.currentPageId = next.doc.pages[0] ? next.doc.pages[0].id : null;
      App.state.selection = [];
      if (App.history) App.history.clear();
    }
    draft.renderName();
    App.onDocumentChanged();
    App.renderPageStrip();
    return true;
  };

  /* 复制一个草稿（深拷贝，内容独立） */
  draft.duplicate = function (id) {
    var src = null;
    App.state.drafts.forEach(function (d) {
      if (d.id === id) src = d;
    });
    if (!src) return null;
    var check = App.model.validate(App.model.serialize(src.doc));
    if (!check.ok) return null;
    var copy = {
      id: uid(),
      name: src.name + ' 副本',
      createdAt: now(),
      updatedAt: now(),
      doc: check.doc
    };
    App.state.drafts.splice(App.state.drafts.indexOf(src) + 1, 0, copy);
    draft.renderName();
    return copy;
  };

  /* ---------- 界面 ---------- */

  draft.renderName = function () {
    var el = App.el.draftName;
    if (el) {
      var a = draft.active();
      el.textContent = a ? a.name : '未命名草稿';
    }
    var btn = App.el.draftSwitch;
    if (btn && a) btn.title = '草稿库（当前：' + a.name + '）';
  };

  /* 草稿库面板 */
  draft.openLibrary = function () {
    var wrap = document.createElement('div');
    wrap.className = 'draft-library';

    var head = document.createElement('div');
    head.className = 'draft-library-head';
    var count = document.createElement('span');
    count.className = 'draft-library-count';
    count.textContent = '共 ' + App.state.drafts.length + ' 个草稿 · 数量不设上限';
    var addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tb-btn tb-btn-text';
    addBtn.textContent = '+ 新建草稿';
    addBtn.addEventListener('click', function () {
      App.dialog.close();
      App.newDocument();
    });
    head.appendChild(count);
    head.appendChild(addBtn);
    wrap.appendChild(head);

    var list = document.createElement('div');
    list.className = 'draft-list';
    renderList(list);
    wrap.appendChild(list);

    App.dialog.open({
      title: '草稿库',
      content: wrap,
      width: '460px',
      actions: [{ label: '关闭', primary: true }]
    });
  };

  /* 重绘草稿列表 */
  function renderList(listEl) {
    listEl.innerHTML = '';
    App.state.drafts.forEach(function (d) {
      listEl.appendChild(buildRow(d, listEl));
    });
  }

  function buildRow(d, listEl) {
    var row = document.createElement('div');
    row.className = 'draft-row';
    if (d.id === App.state.draftId) row.classList.add('is-active');

    var main = document.createElement('button');
    main.type = 'button';
    main.className = 'draft-row-main';
    main.setAttribute('aria-label', '切换到草稿 ' + d.name);

    var name = document.createElement('span');
    name.className = 'draft-row-name';
    name.textContent = d.name;
    main.appendChild(name);

    var meta = document.createElement('span');
    meta.className = 'draft-row-meta';
    meta.textContent = d.doc.pages.length + ' 页 · ' + timeText(d.updatedAt);
    main.appendChild(meta);

    main.addEventListener('click', function () {
      App.dialog.close();
      draft.switchTo(d.id);
      App.toast('已切换到「' + d.name + '」');
    });
    row.appendChild(main);

    row.appendChild(actButton('重命名', 'rename', d, false, row, listEl));
    row.appendChild(actButton('复制', 'duplicate', d));
    row.appendChild(actButton('删除', 'delete', d, true));
    return row;
  }

  function actButton(label, act, d, danger, row, listEl) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'draft-row-act' + (danger ? ' is-danger' : '');
    b.textContent = label;
    b.setAttribute('aria-label', label + '草稿 ' + d.name);
    b.addEventListener('click', function () {
      if (act === 'rename') {
        startRename(d, row, listEl);
      } else if (act === 'duplicate') {
        var copy = draft.duplicate(d.id);
        App.dialog.close();
        App.toast('已复制为「' + copy.name + '」');
      } else if (act === 'delete') {
        App.dialog.confirm({
          title: '删除草稿',
          message: '确定删除草稿「' + d.name + '」？该草稿的所有页面都会一并删除。',
          okLabel: '删除',
          danger: true
        }).then(function (yes) {
          if (!yes) return;
          var ok = draft.remove(d.id);
          App.dialog.close();
          App.toast(ok ? '已删除草稿「' + d.name + '」' : '至少保留一个草稿', !ok);
        });
      }
    });
    return b;
  }

  /* 行内重命名：把名字换成输入框，回车 / 失焦生效 */
  function startRename(d, row, listEl) {
    var nameEl = row.querySelector('.draft-row-name');
    if (!nameEl) return;
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'draft-row-input';
    input.value = d.name;
    input.setAttribute('aria-label', '重命名草稿');
    nameEl.replaceWith(input);
    input.focus();
    if (input.select) input.select();

    var done = false;
    function commit(save) {
      if (done) return;
      done = true;
      var v = String(input.value || '').trim();
      if (save && v) {
        draft.rename(d.id, v);
        App.toast('已重命名为「' + v + '」');
      }
      renderList(listEl);
    }
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        commit(false);
      }
    });
    input.addEventListener('blur', function () {
      commit(true);
    });
  }

  /* ---------- 启动 ---------- */

  draft.init = function () {
    var registry = App.storage.loadDrafts();
    if (registry && registry.drafts.length) {
      App.state.drafts = registry.drafts;
      App.state.draftId = registry.activeId;
      var active = draft.active();
      App.state.doc = active ? active.doc : App.model.createDoc();
      App.state.currentPageId = App.state.doc.pages[0] ? App.state.doc.pages[0].id : null;
    } else {
      var d = {
        id: uid(),
        name: '草稿 1',
        createdAt: now(),
        updatedAt: now(),
        doc: App.model.createDoc()
      };
      App.state.drafts = [d];
      App.state.draftId = d.id;
      App.state.doc = d.doc;
      App.state.currentPageId = d.doc.pages[0].id;
    }

    var btn = App.el.draftSwitch;
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', function () {
        draft.openLibrary();
      });
    }
    draft.renderName();
  };
})(window);
