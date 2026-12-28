/* Trang Cài đặt: mỗi mục tự lưu khi đổi. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  async function api(url, body) {
    const res = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || data.error || `HTTP ${res.status}`);
    return data;
  }
  let timer = 0;
  function toast(text, bad = false) {
    $("toast").textContent = text;
    $("toast").className = "toast show" + (bad ? " err" : "");
    clearTimeout(timer);
    timer = setTimeout(() => { $("toast").className = "toast"; }, 3200);
  }
  /** Lưu một thay đổi; không lưu được thì báo lỗi và đọc lại giá trị thật. */
  async function save(run, reload, done = "Đã lưu.") {
    try {
      const out = await run();
      toast(typeof done === "function" ? done(out) : done);
    } catch (e) {
      toast(`Lỗi: ${e.message}`, true);
    }
    await reload();
  }

  async function loadAutostart() {
    const st = await api("/api/app/autostart");
    $("chk-autostart").checked = st.enabled;
    $("chk-autostart").disabled = !st.supported;
    if (!st.supported) $("autostart-note").textContent = "Chỉ có ở bản MeMuse.exe.";
  }
  async function loadParallel() {
    const now = (await api("/api/safety-limits")).max_global_concurrent;
    const choices = [...new Set([1, 2, 3, 5, 8, 12, now])].sort((a, b) => a - b);
    $("sel-parallel").replaceChildren(...choices.map((n) => new Option(String(n), String(n), false, n === now)));
  }
  async function loadBrowser() {
    const st = await api("/api/kameleo/status");
    const found = st.nativeBrowser && st.nativeBrowser.found;
    const file = String((found && st.nativeBrowser.executablePath) || "").toLowerCase();
    const name = file.endsWith("msedge.exe") ? "Edge" : file.endsWith("chrome.exe") ? "Chrome" : file.endsWith("brave.exe") ? "Brave" : "trình duyệt bạn chọn";
    $("sel-runtime-mode").value = st.runtimeMode || "auto";
    if (document.activeElement !== $("inp-browser-path")) $("inp-browser-path").value = st.browserPath || "";
    $("browser-note").textContent = st.activeEngine === "kameleo" ? "Đang dùng Kameleo." : found ? `Đang dùng ${name}.` : "Chưa thấy trình duyệt nào. Hãy cài Chrome hoặc Edge.";
  }
  async function loadProxies() {
    const s = await api("/api/proxies171/summary");
    const total = Number(s.totalPorts || 0);
    $("px-count").textContent = total ? `${total} proxy, ${s.healthyPorts ?? 0} đang sống` : "Chưa có proxy";
    $("btn-px-probe").hidden = !total;
  }
  async function loadFallback() {
    $("chk-m4-fallback").checked = Boolean((await api("/api/overview")).muse4aiFallback);
  }

  $("chk-autostart").addEventListener("change", (e) => save(() => api("/api/app/autostart", { enabled: e.target.checked }), loadAutostart));
  $("sel-parallel").addEventListener("change", (e) => save(() => api("/api/safety-limits", { maxGlobalConcurrent: Number(e.target.value) }), loadParallel));
  $("sel-runtime-mode").addEventListener("change", (e) => save(() => api("/api/settings", { runtimeMode: e.target.value }), loadBrowser));
  $("btn-browser-path").addEventListener("click", () => save(() => api("/api/settings", { browserPath: $("inp-browser-path").value.trim() }), loadBrowser));
  $("chk-m4-fallback").addEventListener("change", (e) => save(() => api("/api/settings", { muse4aiFallback: e.target.checked }), loadFallback));
  $("btn-px-add").addEventListener("click", () => {
    const text = $("inp-px").value.trim();
    if (!text) return toast("Chưa dán proxy nào.", true);
    return save(() => api("/api/proxies171/import", { text }), loadProxies, (r) => {
      $("inp-px").value = "";
      $("px-fold").open = false;
      return `Đã lưu ${r.imported ?? r.count ?? 0} proxy.`;
    });
  });
  $("btn-px-probe").addEventListener("click", async (e) => {
    e.target.disabled = true;
    toast("Đang kiểm tra proxy…");
    await save(() => api("/api/proxies171/probe", {}), loadProxies, "Đã kiểm tra xong.");
    e.target.disabled = false;
  });

  $("btn-report").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const res = await fetch("/api/error-report");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      $("report-text").value = await res.text();
      $("report-box").hidden = false;
    } catch (err) {
      toast(`Lỗi: ${err.message}`, true);
    }
    e.target.disabled = false;
  });
  $("btn-report-save").addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", $("report-text").value], { type: "text/plain;charset=utf-8" }));
    link.download = "memuse-bao-loi.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  for (const load of [loadAutostart, loadParallel, loadBrowser, loadProxies, loadFallback]) load().catch((e) => toast(`Lỗi: ${e.message}`, true));
})();
