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
      throw new Error(tx("Không kết nối được MeMuse. Cửa sổ MeMuse còn mở không?"));
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      // trả về không phải JSON
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error(tx("Trang Tài khoản chỉ dùng được trên chính máy đang chạy MeMuse."));
      const e = data && data.error;
      throw new Error(tx(typeof e === "string" ? e : (e && e.message) || Tx`Lỗi HTTP ${res.status}`));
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
          el("button", { type: "button", class: "btn", onclick: () => { d.close(); resolve(false); } }, tx("Huỷ")),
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
    { id: "none", server: "vpn_direct", title: tx("Không dùng proxy"), desc: tx("Đi bằng mạng của máy này.") },
    { id: "paired", server: "paired", list: true, title: tx("Mỗi tài khoản một proxy"), desc: tx("Tài khoản dòng 1 dùng proxy dòng 1, dòng 2 dùng proxy dòng 2…"), label: tx("Danh sách proxy, cùng thứ tự với danh sách tài khoản") },
    { id: "shared", server: "custom_list", list: true, cap: true, title: tx("Chia đều danh sách proxy"), desc: tx("Các tài khoản lần lượt nhận proxy trong danh sách, có giới hạn cho mỗi proxy."), label: tx("Danh sách proxy dùng chung") },
    { id: "saved", server: "pool171", title: tx("Proxy đã lưu trong MeMuse"), desc: tx("Dùng các proxy đã nhập sẵn ở trang Cài đặt.") },
  ];
  let mode = MODES.some((m) => m.id === saved.mode) ? saved.mode : "none";
  const modeOf = () => MODES.find((m) => m.id === mode);
  let savedProxyCount = null;

  function renderModes() {
    const m = modeOf();
    $("#px-mode").replaceChildren(...MODES.map((x) => el("option", { value: x.id, selected: x.id === mode }, x.title)));
    $("#px-desc").textContent = m.desc + (m.id === "saved" && savedProxyCount !== null
      ? savedProxyCount > 0 ? Tx` Đang có ${savedProxyCount} proxy.` : tx(" Chưa có proxy nào: sẽ đi bằng mạng của máy.")
      : "");
    $("#px-box").hidden = !m.list;
    $("#cap-wrap").hidden = !m.cap;
    if (m.label) $("#px-label").textContent = m.label;
  }

  // ---------- Bước 3: kiểm tra trước khi chạy ----------
  let preview = null, pvSeq = 0, pvTimer = 0, job = null, jobFilter = "all", polling = 0;
  const KIND = {
    credentials: (r) => tx("Email và mật khẩu") + (r.has2fa ? tx(", có 2FA") : ""),
    cookie: (r) => (r.hasPassword ? tx("Cookie kèm mật khẩu") : "Cookie"),
    tempmail_plus: () => tx("Email tạm, mã gửi về hộp thư"),
    webmail_otp: () => tx("Mã gửi về hộp thư riêng"),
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
      sum.replaceChildren(tx("Dán danh sách ở bước 1 để xem MeMuse nhận được những gì."));
      prob.hidden = table.hidden = true;
      start.disabled = true;
      start.textContent = tx("Bắt đầu nhập");
      return;
    }
    const s = preview.summary;
    const m = modeOf();
    if (s) {
      const bits = [el("span", {}, tx("Nhận được "), el("b", {}, Tx`${s.accounts} tài khoản`), Tx` từ ${s.lines} dòng`)];
      if (s.unrecognized) bits.push(" · ", el("span", { class: "bad" }, Tx`${s.unrecognized} dòng không đọc được, sẽ bỏ qua`));
      if (s.duplicates) bits.push(" · ", el("span", { class: "warn" }, Tx`${s.duplicates} dòng trùng`));
      if (s.alreadySaved) bits.push(" · ", el("span", { class: "warn" }, Tx`${s.alreadySaved} tài khoản đã có, sẽ đăng nhập lại`));
      if (s.accounts) bits.push(" · ", el("span", { class: s.withProxy === s.accounts ? "ok" : "" }, m.id === "saved" ? tx("proxy lấy từ kho đã lưu") : Tx`${s.withProxy}/${s.accounts} tài khoản có proxy riêng`));
      sum.replaceChildren(...bits);
    } else {
      sum.replaceChildren("");
    }

    const issues = [];
    if (preview.error) issues.push(el("div", {}, el("b", {}, tx("Chưa chạy được: ")), tx(preview.error)));
    const listOf = (title, rows) => rows.length && issues.push(el("div", {}, el("b", {}, title),
      el("ul", {}, rows.slice(0, 8).map((r) => el("li", {}, Tx`Dòng ${r.line}: `, el("code", {}, r.preview))),
        rows.length > 8 && el("li", {}, Tx`…và ${rows.length - 8} dòng nữa`))));
    listOf(tx("Dòng tài khoản không đọc được:"), preview.unrecognized || []);
    listOf(tx("Dòng proxy không đọc được:"), preview.invalidProxies || []);
    prob.hidden = issues.length === 0;
    prob.replaceChildren(...issues);

    const rows = preview.accounts || [];
    table.hidden = rows.length === 0;
    put(table,
      el("div", { class: "r h pv-cols" }, ...[tx("Dòng"), tx("Tài khoản"), tx("Kiểu đăng nhập"), tx("Proxy"), tx("Ghi chú")].map((t) => el("span", { class: "c" }, t))),
      ...rows.map((r) => {
        const note = r.duplicateOfLine ? Tx`Trùng dòng ${r.duplicateOfLine}` : r.alreadySaved ? tx("Đã có, sẽ đăng nhập lại") : "";
        const proxy = r.proxy || (m.id === "saved" ? tx("Từ kho đã lưu") : m.id === "none" ? tx("Mạng của máy") : tx("Chưa có"));
        return el("div", { class: "r pv-cols" + (note ? " is-warn" : "") },
          el("span", { class: "c n" }, String(r.line)), el("span", { class: "c", title: r.name }, r.name),
          el("span", { class: "c" }, (KIND[r.kind] || (() => r.kind))(r)), el("span", { class: "c mono", title: proxy }, proxy), el("span", { class: "c" }, note));
      }),
      s && s.accounts > rows.length && el("div", { class: "r" }, el("span", { class: "c muted" }, Tx`…và ${s.accounts - rows.length} tài khoản nữa`))
    );

    const running = Boolean(job && job.running);
    start.disabled = !preview.ok || running;
    start.textContent = running ? tx("Đang có một lượt nhập chạy…") : preview.ok ? Tx`Bắt đầu nhập ${s.accounts} tài khoản` : tx("Bắt đầu nhập");
  }

  // ---------- Chạy và theo dõi ----------
  const STATUS = {
    queued: ["", tx("Đang chờ")], running: ["run", tx("Đang đăng nhập")], ready: ["ok", tx("Xong")], failed: ["bad", tx("Lỗi")],
    needs_human_verification: ["warn", tx("Cần xác minh tay")], manual: ["warn", tx("Cần đăng nhập tay")], uncertain: ["warn", tx("Chưa chắc chắn")],
  };
  const statusOf = (st) => STATUS[st] || ["warn", st || tx("Không rõ")];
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
            toast(Tx`Nhập xong: ${job.readyCount} tài khoản vào được, ${job.failedCount} lỗi, ${job.manualCount} cần xử lý tay.`, job.failedCount > 0);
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
    const when = (iso) => (iso ? new Date(iso).toLocaleTimeString(i18n.locale, { hour: "2-digit", minute: "2-digit" }) : "");
    $("#run-when").textContent = job.running ? Tx`Đang chạy ${job.done}/${job.total} · bắt đầu ${when(job.startedAt)}` : Tx`Xong ${job.done}/${job.total} lúc ${when(job.finishedAt)}`;

    const counts = { all: items.length, live: 0, ok: 0, bad: 0, warn: 0 };
    for (const it of items) counts[bucket(it)] += 1;
    $("#run-filters").replaceChildren(...[["all", tx("Tất cả")], ["live", tx("Đang chạy")], ["ok", tx("Xong")], ["bad", tx("Lỗi")], ["warn", tx("Cần xử lý tay")]].map(([k, t]) =>
      el("button", { type: "button", class: "chip" + (jobFilter === k ? " on" : ""), onclick: () => { jobFilter = k; renderJob(); } }, t, el("span", {}, ` ${counts[k]}`))));

    const shown = items.filter((it) => jobFilter === "all" || bucket(it) === jobFilter);
    put($("#run-table"),
      el("div", { class: "r h run-cols" }, ...["#", tx("Tài khoản"), tx("Proxy"), tx("Trạng thái"), tx("Ghi chú")].map((t) => el("span", { class: "c" }, t))),
      ...shown.map((it) => {
        const [cls, text] = statusOf(it.status);
        const b = bucket(it);
        return el("div", { class: "r run-cols" + (b === "bad" ? " is-bad" : b === "warn" ? " is-warn" : "") },
          el("span", { class: "c n" }, String(it.index)), el("span", { class: "c", title: it.email || it.alias }, it.email || it.alias),
          el("span", { class: "c mono", title: it.proxyLabel || "" }, it.exitIpMasked || it.proxyLabel || ""),
          el("span", { class: "c" }, el("span", { class: "st " + cls }, text)), el("span", { class: "c wrap" }, tx(it.note || "")));
      }),
      shown.length === 0 && el("div", { class: "empty" }, tx("Không có tài khoản nào ở mục này."))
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
    $("#rep-sum").textContent = Tx`Vào được ${report.ready}/${report.total} tài khoản. ${failed.length} tài khoản lỗi, ${attention.length} tài khoản cần bạn xử lý tay. File .txt giữ nguyên dòng bạn đã dán để dùng lại hoặc gửi bảo hành.`;
    const group = (title, cls, list) => list.length > 0 && el("div", { class: "rep-group" },
      el("h3", {}, el("span", { class: "st " + cls }, `${title} · ${list.length}`)),
      el("ul", {}, list.map((p) => el("li", {}, el("span", {}, p.name), el("span", {}, tx(p.reason || "Không có ghi chú"))))));
    put($("#rep-groups"), group(tx("Lỗi"), "bad", failed), group(tx("Cần xử lý tay"), "warn", attention));
  }

  async function copyReport() {
    const rows = [...((report && report.failed) || []), ...((report && report.needsAttention) || [])];
    const text = rows.map((p) => `${p.name}\t${statusOf(p.status)[1]}\t${String(p.reason || "").replace(/\s+/g, " ")}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast(Tx`Đã chép ${rows.length} dòng (tên, trạng thái, lý do; không kèm mật khẩu).`);
    } catch {
      toast("Trình duyệt không cho chép. Hãy dùng nút Tải file .txt.", true);
    }
  }

  async function retryFailed() {
    try {
      const res = await fetch("/api/accounts/import-report?format=txt");
      if (!res.ok) throw new Error(tx("Không lấy được danh sách lỗi."));
      importTouched = true;
      showImport(true);
      $("#acc-text").value = await res.text();
      schedulePreview(0);
      $("#h-import").scrollIntoView({ behavior: "smooth", block: "start" });
      toast("Đã đưa các tài khoản lỗi vào ô nhập. Sửa nếu cần rồi bấm Bắt đầu nhập.");
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------- Tài khoản đã lưu ----------
  let accounts = [], savedFilter = "all", importTouched = false;
  /** Khung nhập: tự mở khi chưa có tài khoản nào, sau đó theo ý người dùng. */
  function showImport(on) {
    $("#import-card").hidden = !on;
    $("#btn-many").setAttribute("aria-expanded", String(on));
    $("#btn-many").textContent = on && accounts.length ? tx("Đóng khung nhập") : tx("Nhập nhiều tài khoản");
  }
  const GROUP = { ready: ["ok", tx("Sẵn sàng")], busy: ["run", tx("Đang tạo")], cooldown: ["warn", tx("Đang nghỉ")] };
  const groupOf = (a) => GROUP[a.group] || ["bad", tx("Cần đăng nhập lại")];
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
    if (!importTouched) showImport(accounts.length === 0);
    if (!counts[savedFilter]) savedFilter = "all";
    const chips = [["all", tx("Tất cả")], ["ok", tx("Sẵn sàng")], ["rest", tx("Đang nghỉ")], ["bad", tx("Cần đăng nhập lại")]].filter(([k]) => k === "all" || counts[k]);
    $("#saved-filters").replaceChildren(...chips.map(([k, t]) =>
      el("button", { type: "button", class: "chip" + (savedFilter === k ? " on" : ""), onclick: () => { savedFilter = k; renderSaved(); } }, t, el("span", {}, ` ${counts[k]}`))));
    $("#saved-search").hidden = accounts.length < 8;

    const q = $("#saved-search").value.trim().toLowerCase();
    const shown = accounts.filter((a) => (savedFilter === "all" || groupKey(a) === savedFilter) && (!q || `${a.alias} ${a.email}`.toLowerCase().includes(q)));
    put($("#saved-table"),
      shown.length > 0 && el("div", { class: "r h saved-cols" }, ...[tx("Tài khoản"), tx("Trạng thái"), tx("Hôm nay"), ""].map((t) => el("span", { class: "c" }, t))),
      ...shown.map((a) => {
        const [cls, text] = groupOf(a);
        const rest = Math.ceil((Number(a.cooldown_until) - Date.now()) / 60000);
        const needsYou = groupKey(a) === "bad" && a.notes;
        return el("div", { class: "r saved-cols" },
          el("span", { class: "c", title: a.email || a.alias }, a.email || a.alias, needsYou && el("span", { class: "sub", title: a.notes }, tx(a.notes))),
          el("span", { class: "c" }, el("span", { class: "st " + cls }, cls === "warn" && rest > 0 ? Tx`Nghỉ ${rest} phút` : text)),
          el("span", { class: "c n" }, Tx`${a.today_count || 0} lượt`),
          el("span", { class: "c acts" },
            el("button", { type: "button", class: "btn", onclick: () => openWindow(a) }, tx("Mở cửa sổ")),
            el("button", { type: "button", class: "btn plain", onclick: () => removeAccount(a) }, tx("Xoá"))));
      }),
      shown.length === 0 && el("div", { class: "empty" }, accounts.length ? tx("Không có tài khoản nào khớp bộ lọc.") : tx("Chưa có tài khoản nào. Đăng nhập một tài khoản bằng nút phía trên, hoặc dán danh sách vào ô nhập."))
    );
  }

  async function openWindow(a) {
    try {
      await api("/api/kameleo/open", { method: "POST", body: JSON.stringify({ profileId: a.id, action: "open", headless: false }) });
      toast(Tx`Đã mở cửa sổ trình duyệt của ${a.alias}.`);
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function removeAccount(a) {
    if (!(await confirmBox(tx("Xoá tài khoản này khỏi MeMuse?"), Tx`${a.email || a.alias}: phiên đăng nhập đã lưu sẽ bị xoá. Tài khoản Muse của bạn không bị ảnh hưởng.`, tx("Xoá")))) return;
    try {
      await api(`/v1/accounts/${encodeURIComponent(a.id)}`, { method: "DELETE" });
      toast(Tx`Đã xoá ${a.alias}.`);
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
    line.textContent = (st.alias ? `${st.alias}: ` : "") + tx(st.note || st.state);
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
      toast(Tx`Đã nạp ${file.name}.`);
    };
    $(fileSel).addEventListener("change", (e) => { take(e.target.files[0]); e.target.value = ""; });
    area.addEventListener("input", () => schedulePreview());
    area.addEventListener("dragover", (e) => { e.preventDefault(); area.classList.add("over"); });
    area.addEventListener("dragleave", () => area.classList.remove("over"));
    area.addEventListener("drop", (e) => { e.preventDefault(); area.classList.remove("over"); take(e.dataTransfer.files[0]); });
  }

  // ---------- Khởi động ----------
  const browserName = (b) => {
    const file = String(b.executablePath || "").toLowerCase();
    return file.endsWith("msedge.exe") ? "Edge" : file.endsWith("chrome.exe") ? "Chrome" : file.endsWith("brave.exe") ? "Brave" : tx("trình duyệt");
  };
  async function loadEngine() {
    try {
      const st = await api("/api/kameleo/status");
      $("#engine-line").textContent = st.activeEngine === "kameleo"
        ? tx("Đăng nhập bằng Kameleo đang mở trên máy này.")
        : st.nativeBrowser && st.nativeBrowser.found
          ? Tx`Đăng nhập bằng ${browserName(st.nativeBrowser)} có sẵn trên máy này.`
          : tx("Chưa thấy Chrome hay Edge trên máy: hãy cài một trong hai rồi mở lại MeMuse.");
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
  $("#btn-many").addEventListener("click", () => { importTouched = true; showImport($("#import-card").hidden); if (!$("#import-card").hidden) $("#acc-text").focus(); });
  $("#px-mode").addEventListener("change", (e) => { mode = e.target.value; remember(); renderModes(); schedulePreview(0); });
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
