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

  /* 新建草稿：若当前草稿有内容且尚未导出，先询问是否保存 */
  function requestNewDocument() {
    var doc = App.state.doc;
    var hasContent = doc.pages.some(function (p) {
      return p.elements && p.elements.length > 0;
    });
    if (!hasContent) {
      newDocument();
      return;
    }
    App.dialog.choose({
      title: '新建草稿',
      message: '当前草稿有内容。是否先导出一份 JSON 备份，再新建一个空白草稿？（原草稿会保留在草稿库中）',
      actions: [
        { label: '保存并新建', primary: true, value: 'save' },
        { label: '直接新建', value: 'discard' },
        { label: '取消', value: 'cancel' }
      ]
    }).then(function (choice) {
      if (choice === 'save') {
        App.exporter.exportJSON();
        App.toast('已导出当前草稿，正在新建…');
        setTimeout(function () {
          newDocument();
        }, 350);
      } else if (choice === 'discard') {
        newDocument();
      }
    });
  }

  /* 导入草稿 JSON（支持多文件）：
     - 单个文件：替换当前文档（保持原有「导入即载入」的语义）
     - 多个文件：逐个导入的页面追加到当前文档末尾，避免丢失现有内容 */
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

  /* 合并到当前草稿：单文件替换当前文档，多文件追加页面 */
  function mergeIntoCurrent(items, errors) {
    if (items.length === 1) {
      importJSONFile(items[0].file);
      return;
    }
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
    var doc = App.state.doc;
    var before = doc.pages.length;

    App.history.execute({
      label: '导入 ' + importedPages.length + ' 个草稿',
      apply: function () {
        importedPages.forEach(function (p) {
          doc.pages.push(p);
        });
      },
      revert: function () {
        doc.pages.length = before;
      }
    });

    App.state.currentPageId = importedPages[0].id;
    App.state.selection = [];
    App.onDocumentChanged();

    var msg = '已导入 ' + importedPages.length + ' 个页面';
    if (errors.length) msg += '（' + errors.length + ' 个文件失败）';
    App.toast(msg, errors.length > 0);
  }

  /* 导入草稿库备份文件：还原其中的全部草稿 */
  function importLibraryFiles(libs, errors) {
    var created = 0;
    libs.forEach(function (it) {
      var list = it.parsed.drafts || [];
      list.forEach(function (d) {
        var check = App.model.validate(d.doc);
        if (!check.ok) return;
        App.draft.create(d.name || ('草稿 ' + (created + 1)), check.doc);
        created += 1;
      });
    });
    if (!created) {
      App.toast(errors.length ? errors[0] : '草稿库文件里没有可用草稿', true);
      return;
    }
    var msg = '已从草稿库文件导入 ' + created + ' 个草稿';
    if (errors.length) msg += '（' + errors.length + ' 个文件失败）';
    App.toast(msg, errors.length > 0);
  }

  function importJSONFile(file) {
    App.storage.readFileAsText(file).then(function (text) {
      var parsed;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        App.toast('导入失败：文件不是合法 JSON', true);
        return;
      }
      var check = App.model.validate(parsed);
      if (!check.ok) {
        App.toast('导入失败：' + check.error, true);
        return;
      }
      App.state.doc = check.doc;
      App.state.currentPageId = check.doc.pages[0].id;
      App.state.selection = [];
      App.history.clear();
      App.overlay.clear();
      App.onDocumentChanged();
      App.toast('已导入草稿：' + file.name);
    }).catch(function (err) {
      App.toast('导入失败：' + (err.message || '未知错误'), true);
    });
  }

/* 供其它模块调用 */
App.newDocument = newDocument;

/* 供其它模块调用 */
App.requestNewDocument = requestNewDocument;

/* 供其它模块调用 */
App.importJSONFiles = importJSONFiles;

})(window);
