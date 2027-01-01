/* storage.js — 草稿库存储层：三种后端可切换
   ① local —— 浏览器 localStorage（约 5MB，兼容性最好，双击 index.html 即可用）
   ② idb   —— IndexedDB（容量大得多；file:// 下部分浏览器会禁用）
   ③ files —— 本地文件夹（File System Access API，数据写进用户自己的硬盘，容量只受磁盘限制）

   统一异步接口：
     storage.init(mode?)   -> Promise<后端名>
     storage.loadDrafts() -> Promise<{activeId, drafts}|null>
     storage.saveDrafts(p)-> Promise<boolean>
     storage.usage()       -> Promise<{used, quota, label}>
*/
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var storage = (App.storage = {});

  var LOCAL_KEY = 'infinite-canvas:drafts';
  var LEGACY_KEY = 'seewo-canvas:doc';   /* 旧版单草稿键，仅用于迁移 */
  var DB_NAME = 'infinite-canvas';
  var DB_VERSION = 1;
  var LIB_STORE = 'library';
  var HANDLE_STORE = 'handles';
  var DIR_KEY = 'dir';
  var LIB_FILE = '草稿库.json';
  var SAVE_DELAY = 400;

  var timer = null;
  var lastError = null;

  storage.mode = 'local';        /* 当前后端：local | idb | files */
  storage.cached = null;         /* 最近一次载入的草稿库 */
  storage.detail = '';           /* 后端补充说明（如文件夹路径） */
  storage.onStatus = null;       /* function(statusText, isError) */

  function setStatus(text, isError) {
    lastError = isError ? text : null;
    if (typeof storage.onStatus === 'function') storage.onStatus(text, isError);
  }

  /* ---------- localStorage 后端 ---------- */

  function localRead() {
    var raw = null;
    try {
      raw = global.localStorage.getItem(LOCAL_KEY);
    } catch (err) {
      return null;
    }
    if (!raw) return migrateLegacy();
    try {
      return normalize(JSON.parse(raw));
    } catch (err) {
      return null;
    }
  }

  function localWrite(payload) {
    global.localStorage.setItem(LOCAL_KEY, JSON.stringify(payload));
    return true;
  }

  /* 旧版（单草稿）数据迁移为草稿库中的第一个草稿 */
  function migrateLegacy() {
    var raw = null;
    try {
      raw = global.localStorage.getItem(LEGACY_KEY);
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

  /* ---------- IndexedDB 后端 ---------- */

  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) {
        reject(new Error('当前环境不支持 IndexedDB'));
        return;
      }
      var req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(LIB_STORE)) db.createObjectStore(LIB_STORE);
        if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('打开数据库失败')); };
      req.onblocked = function () { reject(new Error('数据库被其他标签页占用')); };
    });
  }

  function idbPut(store, key, value) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(value, key);
        tx.oncomplete = function () { db.close(); resolve(true); };
        tx.onerror = function () { db.close(); reject(tx.error || new Error('写入失败')); };
        tx.onabort = function () { db.close(); reject(tx.error || new Error('写入中断')); };
      });
    });
  }

  function idbGet(store, key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readonly');
        var req = tx.objectStore(store).get(key);
        req.onsuccess = function () { db.close(); resolve(req.result); };
        req.onerror = function () { db.close(); reject(req.error || new Error('读取失败')); };
      });
    });
  }

  function idbDelete(store, key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).delete(key);
        tx.oncomplete = function () { db.close(); resolve(true); };
        tx.onerror = function () { db.close(); reject(tx.error); };
      });
    });
  }

  function idbReadLibrary() {
    return idbGet(LIB_STORE, 'drafts').then(function (data) {
      return data ? normalize(data) : null;
    });
  }

  function idbWriteLibrary(payload) {
    return idbPut(LIB_STORE, 'drafts', payload).then(function () { return true; });
  }

  /* ---------- 本地文件夹后端（File System Access API） ---------- */

  var dirHandle = null;

  function filesAvailable() {
    return typeof global.showDirectoryPicker === 'function';
  }

  function ensurePermission(interactive) {
    if (!dirHandle) return Promise.resolve(false);
    return dirHandle.queryPermission({ mode: 'readwrite' }).then(function (p) {
      if (p === 'granted') return true;
      if (!interactive) return false;
      return dirHandle.requestPermission({ mode: 'readwrite' }).then(function (p2) {
        return p2 === 'granted';
      });
    }).catch(function () {
      return false;
    });
  }

  /* 采用一个文件夹句柄并持久化到 IndexedDB（选择器与测试 / 外部入口共用） */
  storage.adoptFolder = function (handle) {
    dirHandle = handle;
    return idbPut(HANDLE_STORE, DIR_KEY, handle).then(function () {
      storage.detail = handle.name || '本地文件夹';
      return true;
    }).catch(function () {
      return false;
    });
  };

  /* 选择本地文件夹 */
  storage.pickFolder = function () {
    if (!filesAvailable()) {
      App.toast('当前环境不支持本地文件夹（需用 http://localhost 打开页面）', true);
      return Promise.resolve(false);
    }
    return global.showDirectoryPicker({ mode: 'readwrite' }).then(function (handle) {
      return storage.adoptFolder(handle).then(function (ok) {
        if (ok) App.toast('已连接本地文件夹「' + storage.detail + '」');
        return ok;
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return false;
      App.toast('选择文件夹失败：' + (err && err.message ? err.message : '未知错误'), true);
      return false;
    });
  };

  /* 重新授权已保存的文件夹（需用户手势）。
     启动时若没走 files 分支，句柄还没从 IndexedDB 读出来，这里补读 */
  storage.reconnectFolder = function () {
    var load = dirHandle ? Promise.resolve(dirHandle) : idbGet(HANDLE_STORE, DIR_KEY).catch(function () { return null; });
    return load.then(function (handle) {
      dirHandle = handle || null;
      if (!dirHandle) return false;
      return ensurePermission(true).then(function (ok) {
        if (ok) {
          storage.detail = dirHandle.name || '本地文件夹';
          App.toast('已重新连接本地文件夹「' + storage.detail + '」');
        } else App.toast('未获得文件夹访问权限', true);
        return ok;
      });
    });
  };

  storage.forgetFolder = function () {
    dirHandle = null;
    storage.detail = '';
    return idbDelete(HANDLE_STORE, DIR_KEY).catch(function () { return false; });
  };

  function filesReadLibrary() {
    if (!dirHandle) return Promise.resolve(null);
    return ensurePermission(false).then(function (ok) {
      if (!ok) return null;
      return dirHandle.getFileHandle(LIB_FILE, { create: false }).then(function (fh) {
        return fh.getFile();
      }).then(function (file) {
        return file.text();
      }).then(function (text) {
        if (!text) return null;
        return normalize(JSON.parse(text));
      }).catch(function () {
        return null;   /* 文件不存在 */
      });
    });
  }

  function filesWriteLibrary(payload) {
    if (!dirHandle) return Promise.resolve(false);
    return ensurePermission(false).then(function (ok) {
      if (!ok) return false;
      return dirHandle.getFileHandle(LIB_FILE, { create: true }).then(function (fh) {
        return fh.createWritable();
      }).then(function (writable) {
        return writable.write(JSON.stringify(payload, null, 2)).then(function () {
          return writable.close();
        });
      }).then(function () {
        return true;
      });
    });
  }

  /* ---------- 统一的草稿库结构 ---------- */

  function normalize(raw) {
    if (!raw || !Array.isArray(raw.drafts) || !raw.drafts.length) return null;
    var drafts = [];
    raw.drafts.forEach(function (item) {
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
    var activeId = raw.activeId;
    var found = false;
    drafts.forEach(function (d) { if (d.id === activeId) found = true; });
    if (!found) activeId = drafts[0].id;
    return { activeId: activeId, drafts: drafts };
  }

  /* ---------- 后端选择 ---------- */

  function detectMode() {
    var saved = null;
    try {
      saved = App.settings && App.settings.get ? App.settings.get('storageMode') : null;
    } catch (err) {
      saved = null;
    }
    if (saved === 'local' || saved === 'idb' || saved === 'files') return saved;
    return 'auto';
  }

  storage.backendLabel = function () {
    if (storage.mode === 'idb') return 'IndexedDB（容量大）';
    if (storage.mode === 'files') return '本地文件夹' + (storage.detail ? '「' + storage.detail + '」' : '');
    /* 回落到浏览器存储时带上原因，用户才知道要去「重新授权」 */
    return '浏览器本地存储（约 5MB）' + (storage.detail ? ' · ' + storage.detail : '');
  };

  /* 初始化后端：选定并预读草稿库 */
  storage.init = function (preferred) {
    var want = preferred || detectMode();
    var chain;
    storage.detail = '';

    if (want === 'files') {
      chain = idbGet(HANDLE_STORE, DIR_KEY).then(function (handle) {
        /* 内存里已有句柄（刚选的 / 刚授权的）就直接用：IndexedDB 读出来的是结构化克隆副本 */
        dirHandle = dirHandle || handle || null;
        if (!dirHandle) return { ok: false, reason: '（本地文件夹未连接，先用浏览器存储）' };
        storage.detail = dirHandle.name || '本地文件夹';
        return ensurePermission(false).then(function (granted) {
          if (!granted) return { ok: false, reason: '（本地文件夹需要重新授权，先用浏览器存储）' };
          return filesReadLibrary().then(function (data) {
            return { ok: true, data: data };
          });
        });
      }).then(function (r) {
        if (r.ok) {
          storage.mode = 'files';
          if (r.data) {
            storage.cached = r.data;
            return true;
          }
          /* 文件夹可用但还没有 草稿库.json（刚选的空文件夹，或文件被删了）：
             仍进入 files 模式，首次保存时创建文件。原先读不到文件就回落到浏览器存储，
             而写文件又只在 files 模式发生，全新文件夹永远激活不了。
             用其它后端的旧副本做种子，避免看起来像草稿全丢了 */
          return idbReadLibrary().catch(function () { return null; }).then(function (seed) {
            return seed ? seed : localRead();
          }).then(function (seed) {
            storage.cached = seed || null;
            return true;
          });
        }
        storage.detail = r.reason;
        /* 没有可用的文件夹 → 回落到本地副本 */
        return localRead().then(function (local) {
          storage.mode = 'local';
          storage.cached = local;
          return true;
        });
      });
    } else if (want === 'idb' || want === 'auto') {
      chain = idbReadLibrary().then(function (data) {
        storage.mode = 'idb';
        storage.cached = data;
        return true;
      }).catch(function () {
        /* IndexedDB 不可用（如 file:// 下的 Chrome）→ 回落 */
        return localRead().then(function (local) {
          storage.mode = 'local';
          storage.cached = local;
          return true;
        });
      });
    } else {
      chain = Promise.resolve(localRead()).then(function (local) {
        storage.mode = 'local';
        storage.cached = local;
        return true;
      });
    }

    return chain.catch(function (err) {
      storage.mode = 'local';
      storage.cached = null;
      setStatus('存储初始化失败：' + (err && err.message ? err.message : '未知错误'), true);
      return false;
    }).then(function () {
      setStatus('已保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }), false);
      return storage.mode;
    });
  };

  /* 切换后端：把当前草稿库迁移过去 */
  storage.switchMode = function (mode) {
    var payload = storage.cached;
    var prev = storage.mode;
    return storage.init(mode).then(function () {
      if (!payload) return storage.mode;
      return storage.saveDrafts(payload).then(function () {
        App.toast('已切换到' + storage.backendLabel());
        return storage.mode;
      }).catch(function (err) {
        storage.mode = prev;
        App.toast('切换失败：' + (err && err.message ? err.message : '未知错误'), true);
        return prev;
      });
    });
  };

  /* ---------- 读写接口 ---------- */

  storage.loadDrafts = function () {
    if (storage.cached) return Promise.resolve(storage.cached);
    return storage.init().then(function () {
      return storage.cached;
    });
  };

  storage.saveDrafts = function (payload) {
    if (!payload) return Promise.resolve(false);
    storage.cached = payload;
    var p;
    if (storage.mode === 'idb') p = idbWriteLibrary(payload);
    else if (storage.mode === 'files') p = filesWriteLibrary(payload);
    else {
      try {
        localWrite(payload);
        p = Promise.resolve(true);
      } catch (err) {
        p = Promise.reject(err);
      }
    }
    return p.then(function (ok) {
      setStatus('已保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }), false);
      return ok !== false;
    }).catch(function (err) {
      var quota = err && (err.name === 'QuotaExceededError' || err.code === 22);
      var msg = quota
        ? '本地存储已满，请导出草稿 JSON 后清理旧数据'
        : '本地保存失败：' + (err && err.message ? err.message : '未知错误');
      setStatus(msg, true);
      if (typeof App.toast === 'function') App.toast(msg, true);
      return false;
    });
  };

  storage.scheduleSave = function (getPayload) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      timer = null;
      var payload = typeof getPayload === 'function' ? getPayload() : getPayload;
      storage.saveDrafts(payload);
    }, SAVE_DELAY);
  };

  /* 立即保存（返回 Promise<boolean>） */
  storage.saveNow = function (getPayload) {
    var payload = typeof getPayload === 'function' ? getPayload() : getPayload;
    return storage.saveDrafts(payload);
  };

  /* ---------- 容量信息 ---------- */

  storage.usage = function () {
    var p;
    if (global.navigator && navigator.storage && navigator.storage.estimate) {
      p = navigator.storage.estimate().then(function (est) {
        return { used: est.usage || 0, quota: est.quota || 0 };
      }).catch(function () {
        return { used: 0, quota: 0 };
      });
    } else {
      p = Promise.resolve({ used: 0, quota: 0 });
    }
    return p.then(function (info) {
      info.label = storage.backendLabel();
      info.mode = storage.mode;
      return info;
    });
  };

  /* 浏览器是否支持本地文件夹模式 */
  storage.filesSupported = function () {
    return filesAvailable();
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

  storage.KEY = LOCAL_KEY;
})(window);
