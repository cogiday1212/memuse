/* MeMuse: trang Tài khoản. Nhập nhiều tài khoản, gắn proxy theo từng tài khoản, báo cáo tài khoản lỗi. */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  /** Tạo phần tử; mọi dữ liệu đi vào bằng text node nên không cần escape. */
  function el(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === false || v == null) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid !== false && kid != null) node.append(kid);
    return node;
  }
  /** replaceChildren that skips the false / null left by `condition && element`. */
  const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== false && k != null));

  async function api(path, opts = {}) {
    let res;
    try {
      res = await fetch(path, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
    } catch {
      throw new Error("Không kết nối được MeMuse. Cửa sổ MeMuse còn mở không?");
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      // trả về không phải JSON
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error("Trang Tài khoản chỉ dùng được trên chính máy đang chạy MeMuse.");
      const e = data && data.error;
      throw new Error(typeof e === "string" ? e : (e && e.message) || `Lỗi HTTP ${res.status}`);
    }
    return data;
  }

  let toastTimer = 0;
  function toast(msg, bad = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "toast" + (bad ? " bad" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), bad ? 6500 : 3200);
  }

  function confirmBox(title, text, yes) {
    return new Promise((resolve) => {
      const d = $("#dlg");
      d.replaceChildren(
        el("h3", {}, title),
        el("p", {}, text),
        el("div", { class: "acts" },
          el("button", { type: "button", class: "btn", onclick: () => { d.close(); resolve(false); } }, "Huỷ"),
          el("button", { type: "button", class: "btn black", onclick: () => { d.close(); resolve(true); } }, yes))
      );
      d.oncancel = () => resolve(false);
      d.showModal();
    });
  }

  // ---------- Lựa chọn được nhớ (không bao giờ nhớ danh sách tài khoản) ----------
  const LS = "memuse.import.opts";
  const saved = (() => { try { return JSON.parse(localStorage.getItem(LS) || "{}") || {}; } catch { return {}; } })();
  const remember = () => {
    try {
      localStorage.setItem(LS, JSON.stringify({ mode, cap: $("#px-cap").value, conc: $("#opt-conc").value, headless: $("#opt-headless").checked, manual: $("#opt-manual").checked }));
    } catch { /* bỏ qua */ }
  };

  // ---------- Cách dùng proxy ----------
  const MODES = [
    { id: "none", server: "vpn_direct", title: "Không dùng proxy", desc: "Đi bằng mạng của máy này." },
    { id: "paired", server: "paired", list: true, title: "Mỗi tài khoản một proxy", desc: "Tài khoản dòng 1 dùng proxy dòng 1, dòng 2 dùng proxy dòng 2…", label: "Danh sách proxy, cùng thứ tự với danh sách tài khoản" },
    { id: "shared", server: "custom_list", list: true, cap: true, title: "Chia đều danh sách proxy", desc: "Các tài khoản lần lượt nhận proxy trong danh sách, có giới hạn cho mỗi proxy.", label: "Danh sách proxy dùng chung" },
    { id: "saved", server: "pool171", title: "Proxy đã lưu trong MeMuse", desc: "Dùng các proxy đã nhập sẵn ở trang Cài đặt." },
  ];
  let mode = MODES.some((m) => m.id === saved.mode) ? saved.mode : "none";
  const modeOf = () => MODES.find((m) => m.id === mode);
  let savedProxyCount = null;

  function renderModes() {
    $("#modes").replaceChildren(...MODES.map((m) => {
      const extra = m.id === "saved" && savedProxyCount !== null
        ? savedProxyCount > 0 ? ` Đang có ${savedProxyCount} proxy.` : " Chưa có proxy nào: sẽ đi bằng mạng của máy."
        : "";
      return el("button", { type: "button", class: "mode", role: "radio", "aria-checked": String(m.id === mode), onclick: () => { mode = m.id; remember(); renderModes(); schedulePreview(0); } },
        el("b", {}, m.title), el("small", {}, m.desc + extra));
    }));
    const m = modeOf();
    $("#px-box").hidden = !m.list;
    $("#cap-wrap").hidden = !m.cap;
    if (m.label) $("#px-label").textContent = m.label;
  }

  // ---------- Bước 3: kiểm tra trước khi chạy ----------
  let preview = null, pvSeq = 0, pvTimer = 0, job = null, jobFilter = "all", polling = 0;
  const KIND = {
    credentials: (r) => "Email và mật khẩu" + (r.has2fa ? ", có 2FA" : ""),
    cookie: (r) => (r.hasPassword ? "Cookie kèm mật khẩu" : "Cookie"),
    tempmail_plus: () => "Email tạm, mã gửi về hộp thư",
    webmail_otp: () => "Mã gửi về hộp thư riêng",
  };
  const payload = () => {
    const m = modeOf();
    return { text: $("#acc-text").value, proxyText: m.list ? $("#px-text").value : "", proxyMode: m.server, maxPerProxy: Number($("#px-cap").value) || 3 };
  };

  function schedulePreview(delay = 350) {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(refreshPreview, delay);
  }

  async function refreshPreview() {
    const seq = ++pvSeq;
    if (!$("#acc-text").value.trim()) {
      preview = null;
      return renderPreview();
    }
    try {
      const p = await api("/api/accounts/import-preview", { method: "POST", body: JSON.stringify(payload()) });
      if (seq !== pvSeq) return;
      preview = p;
    } catch (e) {
      if (seq !== pvSeq) return;
      preview = { ok: false, error: e.message, summary: null, accounts: [], unrecognized: [], invalidProxies: [] };
    }
    renderPreview();
  }

  function renderPreview() {
    const sum = $("#pv-sum"), prob = $("#pv-problems"), table = $("#pv-table"), start = $("#btn-start");
    if (!preview) {
      sum.replaceChildren("Dán danh sách ở bước 1 để xem MeMuse nhận được những gì.");
      prob.hidden = table.hidden = true;
      start.disabled = true;
      start.textContent = "Bắt đầu nhập";
      return;
    }
    const s = preview.summary;
    const m = modeOf();
    if (s) {
      const bits = [el("span", {}, "Nhận được ", el("b", {}, `${s.accounts} tài khoản`), ` từ ${s.lines} dòng`)];
      if (s.unrecognized) bits.push(" · ", el("span", { class: "bad" }, `${s.unrecognized} dòng không đọc được, sẽ bỏ qua`));
      if (s.duplicates) bits.push(" · ", el("span", { class: "warn" }, `${s.duplicates} dòng trùng`));
      if (s.alreadySaved) bits.push(" · ", el("span", { class: "warn" }, `${s.alreadySaved} tài khoản đã có, sẽ đăng nhập lại`));
      if (s.accounts) bits.push(" · ", el("span", { class: s.withProxy === s.accounts ? "ok" : "" }, m.id === "saved" ? "proxy lấy từ kho đã lưu" : `${s.withProxy}/${s.accounts} tài khoản có proxy riêng`));
      sum.replaceChildren(...bits);
    } else {
      sum.replaceChildren("");
    }

    const issues = [];
    if (preview.error) issues.push(el("div", {}, el("b", {}, "Chưa chạy được: "), preview.error));
    const listOf = (title, rows) => rows.length && issues.push(el("div", {}, el("b", {}, title),
      el("ul", {}, rows.slice(0, 8).map((r) => el("li", {}, `Dòng ${r.line}: `, el("code", {}, r.preview))),
        rows.length > 8 && el("li", {}, `…và ${rows.length - 8} dòng nữa`))));
    listOf("Dòng tài khoản không đọc được:", preview.unrecognized || []);
    listOf("Dòng proxy không đọc được:", preview.invalidProxies || []);
    prob.hidden = issues.length === 0;
    prob.replaceChildren(...issues);

    const rows = preview.accounts || [];
    table.hidden = rows.length === 0;
    put(table,
      el("div", { class: "r h pv-cols" }, ...["Dòng", "Tài khoản", "Kiểu đăng nhập", "Proxy", "Ghi chú"].map((t) => el("span", { class: "c" }, t))),
      ...rows.map((r) => {
        const note = r.duplicateOfLine ? `Trùng dòng ${r.duplicateOfLine}` : r.alreadySaved ? "Đã có, sẽ đăng nhập lại" : "";
        const proxy = r.proxy || (m.id === "saved" ? "Từ kho đã lưu" : m.id === "none" ? "Mạng của máy" : "Chưa có");
        return el("div", { class: "r pv-cols" + (note ? " is-warn" : "") },
          el("span", { class: "c n" }, String(r.line)), el("span", { class: "c", title: r.name }, r.name),
          el("span", { class: "c" }, (KIND[r.kind] || (() => r.kind))(r)), el("span", { class: "c mono", title: proxy }, proxy), el("span", { class: "c" }, note));
      }),
      s && s.accounts > rows.length && el("div", { class: "r" }, el("span", { class: "c muted" }, `…và ${s.accounts - rows.length} tài khoản nữa`))
    );

    const running = Boolean(job && job.running);
    start.disabled = !preview.ok || running;
    start.textContent = running ? "Đang có một lượt nhập chạy…" : preview.ok ? `Bắt đầu nhập ${s.accounts} tài khoản` : "Bắt đầu nhập";
  }

  // ---------- Chạy và theo dõi ----------
  const STATUS = {
    queued: ["", "Đang chờ"], running: ["run", "Đang đăng nhập"], ready: ["ok", "Xong"], failed: ["bad", "Lỗi"],
    needs_human_verification: ["warn", "Cần xác minh tay"], manual: ["warn", "Cần đăng nhập tay"], uncertain: ["warn", "Chưa chắc chắn"],
  };
  const statusOf = (st) => STATUS[st] || ["warn", st || "Không rõ"];
  const bucket = (it) => (it.status === "ready" ? "ok" : it.status === "failed" ? "bad" : ["queued", "running"].includes(it.status) ? "live" : "warn");

  async function startImport() {
    const body = { ...payload(), concurrency: Number($("#opt-conc").value) || 3, headless: $("#opt-headless").checked, openOnManual: $("#opt-manual").checked, skipUnrecognized: true };
    $("#btn-start").disabled = true;
    try {
      job = await api("/api/kameleo/autologin", { method: "POST", body: JSON.stringify(body) });
      jobFilter = "all";
      renderJob();
      $("#run").scrollIntoView({ behavior: "smooth", block: "start" });
      pollJob();
    } catch (e) {
      toast(e.message, true);
    }
    renderPreview();
  }

  function pollJob() {
    clearInterval(polling);
    polling = setInterval(async () => {
      try {
        const wasRunning = Boolean(job && job.running);
        job = await api("/api/kameleo/autologin");
        renderJob();
        if (!job.running) {
          clearInterval(polling);
          if (wasRunning) {
            await Promise.all([loadReport(), loadSaved()]);
            renderPreview();
            toast(`Nhập xong: ${job.readyCount} tài khoản vào được, ${job.failedCount} lỗi, ${job.manualCount} cần xử lý tay.`, job.failedCount > 0);
          }
        }
      } catch { /* thử lại ở nhịp sau */ }
    }, 1500);
  }

  function renderJob() {
    const box = $("#run");
    const items = (job && job.items) || [];
    box.hidden = items.length === 0;
    if (!items.length) return;
    const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
    $("#run-bar").setAttribute("aria-valuenow", String(pct));
    $("#run-bar span").style.width = pct + "%";
    const when = (iso) => (iso ? new Date(iso).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) : "");
    $("#run-when").textContent = job.running ? `Đang chạy ${job.done}/${job.total} · bắt đầu ${when(job.startedAt)}` : `Xong ${job.done}/${job.total} lúc ${when(job.finishedAt)}`;

    const counts = { all: items.length, live: 0, ok: 0, bad: 0, warn: 0 };
    for (const it of items) counts[bucket(it)] += 1;
    $("#run-filters").replaceChildren(...[["all", "Tất cả"], ["live", "Đang chạy"], ["ok", "Xong"], ["bad", "Lỗi"], ["warn", "Cần xử lý tay"]].map(([k, t]) =>
      el("button", { type: "button", class: "chip" + (jobFilter === k ? " on" : ""), onclick: () => { jobFilter = k; renderJob(); } }, t, el("span", {}, ` ${counts[k]}`))));

    const shown = items.filter((it) => jobFilter === "all" || bucket(it) === jobFilter);
    put($("#run-table"),
      el("div", { class: "r h run-cols" }, ...["#", "Tài khoản", "Proxy", "Trạng thái", "Ghi chú"].map((t) => el("span", { class: "c" }, t))),
      ...shown.map((it) => {
        const [cls, text] = statusOf(it.status);
        const b = bucket(it);
        return el("div", { class: "r run-cols" + (b === "bad" ? " is-bad" : b === "warn" ? " is-warn" : "") },
          el("span", { class: "c n" }, String(it.index)), el("span", { class: "c", title: it.email || it.alias }, it.email || it.alias),
          el("span", { class: "c mono", title: it.proxyLabel || "" }, it.exitIpMasked || it.proxyLabel || ""),
          el("span", { class: "c" }, el("span", { class: "st " + cls }, text)), el("span", { class: "c wrap" }, it.note || ""));
      }),
      shown.length === 0 && el("div", { class: "empty" }, "Không có tài khoản nào ở mục này.")
    );
  }

  // ---------- Báo cáo lỗi ----------
  let report = null;
  async function loadReport() {
    try {
      report = await api("/api/accounts/import-report");
    } catch {
      report = null;
    }
    renderReport();
  }

  function renderReport() {
    const box = $("#report");
    const failed = (report && report.failed) || [], attention = (report && report.needsAttention) || [];
    box.hidden = failed.length + attention.length === 0 || Boolean(report && report.running);
    if (box.hidden) return;
    $("#rep-sum").textContent = `Vào được ${report.ready}/${report.total} tài khoản. ${failed.length} tài khoản lỗi, ${attention.length} tài khoản cần bạn xử lý tay. File .txt giữ nguyên dòng bạn đã dán để dùng lại hoặc gửi bảo hành.`;
    const group = (title, cls, list) => list.length > 0 && el("div", { class: "rep-group" },
      el("h3", {}, el("span", { class: "st " + cls }, `${title} · ${list.length}`)),
      el("ul", {}, list.map((p) => el("li", {}, el("span", {}, p.name), el("span", {}, p.reason || "Không có ghi chú")))));
    put($("#rep-groups"), group("Lỗi", "bad", failed), group("Cần xử lý tay", "warn", attention));
  }

  async function copyReport() {
    const rows = [...((report && report.failed) || []), ...((report && report.needsAttention) || [])];
    const text = rows.map((p) => `${p.name}\t${statusOf(p.status)[1]}\t${String(p.reason || "").replace(/\s+/g, " ")}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast(`Đã chép ${rows.length} dòng (tên, trạng thái, lý do; không kèm mật khẩu).`);
    } catch {
      toast("Trình duyệt không cho chép. Hãy dùng nút Tải file .txt.", true);
    }
  }

  async function retryFailed() {
    try {
      const res = await fetch("/api/accounts/import-report?format=txt");
      if (!res.ok) throw new Error("Không lấy được danh sách lỗi.");
      $("#acc-text").value = await res.text();
      schedulePreview(0);
      $("#h-import").scrollIntoView({ behavior: "smooth", block: "start" });
      toast("Đã đưa các tài khoản lỗi vào ô nhập. Sửa nếu cần rồi bấm Bắt đầu nhập.");
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------- Tài khoản đã lưu ----------
  let accounts = [], savedFilter = "all";
  const GROUP = { ready: ["ok", "Sẵn sàng"], busy: ["run", "Đang tạo"], cooldown: ["warn", "Đang nghỉ"] };
  const groupOf = (a) => GROUP[a.group] || ["bad", "Cần đăng nhập lại"];
  const groupKey = (a) => (a.group === "ready" || a.group === "busy" ? "ok" : a.group === "cooldown" ? "rest" : "bad");

  async function loadSaved() {
    try {
      const data = await api("/api/accounts/manage");
      accounts = data.items || [];
    } catch (e) {
      accounts = [];
      $("#saved-table").replaceChildren(el("div", { class: "empty" }, e.message));
      return;
    }
    renderSaved();
  }

  function renderSaved() {
    const counts = { all: accounts.length, ok: 0, rest: 0, bad: 0 };
    for (const a of accounts) counts[groupKey(a)] += 1;
    $("#stats").replaceChildren(
      el("div", { class: "stat ok" }, el("b", {}, String(counts.ok)), el("span", {}, "Sẵn sàng tạo")),
      el("div", { class: "stat warn" }, el("b", {}, String(counts.rest)), el("span", {}, "Đang nghỉ giữa các lượt")),
      el("div", { class: "stat bad" }, el("b", {}, String(counts.bad)), el("span", {}, "Cần đăng nhập lại")),
      el("div", { class: "stat" }, el("b", {}, String(counts.all)), el("span", {}, "Tổng số tài khoản")));
    $("#saved-filters").replaceChildren(...[["all", "Tất cả"], ["ok", "Sẵn sàng"], ["rest", "Đang nghỉ"], ["bad", "Cần đăng nhập lại"]].map(([k, t]) =>
      el("button", { type: "button", class: "chip" + (savedFilter === k ? " on" : ""), onclick: () => { savedFilter = k; renderSaved(); } }, t, el("span", {}, ` ${counts[k]}`))));

    const q = $("#saved-search").value.trim().toLowerCase();
    const shown = accounts.filter((a) => (savedFilter === "all" || groupKey(a) === savedFilter) && (!q || `${a.alias} ${a.email}`.toLowerCase().includes(q)));
    put($("#saved-table"),
      el("div", { class: "r h saved-cols" }, ...["Tài khoản", "Trạng thái", "Đường mạng", "Hôm nay", "Ghi chú", ""].map((t) => el("span", { class: "c" }, t))),
      ...shown.map((a) => {
        const [cls, text] = groupOf(a);
        const net = a.exit_ip_masked || (a.proxy_key && a.proxy_key !== "vpn:direct" ? "Qua proxy" : "Mạng của máy");
        return el("div", { class: "r saved-cols" },
          el("span", { class: "c", title: a.email || a.alias }, a.alias, a.email && el("span", { class: "sub" }, a.email)),
          el("span", { class: "c" }, el("span", { class: "st " + cls }, text)), el("span", { class: "c mono" }, net),
          el("span", { class: "c n" }, String(a.today_count || 0)), el("span", { class: "c", title: a.notes || "" }, a.notes || ""),
          el("span", { class: "c acts" },
            el("button", { type: "button", class: "btn", onclick: () => openWindow(a) }, "Mở cửa sổ"),
            el("button", { type: "button", class: "btn", onclick: () => removeAccount(a) }, "Xoá")));
      }),
      shown.length === 0 && el("div", { class: "empty" }, accounts.length ? "Không có tài khoản nào khớp bộ lọc." : "Chưa có tài khoản nào. Đăng nhập một tài khoản bằng nút phía trên, hoặc dán danh sách vào ô nhập.")
    );
  }

  async function openWindow(a) {
    try {
      await api("/api/kameleo/open", { method: "POST", body: JSON.stringify({ profileId: a.id, action: "open", headless: false }) });
      toast(`Đã mở cửa sổ trình duyệt của ${a.alias}.`);
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function removeAccount(a) {
    if (!(await confirmBox("Xoá tài khoản này khỏi MeMuse?", `${a.email || a.alias}: phiên đăng nhập đã lưu sẽ bị xoá. Tài khoản Muse của bạn không bị ảnh hưởng.`, "Xoá"))) return;
    try {
      await api(`/v1/accounts/${encodeURIComponent(a.id)}`, { method: "DELETE" });
      toast(`Đã xoá ${a.alias}.`);
      loadSaved();
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------- Đăng nhập 1 tài khoản bằng cửa sổ trình duyệt ----------
  let onePoll = 0;
  function showOne(st) {
    const line = $("#one-line");
    line.hidden = !st || st.state === "idle";
    if (line.hidden) return;
    line.className = "one-line" + (st.state === "ready" ? " ok" : ["failed", "timeout", "closed"].includes(st.state) ? " bad" : "");
    line.textContent = (st.alias ? `${st.alias}: ` : "") + (st.note || st.state);
  }
  async function loginOne() {
    $("#btn-one").disabled = true;
    try {
      const r = await api("/api/accounts/interactive-login", { method: "POST", body: "{}" });
      showOne(r.job);
      clearInterval(onePoll);
      onePoll = setInterval(async () => {
        try {
          const st = await api("/api/accounts/interactive-login");
          showOne(st);
          if (!st.running) {
            clearInterval(onePoll);
            $("#btn-one").disabled = false;
            loadSaved();
          }
        } catch { /* thử lại ở nhịp sau */ }
      }, 2000);
    } catch (e) {
      $("#btn-one").disabled = false;
      toast(e.message, true);
    }
  }

  // ---------- Nạp file và kéo thả ----------
  function bindText(areaSel, fileSel) {
    const area = $(areaSel);
    const take = async (file) => {
      if (!file) return;
      if (file.size > 20 * 1024 * 1024) return toast("File lớn hơn 20 MB.", true);
      area.value = await file.text();
      schedulePreview(0);
      toast(`Đã nạp ${file.name}.`);
    };
    $(fileSel).addEventListener("change", (e) => { take(e.target.files[0]); e.target.value = ""; });
    area.addEventListener("input", () => schedulePreview());
    area.addEventListener("dragover", (e) => { e.preventDefault(); area.classList.add("over"); });
    area.addEventListener("dragleave", () => area.classList.remove("over"));
    area.addEventListener("drop", (e) => { e.preventDefault(); area.classList.remove("over"); take(e.dataTransfer.files[0]); });
  }

  // ---------- Khởi động ----------
  async function loadEngine() {
    try {
      const st = await api("/api/kameleo/status");
      $("#engine-line").textContent = st.activeEngine === "kameleo"
        ? "Đăng nhập bằng Kameleo đang mở trên máy này."
        : st.nativeBrowser && st.nativeBrowser.found
          ? `Đăng nhập bằng ${{ chrome: "Chrome", edge: "Edge", brave: "Brave" }[st.nativeBrowser.kind] || "trình duyệt"} có sẵn trên máy này.`
          : "Chưa thấy Chrome hay Edge trên máy: hãy cài một trong hai rồi mở lại MeMuse.";
    } catch (e) {
      $("#engine-line").textContent = e.message;
    }
    try {
      const s = await api("/api/proxies171/summary");
      savedProxyCount = Number(s.totalPorts || 0);
      renderModes();
    } catch { /* để trống */ }
  }

  if (saved.cap) $("#px-cap").value = saved.cap;
  if (saved.conc) $("#opt-conc").value = saved.conc;
  if (typeof saved.headless === "boolean") $("#opt-headless").checked = saved.headless;
  if (typeof saved.manual === "boolean") $("#opt-manual").checked = saved.manual;
  renderModes();
  renderPreview();
  bindText("#acc-text", "#acc-file");
  bindText("#px-text", "#px-file");
  $("#px-cap").addEventListener("input", () => { remember(); schedulePreview(); });
  for (const id of ["#opt-conc", "#opt-headless", "#opt-manual"]) $(id).addEventListener("change", remember);
  $("#btn-start").addEventListener("click", startImport);
  $("#btn-one").addEventListener("click", loginOne);
  $("#rep-copy").addEventListener("click", copyReport);
  $("#rep-retry").addEventListener("click", retryFailed);
  $("#saved-search").addEventListener("input", renderSaved);

  const dark = (on) => { document.documentElement.classList.toggle("dark", on); $$("[data-mode]").forEach((b) => b.classList.toggle("on", (b.dataset.mode === "1") === on)); };
  dark(document.documentElement.classList.contains("dark"));
  $$("[data-mode]").forEach((b) => b.addEventListener("click", () => { dark(b.dataset.mode === "1"); try { localStorage.setItem("memuse.studio.dark", b.dataset.mode); } catch { /* bỏ qua */ } }));

  loadEngine();
  loadSaved();
  setInterval(loadSaved, 8000);
  (async () => {
    try {
      job = await api("/api/kameleo/autologin");
      renderJob();
      if (job.running) pollJob();
      else if ((job.items || []).length) loadReport();
      const one = await api("/api/accounts/interactive-login");
      if (one.running) { showOne(one); $("#btn-one").disabled = true; }
    } catch { /* trang vẫn dùng được */ }
  })();
})();
