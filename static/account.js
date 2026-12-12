/* ══════════════════════════════════════════════════════════════
   账号与云存档页
   ──────────────────────────────────────────────────────────────
   · 邮箱密码登录 / 邮箱验证码登录 / 验证注册（验证码 + 密码）/ 找回密码
   · 登录后展示云端存档（金币、已购皮肤、更新时间）并提供手动同步
   · 所有网络与权限错误都会给出中文提示，不静默失败
   · 纯外链脚本、无内联代码（CSP 同源白名单）
   ══════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var CLOUD = window.WowCloud;
  var root = document.getElementById("ac-root");
  if (!root || !CLOUD) return;

  var $ = function (id) { return document.getElementById(id); };
  var elGuest = $("ac-guest");
  var elUserBox = $("ac-user");
  var elMsg = $("ac-msg");
  var elMsg2 = $("ac-msg2");
  var elFacts = $("ac-facts");
  var elWho = $("ac-who");
  var elNick = $("ac-nick");
  var elSyncBtn = $("ac-sync");

  /* ═══════════ 提示与文案 ═══════════ */
  function msg(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "ac-msg" + (kind ? " is-" + kind : "");
  }
  function busy(btn, on, textWhenBusy) {
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.textContent = textWhenBusy || "处理中…";
      btn.disabled = true;
    } else {
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
      btn.disabled = false;
    }
  }
  /* 认证错误统一翻成中文（错误分类见 cloud.js 的 describe） */
  function authMsg(err, ctx) {
    if (!err) return "";
    var k = err.kind || "";
    if (k === "unauthenticated") {
      return ctx === "pw" ? "邮箱或密码不正确，请重试" :
        (ctx === "otp" ? "验证码不正确或已过期，请重新输入或重新获取" : "登录状态已失效，请重新登录");
    }
    if (k === "permission-denied") return CLOUD.describe(err);
    if (k === "network") return "网络连接失败，请检查网络后重试";
    if (k === "rate-limited") return "操作太频繁，请等一会儿再试";
    if (k === "backend-unavailable") return "云服务暂时不可用，请稍后重试";
    if (k === "invalid-request") return "填写的信息有误，请检查后重试";
    return CLOUD.describe(err);
  }
  function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || "").trim()); }
  function validPass(v) { return String(v || "").length >= 8; }

  /* 登录成功后的跳转目标（只允许站内相对路径）
     ⚠️ 两道防线：
     1. 浏览器解析 URL 前会先剥掉所有 \t \n \r（/​%09/evil.com → //evil.com），
        所以先把这三个字符剥干净再做前缀判断；
     2. new URL(n, origin).origin 必须等于本站 origin，任何协议相对/
        反斜杠/编码花样都过不了这一关。 */
  function nextPath() {
    try {
      var n = new URLSearchParams(location.search).get("next") || "";
      var clean = String(n).replace(/[\t\n\r]/g, "");
      if (clean.charAt(0) === "/" && clean.charAt(1) !== "/" && clean.charAt(1) !== "\\") {
        var u = new URL(clean, location.origin);
        if (u.origin === location.origin) return clean;
      }
    } catch (e) {}
    return "";
  }

  /* 右上角返回叉：从排行榜「去登录」跳来时回到来源页（跑酷页），否则回首页。
     手机上主题导航折叠成汉堡按钮，没这个叉容易卡在登录页出不去。 */
  var elBack = $("ac-back");
  if (elBack) {
    var from = nextPath();
    if (from) elBack.setAttribute("href", from);
  }

  /* ═══════════ 标签页 ═══════════ */
  var tabs = document.querySelectorAll(".ac-tab");
  function showPane(name) {
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].dataset.tab === name;
      tabs[i].classList.toggle("is-on", on);
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    var forms = document.querySelectorAll(".ac-form[data-pane]");
    for (var j = 0; j < forms.length; j++) {
      forms[j].classList.toggle("hidden", forms[j].dataset.pane !== name);
    }
    msg(elMsg, "");
  }
  for (var t = 0; t < tabs.length; t++) {
    tabs[t].addEventListener("click", function () { showPane(this.dataset.tab); });
  }

  /* ═══════════ 验证码：发送与重发倒计时 ═══════════
     发送和提交是两个独立动作：这里只负责发码并把 challenge 存下来，
     提交时绝不再发新码（见 verify 分支）。 */
  var pending = {};              // { pw?:..., otp: {...}, reg: {...}, find: {...} }

  function startCountdown(btn, label) {
    var left = 60;
    btn.disabled = true;
    btn.textContent = label + "（" + left + "s）";
    var timer = setInterval(function () {
      left -= 1;
      if (left <= 0) {
        clearInterval(timer);
        btn.disabled = false;
        btn.textContent = label;
        return;
      }
      btn.textContent = label + "（" + left + "s）";
    }, 1000);
  }

  function sendCode(kind, email, btn, noteEl, label) {
    if (!isEmail(email)) { msg(elMsg, "请先填写正确的邮箱地址", "bad"); return; }
    busy(btn, true, "发送中…");
    CLOUD.auth().sendOtp({ email: email }).then(function (r) {
      busy(btn, false);
      if (r.error) { msg(elMsg, authMsg(r.error), "bad"); return; }
      pending[kind] = {
        email: email,
        verificationId: r.data.verificationId,
        isExistingUser: !!r.data.isExistingUser
      };
      startCountdown(btn, label);
      var extra = "";
      if (kind === "otp" && !pending[kind].isExistingUser) {
        extra = "（这个邮箱还没有账号，请切到「注册」标签，用验证码 + 密码完成注册）";
      }
      if (kind === "reg" && pending[kind].isExistingUser) {
        extra = "（这个邮箱已经注册过了，可以直接用「密码登录」或「验证码登录」）";
      }
      msg(elMsg, "验证码已发送到 " + email + "，请查收邮件。" + extra, "ok");
      if (noteEl) noteEl.textContent = "";
    });
  }

  function bindSend(btnId, kind, emailId, label) {
    var btn = $(btnId), emailEl = $(emailId);
    if (!btn || !emailEl) return;
    btn.addEventListener("click", function () {
      sendCode(kind, emailEl.value.trim(), btn, null, label);
    });
  }
  bindSend("ac-otp-send", "otp", "ac-otp-email", "获取验证码");
  bindSend("ac-reg-send", "reg", "ac-reg-email", "获取验证码");

  /* 找回密码走的是另一条接口：resetPasswordForEmail 本身就是「发码」，
     它返回的 challenge 要留到提交那一步用（提交时不再发新码）。 */
  (function bindFindSend() {
    var btn = $("ac-find-send"), emailEl = $("ac-find-email");
    if (!btn || !emailEl) return;
    btn.addEventListener("click", function () {
      var email = emailEl.value.trim();
      if (!isEmail(email)) { msg(elMsg, "请先填写正确的邮箱地址", "bad"); return; }
      busy(btn, true, "发送中…");
      CLOUD.auth().resetPasswordForEmail(email).then(function (r) {
        busy(btn, false);
        if (r.error) { msg(elMsg, authMsg(r.error), "bad"); return; }
        pending.find = { email: email, challenge: r.data };
        startCountdown(btn, "发送验证码");
        msg(elMsg, "验证码已发送到 " + email + "，请查收邮件后填写新密码", "ok");
      });
    });
  })();

  function requireChallenge(kind, email, formLabel) {
    var p = pending[kind];
    if (!p || p.email !== email) {
      msg(elMsg, "请先点「" + formLabel + "」获取邮箱验证码，再提交", "bad");
      return null;
    }
    return p;
  }

  /* ═══════════ ① 邮箱 + 密码登录 ═══════════ */
  $("ac-form-pw").addEventListener("submit", function (e) {
    e.preventDefault();
    var email = $("ac-pw-email").value.trim();
    var pass = $("ac-pw-pass").value;
    if (!isEmail(email)) { msg(elMsg, "请填写正确的邮箱地址", "bad"); return; }
    if (!pass) { msg(elMsg, "请输入密码", "bad"); return; }
    var btn = $("ac-pw-go");
    busy(btn, true, "登录中…");
    CLOUD.auth().signInWithPassword({ email: email, password: pass }).then(function (r) {
      busy(btn, false);
      if (r.error) { msg(elMsg, authMsg(r.error, "pw"), "bad"); return; }
      CLOUD.clearSessionCache();
      msg(elMsg, "登录成功，正在同步云存档…", "ok");
      afterLogin();
    });
  });

  /* ═══════════ ② 邮箱验证码登录 ═══════════ */
  $("ac-form-otp").addEventListener("submit", function (e) {
    e.preventDefault();
    var email = $("ac-otp-email").value.trim();
    var code = $("ac-otp-code").value.trim();
    if (!isEmail(email)) { msg(elMsg, "请填写正确的邮箱地址", "bad"); return; }
    if (!code) { msg(elMsg, "请输入收到的验证码", "bad"); return; }
    var p = requireChallenge("otp", email, "获取验证码");
    if (!p) return;
    if (!p.isExistingUser) {
      msg(elMsg, "这个邮箱还没有账号，请切到「注册」标签，用验证码 + 密码完成注册", "bad");
      return;
    }
    var btn = $("ac-otp-go");
    busy(btn, true, "登录中…");
    CLOUD.auth().verifyOtp({
      email: p.email,
      verificationId: p.verificationId,
      isExistingUser: true,
      token: code
    }).then(function (r) {
      busy(btn, false);
      if (r.error) { msg(elMsg, authMsg(r.error, "otp"), "bad"); return; }
      pending.otp = null;
      CLOUD.clearSessionCache();
      msg(elMsg, "登录成功，正在同步云存档…", "ok");
      afterLogin();
    });
  });

  /* ═══════════ ③ 注册（验证码 + 密码） ═══════════ */
  $("ac-form-reg").addEventListener("submit", function (e) {
    e.preventDefault();
    var email = $("ac-reg-email").value.trim();
    var code = $("ac-reg-code").value.trim();
    var pass = $("ac-reg-pass").value;
    if (!isEmail(email)) { msg(elMsg, "请填写正确的邮箱地址", "bad"); return; }
    if (!code) { msg(elMsg, "请输入收到的验证码", "bad"); return; }
    if (!validPass(pass)) { msg(elMsg, "密码至少 8 位", "bad"); return; }
    var p = requireChallenge("reg", email, "获取验证码");
    if (!p) return;
    if (p.isExistingUser) {
      msg(elMsg, "这个邮箱已经注册过了，请改用「密码登录」或「验证码登录」", "bad");
      return;
    }
    var btn = $("ac-reg-go");
    busy(btn, true, "注册中…");
    CLOUD.auth().verifyOtp({
      email: p.email,
      verificationId: p.verificationId,
      isExistingUser: false,
      token: code,
      password: pass
    }).then(function (r) {
      busy(btn, false);
      if (r.error) { msg(elMsg, authMsg(r.error, "otp"), "bad"); return; }
      pending.reg = null;
      CLOUD.clearSessionCache();
      msg(elMsg, "注册成功，已自动登录，正在同步云存档…", "ok");
      afterLogin();
    });
  });

  /* ═══════════ ④ 找回密码 ═══════════ */
  $("ac-form-find").addEventListener("submit", function (e) {
    e.preventDefault();
    var email = $("ac-find-email").value.trim();
    var code = $("ac-find-code").value.trim();
    var pass = $("ac-find-pass").value;
    if (!isEmail(email)) { msg(elMsg, "请填写正确的邮箱地址", "bad"); return; }
    if (!code) { msg(elMsg, "请输入收到的验证码", "bad"); return; }
    if (!validPass(pass)) { msg(elMsg, "新密码至少 8 位", "bad"); return; }
    var p = pending.find;
    if (!p || p.email !== email || !p.challenge) {
      msg(elMsg, "请先点「发送验证码」获取邮箱验证码，再提交", "bad");
      return;
    }
    var btn = $("ac-find-go");
    busy(btn, true, "重设中…");
    p.challenge.updateUser({ nonce: code, password: pass }).then(function (r) {
      busy(btn, false);
      if (r.error) { msg(elMsg, authMsg(r.error, "otp"), "bad"); return; }
      pending.find = null;
      CLOUD.clearSessionCache();
      msg(elMsg, "密码已重设，正在同步云存档…", "ok");
      afterLogin();
    });
  });

  /* ═══════════ 登录成功后的收尾 ═══════════ */
  function afterLogin() {
    CLOUD.session(true).then(function () {
      return CLOUD.wallet.sync();
    }).then(function (r) {
      if (r && r.ok) {
        msg(elMsg, "登录成功，云存档已同步（" + r.coins + " 金币 · " + r.owned + " 件皮肤）", "ok");
      } else if (r && r.error && !r.needLogin) {
        msg(elMsg, "已登录，但云存档同步失败：" + CLOUD.describe(r.error), "bad");
      }
      renderUser();
      var next = nextPath();
      if (next) setTimeout(function () { location.assign(next); }, 700);
    });
  }

  /* ═══════════ 已登录面板 ═══════════ */
  function fact(label, value) {
    return "<li><span>" + label + "</span><b>" + value + "</b></li>";
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtTime(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "/" + p(d.getMonth() + 1) + "/" + p(d.getDate()) + " " +
      p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function renderUser() {
    var u = CLOUD.user();
    if (!u) {
      elGuest.classList.remove("hidden");
      elUserBox.classList.add("hidden");
      return;
    }
    elGuest.classList.add("hidden");
    elUserBox.classList.remove("hidden");
    elWho.textContent = u.email || "云账号";
    if (elNick) elNick.value = CLOUD.nick();
    refreshFacts();
  }

  /* 三块数据互不依赖 —— 并行发，谁先回来先显示各自的占位行。
     旧版是三层 then 串行（wallet → mine → rankAbove），最慢时三倍 RTT。
     渲染用一个快照对象，避免「后回来的旧请求」把新结果覆盖掉。 */
  var factsSeq = 0;                  // 请求批次号：只有最新一批允许上屏
  var factsAt = 0;                   // 上次自动刷新的时间戳（节流用）
  var FACTS_TTL = 30000;             // 自动刷新最短间隔 30 秒

  /* ── 排行榜最好成绩（2026-11-28 换成读 D1）──
     这里原来读 CLOUD.scores.mine()，那是旧云的 runner_scores（跑酷成绩表），
     而扫雷 / 木鱼的成绩早就迁到 D1 了 —— 两张表不通，所以登录后这一行
     永远是「还没有上榜记录」，看起来就像读取失败。现在扫雷、木鱼各查一次，
     各占一行。

     镜像域没有 Functions：读接口按 hostname 指回主站（与 wfrank.js 同一做法）。 */
  var D1_ORIGIN = "https://wow-d9s.pages.dev";
  var MIRROR_HOST = "wow-blog.app.workbuddy.host";
  function d1Url(p) {
    return (location.hostname === MIRROR_HOST ? D1_ORIGIN : "") + p;
  }
  function d1Json(path, tries) {
    var n = tries || 2, last = null;
    function once() {
      return fetch(d1Url(path), {
        headers: { "cache-control": "no-cache" },
        /* 单次 6 秒、最多两轮：原来 12 秒×2 在主站卡住时要等半分钟才显示失败 */
        signal: (typeof AbortSignal !== "undefined" && AbortSignal.timeout)
          ? AbortSignal.timeout(6000) : undefined
      }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      }).catch(function (e) {
        last = e;
        if (--n > 0) return new Promise(function (res) { setTimeout(res, 800); }).then(once);
        throw last;
      });
    }
    return once();
  }
  /* 榜上的名字：登录账号是自己的昵称，访客是「访客 N」（与提交成绩时同一个口径） */
  function rankName() {
    var n = "";
    try { n = CLOUD.nick ? (CLOUD.nick() || "") : ""; } catch (e) {}
    if (!n) { try { n = sessionStorage.getItem("rank-guest-name") || ""; } catch (e) {} }
    return String(n || "").trim();
  }
  function fmtSec(n) {
    var s = Math.max(0, Math.round(Number(n) || 0));
    if (s < 60) return s + " 秒";
    var m = Math.floor(s / 60), r = s % 60;
    return m + " 分" + (r ? " " + (r < 10 ? "0" + r : r) + " 秒" : "");
  }
  function fmtNum(n) {
    var s = String(Math.max(0, Math.round(Number(n) || 0)));
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  var MS_MODES = [["easy", "简单"], ["mid", "中等"], ["hard", "困难"]];

  /* 扫雷：三个固定难度各查一次（daily 每天清零，列出来会误导），只报上榜的。
     全都没查通时要把错误抛出去 —— 否则调用方只能看到「空」，会把
     「网络挂了」显示成「还没有上榜记录」，等于把故障说成没成绩。 */
  function bestMinesweeper(name) {
    return Promise.all(MS_MODES.map(function (m) {
      return d1Json("/api/scores/ms?mode=" + m[0] + "&nickname=" + encodeURIComponent(name))
        .then(function (b) { return { k: m[1], v: (b && b.row) ? Number(b.row.seconds) || 0 : null, ok: true }; })
        .catch(function () { return { k: m[1], v: null, ok: false }; });
    })).then(function (rows) {
      var parts = [], okCount = 0, i;
      for (i = 0; i < rows.length; i++) {
        if (rows[i].ok) okCount++;
        if (rows[i].v !== null) parts.push(rows[i].k + " " + fmtSec(rows[i].v));
      }
      if (!okCount) throw new Error("all_failed");
      return parts.join(" · ");
    });
  }
  function bestWoodfish(name) {
    return d1Json("/api/scores/wf?nickname=" + encodeURIComponent(name)).then(function (b) {
      return (b && b.row) ? fmtNum(b.row.clicks) + " 次" : "";
    });
  }

  function refreshFacts(force) {
    if (!elFacts) return;
    /* 自动触发（renderUser 等）在 30 秒内不重复打网络；手动按钮传 force=true 直接刷 */
    if (!force && factsAt && Date.now() - factsAt < FACTS_TTL) return;
    factsAt = Date.now();
    var seq = ++factsSeq;
    elFacts.innerHTML = fact("云端存档", "读取中…") + fact("排行榜", "读取中…");

    var slots = { wallet: "读取中…", ms: "读取中…", wf: "读取中…" };

    function paint() {
      if (seq !== factsSeq) return;          // 已被更新的一批取代，丢弃
      var html = "";
      html += fact("云端存档", slots.wallet);
      html += fact("扫雷最好成绩", slots.ms);
      html += fact("木鱼最好成绩", slots.wf);
      elFacts.innerHTML = html;
    }

    CLOUD.wallet.pull().then(function (r) {
      if (r.error) {
        slots.wallet = "读取失败：" + esc(CLOUD.describe(r.error));
      } else if (!r.data) {
        slots.wallet = "还没有（在游戏里赚到金币后会自动上传）";
      } else {
        var row = r.data;
        var ownedN = Array.isArray(row.owned) ? row.owned.length : 0;
        slots.wallet = (Number(row.coins) || 0) + " 金币 ｜ " + ownedN + " 件皮肤 ｜ " +
          esc(row.skin || "默认") + " / " + esc(row.coin_skin || "默认") + " ｜ 最近同步 " +
          esc(fmtTime(row.updated_at));
      }
      paint();
    });

    var name = rankName();
    if (!name) {
      slots.ms = "未上榜（登录或用「访客 N」玩一局后自动上榜）";
      slots.wf = "未上榜（登录或用「访客 N」玩一局后自动上榜）";
      paint();
      return;
    }
    bestMinesweeper(name).then(function (v) {
      if (seq !== factsSeq) return;
      slots.ms = v || "还没有上榜记录";
      paint();
    }).catch(function () {
      if (seq !== factsSeq) return;
      slots.ms = "读取失败（榜单可能暂时不可用）";
      paint();
    });
    bestWoodfish(name).then(function (v) {
      if (seq !== factsSeq) return;
      slots.wf = v || "还没有上榜记录";
      paint();
    }).catch(function () {
      if (seq !== factsSeq) return;
      slots.wf = "读取失败（榜单可能暂时不可用）";
      paint();
    });
  }

  if (elSyncBtn) {
    elSyncBtn.addEventListener("click", function () {
      busy(elSyncBtn, true, "同步中…");
      CLOUD.wallet.sync().then(function (r) {
        busy(elSyncBtn, false);
        if (r.ok) {
          msg(elMsg2, "同步完成：" + r.coins + " 金币 · " + r.owned + " 件皮肤已存到云端", "ok");
        } else {
          msg(elMsg2, (r.needLogin ? "登录状态已过期，请重新登录" : "同步失败：" + CLOUD.describe(r.error)), "bad");
        }
        refreshFacts(true);
      });
    });
  }

  $("ac-reload").addEventListener("click", function () {
    CLOUD.clearSessionCache();
    CLOUD.session(true).then(function () { renderUser(); });
    refreshFacts(true);
  });

  $("ac-signout").addEventListener("click", function () {
    CLOUD.signOut().then(function () {
      msg(elMsg2, "");
      msg(elMsg, "已退出登录。本地存档仍然保留，可继续离线游玩。", "ok");
      renderUser();
      showPane("pw");
    });
  });

  $("ac-nick-save").addEventListener("click", function () {
    var v = CLOUD.setNick(elNick.value);
    if (!v) { msg(elMsg2, "昵称不能为空", "bad"); return; }
    elNick.value = v;
    msg(elMsg2, "昵称已保存：" + v + "，以后提交成绩就用这个名字", "ok");
    if (CLOUD.user()) CLOUD.wallet.sync().then(function () { refreshFacts(true); });
  });

  $("ac-form-chpw").addEventListener("submit", function (e) {
    e.preventDefault();
    var oldP = $("ac-old").value, newP = $("ac-new").value;
    if (!oldP || !validPass(newP)) { msg(elMsg2, "请填写当前密码，新密码至少 8 位", "bad"); return; }
    var btn = $("ac-chpw-go");
    busy(btn, true, "提交中…");
    CLOUD.auth().resetPasswordForOld({ oldPassword: oldP, newPassword: newP }).then(function (r) {
      busy(btn, false);
      if (r.error) { msg(elMsg2, authMsg(r.error), "bad"); return; }
      $("ac-old").value = ""; $("ac-new").value = "";
      msg(elMsg2, "密码已修改", "ok");
    });
  });

  /* ═══════════ 数据与隐私（第 29 项） ═══════════ */
  function snapshotStorage(store) {
    var out = {};
    try {
      for (var i = 0; i < store.length; i++) {
        var k = store.key(i);
        var v = store.getItem(k);
        /* 登录凭证不导出：导出文件常被发给他人求助，带 token 等于交出账号。
           键名含凭证字样、或值形如 JWT（以 eyJ 开头）的一律过滤（2026-10-21 审查补） */
        if (/token|auth|session|secret|credential|password/i.test(k) || /^eyJ/.test(String(v || ""))) {
          out[k] = "[已过滤：登录凭证]";
          continue;
        }
        out[k] = v;
      }
    } catch (e) { /* 隐私模式等场景读不到就跳过 */ }
    return out;
  }

  function stamp() {
    var d = new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes());
  }

  $("ac-export").addEventListener("click", function () {
    var btn = this, u = CLOUD.user();
    busy(btn, true, "整理中…");
    var data = {
      app: "wow-entertainment-site",
      version: 1,
      exportedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      account: u ? { id: u.id, email: u.email || "" } : null,
      cloud: { wallet: null, settings: null },
      local: snapshotStorage(window.localStorage),
      session: snapshotStorage(window.sessionStorage)
    };
    var finish = function () {
      try {
        var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "wow-export-" + stamp() + ".json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
        msg(elMsg2, "已导出：云存档与本地偏好都在这个 JSON 里，请妥善保管", "ok");
      } catch (e) {
        msg(elMsg2, "导出失败：浏览器拦截了下载，请检查站点权限", "bad");
      }
      busy(btn, false);
    };
    var pulls = [];
    if (u) {
      pulls.push(CLOUD.wallet.pull().then(function (r) { data.cloud.wallet = (r && !r.error) ? r.data : { error: (r && CLOUD.describe(r.error)) || "读取失败" }; }));
      pulls.push(CLOUD.settings.pull().then(function (r) { data.cloud.settings = (r && !r.error && r.data) ? r.data.settings : (r && r.data ? null : { error: (r && CLOUD.describe(r.error)) || "读取失败" }); }));
    }
    Promise.all(pulls).then(finish, finish);
  });

  $("ac-clear-scores").addEventListener("click", function () {
    if (!window.confirm("确定清除云端战绩？井字棋与贪吃蛇的云端成绩（含榜单记录）会被删除，金币与皮肤云存档保留。本操作不可撤销。")) return;
    var btn = this;
    busy(btn, true, "清除中…");
    var games = ["ttt", "snake"];
    Promise.all(games.map(function (g) { return CLOUD.games.clearMy(g); })).then(function (rs) {
      busy(btn, false);
      var ok = 0, fail = 0;
      rs.forEach(function (r) { if (r && !r.error) ok++; else fail++; });
      if (ok > 0) {
        msg(elMsg2, "云端战绩已清除（" + ok + "/" + games.length + " 类）。榜单刷新后即看不到旧成绩", "ok");
        refreshFacts(true);
      } else {
        msg(elMsg2, "清除失败：" + CLOUD.describe((rs[0] && rs[0].error) || {}), "bad");
      }
    });
  });

  /* ═══════════ 启动 ═══════════ */
  if (!CLOUD.available()) {
    msg(elMsg, "云服务组件未加载，请刷新页面重试", "bad");
    return;
  }
  CLOUD.wallet.bindAutoPush();
  CLOUD.onAuthChange(function () { renderUser(); });
  CLOUD.session().then(function (r) {
    if (r && r.data) {
      renderUser();
      /* 存档同步完只重画钱包那一行；成绩没变，别再多打一轮榜单接口 */
      CLOUD.wallet.sync().then(function () { refreshFacts(); });
    } else {
      renderUser();
    }
  });
})();
