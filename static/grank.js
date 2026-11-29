/* ══════════════════════════════════════════════════════════════
   通用游戏排行榜（井字棋 / 贪吃蛇共用，读 game_scores 表）
   ──────────────────────────────────────────────────────────────
   · 数据表 game_scores（云库）：公开读安全列、访客/本人可写；
     服务端触发器校验 game / mode / score 范围与提交频率
   · 排名规则：score 降序（最佳分数），同名只留最高的一条
   · 页面在 #grank-root 上用 data-* 声明配置：
       data-game="ttt"            表里的 game 列
       data-title="井字棋排行榜"   面板标题
       data-unit="分"             分数单位（展示用）
       data-modes='easy:简单,mid:中等,hard:困难'
   · 对外暴露 window.GameRank（submit / open / close / reload）
   ══════════════════════════════════════════════════════════════ */
(function (global) {
  "use strict";

  var TABLE = "game_scores";
  var LIMIT = 100;
  var GUEST_RE = /^访客 [0-9]{1,4}$/;
  var AVA_MAX = 40960;                       // 头像 data URL 展示上限（与 D1 里 avatar 列的 CHECK 一致）
  var AVA_CLOUD_MAX = 16384;                 // 旧云表这一列只收 16KB，写之前按它卡
  var AVA_MIME = /^data:image\/(png|jpeg|webp|gif)[;,]/i;

  var rootEl = document.getElementById("grank-root");
  if (!rootEl) return;                       // 页面没这块 DOM 就整体不启用

  var GAME = rootEl.getAttribute("data-game") || "ttt";
  var UNIT = rootEl.getAttribute("data-unit") || "分";
  var MODES = [];
  (function () {
    var raw = rootEl.getAttribute("data-modes") || "easy:简单,mid:中等,hard:困难";
    var parts = raw.split(",");
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split(":");
      if (kv[0]) MODES.push({ id: kv[0].trim(), label: (kv[1] || kv[0]).trim() });
    }
  })();

  var panel = document.getElementById("grank-panel");
  var btnClose = document.getElementById("grank-close");
  var statusEl = document.getElementById("grank-status");
  var listEl = document.getElementById("grank-list");
  var mineEl = document.getElementById("grank-mine");
  var tabsEl = document.getElementById("grank-tabs");
  var titleEl = document.getElementById("grank-title");

  if (!panel || !listEl) return;

  /* 开榜按钮（页面里可能有多个入口，统一 data-grank-open 委托） */
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest("[data-grank-open]") : null;
    if (b) { e.preventDefault(); open(b.getAttribute("data-grank-mode") || cur.mode); }
  });

  var cur = { mode: MODES.length ? MODES[0].id : "easy", rows: [], loading: false, err: null, errMsg: null };

  function cloud() { return global.WowCloud || null; }
  function ready() { var c = cloud(); return !!(c && c.available && c.available() && c.database && c.database()); }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  /* 属地只显示省级（2026-11-15）：老行里是「广东 深圳」两段，取第一段 */
  function provOf(v) {
    var s = String(v == null ? "" : v).trim();
    return s ? s.split(/\s+/)[0].slice(0, 32) : "";
  }
  function fmtDay(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }
  function modeLabel(id) {
    for (var i = 0; i < MODES.length; i++) if (MODES[i].id === id) return MODES[i].label;
    return id;
  }
  /* 榜上头像：有自定义头像就是那张图（已裁圆），没有就按昵称哈希出一个底色 + 首字。
     底色不能用内联 style 属性写进 innerHTML（CSP 是 style-src 'self'，会被拦），
     所以先落一个空壳 + data-h，插完 DOM 再用 JS 属性赋值上色（CSSOM 不受 CSP 限制）。 */
  function avaHash(s) {
    var n = String(s || ""), h = 0;
    for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) % 360;
    return h;
  }
  function avatarHtml(r) {
    var av = (r && r.avatar) ? String(r.avatar) : "";
    if (av && av.length <= AVA_MAX && AVA_MIME.test(av)) {
      return "<img class='grank-ava' src='" + esc(av) + "' alt='' loading='lazy' decoding='async'>";
    }
    var name = String((r && r.nickname) || "");
    var ch = name ? name.slice(0, 1) : "?";
    return "<span class='grank-ava grank-ava-ph' data-ava-h='" + avaHash(name) + "' aria-hidden='true'>" +
      esc(ch) + "</span>";
  }
  function paintAvas(scope) {
    if (!scope || !scope.querySelectorAll) return;
    var nodes = scope.querySelectorAll(".grank-ava-ph[data-ava-h]");
    for (var i = 0; i < nodes.length; i++) {
      var h = parseInt(nodes[i].getAttribute("data-ava-h"), 10) || 0;
      nodes[i].style.background = "hsl(" + h + ",52%,46%)";
    }
  }

  if (titleEl) titleEl.textContent = rootEl.getAttribute("data-title") || "排行榜";

  /* ── 我的身份与昵称（与跑酷榜 / 扫雷榜同一套规则） ──
     访客名同步取（2026-11-29 修）：guestName() 是异步的，直接判断永远为假。 */
  function me() {
    var c = cloud();
    if (!c) return { guest: true, name: "访客" };
    if (c.user && c.user()) return { guest: false, name: c.nickOrDefault() };
    var g = (c.scores && c.scores.guestNameSync) ? c.scores.guestNameSync() : "";
    if (typeof g !== "string" || !GUEST_RE.test(g)) g = "访客 0";
    return { guest: true, name: g };
  }

  /* ═══════════ 读取榜单 ═══════════
     每日挑战（mode="daily"）只看今天：过了零点就是新的一份榜。 */
  function dayStartISO() {
    var d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
  }

  function top(mode) {
    var d = cloud().database();
    var q = d.from(TABLE)
      .select("nickname, score, region, avatar, created_at")
      .eq("game", GAME)
      .eq("mode", mode)
      .order("score", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(LIMIT);
    if (mode === "daily") q = q.gte("created_at", dayStartISO());
    return q;
  }

  /* 同一昵称多条成绩：只留最高的一条（榜上按人排名） */
  function dedupe(rows) {
    var seen = {}, out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i], key = String(r.nickname || "");
      if (seen[key]) continue;
      seen[key] = true;
      out.push(r);
    }
    return out;
  }

  function load(mode) {
    if (!ready()) {
      cur.err = "unavailable";
      var ie = null;
      try { ie = (cloud() && cloud().initError) ? cloud().initError() : null; } catch (e) { ie = null; }
      cur.errMsg = ie
        ? "云服务组件未加载，暂时看不到排行榜（刷新页面试试；单机玩法不受影响）。"
        : "离线或云服务不可用，暂时看不到排行榜（离线也能照常玩）。";
      render(); return;
    }
    cur.errMsg = null;
    cur.loading = true; cur.err = null; cur.mode = mode || cur.mode;
    render();
    top(cur.mode).then(function (r) {
      cur.loading = false;
      if (r && r.error) { cur.err = "error"; cur.rows = []; }
      else { cur.rows = dedupe((r && r.data) || []); }
      render();
      loadMine();
    });
  }

  /* 我在这个难度的最好成绩 + 附近名次（前后各 5 名，未登录时按访客昵称算） */
  function loadMine() {
    if (!mineEl) return;
    var who = me();
    if (!who.name || !ready()) { mineEl.innerHTML = ""; return; }
    var d = cloud().database();
    var q = d.from(TABLE).select("score, created_at")
      .eq("game", GAME).eq("mode", cur.mode).eq("nickname", who.name)
      .order("score", { ascending: false }).limit(1);
    if (cur.mode === "daily") q = q.gte("created_at", dayStartISO());
    q.then(function (r) {
        var row = r && r.data && r.data[0];
        if (!row) { mineEl.innerHTML = ""; return; }
        var best = Number(row.score) || 0;
        mineEl.innerHTML = "<span class='grank-mine-t'>我的最好成绩：<b>" +
          best + " " + UNIT + "</b></span><span class='grank-mine-d'>" + esc(fmtDay(row.created_at)) + "</span>";
        loadNear(who.name, best);
      });
  }

  /* ── 附近名次：取严格高于我最好的 5 条 + 低于我的 5 条（同一昵称去重），
     让追赶目标看得见。高于我的不足 5 条时能算出精确名次；
     超过 5 条就不去数了（不做 count 查询），名次显示「5+ 名开外」。 ── */
  var NEAR = 5;
  function nearQuery(cmp, best) {
    var d = cloud().database();
    var q = d.from(TABLE)
      .select("nickname, score, region, avatar, created_at")
      .eq("game", GAME).eq("mode", cur.mode)
      .order("score", { ascending: false }).limit(NEAR + 1);
    q = cmp === "above" ? q.gt("score", best) : q.lt("score", best);
    if (cur.mode === "daily") q = q.gte("created_at", dayStartISO());
    return q;
  }
  function loadNear(myName, best) {
    nearQuery("above", best).then(function (ra) {
      var above = dedupe((ra && ra.data) || []).slice(0, NEAR);
      var exact = above.length < NEAR;      // 没被截断：名次可精确
      var rank = exact ? above.length + 1 : null;
      nearQuery("below", best).then(function (rb) {
        /* 上面出现过的昵称在下面不再出现（同一人有多条成绩时只留最好那条） */
        var seen = {};
        var i;
        for (i = 0; i < above.length; i++) seen[String(above[i].nickname || "")] = true;
        var belowAll = dedupe((rb && rb.data) || []);
        var below = [];
        for (i = 0; i < belowAll.length && below.length < NEAR; i++) {
          if (!seen[String(belowAll[i].nickname || "")]) below.push(belowAll[i]);
        }
        paintNear(myName, best, above, rank, below, exact);
      });
    });
  }
  function nearRow(r, no, isMe) {
    return "<li class='grank-row" + (isMe ? " is-me" : "") + "'>" +
      "<b class='grank-no" + (no <= 3 ? " is-top" : "") + "'>" + (no || "·") + "</b>" +
      avatarHtml(r) +
      "<span class='grank-name' title='" + esc(r.nickname) + "'>" + esc(r.nickname) + "</span>" +
      "<span class='grank-score'>" + (Number(r.score) || 0) + " " + UNIT + "</span>" +
      "</li>";
  }
  function paintNear(myName, best, above, rank, below, exact) {
    var html = "<div class='grank-near-t'>我的名次：" +
      (rank ? "<b>第 " + rank + " 名</b>" : "<b>5+ 名开外</b>") +
      (exact && rank === 1 ? "，榜首！" : (exact ? "" : "，继续冲")) + "</div><ul class='grank-near-list'>";
    var i, no, meShown = false;
    for (i = 0; i < above.length; i++) {
      no = rank ? rank - above.length + i : null;   // 被截断时不标号
      html += nearRow(above[i], no, false);
    }
    var meRow = { nickname: myName, score: best, avatar: "", region: "" };
    html += nearRow(meRow, rank, true);
    for (i = 0; i < below.length; i++) {
      html += nearRow(below[i], rank ? rank + 1 + i : null, false);
    }
    html += "</ul>";
    var el = document.getElementById("grank-near");
    if (el) { el.innerHTML = html; paintAvas(el); }
  }

  /* ═══════════ 渲染（全量渲染，容器自身滚动） ═══════════ */
  function render() {
    if (statusEl) {
      if (cur.err === "unavailable") statusEl.textContent = cur.errMsg || "离线或云服务不可用，暂时看不到排行榜（离线也能照常玩）。";
      else if (cur.err === "error") statusEl.textContent = "排行榜加载失败，稍后重试。";
      else statusEl.textContent = cur.loading ? "加载中…" : "";
      statusEl.className = "grank-status" + (cur.err ? " is-err" : "");
    }

    var i, rows = cur.rows || [];
    if (!rows.length && !cur.loading && !cur.err) {
      listEl.innerHTML = "<li class='grank-empty'>" +
        (cur.mode === "daily"
          ? "今天还没有人在每日挑战上榜，来抢个头名。"
          : "这个难度还没有人上榜，去拿下第一名吧。") + "</li>";
    } else {
      var html = "";
      for (i = 0; i < rows.length; i++) {
        var r = rows[i], no = i + 1, rg = provOf(r.region);
        html += "<li class='grank-row'>" +
          "<b class='grank-no" + (no <= 3 ? " is-top" : "") + "'>" + no + "</b>" +
          avatarHtml(r) +
          "<span class='grank-name' title='" + esc(r.nickname) + "'>" + esc(r.nickname) +
            (rg ? "<small class='grank-rg'>IP " + esc(rg) + "</small>" : "") + "</span>" +
          "<span class='grank-score'>" + (Number(r.score) || 0) + " " + UNIT + "</span>" +
          "<span class='grank-day'>" + esc(fmtDay(r.created_at)) + "</span>" +
          "</li>";
      }
      listEl.innerHTML = html || "<li class='grank-empty'>加载中…</li>";
      paintAvas(listEl);
    }
    paintTabs();
  }

  function paintTabs() {
    if (!tabsEl) return;
    var btns = tabsEl.querySelectorAll(".grank-tab");
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].getAttribute("data-mode") === cur.mode;
      btns[i].classList[on ? "add" : "remove"]("is-on");
      btns[i].setAttribute("aria-selected", on ? "true" : "false");
    }
  }

  /* ═══════════ 提交成绩（得分时调用） ═══════════
     只提交比本人榜上更高的分数：分数没超过就不写库（榜单上每个人只留最高的一条）。
     井字棋是累计积分制，输一局分数会往下掉 —— 掉下去的那次正好被这条规则挡下，
     榜上留的永远是这个难度赚到过的最高分。
     云不可用 / 网络失败不再丢局：进离线队列（score-queue.js），联网后自动补榜。 */
  function queueOffline(mode, sc) {
    var Q = global.ScoreQueue;
    if (Q) Q.enqueue({
      kind: "game",
      dedupe: GAME + ":" + mode,
      best: sc,
      data: { game: GAME, mode: mode, score: sc }
    });
  }

  function submit(mode, score) {
    if (!ready()) {
      var sc0 = Math.round(Number(score));
      if (isFinite(sc0) && sc0 !== 0) queueOffline(mode, sc0);
      return Promise.resolve({ data: null, error: { kind: "unavailable" }, queued: true });
    }
    var who = me(), sc = Math.round(Number(score));
    if (!isFinite(sc)) sc = 0;
    if (!who.name) return Promise.resolve({ data: null, error: { kind: "invalid-request" } });
    if (who.guest && !GUEST_RE.test(who.name)) {
      return Promise.resolve({ data: null, error: { kind: "invalid-request" } });
    }
    var valid = false;
    for (var i = 0; i < MODES.length; i++) if (MODES[i].id === mode) valid = true;
    if (!valid) return Promise.resolve({ data: null, error: { kind: "invalid-request" } });

    var c = cloud(), d = c.database();
    var row = { game: GAME, mode: mode, nickname: who.name, score: sc };
    if (who.guest) row.device_id = c.scores.deviceId();
    var rg = c.scores.region ? c.scores.region() : null;
    if (rg) row.region = rg;
    /* 头像快照：登录玩家带上个人中心里那张，榜上这一行才有脸（访客没有账号，也就没有头像） */
    if (!who.guest) {
      var av = (c.avatar && c.avatar.get) ? c.avatar.get() : "";
      if (av && av.length <= AVA_CLOUD_MAX && AVA_MIME.test(av)) row.avatar = av;
    }

    return d.from(TABLE).select("score")
      .eq("game", GAME).eq("mode", mode).eq("nickname", who.name)
      .order("score", { ascending: false }).limit(1)
      .then(function (r) {
        var best = r && r.data && r.data[0];
        if (best && Number(best.score) >= sc) return { data: null, error: null, skipped: true };
        if (!who.guest && c.setNick) c.setNick(who.name);
        return d.from(TABLE).insert(row).select("game, mode, nickname, score, created_at");
      })
      .then(function (r) {
        if (r && r.skipped) return r;
        if (!r || r.error) {
          /* 网络类失败（断网 / 限流 / 云暂时不可用）：进离线队列，联网后自动补榜；
             参数类失败（invalid-request 等）重试没有意义，不进队列。 */
          var k = (r && r.error && r.error.kind) || "error";
          if (k !== "invalid-request" && k !== "permission-denied" && k !== "not-found") {
            queueOffline(mode, sc);
            r = r || { data: null, error: { kind: "error" } };
            r.queued = true;
          }
          return r;
        }
        if (isOpen() && cur.mode === mode) load(mode);
        return r;
      });
  }

  /* ═══════════ 面板开关 ═══════════ */
  function isOpen() { return panel && !panel.classList.contains("hidden"); }
  /* 开合时广播 panel:open / panel:close —— 贪吃蛇 / 井字棋据此把局面暂停 */
  function notify(openNow) {
    try {
      document.dispatchEvent(new CustomEvent(openNow ? "panel:open" : "panel:close",
        { detail: { name: "grank" } }));
    } catch (e) {}
  }
  function open(mode) {
    if (!panel) return;
    var was = isOpen();
    panel.classList.remove("hidden");
    load(mode || cur.mode);
    if (btnClose) btnClose.focus();
    if (!was) notify(true);
  }
  function close() {
    if (!panel || !isOpen()) return;
    panel.classList.add("hidden");
    notify(false);
  }

  if (btnClose) btnClose.addEventListener("click", close);
  panel.addEventListener("click", function (e) { if (e.target === panel) close(); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && isOpen()) { e.preventDefault(); close(); }
  });
  if (tabsEl) {
    tabsEl.addEventListener("click", function (e) {
      var b = e.target && e.target.closest ? e.target.closest(".grank-tab") : null;
      if (!b) return;
      load(b.getAttribute("data-mode"));
    });
  }

  /* 离线队列：注册重发函数 + 启动时先试一轮（断网时入队的旧成绩，回来就补上） */
  if (global.ScoreQueue) {
    global.ScoreQueue.register("game", function (e) {
      var d = e && e.data;
      if (!d || d.game !== GAME) return { data: null, error: { kind: "invalid-request" } };
      return submit(d.mode, d.score);
    });
    global.ScoreQueue.flush();
  }

  global.GameRank = {
    MODES: MODES,
    game: GAME,
    submit: submit,
    open: open,
    close: close,
    isOpen: isOpen,
    reload: function () { load(cur.mode); },
    mode: function () { return cur.mode; },
    modeLabel: modeLabel,
    _state: cur                                                    /* 测试用只读快照 */
  };
})(window);
