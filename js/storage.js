/* storage.js — localStorage 自动保存 + 课件 JSON 导入导出 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var storage = (App.storage = {});

  var KEY = 'seewo-canvas:doc';        /* 旧版单草稿键，仅用于迁移 */
  var DRAFTS_KEY = 'infinite-canvas:drafts';  /* 草稿库注册表 */
  var SAVE_DELAY = 400;

  var timer = null;
  var lastError = null;

  storage.onStatus = null; /* function(statusText, isError) */

  function setStatus(text, isError) {
    lastError = isError ? text : null;
    if (typeof storage.onStatus === 'function') storage.onStatus(text, isError);
  }

  storage.scheduleSave = function (getDoc) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      storage.saveNow(getDoc);
    }, SAVE_DELAY);
  };

  storage.saveNow = function (getPayload) {
    try {
      var payload = typeof getPayload === 'function' ? getPayload() : getPayload;
      if (!payload) return false;
      var json = JSON.stringify(payload);
      global.localStorage.setItem(DRAFTS_KEY, json);
      setStatus('已保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }), false);
      return true;
    } catch (err) {
      var quota = err && (err.name === 'QuotaExceededError' || err.code === 22);
      var msg = quota
        ? '本地存储已满，请导出草稿 JSON 后清理旧数据'
        : '本地保存失败：' + (err && err.message ? err.message : '未知错误');
      setStatus(msg, true);
      if (typeof App.toast === 'function') {
        App.toast(msg, true);
      }
      return false;
    }
  };

  /* 读取草稿库；没有注册表时尝试迁移旧版单草稿数据 */
  storage.loadDrafts = function () {
    var raw = null;
    try {
      raw = global.localStorage.getItem(DRAFTS_KEY);
    } catch (err) {
      return null;
    }
    if (!raw) return migrateLegacy();
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.drafts) || !parsed.drafts.length) return null;
      var drafts = [];
      parsed.drafts.forEach(function (item) {
        var check = App.model.validate(item.doc);
        if (!check.ok) return;
        drafts.push({
          id: item.id || ('d' + drafts.length),
          name: item.name || ('草稿 ' + (drafts.length + 1)),
          createdAt: item.createdAt || Date.now(),
          updatedAt: item.updatedAt || Date.now(),
          doc: check.doc
        });
      });
      if (!drafts.length) return null;
      var activeId = parsed.activeId;
      var found = false;
      drafts.forEach(function (d) { if (d.id === activeId) found = true; });
      if (!found) activeId = drafts[0].id;
      return { activeId: activeId, drafts: drafts };
    } catch (err) {
      return null;
    }
  };

  /* 旧版（单草稿）数据迁移为草稿库中的第一个草稿 */
  function migrateLegacy() {
    var raw = null;
    try {
      raw = global.localStorage.getItem(KEY);
    } catch (err) {
      return null;
    }
    if (!raw) return null;
    try {
      var check = App.model.validate(JSON.parse(raw));
      if (!check.ok) return null;
      return {
        activeId: 'd1',
        drafts: [{
          id: 'd1',
          name: '草稿 1',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          doc: check.doc
        }]
      };
    } catch (err) {
      return null;
    }
  }

  storage.hasError = function () {
    return !!lastError;
  };

  /* ---------- 文件下载 / 上传 ---------- */

  storage.download = function (filename, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 2000);
  };

  storage.downloadText = function (filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    storage.download(filename, blob);
  };

  storage.readFileAsText = function (file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result || ''));
      };
      reader.onerror = function () {
        reject(new Error('读取文件失败'));
      };
      reader.readAsText(file);
    });
  };

  /* 图片读取：压缩后转 dataURL，限制单图体积 */
  storage.readImageAsDataUrl = function (file, maxBytes) {
    var limit = maxBytes || 2 * 1024 * 1024;
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) {
        reject(new Error('不是图片文件'));
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var maxDim = 1600;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          var ratio = Math.min(1, maxDim / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * ratio));
          var ch = Math.max(1, Math.round(h * ratio));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          var dataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (dataUrl.length > limit) {
            reject(new Error('图片过大（' + Math.round(dataUrl.length / 1024) + ' KB），请选择更小的图片'));
            return;
          }
          resolve({ dataUrl: dataUrl, width: cw, height: ch, name: file.name || 'image' });
        };
        img.onerror = function () {
          reject(new Error('图片解码失败'));
        };
        img.src = String(reader.result || '');
      };
      reader.onerror = function () {
        reject(new Error('读取图片失败'));
      };
      reader.readAsDataURL(file);
    });
  };

  storage.KEY = DRAFTS_KEY;
})(window);
