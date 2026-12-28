/* ============================================================
   MeMuse theme engine — zero dependency.
   Ports the Graphite / Liquid / Tech Dark / Warm Stone theme
   system from the "Muse AI Automation Studio" demo. Sets CSS
   vars on <html>, self-injects a switcher into .pills, and
   remembers the choice in localStorage.
   Load once per page:  <script src="/theme.js" defer></script>
   ============================================================ */
(function () {
  "use strict";

  var BASE_LIGHT = {
    bg: "linear-gradient(135deg,#e4e6ea 0%,#eef0f3 55%,#dfe2e7 100%)",
    glass: "rgba(255,255,255,.54)", line: "rgba(255,255,255,.78)", hl: "rgba(255,255,255,.94)",
    text: "#141a33", muted: "#4a5272", chip: "rgba(255,255,255,.58)", chipH: "rgba(255,255,255,.88)",
    warnBg: "rgba(255,196,64,.30)", warnLine: "rgba(214,150,0,.46)",
    shadow: "0 18px 40px -18px rgba(40,50,110,.32)",
    ok: "#0f7a46", bad: "#bb1f2b", run: "#8a5200", warnT: "#8a5200",
    sbTrack: "rgba(15,23,42,0.07)", sbThumb: "rgba(30,41,59,0.34)", sbThumbH: "rgba(30,41,59,0.58)",
    r: "18px", blur: "18px", cr: "999px", isDark: false
  };
  var BASE_DARK = {
    bg: "linear-gradient(135deg,#0c0d10 0%,#16181d 55%,#101114 100%)",
    glass: "rgba(255,255,255,.075)", line: "rgba(255,255,255,.16)", hl: "rgba(255,255,255,.24)",
    text: "#eef1ff", muted: "#aab3d6", chip: "rgba(255,255,255,.095)", chipH: "rgba(255,255,255,.18)",
    warnBg: "rgba(255,190,60,.16)", warnLine: "rgba(255,190,60,.42)",
    shadow: "0 20px 44px -18px rgba(0,0,0,.72)",
    ok: "#5fe3a1", bad: "#ff8a92", run: "#ffcf6b", warnT: "#ffcf6b",
    sbTrack: "rgba(255,255,255,0.06)", sbThumb: "rgba(203,213,225,0.36)", sbThumbH: "rgba(226,232,240,0.62)",
    r: "18px", blur: "18px", cr: "999px", isDark: true
  };
  var THEMES = {
    graphite: { label: "Graphite", light: {}, dark: {} },
    liquid: {
      label: "Liquid",
      light: {
        bg: "linear-gradient(135deg,#d9dfeb 0%,#f4f6fa 50%,#e6e0ee 100%)",
        glass: "rgba(255,255,255,.38)", line: "rgba(255,255,255,.95)", hl: "#ffffff",
        chip: "rgba(255,255,255,.52)",
        shadow: "0 34px 60px -24px rgba(40,50,90,.38), inset 0 -2px 0 rgba(255,255,255,.55)"
      },
      dark: {}
    },
    techdark: {
      label: "Tech Dark", forceDark: true,
      dark: {
        bg: "#06070a", glass: "rgba(255,255,255,.038)", line: "rgba(190,210,255,.26)", hl: "rgba(190,210,255,.18)",
        chip: "rgba(255,255,255,.055)", muted: "#9aa4c6",
        shadow: "0 0 0 1px rgba(255,255,255,.04), 0 0 46px -12px rgba(120,160,255,.35)",
        r: "12px", blur: "18px", cr: "10px"
      }
    },
    stone: {
      label: "Warm Stone",
      light: {
        bg: "linear-gradient(135deg,#e9e1d5 0%,#f6f1e9 55%,#e4dacb 100%)",
        glass: "rgba(255,252,246,.58)", line: "rgba(255,255,255,.9)", text: "#2a2420", muted: "#62574b",
        chip: "rgba(255,255,255,.62)", chipH: "rgba(255,255,255,.92)",
        shadow: "0 18px 38px -18px rgba(90,60,30,.35)",
        r: "22px", blur: "18px", cr: "14px", acc2: "#8a3a1a"
      },
      dark: {}
    }
  };
  var ORDER = ["graphite", "liquid", "techdark", "stone"];
  var ACCENTS = ["#3f63b0", "#5b7fd6", "#38bdf8", "#7c5cff", "#a87ef0", "#e86a2c", "#10b981", "#f43f5e"];

  var LS = "memuse.theme";
  var state = load();

  function load() {
    var d = { theme: "graphite", mode: "dark", accent: null };
    try { return Object.assign(d, JSON.parse(localStorage.getItem(LS) || "{}")); }
    catch (e) { return d; }
  }
  function save() { try { localStorage.setItem(LS, JSON.stringify(state)); } catch (e) {} }

  function shade(hex, p) {
    var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255, f = p / 100;
    function a(v) { return Math.round(Math.min(255, Math.max(0, v + (f < 0 ? v * f : (255 - v) * f)))); }
    function h(v) { return v.toString(16).padStart(2, "0"); }
    return "#" + h(a(r)) + h(a(g)) + h(a(b));
  }

  function apply() {
    var def = THEMES[state.theme] || THEMES.graphite;
    var dark = def.forceDark ? true : state.mode === "dark";
    var base = dark ? BASE_DARK : BASE_LIGHT;
    var over = (dark ? def.dark : def.light) || {};
    var t = Object.assign({}, base, over);
    var acc = state.accent || over.acc || (dark ? "#5b7fd6" : "#3f63b0");
    var acc2 = state.accent ? shade(acc, dark ? 16 : -22) : (over.acc2 || (dark ? "#7fa0f5" : "#2b4785"));

    var vars = {
      "--bg": t.bg, "--glass": t.glass, "--line": t.line, "--hl": t.hl, "--text": t.text, "--muted": t.muted,
      "--chip": t.chip, "--chipH": t.chipH, "--warnBg": t.warnBg, "--warnLine": t.warnLine, "--shadow": t.shadow,
      "--ok": t.ok, "--bad": t.bad, "--run": t.run, "--warnT": t.warnT, "--acc": acc, "--acc2": acc2,
      "--r": t.r, "--blur": t.blur, "--cr": t.cr,
      "--sbTrack": t.sbTrack, "--sbThumb": t.sbThumb, "--sbThumbH": t.sbThumbH
    };
    var root = document.documentElement;
    for (var k in vars) root.style.setProperty(k, vars[k]);
    root.style.colorScheme = dark ? "dark" : "light";
    refreshUI(dark, def);
  }

  var ui = null;
  function refreshUI(dark, def) {
    if (!ui) return;
    ui.segBtns.forEach(function (b) { b.classList.toggle("active", b.dataset.theme === state.theme); });
    ui.mode.textContent = dark ? "🌙" : "☀";
    ui.mode.style.opacity = def.forceDark ? ".4" : "1";
    ui.mode.title = def.forceDark ? "Theme này luôn tối" : (dark ? "Chuyển sáng" : "Chuyển tối");
    ui.sw.forEach(function (s) { s.classList.toggle("on", state.accent === s.dataset.c); });
  }

  function build() {
    var host = document.querySelector(".pills") || document.querySelector(".topbar");
    var wrap = document.createElement("div");
    wrap.className = "mm-theme";

    var seg = document.createElement("div");
    seg.className = "seg";
    var segBtns = ORDER.map(function (id) {
      var b = document.createElement("button");
      b.className = "seg-btn"; b.type = "button"; b.dataset.theme = id; b.textContent = THEMES[id].label;
      b.onclick = function () { state.theme = id; save(); apply(); };
      seg.appendChild(b); return b;
    });

    var mode = document.createElement("button");
    mode.className = "mm-mode"; mode.type = "button"; mode.textContent = "🌙";
    mode.onclick = function () {
      if ((THEMES[state.theme] || {}).forceDark) return;
      state.mode = state.mode === "dark" ? "light" : "dark"; save(); apply();
    };

    var accents = document.createElement("div");
    accents.className = "mm-accents";
    var sw = ACCENTS.map(function (c) {
      var b = document.createElement("button");
      b.className = "mm-sw"; b.type = "button"; b.style.background = c; b.dataset.c = c; b.title = c;
      b.onclick = function () { state.accent = (state.accent === c ? null : c); save(); apply(); };
      accents.appendChild(b); return b;
    });

    wrap.appendChild(seg); wrap.appendChild(mode); wrap.appendChild(accents);
    if (host) host.appendChild(wrap); else document.body.appendChild(wrap);
    ui = { segBtns: segBtns, mode: mode, sw: sw };
  }

  function init() { build(); apply(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  // optional external control
  window.MeMuseTheme = {
    set: function (o) { Object.assign(state, o); save(); apply(); },
    get: function () { return Object.assign({}, state); }
  };
})();
