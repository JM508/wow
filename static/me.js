/* ══════════════════════════════════════════════════════════════
   个人中心（扫雷 / 井字棋 / 贪吃蛇页共用）
   ──────────────────────────────────────────────────────────────
   · 与跑酷页的同一套面板 DOM 共存（layouts/_partials/me-center.html）；
     跑酷页由 runner.js 驱动，其余游戏页由本文件驱动，两边不共存。
   · 三页签（2026-10-06 起顺序为 个人 / 成就 / 皮肤，全游戏一致）：
       个人（本文件渲染）/ 成就（GameAch，本游戏专属）/ 皮肤（shop.js）。
     井字棋没有皮肤，页签只剩 个人 / 成就 两个，且 #run-shop 永不打开。
   · 「个人」页：头像（本地 + 云端）、排行榜昵称（登录后可改名）、IP 属地、
     本游戏成就进度。
   · 打开 / 关闭任一页签会广播 panel:open / panel:close（游戏页据此暂停）。
   · 云服务不可用时优雅降级：本地能看的照常看，云端相关显示降级文案。
   · 纯外链脚本、无内联代码（CSP 同源白名单）。对外暴露 window.MeCenter
   ══════════════════════════════════════════════════════════════ */
(function (global) {
  "use strict";

  var CLOUD = global.WowCloud || null;
  /* 成就引擎：游戏页用 GameAch（本游戏专属成就），兜底 RunnerAch（跑酷） */
  var ENGINE = global.GameAch || global.RunnerAch || null;
  var elShop = document.getElementById("run-shop");
  var elAch  = document.getElementById("run-ach");
  var elMe   = document.getElementById("run-me");
  var elSet  = document.getElementById("me-set-tab");
  if (!elShop || !elAch || !elMe) return;

  /* 游戏作用域：井字棋没有皮肤，皮肤页签整个藏掉。
     跑酷页（run-root）由 runner.js 驱动，本文件不接管 —— 万一被误引入也不抢面板。 */
  var SCOPE = document.getElementById("ms-root") ? "ms"
    : document.getElementById("snake-root") ? "snake"
    : document.getElementById("ttt-root") ? "ttt"
    : document.getElementById("run-root") ? "runner" : "ms";
  if (SCOPE === "runner") return;
  var HAS_SHOP = SCOPE !== "ttt";

  /* 页签顺序（2026-10-06 起）：个人最前，其余游戏一致；
     2026-10-21 起第四页签「设置」全游戏一致（井字棋也有设置页签，只是没有皮肤）。 */
  var ME_TABS = HAS_SHOP ? ["me", "ach", "shop", "set"] : ["me", "ach", "set"];

  var btnShopX = document.getElementById("run-shop-close");
  var btnAchX  = document.getElementById("run-ach-close");
  var btnMeX   = document.getElementById("run-me-close");
  var btnSetX  = document.getElementById("me-set-tab-close");

  var elMeAvaImg = document.getElementById("me-ava-img");
  var elMeAvaPh  = document.getElementById("me-ava-ph");
  var elMeNick   = document.getElementById("me-nick");
  var elMeSub    = document.getElementById("me-sub");
  var elMeRegion = document.getElementById("me-region");
  var btnMePick  = document.getElementById("me-ava-pick");
  var btnMeClear = document.getElementById("me-ava-clear");
  var elMeFile   = document.getElementById("me-ava-file");
  var elMeHint   = document.getElementById("me-ava-hint");
  var elNickInput = document.getElementById("me-nick-input");
  var btnNickSave = document.getElementById("me-nick-save");
  var elNickRow   = document.getElementById("me-nick-row");
  var elNickHint  = document.getElementById("me-nick-hint");
  var elMeGot  = document.getElementById("me-ach-got");
  var elMeTotal = document.getElementById("me-ach-total");
  var elMeBar  = document.getElementById("me-bar");
  var elMeBarFill = document.getElementById("me-bar-fill");

  /* ═══════════ 面板开关与页签 ═══════════ */
  function shopOpen() { return !!elShop && !elShop.classList.contains("hidden"); }
  function achOpen()  { return !!elAch  && !elAch.classList.contains("hidden"); }
  function meOpen()   { return !!elMe   && !elMe.classList.contains("hidden"); }
  function setOpen()  { return !!elSet  && !elSet.classList.contains("hidden"); }
  function tabOpen(t) {
    if (t === "shop") return shopOpen();
    if (t === "ach") return achOpen();
    if (t === "set") return setOpen();
    return meOpen();
  }
  /* 页签高亮：aria-selected 只落在当前打开的那一页上（之前没人管它，
     导致游戏页上「皮肤」永远高亮 —— 顺手修掉） */  function paintTabs() {
    var btns = document.querySelectorAll(".me-tabs .me-tab");
    var cur = anyTabOpen();
    for (var i = 0; i < btns.length; i++) {
      var on = !!cur && btns[i].getAttribute("data-me-tab") === cur;
      btns[i].classList[on ? "add" : "remove"]("is-on");
      btns[i].setAttribute("aria-selected", on ? "true" : "false");
    }
  }
  function openTab(t) {
    if (t === "shop") {
      elAch.classList.add("hidden");
      elMe.classList.add("hidden");
      elShop.classList.remove("hidden");
      if (global.Shop && global.Shop.open) global.Shop.open();
    } else if (t === "ach") {
      elShop.classList.add("hidden");
      elMe.classList.add("hidden");
      elAch.classList.remove("hidden");
      if (ENGINE && ENGINE.open) ENGINE.open();
    } else if (t === "set") {
      elShop.classList.add("hidden");
      elAch.classList.add("hidden");
      elMe.classList.add("hidden");
      elSet.classList.remove("hidden");
      paintSetLogout();
      refreshOnSession(function () { if (setOpen()) paintSetLogout(); });
    } else {
      elShop.classList.add("hidden");
      elAch.classList.add("hidden");
      elSet.classList.add("hidden");
      elMe.classList.remove("hidden");
      renderMe();
      refreshOnSession(function () { if (meOpen()) renderMe(); });
      document.dispatchEvent(new CustomEvent("me:open"));
      if (CLOUD && CLOUD.avatar && CLOUD.avatar.sync) CLOUD.avatar.sync();
    }
    paintTabs();
    notifyModal();
  }
  function closeTab(t) {
    if (t === "shop") {
      elShop.classList.add("hidden");
      if (global.Shop && global.Shop.close) global.Shop.close();
    } else if (t === "ach") {
      elAch.classList.add("hidden");
      if (ENGINE && ENGINE.close) ENGINE.close();
    } else if (t === "set") {
      elSet.classList.add("hidden");
      document.dispatchEvent(new CustomEvent("me:close"));
    } else {
      elMe.classList.add("hidden");
      document.dispatchEvent(new CustomEvent("me:close"));
    }
    paintTabs();
    notifyModal();
  }
  function anyTabOpen() {
    for (var i = 0; i < ME_TABS.length; i++) if (tabOpen(ME_TABS[i])) return ME_TABS[i];
    return null;
  }
  /* 统一「遮罩层开合」信号：游戏页据此暂停（贪吃蛇 / 扫雷）。
     每个遮罩层各自发 open/close，游戏侧按深度计数，多个层叠着也不会误判。
     具体页签另发 me:open / me:close，供需要区分的人用。 */
  var modalWasOpen = false;
  function notifyModal() {
    var now = !!anyTabOpen();
    if (now === modalWasOpen) return;
    modalWasOpen = now;
    document.dispatchEvent(new CustomEvent(now ? "panel:open" : "panel:close",
      { detail: { name: "me-center" } }));
  }
  /* 井字棋没有皮肤：把三份表头里的「皮肤」页签整块摘掉（DOM 是三份共用的表头）。
     面板本体（#run-shop）保留在 DOM 里但永不打开 —— shop.js 也引用它，删了会出岔子。 */
  if (!HAS_SHOP) {
    var shopTabs = document.querySelectorAll('.me-tabs .me-tab[data-me-tab="shop"]');
    for (var si = 0; si < shopTabs.length; si++) {
      if (shopTabs[si].parentNode) shopTabs[si].parentNode.removeChild(shopTabs[si]);
    }
  }
  function open(tab) {
    var want = (tab === "shop" || tab === "ach" || tab === "set") ? tab : "me";
    if (want === "shop" && !HAS_SHOP) want = "me";   // 井字棋没有皮肤页
    if (tabOpen(want)) return;
    var cur = anyTabOpen();
    if (cur) { closeTab(cur); openTab(want); return; }
    openTab(want);
  }
  function close() {
    var cur = anyTabOpen();
    if (cur) closeTab(cur);
  }

  /* ═══════════ 小工具 ═══════════ */
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function toast(msg) {
    document.dispatchEvent(new CustomEvent("run:toast", { detail: msg }));
  }

  /* ═══════════ 头像（与 runner.js 同一套规则） ═══════════
     本地一份（runner-avatar）+ 云端一份（榜单表的 avatar 列，公开列）。
     静态图：canvas 居中裁正方形 → 压到 96×96 webp（不支持退 jpeg），一张 2~6KB。
     动图（GIF / 动画 WebP / APNG）：canvas 重绘只会剩下首帧，所以原样保存。
       本站没有图片转码服务，尺寸和体积只能先裁好：
       长边 ≤ 128、data URL ≤ 40KB（与 D1 里 avatar 列的 CHECK 一致）。
       超限时退回首帧静态图并说明原因，不让选图直接失败。
     必须用 FileReader 读 data URL：CSP 是 img-src 'self' data:，blob: 会被拦。 */
  var AVATAR_SIDE = 96;
  var AVATAR_MAX_BYTES = 8 * 1024 * 1024;
  var AVATAR_URL_MAX = 40960;                        // 与 schema 里 avatar 列的 CHECK 对齐
  var ANIM_SIDE_MAX = 128;                           // 动图不重绘，只能要求原图够小
  var AVATAR_MIME = /^data:image\/(png|jpeg|webp|gif)[;,]/i;

  function avatarLocal() { return (CLOUD && CLOUD.avatar) ? CLOUD.avatar.get() : ""; }

  function renderAvatar() {
    var av = avatarLocal();
    if (elMeAvaImg) {
      if (av) {
        if (elMeAvaImg.getAttribute("src") !== av) elMeAvaImg.src = av;
        elMeAvaImg.classList.remove("hidden");
      } else {
        elMeAvaImg.removeAttribute("src");
        elMeAvaImg.classList.add("hidden");
      }
    }
    if (elMeAvaPh) elMeAvaPh.classList.toggle("hidden", !!av);
    if (btnMeClear) btnMeClear.classList.toggle("hidden", !av);
  }

  /* 读成 data URL：CSP 是 img-src 'self' data:，blob: 会被拦，只能走 FileReader */
  function readDataUrl(file) {
    return new Promise(function (resolve, reject) {
      if (!global.FileReader) { reject(new Error("这个浏览器不支持图片处理")); return; }
      var fr = new FileReader();
      fr.onerror = function () { reject(new Error("这张图读不出来，换一张试试")); };
      fr.onload = function () {
        var src = String(fr.result || "");
        if (!AVATAR_MIME.test(src)) { reject(new Error("只支持 PNG / JPEG / WebP / GIF 图片")); return; }
        resolve(src);
      };
      try { fr.readAsDataURL(file); } catch (e) { reject(new Error("这张图读不出来，换一张试试")); }
    });
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onerror = function () { reject(new Error("这张图读不出来，换一张试试")); };
      img.onload = function () { resolve(img); };
      img.src = src;
    });
  }

  /* 数动画帧：GIF 一律当动图；PNG / WebP 用 ImageDecoder 数（老浏览器按静态处理） */
  function frameCount(file) {
    var t = String((file && file.type) || "");
    if (t === "image/gif") return Promise.resolve(2);
    if (t !== "image/png" && t !== "image/webp") return Promise.resolve(1);
    var ID = global.ImageDecoder;
    if (!ID || !ID.isTypeSupported || !file.arrayBuffer) return Promise.resolve(1);
    try { if (!ID.isTypeSupported(t)) return Promise.resolve(1); } catch (e) { return Promise.resolve(1); }
    return file.arrayBuffer().then(function (buf) {
      var dec = new ID({ data: new Uint8Array(buf), type: t });
      return dec.completed.then(function () {
        var tr = dec.tracks && dec.tracks.selectedTrack;
        var n = (tr && tr.frameCount) ? tr.frameCount : 1;
        try { dec.close(); } catch (e) {}
        return n;
      });
    })["catch"](function () { return 1; });
  }

  /* 静态图：居中裁正方形 → 96×96 webp（不支持退 jpeg） */
  function shrinkAvatar(img, w, h) {
    var side = AVATAR_SIDE;
    var cv = document.createElement("canvas");
    cv.width = side; cv.height = side;
    var ctx = cv.getContext && cv.getContext("2d");
    if (!ctx) throw new Error("这个浏览器不支持图片处理");
    var s = Math.min(w, h) || side;
    ctx.drawImage(img, (w - s) / 2, (h - s) / 2, s, s, 0, 0, side, side);
    var out = "";
    try { out = cv.toDataURL("image/webp", 0.72); } catch (e) {}
    if (!out || out.indexOf("data:image/webp") !== 0) out = cv.toDataURL("image/jpeg", 0.8);
    if (!out || out.indexOf("data:image/") !== 0) throw new Error("图片转换失败，换一张试试");
    return out;
  }

  /* 归一化返回 { url, note? }：
       动图且尺寸体积都合格 → 原样用（保住动画）
       动图超限 → 用首帧静态图并说明
       静态图 → 照旧压 96×96 */
  function compressAvatar(file) {
    if (!file || !/^image\//.test(file.type || "")) return Promise.reject(new Error("请选择图片文件"));
    if (file.size > AVATAR_MAX_BYTES) return Promise.reject(new Error("图片太大了（超过 8MB），换一张小一点的"));
    if (!global.FileReader || !document.createElement) return Promise.reject(new Error("这个浏览器不支持图片处理"));
    return Promise.all([frameCount(file), readDataUrl(file)]).then(function (r) {
      var frames = r[0], src = r[1];
      return loadImage(src).then(function (img) {
        var w = img.naturalWidth || img.width || AVATAR_SIDE;
        var h = img.naturalHeight || img.height || AVATAR_SIDE;
        if (frames > 1) {
          if (Math.max(w, h) <= ANIM_SIDE_MAX && src.length <= AVATAR_URL_MAX) return { url: src };
          return { url: shrinkAvatar(img, w, h), note: "动图需在 128×128、40KB 以内，这次先用了首帧静态图" };
        }
        return { url: shrinkAvatar(img, w, h) };
      });
    });
  }

  /* ── 把头像 / 新昵称推到 D1 榜单（2026-11-28）──
     头像和昵称存两处：云端跑酷表 + 本机缓存，而排行榜读的是 D1 自己的
     avatar / nickname 列 —— 提交成绩只是抄了一份当时的快照。所以在个人中心
     改完，榜上还是旧脸旧名。这里按 device_id 找回自己的行再改。
       镜像域没有 Functions，所以 PATCH 指回主站（2026-11-29 起主站对镜像域
       放行 /api/scores/* 的 PATCH，镜像上改头像 / 改名同样能同步到榜）。 */
  var RANK_MIRROR = "wow-blog.app.workbuddy.host";
  var RANK_MAIN_ORIGIN = "https://wow-d9s.pages.dev";
  function rankApiBase() {
    return location.hostname === RANK_MIRROR ? RANK_MAIN_ORIGIN : "";
  }
  function pushRankProfile(patch) {
    var dev = (CLOUD && CLOUD.scores && CLOUD.scores.deviceId) ? CLOUD.scores.deviceId() : "";
    var nick = (CLOUD && CLOUD.nick) ? (CLOUD.nick() || "") : "";
    if (!dev || !patch || (!patch.nickname && !nick)) return Promise.resolve({ ok: false, skipped: true });
    var body = {
      nickname: patch.nickname || nick,
      deviceId: dev
    };
    if (patch.avatar !== undefined) body.avatar = patch.avatar;
    if (patch.newNickname) body.newNickname = patch.newNickname;
    return Promise.all(["ms", "wf"].map(function (g) {
      return fetch(rankApiBase() + "/api/scores/" + g, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        /* 镜像上这是跨域打主站：8 秒不回来就按 network 失败处理，
           本地头像/昵称已经存好，榜上那行下次提交成绩时会再抄一遍 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(8000) : undefined,
        body: JSON.stringify(body)
      }).then(function (r) { return r.json(); }).catch(function () { return { error: "network" }; });
    }));
  }

  function saveAvatar(dataUrl, note) {
    if (!CLOUD || !CLOUD.avatar) { toast("头像功能暂时不可用，请刷新页面重试"); return Promise.resolve(); }
    return CLOUD.avatar.set(dataUrl).then(function (r) {
      renderAvatar();
      if (r && r.error) toast("头像保存失败：" + (CLOUD.describe ? CLOUD.describe(r.error) : "未知错误"));
      else {
        toast(note || (dataUrl ? "头像已保存" : "已移除头像"));
        /* 2026-11-21：榜上那行头像是快照，改完要让各榜单立刻重取，不用刷新页面 */
        pushRankProfile({ avatar: dataUrl ? String(dataUrl) : "" }).then(function () {
          document.dispatchEvent(new CustomEvent("rank:avatar-changed"));
        });
      }
    });
  }

  /* ═══════════ 「个人」页渲染 ═══════════ */
  function logged() { return !!(CLOUD && CLOUD.user && CLOUD.user()); }

  /* 会话是异步查的：页面刚开时 user() 恒空，等它回来再重画一次，
     避免已登录状态显示成「未登录」（2026-10-22 修） */
  function refreshOnSession(fn) {
    if (CLOUD && CLOUD.session) CLOUD.session().then(function () { fn(); });
  }

  function renderNick() {
    var isLogged = logged();
    if (elMeNick) {
      elMeNick.textContent = isLogged ? (CLOUD.nickOrDefault ? CLOUD.nickOrDefault() : "玩家")
        : (guestNameNow() || "未登录");
    }
    if (elMeSub) {
      elMeSub.textContent = isLogged
        ? "已登录"
        : "未登录 · 头像只存在本机，成绩以「访客 N」自动上传";
    }
    /* 改名只对登录账号开放；访客走自动编号 */
    if (elNickRow) elNickRow.classList.toggle("hidden", !isLogged);
    if (elNickHint) {
      elNickHint.textContent = isLogged
        ? "改名后会显示在排行榜上（不允许重名），改名立刻生效。"
        : "未登录时成绩以「访客 N」自动上榜；登录后可以在这里自己取名。";
    }
    if (isLogged && elNickInput && document.activeElement !== elNickInput) {
      elNickInput.value = CLOUD.nick ? CLOUD.nick() : "";
    }
  }

  function guestNameNow() {
    if (!CLOUD || !CLOUD.scores || !CLOUD.scores.guestName) return "";
    /* guestName() 是异步的；这里只读会话缓存（sessionStorage）同步展示 */
    try { return global.sessionStorage.getItem("rank-guest-name") || ""; } catch (e) { return ""; }
  }

  function renderRegion() {
    if (!elMeRegion) return;
    var rg = (CLOUD && CLOUD.scores && CLOUD.scores.region) ? CLOUD.scores.region() : "";
    /* 只显示省份（2026-11-15）：老缓存里可能是「广东 深圳」，取第一段 */
    rg = String(rg || "").trim().split(/\s+/)[0];
    if (rg) {
      elMeRegion.textContent = "IP " + rg.slice(0, 32);
      elMeRegion.classList.remove("hidden");
    } else {
      elMeRegion.textContent = "";
      elMeRegion.classList.add("hidden");
    }
  }

  function renderMeAch() {
    var snap = (ENGINE && ENGINE.snapshot) ? ENGINE.snapshot() : null;
    if (!snap) return;
    var got = snap.unlocked || 0, total = snap.total || 0;
    if (elMeGot) elMeGot.textContent = got;
    if (elMeTotal) elMeTotal.textContent = total;
    if (elMeBarFill) elMeBarFill.style.width = (total ? Math.round(got * 100 / total) : 0) + "%";
    if (elMeBar) {
      elMeBar.setAttribute("aria-valuemax", String(total));
      elMeBar.setAttribute("aria-valuenow", String(got));
    }
  }

  function renderMe() {
    renderNick();
    renderRegion();
    renderAvatar();
    renderMeAch();
  }

  /* 设置页签：退出登录按钮只在登录后出现（meplus.js 负责真正的退出动作） */
  function paintSetLogout() {
    var btn = document.getElementById("me-set-logout");
    var hint = document.getElementById("me-set-logout-hint");
    var on = logged();
    if (btn) btn.classList.toggle("hidden", !on);
    if (hint) hint.classList.toggle("hidden", on);
  }

  /* ═══════════ 改名（排行榜取名入口挪进个人中心） ═══════════ */
  function saveNick() {
    if (!CLOUD || !CLOUD.setNick) return;
    var oldNick = CLOUD.nick ? (CLOUD.nick() || "") : "";   /* 改名前先记下榜上那个名字 */
    var v = CLOUD.setNick(elNickInput ? elNickInput.value : "");
    if (!v) { toast("昵称不能为空"); return; }
    /* 排行榜不许重名：改名字前先查榜上有没有人已经在用 */
    CLOUD.scores.nameTaken(v).then(function (r) {
      if (r && r.data) { toast("「" + v + "」已在排行榜上被使用，请换一个名字"); return; }
      toast("昵称已保存：" + v);
      /* 榜上那几行也要跟着改名，否则旧名字会成为一条再也不更新的鬼影 */
      pushRankProfile({ nickname: oldNick || v, newNickname: v }).then(function () {
        document.dispatchEvent(new CustomEvent("rank:nick-changed"));
      });
      renderNick();
    });
  }

  /* ═══════════ 事件绑定 ═══════════ */
  document.addEventListener("click", function (e) {
    var n = e.target && e.target.closest ? e.target.closest("[data-open-me],[data-open-shop]") : null;
    if (n && n.hasAttribute("data-open-me")) { e.preventDefault(); open("me"); return; }
    if (n && n.hasAttribute("data-open-shop")) {
      e.preventDefault();
      if (HAS_SHOP) open("shop");            // 井字棋没有皮肤：入口点了也不开
      return;
    }
    var t = e.target && e.target.closest ? e.target.closest("[data-me-tab]") : null;
    if (t) { e.preventDefault(); open(t.getAttribute("data-me-tab")); }
  });
  if (btnShopX) btnShopX.addEventListener("click", function () { closeTab("shop"); });
  if (btnAchX)  btnAchX.addEventListener("click", function () { closeTab("ach"); });
  if (btnMeX)   btnMeX.addEventListener("click", function () { closeTab("me"); });
  if (btnSetX)  btnSetX.addEventListener("click", function () { closeTab("set"); });
  elShop.addEventListener("click", function (e) { if (e.target === elShop) closeTab("shop"); });
  elAch.addEventListener("click", function (e) { if (e.target === elAch) closeTab("ach"); });
  elMe.addEventListener("click", function (e) { if (e.target === elMe) closeTab("me"); });
  if (elSet) elSet.addEventListener("click", function (e) { if (e.target === elSet) closeTab("set"); });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var cur = anyTabOpen();
    if (cur) { e.preventDefault(); e.stopImmediatePropagation(); closeTab(cur); }
  });

  if (btnMePick && elMeFile) {
    btnMePick.addEventListener("click", function () { elMeFile.click(); });
    elMeFile.addEventListener("change", function () {
      var f = elMeFile.files && elMeFile.files[0];
      elMeFile.value = "";
      if (!f) return;
      compressAvatar(f).then(function (r) { return saveAvatar(r.url, r.note); }).catch(function (err) {
        toast((err && err.message) || "图片处理失败");
      });
    });
  }
  if (btnMeClear) btnMeClear.addEventListener("click", function () { saveAvatar(""); });
  if (btnNickSave) {
    btnNickSave.addEventListener("click", saveNick);
    if (elNickInput) {
      elNickInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); saveNick(); }
      });
    }
  }

  /* 皮肤/成就页签打开时各自模块自渲染；成就变化后「个人」页进度需要重画 */
  document.addEventListener("ach:change", renderMeAch);

  /* IP 属地实时刷新（cloud.js 检测到换设备/属地变化时广播）：
     个人页开着就立刻重画，没开也先记着 —— 下次打开 renderMe 会读到新值 */
  document.addEventListener("cloud:region", function () {
    if (meOpen()) renderRegion();
  });

  /* 登录态变化：重画「个人」页与「设置」页的退出按钮 */
  if (CLOUD && CLOUD.onAuthChange) {
    CLOUD.onAuthChange(function () {
      if (meOpen()) renderMe();
      if (setOpen()) paintSetLogout();
    });
  }

  global.MeCenter = {
    open: open,
    close: close,
    isOpen: function () { return !!anyTabOpen(); },
    refresh: renderMe
  };
})(window);
