/* ══════════════════════════════════════════════════════════════
   Wow 娱乐小站 · Service Worker（离线可玩）
   ──────────────────────────────────────────────────────────────
   策略：
     · 页面导航（HTML）：网络优先，断网/超时回退缓存 → 离线也能打开游戏页
     · 版本化静态资源（带 ?v=）：缓存优先（URL 变 = 版本变，天然失效）
     · 其余同源 GET：先回缓存、后台更新（stale-while-revalidate）
     · 云请求（/.cloud/）一律直连，绝不缓存（排行榜 / 云存档要实时）
   版本：跟随 hugo.toml 的 assetVer —— 注册时以 ?v= 传入，
         SW 里从自己的 URL 读出来拼缓存名；发新版 = 新 URL = 自动换缓存。
   注意：本文件按 /*.js 规则被强缓存，因此**必须**带 ?v= 引用（见 head.html）。
   ══════════════════════════════════════════════════════════════ */
'use strict';

/* 从注册 URL（/sw.js?v=xxx）里取版本号，取不到就用时间戳兜底 */
var VER = (self.location.search.split('v=')[1] || 'dev').split('&')[0];
var SW_VERSION = 'sw-' + VER;
var CACHE = 'wow-' + SW_VERSION;

/* 导航请求的上限：主站（*.pages.dev）是 Cloudflare 的共享域名，国内偶发十几秒
   才回包，不设上限就会对着白屏一直转。超过这个时间就用缓存那版先打开。 */
var NAV_TIMEOUT_MS = 10000;

/* 页面里的 JS / CSS 都是带 ?v=<assetVer> 引用的（配合 _headers 的一年强缓存），
   预缓存必须用同样带版本号的 URL —— 否则 caches.match('/runner.js?v=xx')
   匹配不到预缓存的 '/runner.js'，断网时脚本全取不到，页面打开却玩不了。
   发新版 = assetVer 变 = 新注册 URL = 新缓存名，旧缓存整体作废，不会串版本。 */
function ver(p) {
  return /\.(js|css)$/.test(p) ? p + '?v=' + VER : p;
}

/* 预缓存核心清单：几个小游戏离线可玩所需的最小集合 */
var PRECACHE = [
  '/', '/games/', '/minesweeper/', '/runner/', '/account/', '/tictactoe/', '/snake/', '/2048/', '/woodfish/',
  '/privacy/', '/terms/', '/disclaimer/', '/dmca/', '/cookies/', '/wallpapers/', '/settings/', '/tools/',
  '/site.css', '/theme.js', '/minesweeper.js', '/minesweeper.css', '/msrank.js',
  '/tictactoe.js', '/tictactoe.css',
  '/snake.js', '/snake.css', '/grank.js', '/grank.css', '/me.js',
  '/2048.js', '/2048.css', '/stats.js',
  '/woodfish.js', '/woodfish.css', '/wfrank.js', '/woodfish-hit.wav',
  '/runner.js', '/runner.css', '/skins.js', '/shop.js', '/shop.css',
  '/ach.js', '/ach.css', '/gameach.js', '/rank.js', '/rank.css', '/cloud.js',
  '/account.js', '/account.css', '/age-gate.js', '/age-gate.css',
  '/net-status.js', '/score-queue.js', '/share-card.js', '/vendor/qrcode.js',
  '/tapfx.js', '/meplus.js', '/wallpapers.js', '/settings.js',
  '/haptics.js', '/pwa.js', '/i18n.js', '/lastplay.js', '/wp-detail.js', '/tools.js',
  '/vendor/workbuddy-cloud-sdk.global.js',
  '/site.webmanifest',
  '/img/qiaolezi-alt.webp', '/img/qiaolezi.webp',
  '/img/sprite-bottle.webp',
  '/favicon.ico', '/icon-192.png', '/icon-512.png', '/icon-512-maskable.png'
].map(ver);

/* 版本化资源（带 ?v= 引用的）走缓存优先；判断依据：URL 带 v= 参数 */
function isVersioned(url) {
  return /[?&]v=/.test(url.search);
}

/* 首次访问就超时（缓存里还没有这个页面）：给一张说明页，别把人留在白屏上。
   重试按钮就是重新导航当前地址；中英双语，省掉语言判断。 */
function slowPage() {
  var html = '<!doctype html><meta charset="utf-8">'
    + '<title>网络较慢 / Slow network</title>'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<div style="font:16px/1.7 system-ui,-apple-system,sans-serif;padding:36px 22px;text-align:center">'
    + '<p style="font-size:17px;margin:0 0 6px">网络较慢，页面没能加载。</p>'
    + '<p style="color:#6b7280;margin:0 0 22px">Slow network. The page could not be loaded.</p>'
    + '<p style="margin:0"><a href="" style="display:inline-block;padding:10px 22px;'
    + 'border-radius:10px;background:#0a84ff;color:#fff;text-decoration:none">重试 / Retry</a></p>'
    + '</div>';
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

/* 最近一次页面导航是不是靠缓存兜住的（= 真的没网）。
   navigator.onLine 在「有网卡但没连通」以及部分浏览器下会误报在线，
   页面可以发消息来问 SW 一句实话（见 net-status.js）。
   lastNavSlow 单独区分「网络慢、超时退回缓存」和「真的断网」：
   前者提示网络慢，后者才提示离线。 */
var lastNavOffline = false;
var lastNavSlow = false;

self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d.type === 'net:probe' && e.ports && e.ports[0]) {
    e.ports[0].postMessage({ offline: lastNavOffline, slow: lastNavSlow });
  }
});

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      /* 逐个加缓存，单个 404 不拖垮整体（比如某页暂时改名） */
      return Promise.all(PRECACHE.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k !== CACHE ? caches.delete(k) : null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // 只管同源
  if (url.pathname.indexOf('/.cloud') === 0) return;    // 云网关直连，绝不缓存
  if (url.pathname.indexOf('/api/') === 0) return;      // 成绩 API（D1）直连：榜单必须实时，缓存住就永远看不到新成绩
  if (url.pathname === '/.ip') return;                  // IP 属地端点直连（按访客实时判定，不缓存）
  if (url.pathname === '/server.js') return;            // 镜像自用文件，无意义
  /* 工具页的运行环境与模型（.wasm / .ort，合计约 25 MB）交给浏览器 HTTP 缓存，
     不进 Cache API：这些文件太大，塞进 SW 缓存会挤占离线包的配额。 */
  if (url.pathname.indexOf('/tools/upscale/') === 0) return;

  /* ① 页面导航：网络优先，失败或超时回退缓存（离线可玩的关键）
     主站慢的时候不能让访客对着白屏等到浏览器自己放弃：10 秒还没回包，
     就先用缓存那版打开，下次导航再取新的。 */
  if (req.mode === 'navigate' ||
      (req.headers.get('accept') || '').indexOf('text/html') !== -1) {
    e.respondWith((function () {
      var ac = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = 0;
      var timedOut = false;
      if (ac) timer = setTimeout(function () { timedOut = true; ac.abort(); }, NAV_TIMEOUT_MS);
      return fetch(req, ac ? { signal: ac.signal } : undefined).then(function (res) {
        if (timer) clearTimeout(timer);
        lastNavOffline = false;
        lastNavSlow = false;
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
        return res;
      }).catch(function () {
        if (timer) clearTimeout(timer);
        /* 断网和「网络太慢被中止」在这里是同一个分支：都靠缓存撑 */
        lastNavOffline = true;
        lastNavSlow = timedOut;
        return caches.match(req, { ignoreSearch: true }).then(function (r) {
          return r || caches.match('/');
        }).then(function (r) {
          return r || slowPage();
        });
      });
    })());
    return;
  }

  /* 版本化静态资源：缓存优先（URL 带 ?v=，内容不可变）；
     预缓存里存的就是带版本的 URL，断网时能直接命中。 */
  if (isVersioned(url)) {
    e.respondWith(
      caches.match(req).then(function (r) {
        return r || fetch(req).then(function (res) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
          return res;
        });
      }).catch(function () { return caches.match(req, { ignoreSearch: true }); })
    );
    return;
  }

  /* ③ 其余同源 GET：先回缓存、后台更新 */
  e.respondWith(
    caches.match(req).then(function (cached) {
      var net = fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return cached; });
      return cached || net;
    })
  );
});
