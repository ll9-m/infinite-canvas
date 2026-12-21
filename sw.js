// Service Worker：预缓存应用外壳，离线可用
// 缓存版本：安装时从 js/util.js 解析应用版本号，并与资源指纹一起派生缓存名。
//   这样「应用版本号」与「缓存」永远不会脱节：
//     · 改了 App.VERSION         → 缓存名变 → 用户拿到新版本
//     · 改了 JS/CSS 但忘了改版本号 → 资源指纹变 → 缓存名同样变 → 用户照样拿到新资源
//   （旧的 v1..v14 手动版本号已由这段自动派生取代）
// 版本历史：
//   v16 SW 重启后从已有缓存找回缓存名（否则退回空缓存：启动变慢、离线直接 504）
//   v15 缓存名改为从 App.VERSION + 资源指纹自动派生；更新后等新 SW 激活再重载
//   v14 导航改为先给缓存、后台更新，修复已缓存时的启动慢
//   v13 添加类工具下「手柄 → 移动 → 新建」的优先级；按住 Alt 可强制新建
//   v12 调色板去掉粉红并加自定义取色按钮；选择工具打头；设置可备份导出导入；连线可旋转；选中框跟随旋转
//   v11 笔迹可旋转；线条类对象改为包围盒命中；页面列表开关移入状态栏；设置按钮提升层次
//   v10 应用版本号升到 1.3.0；关于面板补更新说明
//   v9 交互风格改为实心色块扁平风（悬停抬升 / 按下内缩）；图标放大；收紧工具栏间距
//   v8 删除「手写转标准」笔型；曲线转直线改为折线化；调色板加黑色
//   v7 图层跨类型交错、手写转标准、恢复出厂设置
//   v6 图层系统、思维导图「+」按钮、设置卡片合并
//   v5 草稿库多选与批量操作
//   v4 自由变换：旋转 / 组合 / 锚点编辑
//   v3 缩放范围可自定义
//   v2 增加 pwa.js 与图标；设置项默认折叠；版本号统一
//   v1 首版：应用外壳预缓存；导航网络优先回退缓存；静态资源 stale-while-revalidate
const PREFIX = 'infinite-canvas-pwa-';   // 只清理本应用的缓存：同域可能还有别的站点
const ASSETS = [
    "./",
    "./index.html",
    "./manifest.webmanifest",
    "./icons/icon-192.png",
    "./icons/icon-512.png",
    "./icons/maskable-192.png",
    "./icons/maskable-512.png",
    "./css/components.css",
    "./css/effects.css",
    "./css/layout.css",
    "./css/tokens.css",
    "./js/app.js",
    "./js/commands.js",
    "./js/dialog.js",
    "./js/dom-overlay.js",
    "./js/drafts.js",
    "./js/elements.js",
    "./js/exporter.js",
    "./js/files.js",
    "./js/history.js",
    "./js/inspector.js",
    "./js/interaction.js",
    "./js/keyboard.js",
    "./js/layers.js",
    "./js/media.js",
    "./js/minimap.js",
    "./js/model.js",
    "./js/pages.js",
    "./js/palette.js",
    "./js/pwa.js",
    "./js/radial-toolbar.js",
    "./js/render.js",
    "./js/settings.js",
    "./js/status.js",
    "./js/storage.js",
    "./js/svg-import.js",
    "./js/toolbar.js",
    "./js/tools.js",
    "./js/tooltip.js",
    "./js/util.js",
    "./js/viewport.js",
    "./js/zoom.js"
];

/* 缓存名在运行时计算：install 阶段定稿。
   CACHE 变量用 let 重新赋值，供下面的 fetch 处理器读取。
   注意：SW 被浏览器回收后重启时脚本会重新求值，而 install 不会再跑一遍，
   所以重启后必须靠 resolveCache() 从已有缓存里把名字找回来，
   否则会退回 'pending' 空缓存：缓存优先失效、离线直接 504。 */
let CACHE = null;
const PENDING = PREFIX + 'pending';

/* 找回本应用当前可用的缓存名：install 之后只有一份（activate 会清掉其余的），
   万一同时存在多份（新版本已装好但尚未接管），取内容最完整的那份。 */
async function resolveCache() {
  if (CACHE) return CACHE;
  try {
    const keys = (await caches.keys()).filter((k) => k.startsWith(PREFIX));
    let best = null;
    let bestScore = -1;
    for (const key of keys) {
      const entries = await (await caches.open(key)).keys();
      const hasIndex = entries.some((r) => new URL(r.url).pathname.endsWith('/index.html'));
      const score = (hasIndex ? 1000 : 0) + entries.length;
      if (score > bestScore) {
        bestScore = score;
        best = key;
      }
    }
    if (best) {
      CACHE = best;
      return CACHE;
    }
  } catch (err) {
    // 读不到缓存清单时退回占位名：行为与首次访问一致（走网络）
  }
  return PENDING;
}

/* 从 js/util.js 解析应用版本号（App.VERSION = 'x.y.z'） */
async function readAppVersion() {
  try {
    /* 带 __fresh 参数：旧 SW 对带参数的请求匹配不上缓存，会走网络，
       于是读到的必然是服务器上的新版本号，而不是旧 SW 缓存里的旧值。 */
    const response = await fetch(new Request('./js/util.js?__fresh=' + Date.now(), { cache: 'reload' }));
    if (!response.ok) return 'unknown';
    const text = await response.text();
    const match = text.match(/App\.VERSION\s*=\s*'([^']*)'/);
    return match ? match[1] : 'unknown';
  } catch (err) {
    return 'unknown';
  }
}

/* 资源指纹：被缓存资源的长度清单。
   改任何一个被缓存的文件，指纹就会变，缓存名随之改变。
   用 HEAD 请求只取长度，不下载正文；并行发起，避免拖慢安装。 */
async function fingerprintAssets() {
  const lengths = await Promise.all(ASSETS.map(async (url) => {
    try {
      /* 同样带 __fresh：绕开旧 SW 的缓存，读到服务器上的最新长度 */
      const response = await fetch(new Request(url + '?__fresh=' + Date.now(), { method: 'HEAD', cache: 'reload' }));
      if (!response.ok) return url + ':0';
      const length = response.headers.get('content-length');
      return url + ':' + (length === null ? 'x' : length);
    } catch (err) {
      return url + ':0';
    }
  }));
  /* 简单散列：把指纹压成短字符串，避免缓存名过长 */
  const joined = lengths.join('|');
  let hash = 0;
  for (let i = 0; i < joined.length; i++) {
    hash = ((hash << 5) - hash + joined.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    /* 清理旧缓存：不能无限期挂着，否则旧版本资源会一直占着磁盘。
       逐个删除并忽略失败，单个失败不影响激活。 */
    const current = await resolveCache();
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== current).map((k) => caches.delete(k).catch(() => false)));
    } catch (err) {
      // 清理失败不影响激活：新缓存仍可用，旧缓存下次再清
    }
    /* 必须 claim：新 SW 才会接管当前页面，reload 才会走新缓存。
       这步放在最后，保证前面的清理不会阻塞接管。 */
    await self.clients.claim();

    /* 新 SW 接管后，缓存里的资源可能还是旧 SW 提供的旧版本
       （install 阶段的请求会被仍在接管的旧 SW 拦截）。
       接管之后再从服务器刷新一遍，确保用户拿到的是最新内容。
       这段在 claim 之后做，不影响新 SW 尽快接管页面。 */
    refreshAssets();
  })());
});

/* 强制从服务器刷新全部预缓存资源，缓存键仍是原始 URL */
async function refreshAssets() {
  try {
    const cache = await caches.open(await resolveCache());
    await Promise.all(ASSETS.map(async (url) => {
      try {
        const freshUrl = url + (url.includes('?') ? '&' : '?') + '__fresh=' + Date.now();
        const response = await fetch(new Request(freshUrl, { cache: 'reload' }));
        if (!response || !response.ok) return;
        await cache.put(new Request(url), response.clone());
      } catch (err) {
        // 单个资源失败不影响其它资源
      }
    }));
  } catch (err) {
    // 刷新失败时保留旧内容，仍可正常使用
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    /* 版本号与指纹并行读取：两者都只依赖网络，串行会让安装慢一倍 */
    const [version, fingerprint] = await Promise.all([readAppVersion(), fingerprintAssets()]);
    CACHE = PREFIX + version + '-' + fingerprint;
    const cache = await caches.open(CACHE);
    /* 单个资源失败不阻断安装 */
    await Promise.all(ASSETS.map(async (url) => {
      try {
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        // 忽略：下次访问仍会走 fetch 回填
      }
    }));
    // 不自动 skipWaiting：等用户在应用里确认后再切换版本，避免正在编辑的内容被换掉
  })());
});

self.addEventListener('message', (e) => {
  const data = e.data;
  if (!data) return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'GET_CACHE_NAME') {
    const port = e.ports && e.ports[0];
    if (port) resolveCache().then((name) => port.postMessage({ cache: name }));
    return;
  }
  /* 页面要求刷新预缓存资源：新 SW 接管后，缓存里可能还是旧 SW 给的旧文件，
     这里强制从服务器重抓一遍，完成后回执给页面，页面再重载。 */
  if (data.type === 'REFRESH_ASSETS') {
    const waitFor = e.waitUntil ? e : null;
    const done = refreshAssets().then(async () => {
      const reply = { type: 'ASSETS_REFRESHED', cache: await resolveCache() };
      if (e.source && e.source.postMessage) e.source.postMessage(reply);
      else self.clients.matchAll().then((clients) => {
        clients.forEach((client) => client.postMessage(reply));
      });
    });
    if (waitFor && waitFor.waitUntil) waitFor.waitUntil(done);
  }
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;

  /* 强制刷新通道：?__fresh=... 的请求一律绕过缓存走网络。
     新 SW 激活后用它把缓存里的旧内容换成服务器上的最新版本。 */
  if (req.url.indexOf('__fresh=') >= 0) {
    e.respondWith(fetch(req, { cache: 'reload' }).catch(() => new Response('离线', { status: 504 })));
    return;
  }

  // 导航请求：已缓存时先给缓存、后台再更新；首次访问（无缓存）才等待网络
  // 不在这里直接等网络：否则每次启动都会被 HTML 的网络往返阻塞。
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(await resolveCache());
      const cached = await cache.match('./index.html') || await cache.match('./');
      const network = fetch(req).then((res) => {
        if (!res || !res.ok) return res;
        const copy = res.clone();
        // 网络刷新不能阻塞缓存响应；waitUntil 保证写回在 SW 结束前完成
        return cache.put('./index.html', copy).then(() => res, () => res);
      }).catch(() => null);
      if (cached) {
        e.waitUntil(network);
        return cached;
      }
      const res = await network;
      return res || new Response('离线且没有缓存', { status: 504, statusText: 'Offline' });
    })());
    return;
  }

  // 静态资源：先给缓存、后台再更新（stale-while-revalidate）
  // 网络优先会让每次启动都要等网络往返；离线时更是先失败再回落缓存，首屏明显变慢。
  e.respondWith(
    resolveCache().then((name) => caches.open(name)).then(async (cache) => {
      const cached = await cache.match(req);
      const network = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          // 用 waitUntil 保住这次写入：否则 SW 在 put 完成前被终止，缓存就白更新了
          e.waitUntil(cache.put(req, copy));
        }
        return res;
      }).catch(() => null);
      if (cached) { e.waitUntil(network); return cached; }
      const res = await network;
      return res || new Response('离线且没有缓存', { status: 504, statusText: 'Offline' });
    })
  );
});
