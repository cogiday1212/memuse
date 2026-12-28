/* Store link in the top-left corner of the dashboard pages, next to the brand. The Studio page has its own in the sidebar. */
(function () {
  "use strict";
  var STORE_URL = "https://t.me/aloxstore_bot";

  function init() {
    if (document.querySelector(".mm-store")) return;
    var style = document.createElement("style");
    style.textContent =
      ".mm-store{display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;white-space:nowrap;" +
      "font:600 12px/1.3 Inter,'Segoe UI',system-ui,sans-serif;letter-spacing:0;text-decoration:none;" +
      "color:var(--text,#e8ecf4);background:var(--chip,rgba(255,255,255,.08));border:1px solid var(--line,rgba(255,255,255,.16));" +
      "transition:border-color .15s ease,background .15s ease}" +
      ".mm-store:hover{border-color:var(--acc,#5b7fd6);background:var(--chipH,rgba(255,255,255,.14))}" +
      ".mm-store small{font-size:11.5px;font-weight:500;color:var(--muted,#9aa4b8)}" +
      ".mm-store.mm-store-float{position:fixed;left:14px;bottom:14px;z-index:80}" +
      "@media (max-width:640px){.mm-store small{display:none}}";
    document.head.appendChild(style);

    var a = document.createElement("a");
    a.className = "mm-store";
    a.href = STORE_URL;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = "Mở store trên Telegram";
    a.appendChild(document.createTextNode("🛒 Store "));
    var s = document.createElement("small");
    s.textContent = "@aloxstore_bot";
    a.appendChild(s);

    var brand = document.querySelector(".topbar .brand");
    if (brand) brand.appendChild(a);
    else {
      a.classList.add("mm-store-float");
      document.body.appendChild(a);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
