(() => {
  const $ = (id) => document.getElementById(id);

  let allItems = [];
  let currentFilter = "all";
  let selectedIds = new Set();
  let lastData = null;
  let refreshTimer = null;
  let importPollTimer = null;
  let govDirty = false;

  const esc = (v) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  function toast(msg, isErr = false) {
    const el = $("toast");
    el.textContent = msg;
    el.className = "toast show" + (isErr ? " err" : "");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.className = "toast"; }, 3600);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      ...opts,
      headers: {
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error?.message || json.error || `HTTP ${res.status}`);
    return json;
  }

  function fmtCooldown(ms) {
    if (!ms) return "";
    const diff = Number(ms) - Date.now();
    if (diff <= 0) return "";
    const mins = Math.ceil(diff / 60000);
    return mins >= 60 ? `${(mins / 60).toFixed(1)}h` : `${mins}m`;
  }

  function fmtCountryList(countries = {}) {
    return Object.entries(countries)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}: ${v}`)
      .join(" · ") || "--";
  }

  function matchesFilter(item) {
    const q = ($("inp-search").value || "").trim().toLowerCase();
    const country = ($("sel-country").value || "").toUpperCase();
    if (country && String(item.country || "").toUpperCase() !== country) return false;
    if (q) {
      const hay = `${item.alias} ${item.email} ${item.exit_ip_masked || ""} ${item.source || ""} ${item.notes || ""} ${item.proxy_port || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (currentFilter === "ready") return item.group === "ready" || item.group === "busy";
    if (currentFilter === "busy") return item.group === "busy";
    if (currentFilter === "cooldown") return item.group === "cooldown" || Boolean(item.cooldown_until && item.cooldown_until > Date.now());
    if (currentFilter === "manual") return item.group === "needs_login" || item.group === "offline" || !item.muse_ready;
    if (currentFilter === "has_cookie") return item.has_cookies;
    return true;
  }

  function renderKpis(data) {
    const h = data.ip_hygiene || {};
    const j = data.recent_jobs_24h || {};
    const g = data.safety_governor || {};
    const k = data.kameleo || {};

    const engineName = { kameleo: "Kameleo", "native-cdp": "Chrome / Edge trên máy", native: "Chrome / Edge trên máy" }[k.active_engine];
    $("pill-engine").textContent = engineName ? `Trình duyệt: ${engineName} · ${k.memuse_running ?? 0} đang mở` : "Trình duyệt: chưa thấy Chrome / Edge";
    $("pill-engine").className = "pill " + (engineName ? "ok" : "warn");
    $("pill-updated").textContent = `Cập nhật: ${new Date().toLocaleTimeString("vi-VN")}`;

    $("kpi-ready").textContent = `${h.active_usable_now ?? 0} / ${h.total_profiles ?? 0}`;
    $("kpi-ready-badge").textContent = `Flag Ready: ${h.ready_flag_total ?? 0}`;
    $("kpi-ready-sub").textContent = `Đang nghỉ/CD: ${h.cooldown_now ?? 0} · Manual/Lỗi: ${h.manual_now ?? 0}`;

    $("kpi-active").textContent = `${g.active_running ?? 0} / ${g.max_global_concurrent ?? 0}`;
    $("kpi-cap-badge").textContent = `Queue: ${g.waiting_queue_depth ?? 0}/${g.max_queue_depth ?? 0}`;
    $("kpi-cap-badge").className = "chip " + ((g.active_running ?? 0) > 0 ? "busy" : "ok");
    $("kpi-active-sub").textContent = `Slot trống: ${g.available_slots ?? 0} · Nghỉ sau job: ${g.resting_accounts ?? 0} · Cap giờ: ${g.hourly_soft_capped_accounts ?? 0}`;

    const dupActiveCount = (h.duplicate_active_ips || []).length;
    const dupAllCount = (h.duplicate_all_ips || []).length;
    $("kpi-ips").textContent = `${h.unique_active_ips ?? 0} IP unique`;
    $("kpi-dup-badge").textContent = dupActiveCount === 0 ? "0 dup active" : `${dupActiveCount} dup active!`;
    $("kpi-dup-badge").className = "chip " + (dupActiveCount === 0 ? "ok" : "err");
    $("kpi-ips-sub").textContent = `${fmtCountryList(h.countries)}${dupAllCount ? ` · All dup: ${dupAllCount}` : " · All dup: 0"}`;

    $("kpi-jobs").textContent = `${j.succeeded ?? 0} OK / ${j.total ?? 0}`;
    $("kpi-jobs-badge").textContent = `Running: ${j.running ?? 0}`;
    $("kpi-jobs-badge").className = "chip " + ((j.running ?? 0) > 0 ? "busy" : "");
    $("kpi-jobs-sub").textContent = `Fail: ${j.failed ?? 0} · Queue: ${j.queued ?? 0} · Cancel: ${j.cancelled ?? 0} · Vid:${j.video ?? 0} Img:${j.image ?? 0}`;
  }

  function renderGovernor(g) {
    if (!g) return;
    const l = g.limits || {};
    $("gov-status-text").textContent = `Active ${g.active_running}/${g.max_global_concurrent} · Queue ${g.waiting_queue_depth}/${g.max_queue_depth} · Resting ${g.resting_accounts}`;
    if (!govDirty) {
      $("gov-max-global").value = l.maxGlobalConcurrent ?? 5;
      $("gov-rest-min").value = Math.round((l.perAccountRestMinMs ?? 45000) / 1000);
      $("gov-rest-max").value = Math.round((l.perAccountRestMaxMs ?? 75000) / 1000);
      $("gov-hourly-cap").value = l.perAccountHourlyMediaCap ?? 6;
      $("gov-stagger-min").value = l.dispatchStaggerMinMs ?? 1800;
      $("gov-stagger-max").value = l.dispatchStaggerMaxMs ?? 3400;
      $("gov-max-queue").value = l.maxQueueDepth ?? 60;
    }
    const inflight = g.in_flight_accounts || [];
    $("gov-inflight-chips").innerHTML = inflight.length
      ? inflight.map((a) => `<span class="chip busy">⚡ ${esc(a)}</span>`).join("")
      : `<span class="chip">Không có tài khoản nào đang chạy job.</span>`;
  }

  function renderCountryOptions(countries = {}) {
    const sel = $("sel-country");
    const prev = sel.value;
    const keys = Object.keys(countries).sort();
    sel.innerHTML = `<option value="">Tất cả nước</option>` + keys.map((k) => `<option value="${esc(k)}">${esc(k)} (${countries[k]})</option>`).join("");
    if (keys.includes(prev)) sel.value = prev;
  }

  function renderSources(sources = {}) {
    const bar = $("sources-summary-bar");
    bar.innerHTML = Object.entries(sources)
      .sort((a, b) => b[1].total - a[1].total)
      .map(([name, s]) => `<span class="chip"><strong>${esc(name)}</strong>: ${s.ready} ready / ${s.cooldown} CD / ${s.manual} manual (${s.total})</span>`)
      .join("");
  }

  function renderFilterCounts() {
    const counts = {
      all: allItems.length,
      ready: allItems.filter((x) => x.group === "ready" || x.group === "busy").length,
      busy: allItems.filter((x) => x.group === "busy").length,
      cooldown: allItems.filter((x) => x.group === "cooldown" || (x.cooldown_until && x.cooldown_until > Date.now())).length,
      manual: allItems.filter((x) => x.group === "needs_login" || x.group === "offline" || !x.muse_ready).length,
      has_cookie: allItems.filter((x) => x.has_cookies).length,
    };
    const labels = {
      all: "Tất cả",
      ready: "Active Ready",
      busy: "Đang chạy",
      cooldown: "Cooldown / Nghỉ",
      manual: "Manual / Lỗi",
      has_cookie: "Có Cookie",
    };
    document.querySelectorAll("#filter-pills .f-pill").forEach((btn) => {
      const k = btn.dataset.filter;
      btn.textContent = `${labels[k]} (${counts[k] ?? 0})`;
      btn.classList.toggle("active", k === currentFilter);
    });
  }

  function groupChip(item) {
    const cd = fmtCooldown(item.cooldown_until);
    if (item.group === "busy") return `<span class="chip busy">⚡ busy</span>`;
    if (item.group === "ready") {
      if (item.execution?.reason === "safety_governor_standby") return `<span class="chip ok">ready · standby</span>`;
      if (item.execution?.reason && item.execution.reason !== "") return `<span class="chip warn">ready · ${esc(item.execution.reason)}</span>`;
      return `<span class="chip ok">ready</span>`;
    }
    if (item.group === "cooldown" || cd) return `<span class="chip warn">CD ${esc(cd || "active")}</span>`;
    return `<span class="chip err">${esc(item.group || "manual")}</span>`;
  }

  function renderTable() {
    renderFilterCounts();
    const filtered = allItems.filter(matchesFilter);
    const tbody = $("acc-tbody");
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:26px">Không có tài khoản nào khớp bộ lọc.</td></tr>`;
      updateSelCount();
      return;
    }

    tbody.innerHTML = filtered
      .map((item) => {
        const checked = selectedIds.has(item.id) ? "checked" : "";
        const toggleLabel = item.muse_ready ? "Tắt" : "Bật";
        const toggleAction = item.muse_ready ? "disable" : "enable";
        const cdActive = Boolean(item.cooldown_until && item.cooldown_until > Date.now());
        return `<tr data-id="${esc(item.id)}">
          <td><input type="checkbox" class="chk-inline row-chk" data-id="${esc(item.id)}" ${checked} /></td>
          <td>
            <div style="font-weight:600">${esc(item.alias)}</div>
            <div class="mono" style="color:var(--muted)">${esc(item.email || "—")}</div>
          </td>
          <td><span class="chip">${esc(item.source)}</span></td>
          <td>${groupChip(item)}</td>
          <td class="mono">
            <div>${esc(item.exit_ip_masked || "—")}</div>
            <div style="color:var(--muted)">${esc(item.country)}${item.proxy_port ? ` · :${esc(item.proxy_port)}` : ""}${item.proxy_key === "vpn:direct" ? " · Direct" : ""}</div>
          </td>
          <td>
            <span class="ck-badge ${item.has_one_tap ? "on" : "off"}">1Tap</span>
            <span class="ck-badge ${item.has_hatch_sess ? "on" : "off"}">Sess</span>
            <span class="ck-badge ${item.has_vml ? "on" : "off"}">VML</span>
            <span class="mono" style="color:var(--muted)">${item.cookie_count}</span>
          </td>
          <td class="mono">${item.today_count} / <span style="color:${item.fail_count > 0 ? "var(--warn)" : "var(--muted)"}">${item.fail_count}</span></td>
          <td class="note-cell" title="${esc(item.notes)}">${esc(item.notes || "—")}</td>
          <td>
            <div class="row" style="gap:4px;flex-wrap:nowrap">
              <button class="act-btn" data-row-act="${toggleAction}" data-id="${esc(item.id)}">${toggleLabel}</button>
              <button class="act-btn" data-row-act="clear_cooldown" data-id="${esc(item.id)}" ${cdActive || item.fail_count > 0 ? "" : 'style="opacity:0.55"'}>Reset CD</button>
              <button class="act-btn" data-row-act="copy_ip" data-id="${esc(item.id)}">Copy</button>
              <button class="act-btn danger" data-row-act="delete" data-id="${esc(item.id)}">Xóa</button>
            </div>
          </td>
        </tr>`;
      })
      .join("");
    updateSelCount();
  }

  function updateSelCount() {
    $("sel-count").textContent = `${selectedIds.size} đã chọn`;
  }

  async function loadAccounts(silent = false) {
    try {
      const data = await api("/api/accounts/manage");
      lastData = data;
      allItems = data.items || [];
      const validIds = new Set(allItems.map((x) => x.id));
      for (const id of Array.from(selectedIds)) {
        if (!validIds.has(id)) selectedIds.delete(id);
      }
      renderKpis(data);
      renderGovernor(data.safety_governor);
      renderCountryOptions(data.ip_hygiene?.countries || {});
      renderSources(data.sources_summary || {});
      renderTable();
    } catch (err) {
      if (!silent) toast(`Lỗi tải danh sách: ${err.message}`, true);
    }
  }

  async function runBulk(action, ids) {
    if (!ids.length && action !== "export_bundles") {
      return toast("Chưa chọn tài khoản nào.", true);
    }
    if (action === "delete" && !confirm(`Xóa vĩnh viễn ${ids.length} tài khoản đã chọn?`)) return;
    try {
      const res = await api("/api/accounts/bulk-action", {
        method: "POST",
        body: JSON.stringify({ action, ids }),
      });
      if (action === "export_bundles") {
        if (res.text) {
          await navigator.clipboard.writeText(res.text).catch(() => {});
          toast(`Đã export & copy ${res.count} Team Bundle vào clipboard.`);
        } else {
          toast("Không có Team Bundle nào để export.", true);
        }
        return;
      }
      toast(`Xong ${action}: ${res.affected}/${res.requested} acc.`);
      await loadAccounts(true);
    } catch (err) {
      toast(`Lỗi ${action}: ${err.message}`, true);
    }
  }

  function getFilteredIds() {
    return allItems.filter(matchesFilter).map((x) => x.id);
  }

  function bindEvents() {
    $("btn-refresh").onclick = () => loadAccounts(false);
    $("btn-stop-idle").onclick = async () => {
      try {
        const res = await api("/api/kameleo/stop-idle", { method: "POST", body: "{}" });
        toast(`Đã đóng ${res.stopped ?? 0} browser MeMuse idle (bỏ qua ${res.externalLeftUntouched ?? 0} session ngoài).`);
        await loadAccounts(true);
      } catch (err) {
        toast(`Lỗi đóng idle: ${err.message}`, true);
      }
    };

    $("chk-auto-refresh").onchange = (e) => {
      clearInterval(refreshTimer);
      if (e.target.checked) refreshTimer = setInterval(() => loadAccounts(true), 5000);
    };

    ["gov-max-global", "gov-rest-min", "gov-rest-max", "gov-hourly-cap", "gov-stagger-min", "gov-stagger-max", "gov-max-queue"].forEach((id) => {
      $(id).addEventListener("input", () => { govDirty = true; });
    });

    $("btn-save-gov").onclick = async () => {
      try {
        const patch = {
          maxGlobalConcurrent: Number($("gov-max-global").value),
          perAccountRestMinMs: Number($("gov-rest-min").value) * 1000,
          perAccountRestMaxMs: Number($("gov-rest-max").value) * 1000,
          perAccountHourlyMediaCap: Number($("gov-hourly-cap").value),
          dispatchStaggerMinMs: Number($("gov-stagger-min").value),
          dispatchStaggerMaxMs: Number($("gov-stagger-max").value),
          maxQueueDepth: Number($("gov-max-queue").value),
        };
        const st = await api("/api/safety-limits", { method: "POST", body: JSON.stringify(patch) });
        govDirty = false;
        renderGovernor(st);
        toast(`Đã lưu giới hạn an toàn (max=${st.max_global_concurrent}).`);
      } catch (err) {
        toast(`Lỗi lưu giới hạn: ${err.message}`, true);
      }
    };

    $("filter-pills").addEventListener("click", (e) => {
      const btn = e.target.closest(".f-pill");
      if (!btn) return;
      currentFilter = btn.dataset.filter;
      renderTable();
    });

    $("inp-search").addEventListener("input", renderTable);
    $("sel-country").addEventListener("change", renderTable);

    $("chk-select-all").onchange = (e) => {
      const ids = getFilteredIds();
      if (e.target.checked) ids.forEach((id) => selectedIds.add(id));
      else ids.forEach((id) => selectedIds.delete(id));
      renderTable();
    };

    $("acc-tbody").addEventListener("change", (e) => {
      const chk = e.target.closest(".row-chk");
      if (!chk) return;
      if (chk.checked) selectedIds.add(chk.dataset.id);
      else selectedIds.delete(chk.dataset.id);
      updateSelCount();
    });

    $("acc-tbody").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-row-act]");
      if (!btn) return;
      const id = btn.dataset.id;
      const act = btn.dataset.rowAct;
      if (act === "copy_ip") {
        const it = allItems.find((x) => x.id === id);
        if (it) {
          const line = `${it.alias}|${it.email}|${it.country}|${it.exit_ip_masked || ""}|${it.group}|${it.notes || ""}`;
          navigator.clipboard.writeText(line).then(() => toast(`Đã copy ${it.alias}`)).catch(() => toast(line));
        }
        return;
      }
      runBulk(act, [id]);
    });

    $("btn-bulk-enable").onclick = () => runBulk("enable", Array.from(selectedIds));
    $("btn-bulk-disable").onclick = () => runBulk("disable", Array.from(selectedIds));
    $("btn-bulk-clear-cd").onclick = () => runBulk("clear_cooldown", Array.from(selectedIds));
    $("btn-bulk-export").onclick = () => runBulk("export_bundles", Array.from(selectedIds));
    $("btn-bulk-delete").onclick = () => runBulk("delete", Array.from(selectedIds));
    $("btn-bulk-copy-ip").onclick = () => {
      const ids = selectedIds.size ? selectedIds : new Set(getFilteredIds());
      const lines = allItems
        .filter((x) => ids.has(x.id))
        .map((it) => `${it.alias}|${it.email}|${it.country}|${it.exit_ip_masked || ""}|${it.group}|${it.notes || ""}`);
      navigator.clipboard.writeText(lines.join("\n")).then(() => toast(`Đã copy ${lines.length} dòng IP/Status.`)).catch(() => toast("Không thể copy clipboard.", true));
    };

    // Import / Auto-Login Drawer (User/Pass + Proxy List)
    const updateImportCounters = () => {
      const accLines = ($("inp-import-text").value || "").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
      const pxLines = ($("inp-import-proxies").value || "").split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
      const maxPx = Math.max(1, Math.min(20, Number($("inp-import-maxpx").value) || 3));
      $("lbl-acc-count").textContent = String(accLines.length);
      $("lbl-px-count").textContent = `${pxLines.length} proxy · tối đa ${pxLines.length * maxPx} acc`;
    };
    const loadSavedPoolHint = async () => {
      try {
        const s = await api("/api/proxies171/summary");
        $("lbl-saved-pool").textContent = `Kho proxy MeMuse: ${s.healthyPorts ?? s.totalPorts ?? 0} cổng sống / ${s.totalPorts ?? 0} tổng`;
      } catch {
        $("lbl-saved-pool").textContent = "Kho proxy MeMuse: không đọc được.";
      }
    };
    $("btn-toggle-import").onclick = () => {
      const opening = !$("import-drawer").classList.contains("open");
      $("import-drawer").classList.toggle("open");
      if (opening) {
        updateImportCounters();
        loadSavedPoolHint();
      }
    };
    $("btn-close-import").onclick = () => $("import-drawer").classList.remove("open");
    $("inp-import-text").addEventListener("input", updateImportCounters);
    $("inp-import-proxies").addEventListener("input", updateImportCounters);
    $("inp-import-maxpx").addEventListener("input", updateImportCounters);
    $("inp-import-file").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      $("inp-import-text").value = await file.text();
      updateImportCounters();
      toast(`Đã nạp file acc ${file.name}`);
    };
    $("inp-import-px-file").onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      $("inp-import-proxies").value = await file.text();
      updateImportCounters();
      toast(`Đã nạp file proxy ${file.name}`);
    };
    $("btn-start-import").onclick = async () => {
      const text = ($("inp-import-text").value || "").trim();
      if (!text) return toast("Chưa dán danh sách tài khoản.", true);
      try {
        const res = await api("/api/kameleo/autologin", {
          method: "POST",
          body: JSON.stringify({
            text,
            proxyText: $("inp-import-proxies").value || "",
            proxyMode: $("sel-import-pxmode").value || "auto",
            maxPerProxy: Number($("inp-import-maxpx").value) || 3,
            country: $("sel-import-country").value,
            concurrency: Number($("inp-import-conc").value) || 3,
            headless: $("chk-import-headless").checked,
            openOnManual: $("chk-import-openmanual").checked,
          }),
        });
        renderImportStatus(res);
        toast(`Đã khởi chạy auto-login ${res.total || 0} tài khoản.`);
        pollImportStatus();
      } catch (err) {
        toast(`Lỗi auto-login: ${err.message}`, true);
      }
    };
  }

  function renderImportStatus(st) {
    if (!st) return;
    const sum = $("import-summary-line");
    sum.textContent = `${st.running ? "⏳ Đang chạy" : "✅ Hoàn tất"}: ${st.done ?? 0}/${st.total ?? 0} · Ready: ${st.readyCount ?? 0} · Manual: ${st.manualCount ?? 0} · Fail: ${st.failedCount ?? 0} · Mode: ${st.proxyMode || "auto"}${st.proxyCount ? ` (${st.proxyCount} proxy pasted, ≤${st.maxPerProxy || 3}/px)` : ""}`;
    const tbody = $("import-progress-tbody");
    const items = Array.isArray(st.items) ? st.items : [];
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:14px">Chưa chạy lô nào.</td></tr>`;
      return;
    }
    tbody.innerHTML = items
      .map((it) => {
        const cls = it.status === "ready" ? "ok" : it.status === "failed" ? "err" : it.status === "running" ? "busy" : it.status === "queued" ? "" : "warn";
        return `<tr>
          <td class="mono">${esc(it.index)}</td>
          <td><div style="font-weight:600">${esc(it.alias)}</div><div class="mono" style="color:var(--muted)">${esc(it.email || "")}</div></td>
          <td><span class="chip">${esc(it.kind || "")}</span></td>
          <td class="mono">${esc(it.proxyLabel || "Pool")}</td>
          <td class="mono">${esc(it.exitIpMasked || "—")}</td>
          <td><span class="chip ${cls}">${esc(it.status)}</span></td>
          <td class="note-cell" title="${esc(it.note || "")}">${esc(it.note || "")}</td>
        </tr>`;
      })
      .join("");
  }

  async function pollImportStatus() {
    clearInterval(importPollTimer);
    importPollTimer = setInterval(async () => {
      try {
        const st = await api("/api/kameleo/autologin");
        renderImportStatus(st);
        if (!st.running) {
          clearInterval(importPollTimer);
          loadAccounts(true);
        }
      } catch {
        clearInterval(importPollTimer);
      }
    }, 2000);
  }

  bindEvents();
  loadAccounts(false);
  refreshTimer = setInterval(() => loadAccounts(true), 5000);
})();
