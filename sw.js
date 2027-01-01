// Service Worker：预缓存应用外壳，离线可用
// 缓存版本：安装时从 js/util.js 解析应用版本号，并与资源指纹一起派生缓存名。
//   这样「应用版本号」与「缓存」永远不会脱节：
//     · 改了 App.VERSION         → 缓存名变 → 用户拿到新版本
//     · 改了 JS/CSS 但忘了改版本号 → 资源指纹变 → 缓存名同样变 → 用户照样拿到新资源
//   （旧的 v1..v14 手动版本号已由这段自动派生取代）
// 版本历史：
//   v17 运行期缓存只读（去掉导航/静态回写，杜绝「新 HTML + 旧 JS」版本混合白屏）；
//       activate 先接管页面再清理旧缓存；激活时校验缓存完整性；
//       无缓存导航 8 秒超时返回可读兜底页；注册 URL 带版本（sw.js?v=），SW 精确自识别缓存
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
/* 本 SW 自己的版本号：注册 URL 带版本（sw.js?v=x.y.z），页面用运行中的
   App.VERSION 注册，因此这里解析出的版本与页面一致。SW 被浏览器回收重启后，
   全局变量丢失，靠它从已有缓存里精确找回「自己那一版」的缓存，
   避免在「新版本已装好但尚未接管」期间误用别的版本的缓存（版本混合）。 */
function ownVersion() {
  try {
    const url = (self.serviceWorker && self.serviceWorker.scriptURL) || '';
    const m = url.match(/[?&]v=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch (err) {
    return null;
  }
}

async function resolveCache() {
  if (CACHE) return CACHE;
  try {
    const keys = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== PENDING);
    const version = ownVersion();
    let candidates = version
      ? keys.filter((k) => k.indexOf(PREFIX + version + '-') === 0)
      : keys;
    /* 自己版本的缓存不在了（例如被外部清理）：退回全量扫描 */
    if (!candidates.length) candidates = keys;
    let best = null;
    let bestScore = -1;
    /* 只在候选里挑：新旧两份缓存并存（新版本已装好但尚未接管）时，
       若遍历全部缓存，两份条目数相同就会先遇到旧的那份，随后 activate 把新缓存删掉 */
    for (const key of candidates) {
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
    /* 先接管：接管后页面请求立即由「本版缓存」完整服务。
       删除旧缓存放最后 —— 接管前删缓存会把仍由旧 SW 服务的页面资源抽走
       （请求瞬间变缓存未命中 → 走网络 → 慢网/离线时挂起甚至白屏）。 */
    await self.clients.claim();

    /* 激活时校验本版缓存完整性：条目数不足说明预缓存不完整（安装时部分失败），
       重新从服务器预缓存一遍，避免「已安装但缓存为空」的启动事故。 */
    const current = await resolveCache();
    let stale = false;
    try {
      const cache = await caches.open(current);
      const count = (await cache.keys()).length;
      if (count < ASSETS.length) stale = true;
      /* 用户点了「稍后」后冷启动：新 worker 是在没有页面配合的情况下接管的，
         它安装时预缓存的文件被仍在接管的旧 worker 拦成了旧版本（见 pwa.applyUpdate 的说明），
         没人会再发 REFRESH_ASSETS —— 这里自己核对缓存里的版本号，不对就刷一遍。 */
      const own = ownVersion();
      if (own) {
        const cachedUtil = await cache.match('./js/util.js');
        const text = cachedUtil ? await cachedUtil.text() : '';
        const m = text.match(/App\.VERSION\s*=\s*'([^']*)'/);
        if (!m || m[1] !== own) stale = true;
      }
    } catch (err) {
      stale = true;
    }
    if (stale) await refreshAssets();

    /* 全部就绪后再清理旧版本缓存：逐个删除并忽略失败，单个失败不影响激活。
       不能无限期挂着，否则旧版本资源会一直占着磁盘。 */
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== current).map((k) => caches.delete(k).catch(() => false)));
    } catch (err) {
      // 清理失败不影响激活：新缓存仍可用，旧缓存下次再清
    }
  })());
});

/* 强制从服务器刷新全部预缓存资源，缓存键仍是原始 URL。
   返回刷新失败的资源列表：页面据此决定能否安全重载（半新半旧的缓存会白屏）。 */
async function refreshAssets() {
  const failed = [];
  try {
    const cache = await caches.open(await resolveCache());
    await Promise.all(ASSETS.map(async (url) => {
      try {
        const freshUrl = url + (url.includes('?') ? '&' : '?') + '__fresh=' + Date.now();
        const response = await fetch(new Request(freshUrl, { cache: 'reload' }));
        if (!response || !response.ok) {
          failed.push(url);
          return;
        }
        await cache.put(new Request(url), response.clone());
      } catch (err) {
        // 单个资源失败不影响其它资源，但要如实报告
        failed.push(url);
      }
    }));
  } catch (err) {
    // 连缓存都打不开：整体视为失败
    failed.push('*');
  }
  return failed;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    /* 版本号与指纹并行读取：两者都只依赖网络，串行会让安装慢一倍 */
    const [version, fingerprint] = await Promise.all([readAppVersion(), fingerprintAssets()]);
    CACHE = PREFIX + version + '-' + fingerprint;
    if (version === 'unknown') {
      console.warn('[sw] 未能从 js/util.js 解析出应用版本号，缓存名将缺少版本段');
    }
    const cache = await caches.open(CACHE);
    /* 单个资源失败不阻断安装 */
    await Promise.all(ASSETS.map(async (url) => {
      try {
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        // 忽略：激活时的完整性校验发现缺条目会重新预缓存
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
     这里强制从服务器重抓一遍，完成后连同失败列表回执给页面，页面据此决定是否重载。 */
  if (data.type === 'REFRESH_ASSETS') {
    const waitFor = e.waitUntil ? e : null;
    const done = refreshAssets().then(async (failed) => {
      const reply = { type: 'ASSETS_REFRESHED', cache: await resolveCache(), failed: failed };
      if (e.source && e.source.postMessage) e.source.postMessage(reply);
      else self.clients.matchAll().then((clients) => {
        clients.forEach((client) => client.postMessage(reply));
      });
    });
    if (waitFor && waitFor.waitUntil) waitFor.waitUntil(done);
  }
});

/* 兜底页：没有缓存且网络挂起/失败时返回一张可读的页面，
   提示用户并保留恢复入口；网络恢复后自动重载。
   不让窗口停在背景色上让用户以为应用坏了。 */
function offlineFallbackPage() {
  const html = [
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>无限画布 · 加载失败</title><style>',
    'html,body{height:100%;margin:0}',
    'body{display:flex;align-items:center;justify-content:center;background:#1C1917;color:#E7E5E4;',
    'font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}',
    '.box{text-align:center;max-width:32em;padding:24px;line-height:1.7}',
    'h1{font-size:20px;margin:0 0 8px}p{font-size:14px;opacity:.75;margin:0 0 20px}',
    'button{padding:10px 28px;border-radius:10px;border:1px solid #7C3AED;background:#7C3AED;color:#fff;',
    'font-size:15px;cursor:pointer}button:hover{filter:brightness(1.1)}',
    '.tip{margin-top:14px;font-size:12px;opacity:.55}',
    '</style></head><body><div class="box">',
    '<h1>加载较慢</h1>',
    '<p>页面打开超时：本地没有可用的离线缓存，网络请求一直没有完成。</p>',
    '<button onclick="location.reload()">重新加载</button>',
    '<div class="tip" id="tip">网络恢复后会自动重试</div>',
    '</div><script>',
    'window.addEventListener("online",function(){var t=document.getElementById("tip");if(t)t.textContent="网络已恢复，正在重新加载…";setTimeout(function(){location.reload()},600)});',
    '</scr' + 'ipt></body></html>'
  ].join('');
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;

  /* 强制刷新通道：?__fresh=... 的请求一律绕过缓存走网络。
     新 SW 激活后用它把缓存里的旧内容换成服务器上的最新版本。 */
  if (req.url.indexOf('__fresh=') >= 0) {
    e.respondWith(fetch(req, { cache: 'reload' }).catch(() => new Response('离线', { status: 504 })));
    return;
  }

  // 导航请求：命中缓存直接返回（运行期缓存只读，绝不回写）。
  // 在这里回写会让旧缓存混进新版本 HTML，形成「新 HTML + 旧 JS」的混合版本，
  // 脚本依赖对不上、报错又不在界面上可见，表现为长时间空白。
  // 版本更新只通过新 worker 安装完成。
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(await resolveCache());
      const cached = await cache.match('./index.html') || await cache.match('./');
      if (cached) {
        return cached;
      }
      // 没有缓存才走网络；挂起超过 8 秒就给兜底页
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 8000);
      });
      try {
        const res = await Promise.race([fetch(req), timeout]);
        clearTimeout(timer);
        if (res) return res;
      } catch (err) {
        clearTimeout(timer);
      }
      return offlineFallbackPage();
    })());
    return;
  }

  // 静态资源：命中缓存直接返回；未命中才走网络，且不回写（运行期缓存只读）。
  // 不做 stale-while-revalidate：后台回写同样会把新文件混进旧缓存。
  e.respondWith(
    resolveCache().then((name) => caches.open(name)).then(async (cache) => {
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        return await fetch(req);
      } catch (err) {
        return new Response('离线且没有缓存', { status: 504, statusText: 'Offline' });
      }
    })
  );
});
