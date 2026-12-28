/*
 * MeMuse: bốn ngôn ngữ cho trang Studio và trang Tài khoản.
 *
 * Chuỗi tiếng Việt trong mã nguồn chính là khoá tra từ điển (i18n-dict.js), nên tiếng Việt luôn hiển thị y nguyên
 * và chuỗi nào chưa có bản dịch thì hiện tiếng Việt chứ không hiện mã khoá.
 *   tx("Hàng chờ")                        chuỗi thường
 *   Tx`Tối đa ${n} ảnh tham chiếu.`       chuỗi có biến; khoá là "Tối đa {0} ảnh tham chiếu."
 * Chữ viết sẵn trong HTML được dịch khi trang nạp xong. Đổi ngôn ngữ thì trang nạp lại.
 */
(() => {
  "use strict";
  const LANGS = { vi: "Tiếng Việt", en: "English", zh: "简体中文", ja: "日本語" };
  const LOCALES = { vi: "vi-VN", en: "en-US", zh: "zh-CN", ja: "ja-JP" };
  const KEY = "memuse.lang";

  let lang = "vi";
  try {
    const saved = localStorage.getItem(KEY);
    const first = String((navigator.languages && navigator.languages[0]) || navigator.language || "").toLowerCase();
    // Tiếng Việt là mặc định. Chỉ tự chọn tiếng Trung hoặc tiếng Nhật khi đó là ngôn ngữ chính của trình duyệt.
    lang = LANGS[saved] ? saved : first.startsWith("zh") ? "zh" : first.startsWith("ja") ? "ja" : "vi";
  } catch { /* giữ tiếng Việt */ }

  const dict = (window.MEMUSE_DICT && window.MEMUSE_DICT[lang]) || {};
  const has = (text) => Object.prototype.hasOwnProperty.call(dict, text);
  // {0} điền giá trị; {0#job|jobs} chọn chữ theo số ít hay số nhiều (tiếng Anh cần, ba tiếng còn lại thì không).
  const fill = (text, vars) => (vars
    ? String(text)
      .replace(/\{(\w+)#([^|}]*)\|([^}]*)\}/g, (m, k, one, many) => (Number(vars[k]) === 1 ? one : many))
      .replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m))
    : text);

  // Câu do máy chủ viết có kèm số liệu ("… dòng 3 …"): nhận lại theo mẫu "… dòng {0} …" rồi dịch như mọi câu khác.
  const patterns = (lang === "vi" ? [] : (window.MEMUSE_DICT && window.MEMUSE_DICT.patterns) || []).filter(has).map((key) => {
    const order = [];
    const source = key.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\d+)\}/g, (m, k) => { order.push(k); return "([\\s\\S]*?)"; });
    return { key, order, re: new RegExp("^" + source + "$") };
  });
  function fromPattern(text) {
    for (const p of patterns) {
      const m = p.re.exec(text);
      if (!m) continue;
      const vars = {};
      p.order.forEach((k, i) => { const v = m[i + 1] ?? ""; vars[k] = t(v); });
      return fill(dict[p.key], vars);
    }
    return null;
  }

  /** Dịch một chuỗi; `vars` thay vào các chỗ {tên}. Không có bản dịch thì trả lại chính chuỗi tiếng Việt. */
  const t = (text, vars) => {
    if (has(text)) return fill(dict[text], vars);
    const viaPattern = !vars && patterns.length && typeof text === "string" && text ? fromPattern(text) : null;
    return viaPattern ?? fill(text, vars);
  };
  /** Thẻ cho template literal: T`Xong ${a}/${b}` tra khoá "Xong {0}/{1}". */
  const T = (strings, ...values) => t(strings.reduce((acc, s, i) => acc + (i ? `{${i - 1}}` : "") + s, ""), values);

  /** Dịch chữ viết sẵn trong HTML: nút chữ, placeholder, title, aria-label; và cả khối có data-i18n-html. */
  function apply(root = document.body) {
    if (lang === "vi" || !root) return;
    for (const el of root.querySelectorAll("[data-i18n-html]")) {
      const src = el.innerHTML.trim().replace(/\s+/g, " ");
      if (has(src)) el.innerHTML = dict[src];
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const parent = node.parentElement;
      if (!parent || /^(SCRIPT|STYLE|TEXTAREA|CODE)$/.test(parent.tagName)) continue;
      const src = node.nodeValue.trim();
      if (src && has(src)) node.nodeValue = node.nodeValue.replace(src, () => dict[src]);
    }
    for (const el of root.querySelectorAll("[placeholder],[title],[aria-label]")) {
      for (const attr of ["placeholder", "title", "aria-label"]) {
        const src = el.getAttribute(attr);
        if (src && has(src)) el.setAttribute(attr, dict[src]);
      }
    }
    if (has(document.title)) document.title = dict[document.title];
  }

  /** Trang có <html data-i18n-auto>: chữ do script chèn vào sau cũng được dịch, không cần gọi tx() ở từng chỗ. */
  const VIET = /[ăâđêôơưàáạảãằắặẳẵầấậẩẫèéẹẻẽềếệểễìíịỉĩòóọỏõồốộổỗờớợởỡùúụủũừứựửữỳýỵỷỹ]/i;
  function watch() {
    if (lang === "vi" || !document.documentElement.hasAttribute("data-i18n-auto")) return;
    const text = (node) => {
      const parent = node.parentElement;
      if (!parent || /^(SCRIPT|STYLE|TEXTAREA|CODE)$/.test(parent.tagName)) return;
      const src = node.nodeValue.trim();
      if (!src || (!has(src) && !VIET.test(src))) return;
      const out = t(src);
      if (out !== src) node.nodeValue = node.nodeValue.replace(src, () => out);
    };
    const walk = (root) => {
      if (root.nodeType === Node.TEXT_NODE) return text(root);
      if (root.nodeType !== Node.ELEMENT_NODE) return;
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (w.nextNode()) nodes.push(w.currentNode);
      nodes.forEach(text);
    };
    walk(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === "characterData") text(m.target);
        else m.addedNodes.forEach(walk);
      }
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
  }

  function addSwitcher() {
    const side = document.querySelector(".side");
    if (!side || side.querySelector(".side-lang")) return;
    const sel = document.createElement("select");
    sel.className = "chip side-lang";
    sel.setAttribute("aria-label", "Language / Ngôn ngữ");
    for (const [code, name] of Object.entries(LANGS)) {
      const o = document.createElement("option");
      o.value = code;
      o.textContent = name;
      o.selected = code === lang;
      sel.append(o);
    }
    sel.addEventListener("change", () => {
      try { localStorage.setItem(KEY, sel.value); } catch { /* không lưu được thì vẫn đổi cho lần này */ }
      location.reload();
    });
    const mode = side.querySelector(".side-mode");
    if (!mode) return side.append(sel);
    const foot = document.createElement("div");
    foot.className = "side-foot";
    mode.replaceWith(foot);
    foot.append(mode, sel);
  }

  document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
  window.tx = t;
  window.Tx = T;
  window.i18n = { lang, locale: LOCALES[lang], langs: LANGS, apply };
  const start = () => { apply(); addSwitcher(); watch(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
