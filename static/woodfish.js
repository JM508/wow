/* ══════════════════════════════════════════════════════════════
   敲木鱼（/woodfish/，2026-11-21）
   ──────────────────────────────────────────────────────────────
   · 点一下木鱼：功德 +1、木鱼下压、槌子敲击、飘字、一声「笃」
   · 音效优先放真实录音 /woodfish-hit.wav（22.05k 单声道 14KB，一次敲击 328ms）；
     加载中或失败时退回 WebAudio 现场合成的模态音，保证点下去总有声。
     采样在页面加载时就取并 decode，第一次点击就能听到真声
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

  /* ── 音效 ──
     首选真实录音（woodfish-hit.wav，从用户给的素材里截取一次敲击：22.05k 单声道、
     328ms、14KB）。录音永远比合成像，所以采样能播就不合成。
     采样没就绪就退回合成音，点下去不至于没声：
       1) 击打瞬态 —— 白噪过带通，32ms 内衰完，负责开头那一下「咔」
       2) 共鸣模态 —— 木块类打击体的模态不是整数倍（1 : 2.76 : 5.4 : 8.93），
          越高的模态频率越高、衰减越快、音量越小
     出口挂轻压缩，连点叠加时不削波。 */
  var SAMPLE_URL = root.getAttribute("data-hit") || "";
  var sample = null;          // 解码后的 AudioBuffer
  var sampleTry = null;       // 只在取一次
  var NOISE = null;
  var bus = null;

  function ensureAudio() {
    if (audio) return audio;
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return null;
    try { audio = new AC(); } catch (e) { audio = null; }
    return audio;
  }

  /* 页面加载就开始取采样并解码：AudioContext 允许在无手势时创建（suspended），
     decodeAudioData 也能正常工作，这样第一次点击就是真实声音。
     真解不出（格式不支持 / 断网）就返回 null，后面走合成。 */
  function loadSample() {
    if (sampleTry) return sampleTry;
    if (!SAMPLE_URL || typeof global.fetch !== "function") return null;
    var ctx = ensureAudio();
    if (!ctx) return null;
    sampleTry = global.fetch(SAMPLE_URL, { cache: "force-cache" })
      .then(function (r) { return r.ok ? r.arrayBuffer() : null; })
      .then(function (ab) {
        if (!ab) return null;
        return new Promise(function (resolve) {
          /* 老 Safari 只认回调式，新版两种都支持：两条路都接，resolve 幂等 */
          var maybe = ctx.decodeAudioData(
            ab,
            function (buf) { sample = buf; resolve(buf); },
            function () { resolve(null); }
          );
          if (maybe && maybe.then) {
            maybe.then(function (buf) { sample = buf; resolve(buf); }, function () { resolve(null); });
          }
        });
      })
      .catch(function () { return null; });
    return sampleTry;
  }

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

  /* 播采样：每次新建一个 source，连点可以叠着响，延迟几乎为零 */
  function playSample() {
    var src = audio.createBufferSource();
    src.buffer = sample;
    /* ±2% 的播放速率抖动：人耳几乎听不出，但连点几十下不会像一段循环素材 */
    src.playbackRate.value = 0.98 + Math.random() * 0.04;
    var g = audio.createGain();
    g.gain.value = 0.62;
    src.connect(g);
    g.connect(busNode());
    src.start(audio.currentTime + 0.001);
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

  /* 合成兜底：基频 730Hz（照原素材的频谱峰），衰减比采样略长一点，听着不发干 */
  var PITCH = 730;
  /* [频率比, 振幅, 衰减秒] */
  var MODES = [
    [1.00, 0.90, 0.300],
    [2.44, 0.44, 0.140],
    [3.86, 0.18, 0.070],
    [6.20, 0.08, 0.040]
  ];

  function knockSynth() {
    try {
      var t = audio.currentTime + 0.001;    // 留 1ms，别让包络落在这之前
      var out = audio.createGain();
      out.gain.value = 1.0;
      out.connect(busNode());

      var f0 = PITCH * (0.96 + Math.random() * 0.08);
      for (var i = 0; i < MODES.length; i++) {
        var m = MODES[i];
        var f = f0 * m[0] * (1 + (Math.random() - 0.5) * 0.02);
        var osc = audio.createOscillator();
        var g = audio.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, t);
        osc.frequency.exponentialRampToValueAtTime(f * 0.96, t + m[2]);
        /* 包络：3ms 起音 → 30ms 收到 22%（这一下是「笃」的实体）
           → 剩下的按模态各自衰减成余韵。纯单向指数衰减会从头就掉太快，听着发闷。 */
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(m[1], t + 0.003);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, m[1] * 0.22), t + 0.030);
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
      bp.frequency.value = 3200 * (0.85 + Math.random() * 0.3);
      bp.Q.value = 1.1;
      var ng = audio.createGain();
      ng.gain.setValueAtTime(0.5, t);
      ng.gain.exponentialRampToValueAtTime(0.0002, t + 0.030);
      nz.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      nz.start(t, Math.random() * 0.02);
      nz.stop(t + 0.038);
    } catch (e) { /* 没声卡 / 被策略拦：静默失败，不影响敲 */ }
  }

  function knock() {
    try {
      if (!ensureAudio()) return;
      if (audio.state === "suspended" && audio.resume) audio.resume();
      if (sample) { playSample(); return; }
      knockSynth();
      loadSample();     // 首次点击采样还没到，一边响一边继续等
    } catch (e) { /* 同上 */ }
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
  loadSample();          // 预热敲击音：首屏不抢带宽，但点下去之前就该解码好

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
