/* Trang Hướng dẫn: bảng kiểm tra, đọc từ máy chủ đang chạy. */
(() => {
  "use strict";
  const list = document.getElementById("checklist");
  const read = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const node = (cls, text) => {
    const d = document.createElement("div");
    d.className = cls;
    if (text) d.textContent = text;
    return d;
  };
  function row(state, title, sub = "", value = "") {
    const item = node("chk-item");
    const main = node("ci-main");
    main.append(node("ci-title", title));
    if (sub) main.append(node("ci-sub", sub));
    item.append(node(`chk-dot ${state}`), main);
    if (value !== "") item.append(node("ci-val", String(value)));
    return item;
  }

  async function run() {
    list.replaceChildren(row("", "Đang kiểm tra…"));
    const rows = [];
    try {
      const h = await read("/healthz");
      document.getElementById("pill-ver").textContent = `MeMuse ${h.version || "?"}`;
      rows.push(row("ok", "MeMuse đang chạy", `Phiên bản ${h.version}`, "OK"));
    } catch {
      list.replaceChildren(row("bad", "Không kết nối được MeMuse", "Mở lại MeMuse.exe rồi bấm Kiểm lại."));
      return;
    }
    try {
      const acc = (await read("/v1/status")).accounts || {};
      const ready = acc.ready || 0;
      rows.push(row(ready > 0 ? "ok" : "bad", "Tài khoản sẵn sàng tạo", ready > 0 ? `${acc.total} tài khoản, ${acc.busy} đang bận` : "Mở trang Tài khoản để đăng nhập tài khoản của bạn.", ready));
    } catch (e) {
      rows.push(row("warn", "Không đọc được trạng thái tài khoản", e.message));
    }
    try {
      const s = await read("/api/safety-limits");
      rows.push(row(s.available_slots > 0 ? "ok" : "warn", "Chỗ trống để tạo", `Đang chạy ${s.active_running}/${s.max_global_concurrent}, hàng chờ ${s.waiting_queue_depth}`, s.available_slots));
    } catch (e) {
      rows.push(row("warn", "Không đọc được giới hạn an toàn", e.message));
    }
    try {
      const pin = (await read("/api/approval/status")).pinConfigured;
      rows.push(row(pin ? "ok" : "warn", "PIN duyệt việc của agent", pin ? "Đã đặt PIN." : "Chưa đặt. Chỉ cần khi bạn cho agent làm việc rủi ro cao."));
    } catch (e) {
      rows.push(row("warn", "Không đọc được trạng thái PIN", e.message));
    }
    list.replaceChildren(...rows);
  }
  // Địa chỉ mẫu trong trang theo đúng cổng đang chạy.
  for (const el of document.querySelectorAll(".kv dd, .steps code")) el.textContent = el.textContent.replace("http://127.0.0.1:47899", location.origin).replace(">:47899", `>:${location.port || 80}`);
  document.getElementById("btn-recheck").addEventListener("click", run);
  run();
})();
