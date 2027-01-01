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

  /* ---------- 名称校验 ---------- */

  /* 采用的名称集合（忽略首尾空白） */
  function usedNames(exceptId) {
    var set = {};
    (App.state.drafts || []).forEach(function (d) {
      if (exceptId && d.id === exceptId) return;
      set[String(d.name || '').trim()] = true;
    });
    return set;
  }

  /* 检查名称是否与其他草稿重名；重名则返回 false */
  draft.isNameTaken = function (name, exceptId) {
    var v = String(name || '').trim();
    if (!v) return false;
    return !!usedNames(exceptId)[v];
  };

  /* 生成不重复的名称：同名时自动加“ (2)”“ (3)…” */
  draft.uniqueName = function (base, exceptId) {
    var used = usedNames(exceptId);
    var v = String(base || '').trim() || '未命名草稿';
    if (!used[v]) return v;
    var i = 2;
    while (used[v + ' (' + i + ')']) i++;
    return v + ' (' + i + ')';
  };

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

  /* 草稿库元数据变化（重命名、复制）：文档没变，但整库要落盘，
     否则刷新后名称回退、副本消失。与自动保存开关保持一致。 */
  function saveLibrary() {
    if (App.settings && !App.settings.get('autoSave')) return;
    App.storage.scheduleSave(function () {
      return draft.payload();
    });
  }

  /* meta 可沿用备份里的 id 与时间戳（草稿 id 是整库备份重复导入时去重的依据） */
  draft.create = function (name, doc, meta) {
    meta = meta || {};
    var base = name || ('草稿 ' + (App.state.drafts.length + 1));
    var d = {
      id: meta.id || uid(),
      name: draft.uniqueName(base),
      createdAt: meta.createdAt || now(),
      updatedAt: meta.updatedAt || now(),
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
    var v = String(name || '').trim();
    if (!v) return false;
    /* 防重名：与其他草稿同名时拒绝重命名 */
    if (draft.isNameTaken(v, id)) return false;
    var target = null;
    App.state.drafts.forEach(function (d) {
      if (d.id === id) target = d;
    });
    if (!target) return false;
    if (target.name === v) return true;
    target.name = v;
    if (id === App.state.draftId) draft.renderName();
    saveLibrary();
    return true;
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
      name: draft.uniqueName(src.name + ' 副本'),
      createdAt: now(),
      updatedAt: now(),
      doc: check.doc
    };
    App.state.drafts.splice(App.state.drafts.indexOf(src) + 1, 0, copy);
    draft.renderName();
    saveLibrary();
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

  /* 草稿库面板：搜索 + 排序 + 缩略图 */
  draft.openLibrary = function () {
    var wrap = document.createElement('div');
    wrap.className = 'draft-library';

    var query = '';
    var sortMode = 'updated';

    /* 工具条 */
    var bar = document.createElement('div');
    bar.className = 'draft-library-bar';

    var search = document.createElement('input');
    search.type = 'search';
    search.className = 'draft-search';
    search.placeholder = '搜索草稿…';
    search.setAttribute('aria-label', '搜索草稿');
    search.addEventListener('input', function () {
      query = search.value.trim().toLowerCase();
      renderList(list);
    });

    var sort = document.createElement('select');
    sort.className = 'draft-sort';
    sort.setAttribute('aria-label', '草稿排序');
    [['updated', '最近更新'], ['created', '最近创建'], ['name', '按名称'], ['custom', '自定义顺序']]
      .forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o[0];
        opt.textContent = o[1];
        sort.appendChild(opt);
      });
    sort.value = sortMode;
    sort.addEventListener('change', function () {
      sortMode = sort.value;
      renderList(list);
    });

    var exportAll = document.createElement('button');
    exportAll.type = 'button';
    exportAll.className = 'tb-btn tb-btn-text';
    exportAll.textContent = '导出整库';
    exportAll.title = '把全部草稿打包成一个 JSON 文件';
    exportAll.addEventListener('click', function () {
      if (App.exporter.exportLibraryJSON) App.exporter.exportLibraryJSON();
    });

    var addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'tb-btn tb-btn-text';
    addBtn.textContent = '+ 新建草稿';
    addBtn.addEventListener('click', function () {
      App.dialog.close();
      App.newDocument();
    });

    bar.appendChild(search);
    bar.appendChild(sort);
    bar.appendChild(exportAll);
    bar.appendChild(addBtn);
    wrap.appendChild(bar);

    /* ---------- 批量操作条（多选） ---------- */
    var picked = {};   /* 已勾选的草稿 id */

    var batch = document.createElement('div');
    batch.className = 'draft-batch';
    batch.hidden = true;

    var batchCount = document.createElement('span');
    batchCount.className = 'draft-batch-count';
    batch.appendChild(batchCount);

    function batchBtn(label, danger) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'draft-batch-btn' + (danger ? ' is-danger' : '');
      b.textContent = label;
      batch.appendChild(b);
      return b;
    }

    var selAllBtn = batchBtn('全选');
    var expBatchBtn = batchBtn('批量导出');
    var delBatchBtn = batchBtn('批量删除', true);
    var clearBatchBtn = batchBtn('取消选择');
    wrap.appendChild(batch);

    var count = document.createElement('div');
    count.className = 'draft-library-count';
    wrap.appendChild(count);

    var list = document.createElement('div');
    list.className = 'draft-list';
    wrap.appendChild(list);

    /* 排序 + 过滤 */
    function visibleList() {
      var items = App.state.drafts.slice();
      if (sortMode === 'updated') {
        items.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
      } else if (sortMode === 'created') {
        items.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
      } else if (sortMode === 'name') {
        items.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh-CN'); });
      }
      if (query) {
        items = items.filter(function (d) {
          return String(d.name).toLowerCase().indexOf(query) >= 0;
        });
      }
      return items;
    }

    var ctx = { picked: picked, updateBatch: updateBatch };

    function updateBatch() {
      var ids = Object.keys(picked);
      batch.hidden = ids.length === 0;
      batchCount.textContent = '已选 ' + ids.length + ' 个草稿';
      Array.prototype.forEach.call(list.querySelectorAll('.draft-check'), function (c) {
        c.checked = !!picked[c.getAttribute('data-id')];
      });
    }

    function pickedList() {
      return App.state.drafts.filter(function (d) {
        return picked[d.id];
      });
    }

    function renderList(listEl) {
      listEl.innerHTML = '';
      var items = visibleList();
      count.textContent = query
        ? '匹配 ' + items.length + ' / ' + App.state.drafts.length + ' 个草稿'
        : '共 ' + App.state.drafts.length + ' 个草稿 · 数量不设上限';

      if (!items.length) {
        var empty = document.createElement('div');
        empty.className = 'draft-empty';
        empty.textContent = query ? '没有匹配的草稿' : '还没有草稿';
        listEl.appendChild(empty);
        return;
      }

      items.forEach(function (d) {
        listEl.appendChild(buildRow(d, listEl, renderList, ctx));
      });
      updateBatch();
    }

    selAllBtn.addEventListener('click', function () {
      var all = App.state.drafts;
      var allPicked = all.length > 0 && all.every(function (d) { return picked[d.id]; });
      /* 就地清空：ctx.picked 持有同一个对象引用，不能重新赋值 */
      Object.keys(picked).forEach(function (k) { delete picked[k]; });
      if (!allPicked) {
        all.forEach(function (d) { picked[d.id] = true; });
      }
      renderList(list);
    });

    clearBatchBtn.addEventListener('click', function () {
      Object.keys(picked).forEach(function (k) { delete picked[k]; });
      renderList(list);
    });

    expBatchBtn.addEventListener('click', function () {
      var entries = pickedList();
      if (!entries.length) {
        App.toast('请先勾选要导出的草稿');
        return;
      }
      if (App.exporter.exportDraftsSubset) App.exporter.exportDraftsSubset(entries);
    });

    delBatchBtn.addEventListener('click', function () {
      var entries = pickedList();
      if (!entries.length) {
        App.toast('请先勾选要删除的草稿');
        return;
      }
      App.dialog.confirm({
        title: '批量删除草稿',
        message: '确定删除选中的 ' + entries.length + ' 个草稿？它们的所有页面都会一并删除。',
        okLabel: '删除',
        danger: true
      }).then(function (yes) {
        if (!yes) return;
        var removed = 0;
        entries.forEach(function (d) {
          if (App.draft.remove(d.id)) removed += 1;
        });
        App.dialog.close();
        App.toast(removed ? '已删除 ' + removed + ' 个草稿' : '至少保留一个草稿', removed === 0);
      });
    });

    renderList(list);

    App.dialog.open({
      title: '草稿库',
      content: wrap,
      width: '540px',
      actions: [{ label: '关闭', primary: true }]
    });
  };

  function buildRow(d, listEl, rerender, ctx) {
    var row = document.createElement('div');
    row.className = 'draft-row';
    row.setAttribute('data-draft-id', d.id);
    if (d.id === App.state.draftId) row.classList.add('is-active');

    /* 多选勾选框 */
    var check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'draft-check';
    check.setAttribute('data-id', d.id);
    check.setAttribute('aria-label', '选择草稿 ' + d.name);
    check.addEventListener('click', function (e) {
      e.stopPropagation();
    });
    check.addEventListener('change', function () {
      if (!ctx) return;
      if (check.checked) ctx.picked[d.id] = true;
      else delete ctx.picked[d.id];
      ctx.updateBatch();
    });
    row.appendChild(check);

    /* 首页缩略图 */
    var thumb = document.createElement('canvas');
    thumb.className = 'draft-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    row.appendChild(thumb);
    /* 缩略图需先入 DOM 才有尺寸，插入后再渲染 */
    requestAnimationFrame(function () {
      if (!App.renderThumb) return;
      var page = d.doc && d.doc.pages ? d.doc.pages[0] : null;
      if (page) App.renderThumb(thumb, page);
    });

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

    var acts = document.createElement('div');
    acts.className = 'draft-row-acts';
    acts.appendChild(actButton('导出', 'export', d));
    acts.appendChild(actButton('重命名', 'rename', d, false, row, rerender));
    acts.appendChild(actButton('复制', 'duplicate', d));
    acts.appendChild(actButton('删除', 'delete', d, true));
    row.appendChild(acts);
    return row;
  }

  function actButton(label, act, d, danger, row, rerender) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'draft-row-act' + (danger ? ' is-danger' : '');
    b.textContent = label;
    b.setAttribute('aria-label', label + '草稿 ' + d.name);
    b.addEventListener('click', function () {
      if (act === 'rename') {
        startRename(d, row, rerender);
      } else if (act === 'export') {
        if (App.exporter.exportDraftJSON) App.exporter.exportDraftJSON(d);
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
  function startRename(d, row, rerender) {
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
        if (draft.isNameTaken(v, d.id)) {
          /* 名称重复：不提交，回滚为原名并提示 */
          input.value = d.name;
          App.toast('已存在同名草稿「' + v + '」', true);
        } else {
          draft.rename(d.id, v);
          App.toast('已重命名为「' + v + '」');
        }
      }
      if (rerender) rerender(row.closest('.draft-list'));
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

  /* ---------- 恢复出厂 ---------- */

  /* 清空所有草稿与设置，回到初始状态。
     不可撤销，因此直接重建草稿库。 */
  draft.factoryReset = function (done) {
    var fresh = {
      id: uid(),
      name: '草稿 1',
      createdAt: now(),
      updatedAt: now(),
      doc: App.model.createDoc()
    };
    App.state.drafts = [fresh];
    App.state.draftId = fresh.id;
    App.state.doc = fresh.doc;
    App.state.currentPageId = fresh.doc.pages[0].id;
    App.state.selection = [];
    if (App.history) App.history.clear();

    /* 重置偏好（主题、工具栏、缩放范围等） */
    if (App.settings) {
      App.settings.reset();
      App.settings.refreshRuntime();
    }

    if (App.renderToolbar) App.renderToolbar();
    if (App.radialToolbar) App.radialToolbar.rebuild();
    if (App.setTool) App.setTool('select');

    draft.renderName();
    App.onDocumentChanged();
    App.renderPageStrip();

    /* 立即落盘：保证旧草稿不会在重载后回来 */
    var finish = function () {
      if (typeof done === 'function') done();
    };
    if (App.storage && App.storage.saveNow) {
      App.storage.saveNow(function () {
        return draft.payload();
      }).then(finish, finish);
    } else {
      finish();
    }
  };

  /* 供设置面板调用：恢复出厂设置 */
  App.factoryReset = function (done) {
    draft.factoryReset(done);
  };

  /* ---------- 启动 ---------- */

  draft.init = function () {
    /* 草稿库数据已由 storage.init() 预读并缓存 */
    var registry = App.storage.cached;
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
