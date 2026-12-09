/* files.js — 文件：新建草稿、导入 JSON / SVG */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  function newDocument() {
    var doc = App.model.createDoc();
    App.state.doc = doc;
    App.state.currentPageId = doc.pages[0].id;
    App.state.selection = [];
    App.history.clear();
    App.overlay.clear();
    App.viewport.reset();
    App.onDocumentChanged();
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
      message: '当前草稿尚未保存。是否先保存当前草稿，再新建一个空白草稿？',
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

    if (list.length === 1) {
      importJSONFile(list[0]);
      return;
    }

    var importedPages = [];
    var errors = [];
    var chain = Promise.resolve();

    list.forEach(function (file) {
      chain = chain.then(function () {
        return App.storage.readFileAsText(file).then(function (text) {
          var parsed;
          try {
            parsed = JSON.parse(text);
          } catch (err) {
            errors.push(file.name + '：不是合法 JSON');
            return;
          }
          var check = App.model.validate(parsed);
          if (!check.ok) {
            errors.push(file.name + '：' + check.error);
            return;
          }
          importedPages = importedPages.concat(check.doc.pages);
        }).catch(function (err) {
          errors.push(file.name + '：' + (err.message || '读取失败'));
        });
      });
    });

    chain.then(function () {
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
    });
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
