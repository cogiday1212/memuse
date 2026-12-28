/* Dòng phiên bản ở thanh bên, và nút cập nhật khi GitHub có bản mới. Dùng cho trang Studio và trang Tài khoản. */
(() => {
  "use strict";
  const side = document.querySelector(".side");
  if (!side) return;
  const box = document.createElement("div");
  box.className = "side-update";
  side.insertBefore(box, side.querySelector(".side-store"));

  const el = (tag, props = {}, ...kids) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...kids.filter((k) => k !== false && k != null));
    return node;
  };
  const read = async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function show(st, note = "", bad = false) {
    const kids = [];
    if (st.hasUpdate) {
      kids.push(el("b", {}, Tx`Có bản mới ${st.latest}`));
      kids.push(st.selfUpdate
        ? el("button", { type: "button", class: "btn black", onclick: () => install(st) }, tx("Cập nhật ngay"))
        : el("a", { class: "btn", href: st.releaseUrl, target: "_blank", rel: "noopener noreferrer" }, tx("Mở trang tải về")));
    }
    if (note) kids.push(el("span", { class: bad ? "err" : "" }, note));
    kids.push(el("span", {}, `MeMuse ${st.current}`));
    box.replaceChildren(...kids);
  }

  async function install(st) {
    const mb = st.asset && st.asset.size ? Tx` (khoảng ${Math.round(st.asset.size / 1048576)} MB)` : "";
    if (!window.confirm(Tx`Cập nhật MeMuse từ ${st.current} lên ${st.latest}?\n\nMeMuse tải bản mới${mb}, kiểm tra file rồi tự khởi động lại. Tài khoản, cài đặt và video được giữ nguyên, và dữ liệu được sao lưu trước. Lượt nào đang tạo dở sẽ bị ngắt.`)) return;
    box.replaceChildren(el("b", {}, tx("Đang cập nhật…")), el("span", { id: "upd-line" }, tx("Bắt đầu tải")));
    const line = box.querySelector("#upd-line");
    try {
      const res = await fetch("/api/app/update", { method: "POST" });
      if (!res.ok) throw new Error(tx("MeMuse từ chối cập nhật từ máy này."));
      // Theo dõi cho tới khi bản cũ tắt; từ đó chờ bản mới trả lời.
      for (;;) {
        await sleep(1000);
        let now;
        try {
          now = await read("/api/app/update");
        } catch {
          break; // bản cũ đã tắt để nhường chỗ
        }
        const p = now.progress || {};
        if (p.state === "failed") throw new Error(p.error || tx("Cập nhật chưa thành công."));
        if (p.state === "downloading") line.textContent = p.total ? Tx`Đang tải ${Math.round((p.received / p.total) * 100)}%` : tx("Đang tải");
        else if (p.state === "verifying") line.textContent = tx("Đang kiểm tra file");
        else if (p.state === "swapping" || p.state === "restarting") line.textContent = tx("Đang khởi động lại");
        if (now.current === st.latest) break;
      }
      line.textContent = tx("Đang khởi động lại");
      for (let i = 0; i < 80; i++) {
        await sleep(1500);
        try {
          const h = await read("/healthz");
          if (h.version === st.latest) return location.reload();
        } catch { /* bản mới chưa lên */ }
      }
      throw new Error(tx("Bản mới chưa trả lời. Hãy mở lại MeMuse."));
    } catch (e) {
      show(st, e.message, true);
    }
  }

  read("/api/app/update").then((st) => show(st)).catch(() => box.remove());
})();
