/* ══════════════════════════════════════════════════════════════
   云服务接入层（Wow 娱乐小站 · 全站共用）
   ──────────────────────────────────────────────────────────────
   · 客户端只在这里初始化一次，其他脚本一律通过 window.WowCloud 调用
     （初始化参数 endpoint / publishableKey 来自开通云服务时返回的
      publicConfig，只有这两个值可以出现在前端代码里）
   · SDK 走站点同源文件 /vendor/workbuddy-cloud-sdk.global.js
     （全站 CSP 是 script-src 'self' 白名单，不用公共 CDN）
   · 所有错误都翻译成中文可读提示：网络失败 / 未登录 / 无权限 /
     域名未绑定 / 表不存在 …… 任何一条都不会静默失败
   · 双域名：云服务端只认「发布域 + 本地回环」，其他域名（Cloudflare
     主站 wow-d9s.pages.dev）自动改走本站同源代理 /.cloud/*，
     由仓库根目录 functions/_middleware.js 改写 Origin 后转发
   ══════════════════════════════════════════════════════════════ */
(function (global) {
  "use strict";

  /* ── publicConfig：开通云服务时返回，前端可安全携带 ── */
  var PUBLIC_CONFIG = {
    endpoint: "https://wow-blog.app.workbuddy.host",
    publishableKey: "wbpk_dGlKhLDrZRLF6YuQQJWWWV_kdS84808B2F9Y1Wq6jVQpWQPvEASGH4c"
  };

  /* ═══════════ 数据面地址选择 ═══════════
     云服务端对 Origin 做精确匹配，白名单 = 发布域 + 本地回环：
       · 发布域 / 本地预览 → 直连（原样使用 publicConfig.endpoint）
       · 其他域名        → 改用 location.origin，让请求变成同源 /.cloud/*
                           再交给 Pages Function 转发（见 functions/_middleware.js）
     这样两个域名都能用云功能，且不需要把任何密钥放到前端。 */
  var API = PUBLIC_CONFIG.endpoint;
  var VIA_PROXY = false;
  (function pickEndpoint() {
    try {
      if (!/^https?:$/.test(location.protocol)) return;         // file:// 等：保持直连
      if (location.origin === PUBLIC_CONFIG.endpoint) return;    // 发布域：直连
      var host = location.hostname;
      var loopback = host === "localhost" || host === "127.0.0.1" ||
                     host === "::1" || host === "[::1]";
      if (loopback) return;                                     // 本地预览：直连
      API = location.origin;                                    // 其余域名：同源代理
      VIA_PROXY = true;
    } catch (e) { /* 拿不到 location 时按直连处理 */ }
  })();
  function publishHost() { return PUBLIC_CONFIG.endpoint.replace(/^https?:\/\//, ""); }

  var TABLE_WALLETS = "runner_wallets";   // 钱包云存档（仅本人可读写）
  var TABLE_SCORES  = "runner_scores";    // 排行榜成绩（所有人可看，仅本人可提交）
  var TABLE_ACH     = "runner_achievements"; // 成就云存档（仅本人可读写；读写逻辑在 /ach.js）
  var NICK_KEY      = "runner-nick";      // 昵称本地缓存（提交成绩用）
  var NICK_MAX      = 16;
  var SYNC_BASE_KEY = "runner-coins-synced"; // 上次成功同步时的金币基线（扣款不被云端吃掉的关键）
  var DEVICE_KEY    = "runner-device-id";    // 本机随机标识：访客成绩上榜后，登录时凭它过户到账号
  var LEADER_PAGE   = 10;                 // 排行榜每页人数
  var LEADER_LIMIT  = 100;                // 榜单总席位 = 10 页 × 10
  var GUEST_RE      = /^访客 ([0-9]{1,4})$/;   // 访客昵称格式（与服务端校验一致；4 位给设备派生编号留空间）
  var AVATAR_KEY    = "runner-avatar";       // 我的头像本地缓存（data URL）
  var AVATAR_SYNC_KEY = "runner-avatar-synced"; // 上次成功同步到云端的头像值（没同步成功就下次补）
  var AVATAR_MAX    = 40960;              // 本机 + D1 上限（与 D1 里 avatar 列的 CHECK 一致，给动图留位）
  var AVATAR_CLOUD_MAX = 16384;           // 旧云 runner_scores.avatar 的列约束，超了这个值别往那儿写
  var AVATAR_MIME   = /^data:image\/(png|jpeg|webp|gif)[;,]/i;   // 只收位图；SVG 可以带脚本，一律不收
  var REGION_KEY    = "runner-region";    // IP 属地会话缓存（sessionStorage：关页面即忘，不当长期追踪用）
  var REGION_MAX    = 32;                 // 属地字符串上限（与 runner_scores.region 的 CHECK 一致）
  /* CF 边缘属地端点（见 functions/_middleware.js）：只返回省级/国家级名称，绝不返回 IP。
     镜像域页面跨域取它（_headers/meta 的 connect-src 已放行本域）；主站同源访问。 */
  var REGION_SRC    = "https://wow-d9s.pages.dev/.ip";

  /* ═══════════ 客户端（只建一次） ═══════════ */
  var client = null;
  var initError = null;

  function build() {
    if (client || initError) return client;
    var sdk = global.WorkBuddyCloud;
    if (!sdk || typeof sdk.createWorkBuddyCloud !== "function") {
      initError = { kind: "sdk-missing", message: "云服务组件未加载", status: 0 };
      return null;
    }
    try {
      client = sdk.createWorkBuddyCloud({
        endpoint: API,
        publishableKey: PUBLIC_CONFIG.publishableKey
      });
    } catch (e) {
      initError = { kind: "init-failed", message: (e && e.message) || "云服务初始化失败", status: 0 };
      client = null;
    }
    return client;
  }

  function auth() { var c = build(); return c ? c.auth : null; }
  function db()   { var c = build(); return c ? c.database : null; }

  /* ═══════════ 错误 → 中文提示 ═══════════ */
  function describe(err) {
    if (!err) return "";
    if (initError) return "云服务组件未加载，请刷新页面重试";
    var kind = err.kind || "", code = err.code || "", status = err.status || 0;

    /* 网关层会直接把错误体回给我们，形如 { error, error_description }——
       既没有 kind 也没有 code，落到最后只会显示「云服务出错了」，
       点多少次都没用。这类错误必须单独认出来。
       最常见的两种：域名没绑定到本应用（403 access_denied）、登录态失效。 */
    var gate = err.error || "";
    var gateDesc = err.error_description || "";
    if (gate === "access_denied" || /origin is not allowed/i.test(gateDesc)) {
      return VIA_PROXY
        ? "本站到云服务的转发未通过校验，请刷新重试；若一直失败可改用 " + publishHost() + " 访问"
        : "当前域名（" + location.host + "）未绑定云服务，请改用 " + publishHost() + " 访问";
    }
    if (gate === "unauthorized" || gate === "invalid_token" || gate === "invalid_grant") {
      return "登录状态已失效，请重新登录";
    }
    /* 代理层的来源校验拒绝：非本站页面发起，或浏览器过旧没带来源信息 */
    if (gate === "forbidden_origin") {
      return "本站的云服务转发拒绝了这次请求，请刷新重试；若一直失败可改用 " + publishHost() + " 访问";
    }
    if (gate === "upstream_unreachable") {
      return "云服务暂时连不上，请稍后重试";
    }
    /* 代理模式下的典型故障：转发函数没生效，请求被静态站点当成不存在的页面，
       拿回来的是 HTML，SDK 解析 JSON 失败。这条要排在通用分支前面，
       否则会被 invalid-request 吃掉、只丢回一句英文原文。 */
    if (VIA_PROXY && /json|parse|unexpected|<!doctype|html/i.test(String(err.message || "") + " " + kind)) {
      return "本站的云服务转发未生效，请刷新重试；若一直失败可改用 " + publishHost() + " 访问";
    }
    if (gateDesc) return String(gateDesc);
    if (gate) return "云服务拒绝了这次请求（" + gate + "）";

    if (kind === "network") {
      return "网络连接失败，请检查网络后重试";
    }
    /* 成绩被服务端校验拦下（触发器 runner_scores_guard 抛的 SQLSTATE WOW01，
       经网关后 code 变成 DATABASE_WOW01）：直接把库里的中文原因原样呈现，
       别退化成一句「云服务出错了」。 */
    if (/WOW01$/.test(String(code)) || /成绩校验未通过|提交太频繁/.test(String(err.message || ""))) {
      return err.message || "这一局的成绩没通过校验，没有上榜";
    }
    if (code === "42P01") return "云端数据表尚未就绪，请稍后再试";
    if (code === "23505") return "已经存在同名记录，换一个昵称试试";
    /* 网关会把 SQLSTATE 前缀成 DATABASE_42501（不是裸 "42501"），此前匹配不上
       就把英文原文「permission denied for table …」直接甩到界面上了（2026-10-06 修）。
       这是读权限问题：对访客说「请重新登录」没用（本来就没登录），
       统一给一句可操作的中性提示。 */
    if (/42501$/.test(String(code)) || /permission denied/i.test(String(err.message || ""))) {
      return "这一步没有权限，可能是登录状态过期，请刷新页面或重新登录试试";
    }
    if (kind === "unauthenticated") return "登录状态已过期，请重新登录";
    if (kind === "permission-denied") {
      /* 网关层的 403 多半是「当前域名没绑定到这个应用」 */
      return VIA_PROXY
        ? "云服务拒绝了本站的转发请求，请刷新重试；若一直失败可改用 " + publishHost() + " 访问"
        : "当前域名未绑定云服务（" + location.host + "），请在 " + publishHost() + " 下使用云存档与排行榜";
    }
    if (kind === "rate-limited") return "操作太频繁，请稍后再试";
    if (kind === "backend-unavailable") return "云服务暂时不可用，请稍后重试";
    if (kind === "invalid-request") return err.message || "请求参数有误";
    if (kind === "not-found") return "没有找到对应数据";
    return err.message || "云服务出错了，请稍后重试";
  }

  function envUnavailable() {
    if (build()) return null;
    return { kind: initError ? initError.kind : "sdk-missing", message: describe(null), status: 0 };
  }

  /* ═══════════ 会话 ═══════════ */
  var sessionCache = null;      // undefined = 未查过/上次查询失败，null = 确认未登录，对象 = 已登录
  function currentSession(force) {
    var a = auth();
    if (!a) return Promise.resolve({ data: null, error: envUnavailable() });
    if (!force && sessionCache !== undefined) return Promise.resolve({ data: sessionCache, error: null });
    return a.getSession().then(function (r) {
      if (r && r.error) {
        /* ⚠️ 只有「确定没登录」才能缓存成 null。网络抖动/后端暂时不可用导致的
           查询失败绝不能缓存成未登录——否则一次抖动就把已登录状态打成
           「未登录」，而且本页再也不恢复（成绩上传、云存档全部静默失效）。 */
        var k = (r.error && r.error.kind) || "";
        sessionCache = (k === "unauthenticated") ? null : undefined;
        return r;
      }
      sessionCache = (r && r.data) || null;
      return r;
    });
  }
  function clearSessionCache() { sessionCache = undefined; }
  function user() { return sessionCache ? sessionCache.user : null; }
  function userId() { var u = user(); return u ? u.id : null; }

  function onAuthChange(cb) {
    var a = auth();
    if (!a || typeof a.onAuthStateChange !== "function") return function () {};
    return a.onAuthStateChange(function (event, session) {
      sessionCache = session || null;
      try { cb(event, session); } catch (e) {}
    });
  }

  function signOut() {
    var a = auth();
    if (!a) return Promise.resolve({ data: null, error: envUnavailable() });
    clearSessionCache();
    return a.signOut();
  }

  /* ═══════════ 昵称（提交成绩用） ═══════════ */
  function nick() {
    try { return (localStorage.getItem(NICK_KEY) || "").trim(); } catch (e) { return ""; }
  }
  function setNick(v) {
    var n = String(v == null ? "" : v).trim().slice(0, NICK_MAX);
    try { if (n) localStorage.setItem(NICK_KEY, n); else localStorage.removeItem(NICK_KEY); } catch (e) {}
    return n;
  }
  /* 昵称默认值：本地没设过就用邮箱前缀，再兜底「无名火柴人」 */
  function nickOrDefault() {
    var n = nick();
    if (n) return n;
    var u = user();
    if (u && u.email) return String(u.email).split("@")[0].slice(0, NICK_MAX);
    return "无名火柴人";
  }

  /* ═══════════ 钱包云存档 ═══════════ */
  function walletPull() {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    return d.from(TABLE_WALLETS).select("coins, owned, skin, coin_skin, owner_name, updated_at").maybeSingle();
  }

  function walletPush(payload) {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    var row = {
      coins: Math.max(0, Math.floor(Number(payload.coins) || 0)),
      owned: payload.owned || [],
      skin: payload.skin || null,
      coin_skin: payload.coinSkin || null,
      owner_name: (payload.ownerName || "").slice(0, NICK_MAX) || null,
      updated_at: new Date().toISOString()
    };
    /* owner_id 交给数据库的 DEFAULT auth.uid() 填，前端永远不发送 */
    return d.from(TABLE_WALLETS).upsert(row, { onConflict: "owner_id" })
      .select("coins, owned, skin, coin_skin, owner_name, updated_at");
  }

  /* ── IP 属地 ──
     排行榜展示「IP 属地」用：CF 边缘根据来源 IP 判到省级（国内）/ 国家（海外），
     客户端拿不到 IP 本身，也没有任何 IP 出库。取不到（超时/被拦/离线）就静默跳过，
     成绩照常提交、榜上少一个属地小字而已。
     实时检测（2026-10-06）：属地缓存上记着「是哪台设备、什么时候取的」——
     · 换了设备（device_id 变了）→ 立刻重取并覆盖；
     · 页面切回前台且距上次成功刷新超过 5 分钟 → 再取一次；
     · 取到的属地和缓存不同 → 广播 cloud:region，界面上的属地立即跟着变。 */
  var REGION_DEV_KEY = "runner-region-dev";
  var REGION_RECHECK_MS = 5 * 60 * 1000;     // 回到前台时至少隔 5 分钟才再发请求

  function regionGet() {
    try { return sessionStorage.getItem(REGION_KEY) || ""; } catch (e) { return ""; }
  }
  function regionStore(v) {
    var s = String(v || "").slice(0, REGION_MAX);
    if (s) {
      try { sessionStorage.setItem(REGION_KEY, s); } catch (e) {}
      try { sessionStorage.setItem(REGION_DEV_KEY, deviceId() || ""); } catch (e) {}
    }
    return s;
  }
  function regionDevice() {
    try { return sessionStorage.getItem(REGION_DEV_KEY) || ""; } catch (e) { return ""; }
  }
  function regionFetch(force) {
    var hit = regionGet();
    if (hit && !force) return Promise.resolve({ data: hit, error: null });
    if (typeof global.fetch !== "function") return Promise.resolve({ data: null, error: null });
    return fetch(REGION_SRC, {
      /* 属地探测只是锦上添花：5 秒不回来就按「没有属地」处理，不影响提交成绩 */
      signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
        ? AbortSignal.timeout(5000) : undefined
    }).then(function (r) {
      if (!r.ok) return { data: null, error: null };
      return r.json().then(function (v) {
        return { data: regionStore(v && v.region), error: null };
      });
    }).catch(function () { return { data: null, error: null }; });
  }
  /* 实时刷新：只在取到的属地真的变了时广播（界面重画 + 提交口径更新） */
  var regionLastFetchAt = 0;
  function regionRefresh() {
    if (typeof global.fetch !== "function") return Promise.resolve(null);
    var before = regionGet();
    return fetch(REGION_SRC, {
      signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
        ? AbortSignal.timeout(5000) : undefined
    }).then(function (r) {
      if (!r.ok) return null;
      return r.json().then(function (v) {
        var val = String((v && v.region) || "").slice(0, REGION_MAX);
        regionLastFetchAt = Date.now();
        if (val && val !== before) {
          regionStore(val);
          try { global.document.dispatchEvent(new CustomEvent("cloud:region", { detail: { region: val } })); } catch (e) {}
          return val;
        }
        return null;
      });
    }).catch(function () { return null; });
  }
  function regionLive() {
    try {
      var hit = regionGet();
      var dev = regionDevice();
      var devNow = deviceId() || "";
      if (!hit || (dev && dev !== devNow)) { regionRefresh(); }
    } catch (e) {}
    if (global.document && global.document.addEventListener) {
      global.document.addEventListener("visibilitychange", function () {
        if (global.document.visibilityState !== "visible") return;
        if (Date.now() - regionLastFetchAt < REGION_RECHECK_MS) return;
        regionRefresh();
      });
    }
  }

  /* ═══════════ 排行榜 ═══════════ */
  function scoreTop(limit) {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    /* 只取展示需要的字段：owner_id / device_id 这类身份标识不下发给所有访客。
       avatar 是「公开的脸」、region 是「公开的属地」，和昵称一样属于展示信息，照发不误。 */
    return d.from(TABLE_SCORES)
      .select("nickname, avatar, region, score, coins, distance, created_at")
      .order("score", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(limit || LEADER_LIMIT);
  }

  function scoreMine(limit) {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    var u = user();
    if (!u) return Promise.resolve({ data: [], error: null });
    /* 按本人身份过滤；RLS 保证也读不到别人的行 */
    return d.from(TABLE_SCORES)
      .select("nickname, score, coins, distance, created_at")
      .eq("owner_id", u.id)
      .order("score", { ascending: false })
      .limit(limit || 5);
  }

  /* 比我分高的人头数 → 名次 = 该数 + 1 */
  function scoreRankAbove(score) {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    return d.from(TABLE_SCORES).select("id", { count: "exact", head: true }).gt("score", score);
  }

  /* 上榜门槛：第 LEADER_LIMIT 名的分数（榜单外提示「还差几分」用）。
     只取 score 一列、按名次取满一页，最后一行就是门槛分；
     榜上不足一页时 data 为 null（此时人人都在榜内，用不上门槛）。 */
  function scoreCutoff() {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    return d.from(TABLE_SCORES)
      .select("score")
      .order("score", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(LEADER_LIMIT)
      .then(function (rows) {
        var list = rows && rows.data;
        if (!list || !list.length) return { data: null, error: (rows && rows.error) || null };
        return { data: Number(list[list.length - 1].score) || 0, error: null };
      });
  }

  /* ── 成绩被服务端校验拦下 ──
     触发器 runner_scores_guard 以 SQLSTATE 'WOW01' 抛错，网关会把它包装成
     code = "DATABASE_WOW01"（message 是库里的中文原因）。这类错误意味着
     「这组数据本身不成立」，重传一万次也过不去 —— 调用方必须放弃暂存重试，
     否则会无限补传同一条脏数据。所以这里用「后缀匹配 + message 兜底」，
     两种形态（网关加前缀 / 直接透传）都能认出来。 */
  function isScoreReject(err) {
    if (!err) return false;
    if (/WOW01$/.test(String(err.code || ""))) return true;
    return /成绩校验未通过|提交太频繁/.test(String(err.message || ""));
  }

  /* 进行中锁（2026-10-21）：网络慢时防止上一笔还没回来又发第二笔（双击 / 重试风暴）。
     在飞的提交直接返回 skipped，调用方按「没超榜」处理；结束即解锁。 */
  var submitInflight = false;
  function scoreSubmit(entry) {
    if (submitInflight) {
      return Promise.resolve({ data: null, error: null, skipped: true, busy: true });
    }
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    submitInflight = true;
    /* 属地缓存为空时先补取一次（最多等 2 秒）：
       以前只读缓存，缓存没取到这一局就永久没有属地，榜单上那一行只剩昵称。
       拉不到也不拦提交，2 秒后照常写库。 */
    var ready = regionGet()
      ? Promise.resolve(null)
      : Promise.race([
          regionFetch(true)["catch"](function () { return null; }),
          new Promise(function (r) { global.setTimeout(r, 2000); })
        ]);
    return ready.then(function () { return scoreSubmitGo(entry); })
      ["finally"](function () { submitInflight = false; });
  }

  function scoreSubmitGo(entry) {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    var guest = !user();
    var row = {
      nickname: String(entry.nickname || nickOrDefault()).trim().slice(0, NICK_MAX) || "无名火柴人",
      score: Math.max(0, Math.floor(Number(entry.score) || 0)),
      coins: Math.max(0, Math.floor(Number(entry.coins) || 0)),
      distance: Math.max(0, Math.floor(Number(entry.distance) || 0))
    };
    /* 本局用时（毫秒）＝服务端校验成绩的物理凭证。
       老客户端（页面缓存了旧脚本）不传这个字段时，服务端会降级成宽松校验
       （距离上限收紧到 2000 米）而不是直接拒收，玩家不会白跑一局。 */
    var durMs = Math.round(Number(entry.durationMs) || 0);
    if (durMs > 0) row.duration_ms = durMs;
    /* 头像快照：登录玩家每局带上当前头像，榜上这一行才有脸（调用方没传就用本机缓存的那张）。
       访客没有账号，自然也没有头像。数据本身不合法（太长 / 不是图片）就干脆不带，
       别让一张坏图把整局成绩连坐拒收。 */
    if (!guest) {
      var av = entry.avatar ? String(entry.avatar) : avatarGet();
      /* 旧云这张表的列约束还是 16KB：动图放不下就不带，别让一张图把整局成绩连坐拒收。
         D1 榜单那条链路（msrank / wfrank）不受这个限制，40KB 动图照常上榜。 */
      if (av && av.length <= AVATAR_CLOUD_MAX && AVATAR_MIME.test(av)) row.avatar = av;
    }
    /* IP 属地：提前在初始化时预取、此处只读缓存，绝不阻塞提交。
       没取到（离线 / 超时 / 旧浏览器）就不带这个字段，榜上该行不显示属地。 */
    var rg = regionGet();
    if (rg && rg.length <= REGION_MAX) row.region = rg;
    /* 访客模式：未登录也能上传，但昵称必须是「访客 N」——
       服务端 RLS 只放行这种名字（匿名身份其余一律 403），客户端不落本地昵称。
       同时带上本机 device_id：之后登录时可以凭它把这些访客行过户到账号名下。 */
    if (guest) {
      if (!GUEST_RE.test(row.nickname)) {
        return Promise.resolve({
          data: null,
          error: { kind: "invalid-request", message: "访客昵称必须为「访客 数字」格式", status: 0 }
        });
      }
      row.device_id = deviceId();
    } else {
      setNick(row.nickname);
    }
    /* 只保留最高记录（2026-10-06 起）：先查这个昵称在榜上的最好成绩，
       新分没超过就不写库 —— 榜上与库里都只留每个人的最好一条（扫雷榜同款规则）。 */
    return d.from(TABLE_SCORES).select("score")
      .eq("nickname", row.nickname)
      .order("score", { ascending: false })
      .limit(1)
      .then(function (r) {
        var best = r && r.data && r.data[0];
        if (best && Number(best.score) >= row.score) {
          return { data: null, error: null, skipped: true };
        }
        return d.from(TABLE_SCORES).insert(row)
          .select("nickname, score, coins, distance, created_at");
      })
      .then(function (r) {
        if (r && r.error && isScoreReject(r.error)) r.error.permanent = true;
        return r;
      });
  }

  /* ── 本机设备标识 ──
     访客成绩过户的凭证：未登录上传时悄悄带上，登录后用同一标识把
     「访客 N」行改成自己的（owner_id + 昵称），榜单上就不再留访客条目。
     随机生成一次、永久存在 localStorage；拿不到存储时返回 null（只是无法过户）。 */
  function deviceId() {
    try {
      var id = localStorage.getItem(DEVICE_KEY);
      if (id) return id;
      var bytes = new Uint8Array(16);
      (global.crypto && crypto.getRandomValues) ? crypto.getRandomValues(bytes)
        : (function () { for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256); })();
      var hex = "";
      for (var j = 0; j < 16; j++) hex += (bytes[j] + 0x100).toString(16).slice(1);
      id = hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
      localStorage.setItem(DEVICE_KEY, id);
      return id;
    } catch (e) { return null; }
  }

  /* ── 访客成绩过户 ──
     登录后调用：把本机（device_id 匹配）仍在榜的「访客 N」行改成本人所有。
     rename = true 时昵称一并改成账号昵称（榜单上彻底不留访客痕迹）；
     昵称已被别人占用时保持「访客 N」不变（只换归属，避免制造重名）。
     幂等：过户后这些行的 device_id 被清空，重复调用不会再命中。

     ⚠️ 必须走服务端函数 claim_guest_scores：直接 UPDATE 的旧策略只校验
     「是访客行」，任何登录账号都能把别人的访客成绩过户走（越权刷榜）。
     函数内以 auth.uid() 为准，并要求设备号与本机一致。 */
  function claimGuestScores(rename) {
    var u = user();
    if (!u) return Promise.resolve({ data: 0, error: null });
    var c = build();
    if (!c) return Promise.resolve({ data: 0, error: envUnavailable() });
    var did = deviceId();
    if (!did) return Promise.resolve({ data: 0, error: null });
    return c.auth.getAccessToken().then(function (tok) {
      if (!tok) return { data: 0, error: { kind: "unauthenticated", message: "登录态已失效，请重新登录", status: 0 } };
      return fetch(API + "/.cloud/database/rest/rpc/claim_guest_scores", {
        method: "POST",
        /* 云接口经主站网关转发：12 秒不回就按网络错误返回，别让按钮一直转 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(12000) : undefined,
        headers: {
          "Content-Type": "application/json",
          "x-wb-webapp-access-key": PUBLIC_CONFIG.publishableKey,
          "Authorization": "Bearer " + tok
        },
        body: JSON.stringify({
          p_device_id: did,
          p_nickname: rename !== false ? nickOrDefault() : null
        })
      }).then(function (r) {
        if (!r.ok) {
          return {
            data: 0,
            error: { kind: r.status === 401 || r.status === 403 ? "unauthenticated" : "unknown",
                     message: "成绩过户失败（HTTP " + r.status + "）", status: r.status }
          };
        }
        return r.json().then(function (v) {
          return { data: typeof v === "number" ? v : 0, error: null };
        });
      }).catch(function (e) {
        return { data: 0, error: { kind: "network", message: "网络异常，稍后重试", status: 0, cause: e } };
      });
    });
  }

  /* ═══════════ 我的头像 ═══════════
     存两份：本地一份（runner-avatar，界面立刻画得出来、离线也在），
     云端一份（runner_scores.avatar）。
     为什么是「压缩小图存进成绩表」而不是丢云存储：
       · 云存储只发短时效签名链接、且只发给登录账号；而排行榜对所有访客开放，读不到；
       · runner_scores 的 avatar 列是公开列，见库即见图，未登录访客也能看到别人的脸。
     图片在客户端就已裁成正方形并压缩（约 2~6KB 的 data URL），不会把库撑肥。
     换头像只刷最新一条成绩的脸（set_my_avatar 里 ORDER BY created_at DESC LIMIT 1）：
     历史行定格「提交当时」的头像，不让整张榜跟着换脸；
     SECURITY DEFINER，只动自己的行、只动 avatar 一列。 */
  function avatarGet() {
    try { return localStorage.getItem(AVATAR_KEY) || ""; } catch (e) { return ""; }
  }
  function avatarWriteLocal(dataUrl) {
    try {
      if (dataUrl) localStorage.setItem(AVATAR_KEY, dataUrl);
      else localStorage.removeItem(AVATAR_KEY);
    } catch (e) {}
    return dataUrl || "";
  }
  /* 同步标记只存一个短指纹（长度 + 尾巴），不用把整张图再存一遍 */
  function avatarMark(dataUrl) {
    try {
      if (dataUrl) localStorage.setItem(AVATAR_SYNC_KEY, dataUrl.length + ":" + dataUrl.slice(-32));
      else localStorage.removeItem(AVATAR_SYNC_KEY);
    } catch (e) {}
  }
  function avatarSyncedAlready(dataUrl) {
    try {
      return (localStorage.getItem(AVATAR_SYNC_KEY) || "") === (dataUrl ? dataUrl.length + ":" + dataUrl.slice(-32) : "");
    } catch (e) { return false; }
  }

  /* 推给云端（null = 卸下头像）：成功后记下同步指纹 */
  function avatarPush(val) {
    var c = build();
    if (!c) return Promise.resolve({ data: null, error: envUnavailable() });
    var v = val ? String(val) : null;
    if (v && (v.length > AVATAR_MAX || !AVATAR_MIME.test(v))) {
      return Promise.resolve({ data: null, error: { kind: "invalid-request", message: "这张图不能当头像（太大或不是图片），换一张试试", status: 0 } });
    }
    /* 动图能存本机、能上 D1 榜，但旧云 runner_scores.avatar 这一列只收 16KB。
       放不下就跳过这次同步（不是失败）：报了错会以为头像没保存成功。 */
    if (v && v.length > AVATAR_CLOUD_MAX) {
      return Promise.resolve({ data: null, error: null, skipped: true, reason: "cloud_column_too_small" });
    }
    return c.auth.getAccessToken().then(function (tok) {
      if (!tok) return { data: null, error: { kind: "unauthenticated", message: "登录状态已失效，请重新登录", status: 0 } };
      return fetch(API + "/.cloud/database/rest/rpc/set_my_avatar", {
        method: "POST",
        /* 云接口经主站网关转发：12 秒不回就按网络错误返回，别让按钮一直转 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(12000) : undefined,
        headers: {
          "Content-Type": "application/json",
          "x-wb-webapp-access-key": PUBLIC_CONFIG.publishableKey,
          "Authorization": "Bearer " + tok
        },
        body: JSON.stringify({ p_avatar: v })
      }).then(function (r) {
        if (!r.ok) {
          return {
            data: null,
            error: { kind: r.status === 401 || r.status === 403 ? "unauthenticated" : "unknown",
                     message: "头像没能同步到云端（HTTP " + r.status + "）", status: r.status }
          };
        }
        return r.json().then(function (n) {
          avatarMark(v || "");
          return { data: typeof n === "number" ? n : 0, error: null };
        });
      }).catch(function (e) {
        return { data: null, error: { kind: "network", message: "网络异常，头像稍后自动重试", status: 0, cause: e } };
      });
    });
  }

  /* 取「我的头像」：本人最新一条带头像的成绩行（换设备登录后把脸捡回来） */
  function myAvatar() {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    var u = user();
    if (!u) return Promise.resolve({ data: null, error: null });
    return d.from(TABLE_SCORES)
      .select("avatar")
      .eq("owner_id", u.id)
      .order("created_at", { ascending: false })
      .limit(20)
      .then(function (r) {
        if (r.error) return { data: null, error: r.error };
        var rows = r.data || [];
        for (var i = 0; i < rows.length; i++) if (rows[i] && rows[i].avatar) return { data: rows[i].avatar, error: null };
        return { data: null, error: null };
      });
  }

  /* 设置 / 更换 / 卸下头像：本地先落，云端尽力而为（失败下次自动补） */
  function avatarSet(dataUrl) {
    var v = avatarWriteLocal(dataUrl ? String(dataUrl) : "");
    if (!user()) return Promise.resolve({ data: null, error: null, localOnly: true });
    return avatarPush(v || null);
  }

  /* 登录后补同步：本地有脸、但和云端上次同步的不一样 → 推一次 */
  function avatarSync() {
    var local = avatarGet();
    if (!user()) return Promise.resolve({ ok: false, needLogin: true });
    if (avatarSyncedAlready(local)) return Promise.resolve({ ok: true, skipped: true });
    return avatarPush(local || null).then(function (r) {
      return r.error ? { ok: false, error: r.error } : { ok: true };
    });
  }

  /* 本机没存过脸而云端有 → 捡回来（换设备 / 清过缓存） */
  function avatarRestore() {
    if (avatarGet() || !user()) return Promise.resolve({ ok: false, skipped: true });
    return myAvatar().then(function (r) {
      if (r.data) { avatarWriteLocal(r.data); return { ok: true, data: r.data }; }
      return { ok: false };
    });
  }

  function notifyAvatar() {
    try { global.document.dispatchEvent(new CustomEvent("cloud:avatar", { detail: { avatar: avatarGet() } })); } catch (e) {}
  }

  /* 登录 / 登出时自动对齐一次头像（登出只是不再上云，本机的脸留着） */
  function bindAvatarAutoSync() {
    if (bindAvatarAutoSync.bound) return;
    bindAvatarAutoSync.bound = true;
    onAuthChange(function () {
      if (!user()) return;
      avatarRestore().then(function (r) {
        if (r.ok) notifyAvatar();
        return avatarSync();
      }).then(function () { notifyAvatar(); });
    });
  }

  /* ── 重名校验 ──
     排行榜上不允许出现两个同名的人：查「同昵称、但不是本人」的行。
     访客行（owner_id = anon）与登录账号互相也算重名。 */
  function scoreNameTaken(nickname) {
    var d = db();
    if (!d) return Promise.resolve({ data: null, error: envUnavailable() });
    /* owner_id 对 anon/authenticated 都没有 SELECT 权限（2026-10-21 实测 42501），
       之前查它会整条失败，而调用方只看 r.data，等于查重一直静默失效。
       改为只查 nickname（两个身份都有该列权限）：要改的名字就是当前名字时
       直接视为未占用——名字唯一的前提下，榜上与当前同名的行只会是自己那条。 */
    var want = String(nickname || "").trim();
    if (!want || want === nickOrDefault()) {
      return Promise.resolve({ data: false, error: null });
    }
    return d.from(TABLE_SCORES)
      .select("nickname")
      .eq("nickname", want)
      .limit(1)
      .then(function (r) {
        if (r.error) return r;
        return { data: !!(r.data && r.data.length), error: null };
      });
  }

  /* ── 访客编号（2026-11-29 重做）──
     老实现只有一个异步接口：扫一遍旧云榜上已有的「访客 N」取最小空号。
     两个问题：
       1) 扫雷 / 木鱼 / 棋类榜的 me() 是同步函数，直接把返回的 Promise 丢进
          GUEST_RE.test() 永远为假 → 昵称为空 → 访客的成绩一条都提交不出去。
          这就是「排行榜一直没有排名」的根因。
       2) 旧云 runner_scores 早就空了，「取最小空号」对每个访客都算出 0，
          就算能提交，所有人也会挤进「访客 0」这一个昵称。
     改成按本机设备号派生：同一台设备永远同一个编号，跨会话稳定，也不用联网。
     编号空间 10000，100 台设备撞号概率约 0.5%；真撞了只是两人共用一行，
     不影响任何人的成绩写入。异步接口保留（跑酷榜在用），内部直接复用同步结果。 */
  function guestNameSync() {
    var KEY = "rank-guest-name";
    try {
      var cached = sessionStorage.getItem(KEY);
      if (cached && GUEST_RE.test(cached)) return cached;
    } catch (e) {}
    try {
      var kept = localStorage.getItem(KEY);
      if (kept && GUEST_RE.test(kept)) {
        try { sessionStorage.setItem(KEY, kept); } catch (e) {}
        return kept;
      }
    } catch (e) {}
    var n = 0, dev = deviceId() || "";
    for (var i = 0; i < dev.length; i++) n = (n * 31 + dev.charCodeAt(i)) % 10000;
    var name = "访客 " + n;
    try { sessionStorage.setItem(KEY, name); } catch (e) {}
    try { localStorage.setItem(KEY, name); } catch (e) {}
    return name;
  }

  function guestName() { return Promise.resolve(guestNameSync()); }

  /* ═══════════ 本地钱包 ⇄ 云存档 合并 ═══════════
     owned 取并集；装备优先保留本地这件（前提是合并后确实拥有）。
     金币不能简单取两边最大值 —— 那是「只增不减」规则，赚金币没问题，
     **花钱买皮肤是减少**：买完本地变 200，云端还是旧的 500，
     max() 一合并钱就「回来了」（皮肤却因并集而保留）。修法：
       记录上次成功同步时的金币基线（runner-coins-synced），
       合并值 = 云端值 +（本地值 − 基线），即把本地的增减 delta 叠到云端上。
       赚了 +N、花了 −N 都能正确过账；首次同步没有基线时才退回 max() 采纳云端。
     未登录时完全不碰本地存档，游戏照旧离线可玩。 */
  function syncBase() {
    try {
      var n = parseInt(global.localStorage.getItem(SYNC_BASE_KEY), 10);
      return isNaN(n) ? null : Math.max(0, n);
    } catch (e) { return null; }
  }
  function setSyncBase(n) {
    try {
      if (n === null || n === undefined) global.localStorage.removeItem(SYNC_BASE_KEY);
      else global.localStorage.setItem(SYNC_BASE_KEY, String(Math.max(0, Math.floor(n || 0))));
    } catch (e) {}
  }

  function mergeWallet(local, cloud) {
    var c = cloud || {};
    local = local || { coins: 0, owned: [], skin: null, coinSkin: null };
    var owned = [], i;
    var push = function (list) {
      if (!list || !list.length) return;
      for (var k = 0; k < list.length; k++) {
        if (typeof list[k] === "string" && owned.indexOf(list[k]) < 0) owned.push(list[k]);
      }
    };
    push(local.owned);
    push(c.owned);

    var lc = Math.max(0, Math.floor(Number(local.coins) || 0));
    var cc = Math.max(0, Math.floor(Number(c.coins) || 0));
    var base = syncBase();
    var coins;
    if (c.coins === undefined || c.coins === null) coins = lc;   // 云端还没有存档 → 本地原样保留
    else if (base === null) coins = Math.max(lc, cc);            // 首次同步：采纳两边较大值
    else coins = Math.max(0, cc + (lc - base));                  // 之后：云端 + 本地变动量
    /* ⚠️ 已购清单存的是「带前缀的键」（p:xxx / c:xxx），而 equipped() 给的是裸 id。
       直接 indexOf 永远匹配不上 → 装备永远同步不过去，而且回传时会把云端的
       skin / coin_skin 覆盖成 null（等于每次同步都把装备抹掉）。这里统一补前缀再比对。
       优先级：已购款 > 默认款（price 0 的皮肤不在已购清单里，可能是「从没选过」
       而不是「明确选了它」，所以本地是默认款时应让位给云端的已购款）；
       两边都是已购款时本地优先（本地是刚操作过的那台）。 */
    var sk = global.RunnerSkins;
    var keyOf = function (kind, id) { return (kind === "coin" ? "c:" : "p:") + id; };
    var isDefault = function (kind, id) {
      try {
        var def = sk && sk.get ? sk.get(kind, id) : null;
        return !!def && def.price === 0;
      } catch (e) { return false; }
    };
    var pickEquip = function (kind, mine, theirs) {
      if (mine && owned.indexOf(keyOf(kind, mine)) >= 0) return mine;
      if (theirs && (owned.indexOf(keyOf(kind, theirs)) >= 0 || isDefault(kind, theirs))) return theirs;
      return null;
    };
    return {
      coins: coins,
      owned: owned,
      skin: pickEquip("player", local.skin, c.skin),
      coinSkin: pickEquip("coin", local.coinSkin, c.coin_skin),
      ownerName: nick() || c.owner_name || ""
    };
  }

  function localWallet() {
    var s = global.RunnerSkins;
    if (!s) return null;
    return {
      coins: s.getWallet(),
      owned: s.getOwned(),
      skin: s.equipped("player"),
      coinSkin: s.equipped("coin")
    };
  }

  function applyWallet(merged, cloud) {
    var s = global.RunnerSkins;
    if (!s) return;
    /* 应用云端结果时会触发 wallet:change；这里屏蔽掉自动回传，避免自己触发自己 */
    suppressAutoPush = true;
    try {
      if (typeof s.setOwned === "function") s.setOwned(merged.owned);
      s.setWallet(merged.coins);
      if (merged.skin) s.equip("player", merged.skin);
      if (merged.coinSkin) s.equip("coin", merged.coinSkin);
      var name = merged.ownerName || (cloud && cloud.owner_name) || "";
      if (name && !nick()) setNick(name);
      /* 同步成功后刷新金币基线：之后的本地增减（赚/花）都以这个值为准 */
      setSyncBase(merged.coins);
    } finally {
      suppressAutoPush = false;
    }
  }

  /* 登录后的双向同步：先拉云档，与本地合并，再写回云端，最后应用到本地 */
  function walletSync() {
    return currentSession().then(function (r) {
      if (r.error) return { ok: false, error: r.error };
      if (!r.data) return { ok: false, needLogin: true, error: { kind: "unauthenticated", message: "登录后即可开启云存档", status: 0 } };
      return walletPull().then(function (pull) {
        if (pull.error) return { ok: false, error: pull.error };
        var cloud = pull.data || null;
        var merged = mergeWallet(localWallet(), cloud);
        return walletPush(merged).then(function (push) {
          if (push.error) return { ok: false, error: push.error };
          applyWallet(merged, cloud);
          return {
            ok: true,
            first: !cloud,
            coins: merged.coins,
            owned: merged.owned.length,
            savedAt: (push.data && push.data[0] && push.data[0].updated_at) || null
          };
        });
      });
    });
  }

  /* 钱包变化（买卖皮肤、结算入账）后自动回传云端，防抖 1.4 秒 */
  var pushTimer = null;
  var suppressAutoPush = false;
  function schedulePush() {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      if (!user()) return;
      walletSync().then(function (r) {
        try { global.document.dispatchEvent(new CustomEvent("cloud:wallet", { detail: r })); } catch (e) {}
      });
    }, 1400);
  }

  function bindWalletAutoPush() {
    if (!global.document || bindWalletAutoPush.bound) return;
    bindWalletAutoPush.bound = true;
    global.document.addEventListener("wallet:change", function () {
      if (suppressAutoPush) return;
      if (user()) schedulePush();
    });
  }

  /* ═══════════ game_scores：井字棋 / 贪吃蛇 共用成绩表 ═══════════
     榜单读取由 grank.js 直接走 database()（与 msrank.js 同一套路），
     这里只提供「清我的战绩」——需要按登录身份或设备号删行，匿名没有 DELETE 列权，
     必须走 SECURITY DEFINER 的 RPC，且只允许删自己的（owner 匹配 / 设备号匹配）。 */
  function clearMyGameScores(game) {
    var c = build();
    if (!c) return Promise.resolve({ data: 0, error: envUnavailable() });
    var call = function (tok) {
      return fetch(API + "/.cloud/database/rest/rpc/clear_my_game_scores", {
        method: "POST",
        /* 云接口经主站网关转发：12 秒不回就按网络错误返回，别让按钮一直转 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(12000) : undefined,
        headers: {
          "Content-Type": "application/json",
          "x-wb-webapp-access-key": PUBLIC_CONFIG.publishableKey,
          "Authorization": tok ? "Bearer " + tok : ""
        },
        body: JSON.stringify({ p_game: game, p_device_id: deviceId() })
      }).then(function (r) {
        if (!r.ok) {
          return { data: 0, error: { kind: "unknown", message: "云端战绩清理失败（HTTP " + r.status + "）", status: r.status } };
        }
        return r.json().then(function (v) { return { data: typeof v === "number" ? v : 0, error: null }; });
      }).catch(function (e) {
        return { data: 0, error: { kind: "network", message: "网络异常，稍后重试", status: 0, cause: e } };
      });
    };
    var u = user();
    if (!u) return call(null);                       // 访客：按设备号清
    return c.auth.getAccessToken().then(function (tok) {
      if (!tok) return { data: 0, error: { kind: "unauthenticated", message: "登录态已失效，请重新登录", status: 0 } };
      return call(tok);
    });
  }

  /* ═══════════ user_settings：设置云端同步（仅登录账号） ═══════════ */
  function settingsPull() {
    var c = build();
    if (!c) return Promise.resolve({ data: null, error: envUnavailable() });
    if (!user()) return Promise.resolve({ data: null, error: null, notLoggedIn: true });
    return db().from("user_settings").select("settings, updated_at").limit(1)
      .then(function (r) {
        if (r && r.error) return { data: null, error: r.error };
        var row = r && r.data && r.data[0];
        return { data: row ? { settings: row.settings, updatedAt: row.updated_at } : null, error: null };
      });
  }
  function settingsPush(text) {
    var c = build();
    if (!c) return Promise.resolve({ data: null, error: envUnavailable() });
    if (!user()) return Promise.resolve({ data: null, error: null, notLoggedIn: true });
    var body = String(text || "");
    if (body.length < 2 || body.length > 8192) {
      return Promise.resolve({ data: null, error: { kind: "invalid-request", message: "设置内容超出同步范围", status: 0 } });
    }
    return c.auth.getAccessToken().then(function (tok) {
      if (!tok) return { data: null, error: { kind: "unauthenticated", message: "登录状态已失效，请重新登录", status: 0 } };
      return fetch(API + "/.cloud/database/rest/rpc/save_my_settings", {
        method: "POST",
        /* 云接口经主站网关转发：12 秒不回就按网络错误返回，别让按钮一直转 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(12000) : undefined,
        headers: {
          "Content-Type": "application/json",
          "x-wb-webapp-access-key": PUBLIC_CONFIG.publishableKey,
          "Authorization": "Bearer " + tok
        },
        body: JSON.stringify({ p_settings: body })
      }).then(function (r) {
        if (!r.ok) {
          return { data: null, error: { kind: "unknown", message: "设置没能同步到云端（HTTP " + r.status + "）", status: r.status } };
        }
        return { data: true, error: null };
      }).catch(function (e) {
        return { data: null, error: { kind: "network", message: "网络异常，设置稍后自动重试", status: 0, cause: e } };
      });
    });
  }

  /* 合并推送：user_settings 只有一列，跑酷的音效/按键和井字棋的战绩都存在这里，
     直接 push 会互相覆盖 → 先拉回来、把补丁并进去、再整体写回。
     补丁按顶层键合并，值为 null 表示删掉这个键。 */
  function settingsMerge(patch) {
    if (!patch || typeof patch !== "object") {
      return Promise.resolve({ data: null, error: { kind: "invalid-request", message: "合并内容必须是对象", status: 0 } });
    }
    return settingsPull().then(function (r) {
      if (r && (r.error || r.notLoggedIn)) return r;
      var base = {};
      var raw = r && r.data && r.data.settings;
      if (raw) {
        try { base = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (e) { base = {}; }
      }
      if (!base || typeof base !== "object") base = {};
      Object.keys(patch).forEach(function (k) {
        if (patch[k] === null) delete base[k];
        else base[k] = patch[k];
      });
      return settingsPush(JSON.stringify(base)).then(function (w) {
        if (w && w.error) return { data: null, error: w.error };
        if (w && w.notLoggedIn) return w;
        return { data: base, error: null };
      });
    });
  }

  /* ═══════════ 通用 RPC（2026-10-22） ═══════════
     给「只返回聚合数据、列不可直读」的函数留一个统一入口，
     例如站点核心指标汇总 site_vitals_summary（匿名可调、只出 p75 与样本数）。
     函数名白名单式校验，避免被当成任意 URL 拼接口用。 */
  function rpcCall(name, body) {
    var fn = String(name || "");
    if (!/^[a-z][a-z0-9_]{2,39}$/.test(fn)) {
      return Promise.resolve({ data: null, error: { kind: "invalid-request", message: "非法的接口名", status: 0 } });
    }
    var c = build();
    if (!c) return Promise.resolve({ data: null, error: envUnavailable() });
    var hasUser = !!user();
    var tokP = hasUser && c.auth && c.auth.getAccessToken
      ? c.auth.getAccessToken().then(function (t) { return t || null; })["catch"](function () { return null; })
      : Promise.resolve(null);
    return tokP.then(function (tok) {
      return fetch(API + "/.cloud/database/rest/rpc/" + fn, {
        method: "POST",
        /* 云接口经主站网关转发：12 秒不回就按网络错误返回，别让按钮一直转 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(12000) : undefined,
        headers: {
          "Content-Type": "application/json",
          "x-wb-webapp-access-key": PUBLIC_CONFIG.publishableKey,
          "Authorization": tok ? "Bearer " + tok : ""
        },
        body: JSON.stringify(body || {})
      }).then(function (r) {
        if (!r.ok) {
          return { data: null, error: { kind: "unknown", message: "云端接口暂时不可用（HTTP " + r.status + "）", status: r.status } };
        }
        return r.json().then(function (v) { return { data: v, error: null }; });
      })["catch"](function (e) {
        return { data: null, error: { kind: "network", message: "网络异常，稍后重试", status: 0, cause: e } };
      });
    });
  }

  /* ═══════════ 对外接口 ═══════════ */
  /* 属地预取：页面加载即取一次（fire-and-forget），提交成绩时只读缓存零等待。
     regionLive() 再补上实时检测：换设备立刻重取、回到前台定期复查、变了就广播。 */
  try { regionFetch(); } catch (e) {}
  try { regionLive(); } catch (e) {}

  global.WowCloud = {
    PUBLIC_CONFIG: PUBLIC_CONFIG,
    /* 实际使用的数据面地址 / 是否走的同源代理（调试与测试用） */
    endpoint: function () { return API; },
    viaProxy: function () { return VIA_PROXY; },
    TABLES: { wallets: TABLE_WALLETS, scores: TABLE_SCORES, achievements: TABLE_ACH },
    LEADER_LIMIT: LEADER_LIMIT,
    LEADER_PAGE: LEADER_PAGE,
    NICK_MAX: NICK_MAX,

    available: function () { return !!build(); },
    initError: function () { return initError; },
    describe: describe,

    auth: auth,
    database: db,
    /* 通用只读 RPC（返回聚合数据的函数用这个，别去拼 fetch） */
    rpc: rpcCall,
    session: currentSession,
    user: user,
    userId: userId,
    onAuthChange: onAuthChange,
    signOut: signOut,
    clearSessionCache: clearSessionCache,

    nick: nick,
    setNick: setNick,
    nickOrDefault: nickOrDefault,

    wallet: {
      pull: walletPull,
      push: walletPush,
      sync: walletSync,
      local: localWallet,
      merge: mergeWallet,
      bindAutoPush: bindWalletAutoPush,
      syncBase: syncBase,
      setSyncBase: setSyncBase
    },
    scores: {
      top: scoreTop,
      mine: scoreMine,
      rankAbove: scoreRankAbove,
      cutoff: scoreCutoff,
      submit: scoreSubmit,
      nameTaken: scoreNameTaken,
      guestName: guestName,
      guestNameSync: guestNameSync,
      claimGuest: claimGuestScores,
      deviceId: deviceId,
      /* IP 属地：get 读会话缓存（同步）、fetch 联网取一次（测试与手动补取用） */
      region: regionGet,
      fetchRegion: regionFetch
    },
    /* 我的头像：本地缓存 + 云端 runner_scores.avatar（公开列，排行榜读它） */
    avatar: {
      get: avatarGet,
      set: avatarSet,
      push: avatarPush,
      pull: myAvatar,
      sync: avatarSync,
      restore: avatarRestore,
      bind: bindAvatarAutoSync,
      writeLocal: avatarWriteLocal,
      notify: notifyAvatar,
      MAX: AVATAR_MAX
    },
    /* 井字棋 / 贪吃蛇 共用成绩表：这里只有「清我的战绩」，榜单读写由 grank.js 完成 */
    games: {
      clearMy: clearMyGameScores
    },
    /* 设置云同步（仅登录账号；本地读写仍在各页脚本里） */
    settings: {
      pull: settingsPull,
      push: settingsPush,
      /* 合并推送：多个模块共用 user_settings 这一列时用它，别直接 push（会互相覆盖） */
      merge: settingsMerge
    }
  };
})(window);
