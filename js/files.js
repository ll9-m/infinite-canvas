/* files.js — 文件：新建草稿、导入 JSON / SVG */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  function newDocument() {
    /* 新建的是「另一个草稿」，当前草稿原样保留在草稿库里 */
    App.overlay.clear();
    App.viewport.reset();
    App.draft.create();
    App.toast('已新建草稿');
  }

  /* 新建草稿：草稿库会保留旧草稿，因此直接新建即可。
     与草稿库里的「新建草稿」按钮行为完全一致。 */
  function requestNewDocument() {
    newDocument();
  }

/* 导入草稿 JSON（支持多文件）：
     - 「导入为新草稿」：每个文件成为一份独立草稿，不动现有内容
     - 「合并到当前草稿」：文件里的页面追加到当前文档末尾（单文件、多文件一致），可撤销 */
function importJSONFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;

    var items = [];
    var chain = Promise.resolve();

    list.forEach(function (file) {
      chain = chain.then(function () {
        return App.storage.readFileAsText(file).then(function (text) {
          var parsed;
          try {
            parsed = JSON.parse(text);
          } catch (err) {
            items.push({ file: file, error: '不是合法 JSON' });
            return;
          }
          items.push({ file: file, parsed: parsed });
        }).catch(function (err) {
          items.push({ file: file, error: err.message || '读取失败' });
        });
      });
    });

    chain.then(function () {
      var libs = [];
      var normals = [];
      var errors = [];
      items.forEach(function (it) {
        if (it.error) {
          errors.push(it.file.name + '：' + it.error);
          return;
        }
        if (it.parsed && it.parsed.kind === 'library') {
          libs.push(it);
          return;
        }
        normals.push(it);
      });

      /* 草稿库备份文件：直接还原为草稿；同批的普通文件也不丢 */
      if (libs.length) {
        importLibraryFiles(libs, errors);
        if (normals.length) importAsNewDrafts(normals, errors);
        return;
      }
      if (!normals.length) {
        App.toast(errors.length ? errors[0] : '导入失败', true);
        return;
      }

      /* 导入方式：新建草稿（不覆盖现有内容）或合并到当前草稿 */
      App.dialog.choose({
        title: '导入草稿',
        message: '共 ' + normals.length + ' 个文件。选择导入方式：',
        actions: [
          { label: '导入为新草稿', value: 'new', primary: true },
          { label: '合并到当前草稿', value: 'merge' }
        ]
      }).then(function (choice) {
        if (!choice) return;
        if (choice === 'new') importAsNewDrafts(normals, errors);
        else mergeIntoCurrent(normals, errors);
      });
    });
  }

  /* 导入为新草稿：每个文件成为一份独立草稿，不动现有内容 */
  function importAsNewDrafts(items, errors) {
    var created = 0;
    items.forEach(function (it) {
      var check = App.model.validate(it.parsed);
      if (!check.ok) {
        errors.push(it.file.name + '：' + check.error);
        return;
      }
      var name = String(it.file.name || '').replace(/\.json$/i, '') || ('草稿 ' + (created + 1));
      App.draft.create(name, check.doc);
      created += 1;
    });
    if (!created) {
      App.toast(errors.length ? errors[0] : '导入失败', true);
      return;
    }
    var msg = '已导入 ' + created + ' 个新草稿';
    if (errors.length) msg += '（' + errors.length + ' 个文件失败）';
    App.toast(msg, errors.length > 0);
  }

  /* 合并进当前草稿的页面要重新生成 id：文件里的页面 / 元素 id 可能与当前文档撞车
     （典型场景：把本草稿导出的页面再合并回来）。撞 id 会让 findElement 定位到原件、
     两个缩略图同时高亮、批量删除连带删掉原页面。
     连线两端与思维导图父子关系按「旧 id → 新 id」重定向；引用了不在本批页面里的 id
     则清空，避免副本指向原件。 */
  function regenerateIds(pages) {
    var idMap = {};
    pages.forEach(function (page) {
      page.elements.forEach(function (el) {
        el.newId = App.model.uid(el.type);
        idMap[el.id] = el.newId;
      });
    });
    pages.forEach(function (page) {
      page.id = App.model.uid('page');
      page.elements.forEach(function (el) {
        el.id = el.newId;
        delete el.newId;
        if (el.type === 'connector') {
          el.fromId = idMap[el.fromId] || null;
          el.toId = idMap[el.toId] || null;
        }
        if (el.type === 'mindNode' && el.parentId) el.parentId = idMap[el.parentId] || null;
      });
    });
  }

  /* 合并到当前草稿：所有文件的页面追加到当前文档末尾（单文件也一样）。
     作为一条历史记录，撤销时只移除导入的页面并校正当前页。 */
  function mergeIntoCurrent(items, errors) {
    var importedPages = [];
    items.forEach(function (it) {
      var check = App.model.validate(it.parsed);
      if (!check.ok) {
        errors.push(it.file.name + '：' + check.error);
        return;
      }
      importedPages = importedPages.concat(check.doc.pages);
    });
    if (!importedPages.length) {
      App.toast(errors.length ? errors[0] : '导入失败', true);
      return;
    }
    regenerateIds(importedPages);

    var doc = App.state.doc;
    var prevPageId = App.state.currentPageId;
    var firstId = importedPages[0].id;

    App.history.execute({
      label: '导入 ' + importedPages.length + ' 个页面',
      apply: function () {
        importedPages.forEach(function (p) {
          doc.pages.push(p);
        });
        App.state.currentPageId = firstId;
      },
      revert: function () {
        doc.pages = doc.pages.filter(function (p) {
          return importedPages.indexOf(p) === -1;
        });
        if (App.ensureCurrentPage) App.ensureCurrentPage(doc, prevPageId);
      }
    });

    App.state.selection = [];
    App.onDocumentChanged();

    var msg = '已导入 ' + importedPages.length + ' 个页面';
    if (errors.length) msg += '（' + errors.length + ' 个文件失败）';
    App.toast(msg, errors.length > 0);
  }

  /* 导入草稿库备份文件：还原其中的全部草稿。
     同 id 的草稿已存在时跳过 —— 同一份备份重复导入不会翻倍，也不会覆盖现有内容。 */
  function importLibraryFiles(libs, errors) {
    var created = 0;
    var skipped = 0;
    var broken = 0;
    var existing = {};
    App.state.drafts.forEach(function (d) {
      existing[d.id] = true;
    });
    libs.forEach(function (it) {
      var list = it.parsed.drafts || [];
      list.forEach(function (d) {
        var check = App.model.validate(d.doc);
        if (!check.ok) {
          broken += 1;
          return;
        }
        if (d.id && existing[d.id]) {
          skipped += 1;
          return;
        }
        /* 沿用备份里的 id 与时间戳：草稿 id 是再次导入时去重的依据 */
        var entry = App.draft.create(d.name || ('草稿 ' + (created + 1)), check.doc, {
          id: d.id,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt
        });
        existing[entry.id] = true;
        created += 1;
      });
    });
    if (!created && !skipped) {
      App.toast(errors.length ? errors[0] : (broken ? '草稿库文件里的草稿数据损坏' : '草稿库文件里没有可用草稿'), true);
      return;
    }
    var msg = '已从草稿库文件导入 ' + created + ' 个草稿';
    if (skipped) msg += '（跳过 ' + skipped + ' 个已存在的草稿）';
    if (broken) msg += '（' + broken + ' 个草稿数据损坏）';
    App.toast(msg, broken > 0);
  }

/* 供其它模块调用 */
App.newDocument = newDocument;

/* 供其它模块调用 */
App.requestNewDocument = requestNewDocument;

/* 供其它模块调用 */
App.importJSONFiles = importJSONFiles;

})(window);
