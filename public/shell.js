/* Phần chung của các trang có thanh bên: nút Sáng / Tối. */
(() => {
  "use strict";
  const buttons = [...document.querySelectorAll("[data-mode]")];
  const dark = (on) => {
    document.documentElement.classList.toggle("dark", on);
    for (const b of buttons) b.classList.toggle("on", (b.dataset.mode === "1") === on);
  };
  dark(document.documentElement.classList.contains("dark"));
  for (const b of buttons) b.addEventListener("click", () => {
    dark(b.dataset.mode === "1");
    try { localStorage.setItem("memuse.studio.dark", b.dataset.mode); } catch { /* không lưu được thì chỉ đổi lần này */ }
  });
})();
