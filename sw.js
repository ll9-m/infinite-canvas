// Service Worker：预缓存应用外壳，离线可用
// 缓存版本号：改动任何被缓存的资源后必须 +1，否则用户会继续用旧缓存
// 版本历史：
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
const CACHE = 'infinite-canvas-pwa-v14';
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

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 单个资源失败不阻断安装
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

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;

  // 导航请求：已缓存时先给缓存、后台再更新；首次访问（无缓存）才等待网络
  // 不在这里直接等网络：否则每次启动都会被 HTML 的网络往返阻塞。
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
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
    caches.open(CACHE).then(async (cache) => {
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
