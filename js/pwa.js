/* pwa.js — PWA：Service Worker 注册、更新检查与安装到桌面
   离线策略（与 sw.js 一致）：
     导航请求 —— 已缓存时先给缓存、后台再更新；首次访问才等待网络，断网回退缓存
     静态资源 —— 先给缓存、后台再更新（stale-while-revalidate） */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var pwa = (App.pwa = {});

  var reg = null;
  var waitingWorker = null;
  var installPrompt = null;
  var promptShown = false;

  pwa.VERSION = App.VERSION || '1.3.8';

  /* ---------- 环境探测 ---------- */

  pwa.supported = function () {
    return typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  };

  /* Service Worker 只在安全上下文可用（https 或 localhost）。
     注意：Chrome 把 file:// 也算作 secure context，但 SW 在 file:// 下不可用，
     因此这里要显式排除 file 协议。 */
  pwa.isSecure = function () {
    var loc = global.location;
    var proto = loc ? loc.protocol : '';
    if (proto === 'file:') return false;
    if (global.isSecureContext === true) return true;
    return /^https?:$/.test(proto);
  };

  pwa.status = function () {
    return {
      supported: pwa.supported(),
      secure: pwa.isSecure(),
      registered: !!reg,
      controlled: !!(global.navigator && navigator.serviceWorker && navigator.serviceWorker.controller),
      updateAvailable: !!waitingWorker,
      installable: !!installPrompt
    };
  };

  /* ---------- 注册 ---------- */

  pwa.register = function () {
    if (!pwa.supported() || !pwa.isSecure()) return Promise.resolve(null);
    /* 注册 URL 带上当前应用版本：版本变化 → 脚本 URL 变化 → 浏览器自动重装新 worker；
       SW 内部也用这个版本精确找回自己那一版的缓存（见 sw.js ownVersion）。 */
    return navigator.serviceWorker.register('sw.js?v=' + encodeURIComponent(App.VERSION || 'dev'), { scope: './' }).then(function (r) {
      reg = r;
      watchWorker(r);
      return r;
    }).catch(function (err) {
      if (App.toast) {
        App.toast('离线缓存注册失败：' + (err && err.message ? err.message : '未知错误'), true);
      }
      return null;
    });
  };

  /* 监听新版本安装完成 */
  function watchWorker(r) {
    if (!r) return;
    if (r.waiting && navigator.serviceWorker.controller) {
      waitingWorker = r.waiting;
      notifyUpdate();
    }
    if (r.installing) {
      /* 注意：安装完成后 registration.installing 会被置空，需先取出引用 */
      var worker = r.installing;
      worker.addEventListener('statechange', function () {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          waitingWorker = worker;
          notifyUpdate();
        }
      });
    }
  }

  /* 发现有新版本待安装：弹窗询问是否更新（用户确认后才重载，避免后台自动切换导致白屏） */
  function notifyUpdate() {
    if (promptShown) return;
    promptUpdate();
  }

  /* ---------- 检查更新 ---------- */

  /* silent=true 用于后台自动检查：无更新或失败时不弹提示，只在发现新版本时弹窗询问 */
  pwa.checkUpdate = function (silent) {
    if (!pwa.supported()) {
      if (!silent) App.toast('当前浏览器不支持 Service Worker，无法离线使用', true);
      return Promise.resolve('unsupported');
    }
    if (!pwa.isSecure()) {
      if (!silent) App.toast('请用 http://localhost 或 https 打开页面才能启用离线缓存', true);
      return Promise.resolve('insecure');
    }
    return navigator.serviceWorker.getRegistration().then(function (r) {
      reg = r;
      if (!r) {
        if (!silent) App.toast('尚未注册离线缓存，请用 http://localhost 打开页面', true);
        return 'none';
      }
      var latest = null;
      /* 先问服务器拿最新版本号（?__fresh 绕过 SW 与 HTTP 缓存）：
         版本不同就用新 scriptURL 重新注册，浏览器会自动安装新 worker；
         版本相同或探测失败才退回 sw.js 字节级复查。 */
      return fetch('js/util.js?__fresh=' + Date.now(), { cache: 'reload' })
        .then(function (res) { return res.ok ? res.text() : ''; })
        .then(function (text) {
          var m = text.match(/App\.VERSION\s*=\s*'([^']*)'/);
          latest = m ? m[1] : null;
          if (latest && latest !== App.VERSION) {
            return navigator.serviceWorker.register('sw.js?v=' + encodeURIComponent(latest), { scope: './' })
              .then(function (nr) { reg = nr; watchWorker(nr); return nr; });
          }
          return r.update().then(function () { return r; });
        })
        .then(function (rr) {
          if (rr.waiting) {
            waitingWorker = rr.waiting;
            promptUpdate();
            return 'update';
          }
          if (rr.installing) {
            var installing = rr.installing;
            return new Promise(function (resolve) {
              installing.addEventListener('statechange', function () {
                if (installing.state === 'installed') {
                  /* 页面还没有任何 SW 接管 = 这是首次安装，不是更新：不能弹「发现新版本」 */
                  if (!navigator.serviceWorker.controller) {
                    resolve('latest');
                    return;
                  }
                  waitingWorker = installing;
                  promptUpdate();
                  resolve('update');
                } else if (installing.state === 'activated' || installing.state === 'redundant') {
                  if (!silent) App.toast('已是最新版本');
                  resolve('latest');
                }
              });
            });
          }
          /* 新版本的 SW 已经接管、页面却还是旧版（上次更新中途失败后重载）：
             没有新的 worker 可等，直接再走一次「刷新资源 + 重载」 */
          var controller = navigator.serviceWorker.controller;
          if (latest && latest !== App.VERSION && rr.active && rr.active.state === 'activated' &&
              controller && controller.scriptURL === rr.active.scriptURL) {
            waitingWorker = rr.active;
            promptUpdate();
            return 'update';
          }
          if (!silent) App.toast('已是最新版本');
          return 'latest';
        });
    }).catch(function (err) {
      if (!silent) App.toast('检查更新失败：' + (err && err.message ? err.message : '未知错误'), true);
      return 'error';
    });
  };

  /* 新版本提示：确认后切换 */
  function promptUpdate() {
    if (promptShown) return;
    promptShown = true;
    App.dialog.open({
      title: '发现新版本',
      content: '应用已下载新版本，切换后会重新载入页面。',
      width: '380px',
      /* 「稍后」关掉弹窗后要允许下次检查再弹，否则这次会话里再也没有更新入口 */
      onClose: function () {
        promptShown = false;
      },
      actions: [
        { label: '稍后' },
        {
          label: '立即更新',
          primary: true,
          onClick: function (close) {
            close();
            pwa.applyUpdate();
          }
        }
      ]
    });
  }

  /* 应用新版本：通知 SW 跳过等待，等新 SW 接管并刷新完资源再重载
     流程：
       1. postMessage 让新 SW 跳过等待（它随即进入 activating）
       2. 等 controllerchange：新 SW 接管页面
       3. 请新 SW 强制从服务器刷新一遍预缓存资源，等它回执「刷新完成」
       4. 绕过缓存重载
     第 3 步是关键：install 阶段预缓存的请求会被「仍在接管的旧 SW」拦截，
     旧 SW 会返回它缓存里的旧文件 —— 于是新 SW 缓存的仍是旧版本，
     用户更新后看到的还是旧内容。接管之后再刷新一次才拿得到最新资源。 */
  pwa.applyUpdate = function () {
    promptShown = false;
    if (!waitingWorker) {
      hardReload();
      return;
    }
    var reloading = false;
    var refreshDone = false;
    var retries = 0;

    function reload() {
      if (reloading) return;
      reloading = true;
      hardReload();
    }

    function onMessage(event) {
      var data = event.data;
      if (!data || data.type !== 'ASSETS_REFRESHED' || refreshDone) return;
      if (data.failed && data.failed.length) {
        /* 有资源没刷到（离线、服务器抖动）：此时缓存里新旧混杂，重载可能白屏。
           保留当前页面，隔几秒让 SW 再补刷；只有整份刷完才重载。 */
        if (retries < 3) {
          retries += 1;
          setTimeout(askForRefresh, 4000);
          return;
        }
        refreshDone = true;
        navigator.serviceWorker.removeEventListener('message', onMessage);
        App.toast('新版本资源下载失败，已保留当前版本，请联网后再试', true);
        promptShown = false;
        return;
      }
      refreshDone = true;
      navigator.serviceWorker.removeEventListener('message', onMessage);
      reload();
    }

    navigator.serviceWorker.addEventListener('message', onMessage);
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      /* 新 SW 已接管：让它把缓存里的旧资源换成服务器上的最新版本 */
      if (refreshDone) return;
      askForRefresh();
    });

    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    /* 这个 worker 可能早已接管（上次更新中途失败后再试）：不会再有 controllerchange，直接请它刷新 */
    var controller = navigator.serviceWorker.controller;
    if (waitingWorker.state === 'activated' && controller && controller.scriptURL === waitingWorker.scriptURL) {
      askForRefresh();
    }

    /* SW 正在切换，消息可能丢失：2 秒没回执再问一次 */
    setTimeout(function () {
      if (!refreshDone) askForRefresh();
    }, 2000);
    /* 12 秒还没刷完多半是慢网：不再盲目重载 —— 半新半旧的缓存会白屏，
       继续等回执，刷完自然重载 */
    setTimeout(function () {
      if (!refreshDone) App.toast('新版本资源下载较慢，完成后会自动刷新…');
    }, 12000);
  };

  /* 请当前接管的 SW 强制刷新一遍预缓存资源 */
  function askForRefresh() {
    var worker = navigator.serviceWorker.controller;
    if (!worker) return;
    try {
      worker.postMessage({ type: 'REFRESH_ASSETS' });
    } catch (err) {
      /* SW 正在切换，消息可能丢失；兜底定时器会再试一次 */
    }
  }

  /* 绕过缓存重载：普通 reload 仍可能命中 Service Worker 的旧缓存，
     用带时间戳的地址强制取最新 HTML（Service Worker 只匹配导航请求）。 */
  function hardReload() {
    var loc = global.location;
    try {
      loc.replace(loc.pathname + '?app-update=' + Date.now() + loc.hash);
    } catch (err) {
      loc.reload();
    }
  }

  /* ---------- 安装到桌面 ---------- */

  global.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    installPrompt = e;
  });

  global.addEventListener('appinstalled', function () {
    installPrompt = null;
    if (App.toast) App.toast('已安装到桌面');
  });

  pwa.promptInstall = function () {
    if (!installPrompt) {
      App.toast('当前环境未提供安装入口（可用浏览器菜单里的「安装应用」）', true);
      return Promise.resolve(false);
    }
    var p = installPrompt;
    installPrompt = null;
    return p.prompt().then(function (choice) {
      if (choice && choice.outcome === 'accepted') App.toast('正在安装…');
      return !!(choice && choice.outcome === 'accepted');
    }).catch(function () {
      return false;
    });
  };

  /* 启动后后台自动检查更新：延迟执行，避免影响首屏。
     发现新版本时弹窗询问是否更新（用户确认后才切换，避免自动重载导致白屏加载）；
     无新版本则静默完成，不打扰使用。 */
  pwa.startupCheck = function () {
    setTimeout(function () {
      if (!pwa.supported() || !pwa.isSecure()) return;
      navigator.serviceWorker.getRegistration().then(function (r) {
        if (!r) return;
        reg = r;
        watchWorker(r);
      }).catch(function () {
        /* 取不到注册信息就忽略 */
      }).then(function () {
        /* 再向服务器核对一次最新版本号，保证发布后首次打开就能发现 */
        return pwa.checkUpdate(true);
      });
    }, 3000);
  };
})(window);
