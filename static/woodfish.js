/* ══════════════════════════════════════════════════════════════
   敲木鱼（/woodfish/，2026-11-21）
   ──────────────────────────────────────────────────────────────
   · 点一下木鱼：功德 +1、木鱼下压、槌子敲击、飘字、一声「笃」
   · 音效用 WebAudio 现场合成（噪声瞬态 + 不谐和共鸣模态），不额外下音频文件；
     第一次点击时才建 AudioContext（浏览器要求用户手势后才能出声）
   · 累计次数存本机 localStorage（wow-wf-count-v1），换设备从 0 起；
     云排行榜只收「这台设备的累计次数」，由 wfrank.js 负责上报
   · 成就交给 gameach.js：本页 report({kind:"tap"}) 累计，1 万次解锁「手指酸痛者」
   · 纯外链脚本、无内联代码（CSP 同源白名单）。对外暴露 window.WowWoodfish
   ══════════════════════════════════════════════════════════════ */
(function (global) {
  "use strict";

  var root = document.getElementById("wf-root");
  if (!root) return;

  var KEY = "wow-wf-count-v1";
  var SEND_EVERY = 12;          // 每敲 12 下上报一次
  var SEND_IDLE_MS = 10000;     // 或者停手 10 秒后补一次

  var elCount = document.getElementById("wf-count");
  var elFloat = document.getElementById("wf-float");
  var elFish = document.getElementById("wf-fish");
  var elStage = document.getElementById("wf-stage");

  var count = 0;
  var sinceSend = 0;
  var idleTimer = 0;
  var hitTimer = 0;
  var audio = null;
  var flying = 0;

  /* ── 本机计数 ── */
  function loadCount() {
    var n = 0;
    try { n = parseInt(localStorage.getItem(KEY) || "0", 10); } catch (e) { n = 0; }
    return isFinite(n) && n > 0 ? n : 0;
  }
  function saveCount() {
    try { localStorage.setItem(KEY, String(count)); } catch (e) {}
  }
  function fmt(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  /* ── 音效：合成木鱼「笃」（2026-11-29 重做）──
     旧的三角波扫频听着是电子「哔」，不像木头。真木鱼是「槌子撞空木腔」，
     声音可以拆成两层，这里就照这两层合成：
       1) 击打瞬态 —— 白噪过带通，30ms 内衰完，负责开头那一下「咔」
       2) 共鸣模态 —— 木块类打击体的模态不是整数倍（取 1 : 2.76 : 5.4 : 8.93），
          越高的模态频率越高、衰减越快、音量越小；最低那一阶留得最久，
          构成「笃」的尾巴。频率还带一点下滑，敲下去更实。
     每次敲击给基频 ±8%、各模态再微失谐，连点不会像复读机；
     出口挂一个轻压缩，连敲叠加时也不至于削波。 */
  var NOISE = null;
  var bus = null;

  /* 出口总线：只建一次，压缩器兜底连点造成的峰值叠加（只做轻压缩，别把瞬态压扁） */
  function busNode() {
    if (bus) return bus;
    bus = audio.createGain();
    bus.gain.value = 0.9;
    var comp = null;
    try {
      comp = audio.createDynamicsCompressor();
      if (comp.threshold) comp.threshold.value = -6;
      if (comp.knee) comp.knee.value = 4;
      if (comp.ratio) comp.ratio.value = 4;
      if (comp.attack) comp.attack.value = 0.003;
      if (comp.release) comp.release.value = 0.18;
    } catch (e) { comp = null; }
    if (comp) { bus.connect(comp); comp.connect(audio.destination); }
    else bus.connect(audio.destination);
    return bus;
  }

  /* 噪声缓冲复用一个：60ms 白噪，够一次瞬态用，起点再随机偏移 */
  function noiseBuffer() {
    if (NOISE) return NOISE;
    var len = Math.floor(audio.sampleRate * 0.06) || 2048;
    NOISE = audio.createBuffer(1, len, audio.sampleRate);
    var data = NOISE.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return NOISE;
  }

  /* 基频：小木鱼大约在 550~700Hz，太低就成「咚」了 */
  var PITCH = 560;
  /* [频率比, 振幅, 衰减秒] */
  var MODES = [
    [1.00, 0.90, 0.340],
    [2.76, 0.46, 0.160],
    [5.40, 0.20, 0.080],
    [8.93, 0.09, 0.045]
  ];

  function knock() {
    try {
      if (!audio) {
        var AC = global.AudioContext || global.webkitAudioContext;
        if (!AC) return;
        audio = new AC();
      }
      if (audio.state === "suspended" && audio.resume) audio.resume();
      var t = audio.currentTime + 0.001;    // 留 1ms，别让包络落在这之前
      var out = audio.createGain();
      out.gain.value = 1.0;
      out.connect(busNode());

      var f0 = PITCH * (0.94 + Math.random() * 0.12);
      for (var i = 0; i < MODES.length; i++) {
        var m = MODES[i];
        var f = f0 * m[0] * (1 + (Math.random() - 0.5) * 0.02);
        var osc = audio.createOscillator();
        var g = audio.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, t);
        osc.frequency.exponentialRampToValueAtTime(f * 0.95, t + m[2]);
        /* 包络：3ms 起音 → 35ms 收到 28%（这一下是「笃」的实体）
           → 剩下的按模态各自衰减成余韵。纯单向指数衰减会从头就掉太快，听着发闷。 */
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(m[1], t + 0.003);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, m[1] * 0.28), t + 0.035);
        g.gain.exponentialRampToValueAtTime(0.0002, t + m[2]);
        osc.connect(g);
        g.connect(out);
        osc.start(t);
        osc.stop(t + m[2] + 0.02);
      }

      var nz = audio.createBufferSource();
      nz.buffer = noiseBuffer();
      var bp = audio.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 2800 * (0.85 + Math.random() * 0.3);
      bp.Q.value = 1.1;
      var ng = audio.createGain();
      ng.gain.setValueAtTime(0.5, t);
      ng.gain.exponentialRampToValueAtTime(0.0002, t + 0.032);
      nz.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      nz.start(t, Math.random() * 0.02);
      nz.stop(t + 0.04);
    } catch (e) { /* 没声卡 / 被策略拦：静默失败，不影响敲 */ }
  }

  /* ── 飘字：功德 +1 ──
     每敲一下长一个新字，一律是「功德 +1」，不做连点累加（用户 2026-11-21 明确要求
     不要出现 +1/+2/+3 那种合并数字）。位置用 CSSOM 赋值（CSP 只拦 HTML 里的
     style 属性，不拦 JS 赋值）；水平位置与漂移各自随机，同时几个也不会叠在一起。 */
  var FLY_MAX = 6;              // 同时存在的飘字上限，纯为防连点把 DOM 撑爆

  function flyPlus() {
    if (!elFloat || flying >= FLY_MAX) return;
    var el = document.createElement("span");
    el.className = "wf-plus";
    el.textContent = "功德 +1";
    el.style.left = (30 + Math.random() * 40).toFixed(1) + "%";
    el.style.setProperty("--wf-drift", (Math.random() * 26 - 13).toFixed(1) + "px");
    elFloat.appendChild(el);
    flying++;
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
      flying = Math.max(0, flying - 1);
    }, 1000);
  }

  function paint() {
    if (elCount) elCount.textContent = fmt(count);
  }

  /* ── 成就引擎对齐 ──
     gameach 自己也在累加 clicks；若两边因为清过某个 storage 而漂移，
     以本机计数为准校正一次（保留已解锁的成就，只补统计）。 */
  function syncAch() {
    var A = global.GameAch;
    if (!A || !A.__stat || !A.snapshot) return;
    var stat = A.__stat();
    if (!stat || typeof stat.clicks !== "number" || stat.clicks === count) return;
    var snap = A.snapshot();
    var data = { v: 1, got: snap.got || {}, stat: snap.stat || {} };
    data.stat.clicks = count;
    A.__setData(data);
  }

  function reportAch() {
    var A = global.GameAch;
    if (A && A.report) {
      try { A.report({ kind: "tap" }); } catch (e) {}
    }
  }

  /* ── 上报榜单（节流）── */
  function send() {
    sinceSend = 0;
    var R = global.WowWfRank;
    if (R && R.report) {
      try { R.report(count); } catch (e) {}
    }
  }
  function scheduleSend() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(send, SEND_IDLE_MS);
  }

  /* ── 敲一下 ── */
  function hit() {
    count += 1;
    sinceSend += 1;
    saveCount();
    paint();
    flyPlus();
    knock();
    reportAch();

    /* 动画：先移除再强制重排，连点也能每次都重放；150ms 后收回去让 transition 回弹 */
    if (elFish) {
      elFish.classList.remove("is-hit");
      /* eslint-disable-next-line no-unused-expressions */
      void elFish.offsetWidth;
      elFish.classList.add("is-hit");
      clearTimeout(hitTimer);
      hitTimer = setTimeout(function () { elFish.classList.remove("is-hit"); }, 150);
    }

    if (sinceSend >= SEND_EVERY) send();
    else scheduleSend();
  }

  if (elFish) {
    elFish.addEventListener("click", function (e) {
      e.preventDefault();
      /* 触摸设备上 touchstart 已经敲过了，别因为后续合成的 click 又敲一下 */
      if (Date.now() - lastTouch < 600) return;
      hit();
    });
    /* 空格 / 回车也能敲（按钮默认会触发 click，这里只兜底 keydown 的重复触发） */
    elFish.addEventListener("keydown", function (e) {
      if (e.key === " " || e.key === "Enter") e.preventDefault();
    });
  }

  /* 触摸设备：按下即响，别等 300ms 后的 click（手感差别很大） */
  var lastTouch = 0;
  if (elStage && ("ontouchstart" in global)) {
    elStage.addEventListener("touchstart", function (e) {
      if (!e.target || !e.target.closest) return;
      if (!e.target.closest("#wf-fish")) return;
      e.preventDefault();
      lastTouch = Date.now();
      hit();
    }, { passive: false });
  }

  /* 离开页面前把最后一次计数发出去 */
  global.addEventListener("pagehide", send);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") send();
  });

  /* 下面两段说明已按用户要求去掉，提示语就这一行，常驻不淡出 */
  count = loadCount();
  paint();
  syncAch();

  global.WowWoodfish = {
    count: function () { return count; },
    hit: hit,
    add: function (n) {           /* 测试与调试用：一次加 n 次，不走音效 */
      n = Math.max(0, Math.floor(Number(n) || 0));
      count += n;
      saveCount();
      paint();
      /* 先把成就统计校到 count，再让引擎判一次（report 自带一次 +1 的累加，
         但 unlock 判的是 >= 阈值，多这一下不影响结果） */
      syncAch();
      reportAch();
      send();
      return count;
    }
  };
})(window);
