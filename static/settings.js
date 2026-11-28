/* ══════════════════════════════════════════════════════════════
   设置页（/settings/，2026-10-17；2026-11-28 重做无障碍区）
   ──────────────────────────────────────────────────────────────
   把个人中心里的「设置」搬到独立页面：
     · 浅色主题（与页头开关同一套 data-theme / sessionStorage）
     · 大字号 / 减少动效与闪烁（两个开关）
     · 配色模式（单选组）：标准 / 高对比 / 红绿色弱 / 蓝黄色弱 / 灰度
   读写口径与 /meplus.js 完全一致：
     localStorage["wow-a11y-v1"] = { big, calm, hc, mode }
     sessionStorage["pref-theme"] = "light" | "dark"
   只在本机生效，不写云端、不跟账号同步。
   纯外链脚本，无内联代码（CSP 同源白名单）。

   2026-11-28 为什么改成单选组：
     原来「高对比」是一个开关，色盲模式要加就是第二个、第三个开关并排摆，
     用户明确说「不要做成并列开关」。改成一组单选后，配色只有一处入口。
     存储里仍保留 hc 字段（meplus.js 与老版本页面都在读），
     它等于 mode === "hc"，两边不会打架。
   ══════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var root = document.getElementById("set-root");
  if (!root) return;

  var html = document.documentElement;
  var KEY = "wow-a11y-v1";

  /* 五种配色模式 → 挂在 <html> 上的类名 */
  var MODES = ["standard", "hc", "cb-rg", "cb-by", "mono"];
  var MODE_CLASS = {
    hc: "a11y-hc",
    "cb-rg": "a11y-cb-rg",
    "cb-by": "a11y-cb-by",
    mono: "a11y-mono"
  };
  var MODE_TEXT = {
    standard: "已切到标准配色",
    hc: "已切到高对比：加深文字与边框",
    "cb-rg": "已切到红绿色弱配色：红绿换成蓝与琥珀",
    "cb-by": "已切到蓝黄色弱配色：蓝黄换成青与品红",
    mono: "已切到灰度：整站去色，只看明暗"
  };
  var MODE_NOTE = {
    standard: "",
    hc: "背景图与半透明层会被压下去，文字边框加深。",
    "cb-rg": "红 / 绿这一对靠颜色区分的地方，换成蓝 / 琥珀，另加明暗差。",
    "cb-by": "蓝 / 黄这一对换成青 / 品红，另加明暗差。",
    mono: "整站黑白，适合完全分不清色相时用。"
  };

  var btnBig = document.getElementById("set-big");
  var btnCalm = document.getElementById("set-calm");
  var btnTheme = document.getElementById("set-theme");
  var btnReset = document.getElementById("set-reset");
  var segBox = document.getElementById("set-mode");
  var hintEl = document.getElementById("set-hint");
  var noteEl = document.getElementById("set-mode-note");

  function segBtns() {
    return segBox ? segBox.querySelectorAll("[data-mode]") : [];
  }

  /* 老版本只存了 hc 布尔值：读出来补成 mode，避免升级后设置被重置 */
  function normMode(raw) {
    var m = raw && typeof raw.mode === "string" ? raw.mode : "";
    if (MODES.indexOf(m) !== -1) return m;
    return raw && raw.hc ? "hc" : "standard";
  }

  function load() {
    var o = { big: false, calm: false, hc: false, mode: "standard" };
    try {
      var raw = JSON.parse(localStorage.getItem(KEY) || "null");
      if (raw && typeof raw === "object") {
        o.big = !!raw.big;
        o.calm = !!raw.calm;
        o.mode = normMode(raw);
        o.hc = o.mode === "hc";
      }
    } catch (e) {}
    return o;
  }

  var A11Y = load();

  function apply() {
    html.classList.toggle("a11y-big", !!A11Y.big);
    html.classList.toggle("a11y-calm", !!A11Y.calm);
    for (var k in MODE_CLASS) {
      if (!Object.prototype.hasOwnProperty.call(MODE_CLASS, k)) continue;
      html.classList.toggle(MODE_CLASS[k], A11Y.mode === k);
    }
  }

  function paintTheme() {
    if (!btnTheme) return;
    var light = html.dataset.theme === "light";
    btnTheme.classList.toggle("is-on", light);
    btnTheme.setAttribute("aria-checked", light ? "true" : "false");
  }

  function paint() {
    var pairs = [[btnBig, A11Y.big], [btnCalm, A11Y.calm]];
    for (var i = 0; i < pairs.length; i++) {
      var el = pairs[i][0];
      if (!el) continue;
      el.classList.toggle("is-on", !!pairs[i][1]);
      el.setAttribute("aria-checked", pairs[i][1] ? "true" : "false");
    }
    var bs = segBtns();
    for (var j = 0; j < bs.length; j++) {
      var on = bs[j].getAttribute("data-mode") === A11Y.mode;
      bs[j].classList.toggle("is-on", on);
      bs[j].setAttribute("aria-checked", on ? "true" : "false");
      /* 单选组里只有选中项能被 Tab 停住，方向键在组内移动 */
      bs[j].setAttribute("tabindex", on ? "0" : "-1");
    }
    if (noteEl) noteEl.textContent = MODE_NOTE[A11Y.mode] || "";
    paintTheme();
  }

  /* 屏幕阅读器也能听到结果：开关本身有 aria-checked，这里补一句文字反馈 */
  function say(text) {
    if (hintEl) hintEl.textContent = text;
  }

  function save(a11y) {
    A11Y.hc = A11Y.mode === "hc";
    try { localStorage.setItem(KEY, JSON.stringify(A11Y)); } catch (e) {}
    apply();
    paint();
    if (a11y) {
      document.dispatchEvent(new CustomEvent("a11y:change", {
        detail: { big: !!A11Y.big, calm: !!A11Y.calm, hc: !!A11Y.hc, mode: A11Y.mode }
      }));
    }
  }

  if (btnBig) btnBig.addEventListener("click", function () {
    A11Y.big = !A11Y.big; save(true); say(A11Y.big ? "已开启大字号" : "已关闭大字号");
  });
  if (btnCalm) btnCalm.addEventListener("click", function () {
    A11Y.calm = !A11Y.calm; save(true);
    say(A11Y.calm ? "已开启减少动效与闪烁" : "已关闭减少动效与闪烁");
  });

  if (segBox) {
    segBox.addEventListener("click", function (e) {
      var t = e.target;
      while (t && t !== segBox && !t.getAttribute("data-mode")) t = t.parentNode;
      if (!t || t === segBox) return;
      var m = t.getAttribute("data-mode");
      if (MODES.indexOf(m) === -1 || m === A11Y.mode) return;
      A11Y.mode = m;
      save(true);
      say(MODE_TEXT[m]);
    });
    /* 方向键 / Home / End：单选组的键盘惯例 */
    segBox.addEventListener("keydown", function (e) {
      var k = e.key, idx = MODES.indexOf(A11Y.mode);
      if (idx === -1) idx = 0;
      var next = -1;
      if (k === "ArrowRight" || k === "ArrowDown") next = (idx + 1) % MODES.length;
      else if (k === "ArrowLeft" || k === "ArrowUp") next = (idx - 1 + MODES.length) % MODES.length;
      else if (k === "Home") next = 0;
      else if (k === "End") next = MODES.length - 1;
      if (next === -1) return;
      e.preventDefault();
      A11Y.mode = MODES[next];
      save(true);
      say(MODE_TEXT[A11Y.mode]);
      var bs = segBtns();
      if (bs[next] && bs[next].focus) bs[next].focus();
    });
  }

  if (btnTheme) {
    btnTheme.addEventListener("click", function () {
      var to = html.dataset.theme === "light" ? "dark" : "light";
      html.dataset.theme = to;
      try { sessionStorage.setItem("pref-theme", to); } catch (e) {}
      paintTheme();
      say(to === "light" ? "已切换到浅色主题" : "已切换到深色主题");
      document.dispatchEvent(new CustomEvent("theme:change", { detail: to }));
    });
  }

  if (btnReset) {
    btnReset.addEventListener("click", function () {
      A11Y = { big: false, calm: false, hc: false, mode: "standard" };
      html.dataset.theme = "dark";
      try { sessionStorage.setItem("pref-theme", "dark"); } catch (e) {}
      save(true);
      say("已恢复默认设置");
      document.dispatchEvent(new CustomEvent("theme:change", { detail: "dark" }));
    });
  }

  apply();
  paint();

  /* 供测试与探针读取状态 */
  window.__setState = function () {
    return {
      big: !!A11Y.big,
      calm: !!A11Y.calm,
      hc: A11Y.mode === "hc",
      mode: A11Y.mode,
      theme: html.dataset.theme || "dark",
      classes: html.className,
    };
  };
})();
