/* MeMuse Studio: Studio · Hàng chờ · Hàng loạt · Thư viện, chạy trên POST /v1/jobs.
   Mỗi bản có request_id riêng, lưu TRƯỚC khi gửi: mất mạng thì gửi lại cùng ID, server không tạo trùng. */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const LS = "memuse.studio.items";
  const LS_FAV = "memuse.studio.fav";
  const LIMIT = { video: 3500, image: 3500, chat: 20000 }; // server cắt media ở 4.000 ký tự, chừa chỗ cho phần gửi kèm
  const MAX_REFS = 4;
  const MAX_FILE = 15 * 1024 * 1024;
  const DONE = ["succeeded", "failed", "cancelled", "needs_review"];
  const LABEL = {
    waiting: [tx("Chờ gửi"), ""], sending: [tx("Đang gửi"), "run"], unsent: [tx("Chưa gửi xong"), "warn"], queued: [tx("Đang chờ"), ""],
    running: [tx("Muse đang tạo"), "run"], succeeded: [tx("Xong"), "ok"], failed: [tx("Lỗi"), "bad"], cancelled: [tx("Đã huỷ"), ""], needs_review: [tx("Cần xem"), "warn"],
  };
  const KIND = { video: tx("Video"), image: tx("Ảnh"), chat: tx("Hỏi đáp") };
  const FILTERS = {
    all: [tx("Tất cả"), () => true], chat: [tx("Hỏi đáp"), (i) => i.kind === "chat"],
    run: [tx("Đang chạy"), (i) => ["sending", "running"].includes(i.status)], wait: [tx("Đang chờ"), (i) => ["waiting", "queued"].includes(i.status)],
    review: [tx("Cần xem"), (i) => ["needs_review", "unsent"].includes(i.status)], bad: [tx("Lỗi"), (i) => i.status === "failed"],
    ok: [tx("Xong"), (i) => i.status === "succeeded"], off: [tx("Đã huỷ"), (i) => i.status === "cancelled"],
  };
  const PATHS = {
    studio: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>', queue: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    batch: '<path d="M12 4l8.5 4.3L12 12.6 3.5 8.3zM4 12.4l8 4 8-4M4 16.2l8 4 8-4"/>', library: '<rect x="7" y="4" width="13" height="13" rx="2.5"/><path d="M4 8v9.5A2.5 2.5 0 0 0 6.500 20H16M8 15l3.500-3.500L17 17"/>',
    users: '<circle cx="9" cy="8.500" r="3.500"/><path d="M3 19.500c0-3.300 2.700-5.500 6-5.500s6 2.200 6 5.500M16 5.300a3.500 3.500 0 0 1 0 6.400M18 14.600c1.900.8 3 2.600 3 4.900"/>',
    gear: '<path d="M5 7h8M17 7h2M5 17h2M11 17h8"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>', book: '<path d="M12 6.500C10 5 7 4.500 3.500 5v13.500c3.500-.5 6.500 0 8.500 1.500 2-1.500 5-2 8.500-1.500V5C17 4.500 14 5 12 6.500zM12 6.500V20"/>',
    image: '<rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9.500" r="1.500"/><path d="M5 18l5-5 3 3 2.500-2.500L20 18"/>', video: '<rect x="3" y="6" width="12.500" height="12" rx="3"/><path d="M15.500 10.500L21 7.500v9l-5.500-3"/>',
    chat: '<path d="M4 5h16v11.500H9.500L4 20.500z"/>', addimg: '<path d="M20 12v5.500a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 17.500v-11A2.500 2.500 0 0 1 6.500 4H12M5 17l5-5 5.500 5.500M18 3v6M15 6h6"/>', up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  };
  const icon = (name) => { const t = document.createElement("template"); t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`; return t.content.firstChild; };

  // ---------- Trạng thái ----------
  const readLS = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
  let items = readLS(LS);
  const favs = new Set(readLS(LS_FAV));
  // Trang bị đóng giữa lúc gửi: không biết server đã nhận chưa, để người dùng bấm gửi lại cùng ID.
  items.forEach((it) => { if (["sending", "waiting"].includes(it.status)) it.status = "unsent"; });
  let view = "studio", scope = "mine", filter = "all", libKind = "all", favOnly = false, kind = "video";
  let refs = [], uploading = 0, busy = 0, reply = null;
  let serverItems = [], cursor = null, pages = 0, loadingServer = false;
  let openId = null, viewList = [];

  // Nhiều tab dùng chung một danh sách. own = lượt do chính tab này đang gửi, tab khác không được ghi đè.
  const own = new Set();
  const seen = new Set(items.map((i) => i.rid));
  function adopt(stored, sync) {
    const mine = new Map(items.map((i) => [i.rid, i]));
    for (const s of stored) {
      if (!s || !s.rid) continue;
      const cur = mine.get(s.rid);
      if (!cur) { if (!seen.has(s.rid)) items.push(s); }
      else if (sync && !own.has(s.rid)) { for (const k of Object.keys(cur)) if (!(k in s)) delete cur[k]; Object.assign(cur, s); }
      seen.add(s.rid);
    }
    if (sync) { const ids = new Set(stored.map((s) => s && s.rid)); items = items.filter((i) => ids.has(i.rid) || own.has(i.rid)); }
    items.sort((a, b) => b.at - a.at);
  }
  window.addEventListener("storage", (e) => { if (e.key === LS && e.newValue) { adopt(readLS(LS), true); render(); } });

  function save() {
    items.forEach((i) => seen.add(i.rid));
    adopt(readLS(LS), false);
    for (const max of [150, 60, 25]) {
      items = items.slice(0, max);
      try { localStorage.setItem(LS, JSON.stringify(items)); return; } catch { /* bộ nhớ trình duyệt đầy: bỏ bớt lượt cũ nhất rồi thử lại */ }
    }
  }

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
    }
    n.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false && x !== ""));
    return n;
  }
  const button = (label, fn, cls = "btn") => el("button", { type: "button", class: cls, onclick: (e) => fn(e.currentTarget) }, label);
  const idOf = (it) => it.rid || it.job;
  const urlOf = (o) => `/v1/assets/${encodeURIComponent(o.asset_id)}/content`;
  const isVid = (o) => o.mime.startsWith("video/");
  const clock = (t) => new Date(t).toLocaleTimeString(i18n.locale, { hour: "2-digit", minute: "2-digit" });
  const full = (t) => `${clock(t)} · ${new Date(t).toLocaleDateString(i18n.locale)}`;
  const span = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const live = (it) => ["sending", "queued", "running", "waiting"].includes(it.status);
  const active = (it) => (it.job || it.chain) && !DONE.includes(it.status);
  const title = (it) => it.prompt || (it.text ? `Muse: ${it.text}` : tx("Lượt tạo từ công cụ khác"));

  let toastTimer;
  function toast(text, bad) {
    const t = $("#toast");
    t.textContent = text;
    t.className = "toast" + (bad ? " bad" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 8000 : 3500);
  }

  // ---------- API ----------
  let keyPrompt = null;
  function askKey() {
    if (keyPrompt) return keyPrompt;
    keyPrompt = dialog(tx("Nhập API key"), (body) => {
      body.append(
        el("p", {}, tx("Máy này không phải máy chủ MeMuse nên cần key mmk_… do quản trị cấp. Key chỉ được giữ tới khi đóng tab.")),
        el("label", { for: "dlg-key" }, tx("API key")), el("input", { id: "dlg-key", type: "password", autocomplete: "off", required: true }));
      return () => $("#dlg-key").value.trim();
    }, tx("Dùng key")).then((k) => { keyPrompt = null; if (k) sessionStorage.setItem("memuse.key", k); return Boolean(k); });
    return keyPrompt;
  }

  async function api(path, opts = {}, quiet = false) {
    const headers = { ...(opts.headers || {}) };
    const used = sessionStorage.getItem("memuse.key");
    if (used) headers.Authorization = `Bearer ${used}`;
    if (typeof opts.body === "string") headers["Content-Type"] = "application/json";
    let res;
    try { res = await fetch(path, { ...opts, headers }); } catch { throw Object.assign(new Error(tx("Không kết nối được máy chủ MeMuse.")), { network: true }); }
    if (res.status === 401 && !quiet) {
      const cur = sessionStorage.getItem("memuse.key");
      if ((cur && cur !== used) || (await askKey())) return api(path, opts, quiet);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const e = data?.error;
      const retry = res.status === 429 ? Number(res.headers.get("Retry-After")) || 15 : 0;
      throw Object.assign(new Error(tx(typeof e === "string" ? e : e?.message || Tx`Lỗi HTTP ${res.status}`) + (retry ? Tx` Thử lại sau ${retry} giây.` : "")), { status: res.status, retry, network: res.status >= 502 });
    }
    if (!data) throw Object.assign(new Error(tx("Máy chủ trả về dữ liệu không đọc được.")), { network: true });
    return data;
  }

  function dialog(name, build, okText) {
    const dlg = $("#dlg");
    return new Promise((resolve) => {
      let result = null;
      const body = el("div");
      const form = el("form", { onsubmit: (e) => { e.preventDefault(); result = read(); dlg.close(); } }, el("h3", {}, name), body,
        el("div", { class: "acts" }, el("button", { type: "submit", class: "btn black" }, okText), button(tx("Đóng"), () => dlg.close())));
      const read = build(body);
      dlg.replaceChildren(form);
      dlg.addEventListener("close", () => resolve(result), { once: true });
      dlg.showModal();
    });
  }

  // ---------- Ô nhập ----------
  function setKind(k) {
    kind = k;
    $$("#kinds button").forEach((b) => { b.classList.toggle("on", b.dataset.v === k); b.setAttribute("aria-pressed", String(b.dataset.v === k)); });
    $("#ratio").hidden = $("#num").hidden = k === "chat";
    $("#dur").hidden = k !== "video";
    if (k !== "chat") reply = null;
    refreshSend();
  }
  function refreshSend() {
    const p = $("#prompt");
    p.placeholder = reply ? tx("Hỏi tiếp trong cuộc trò chuyện này…") : { video: tx("Mô tả video bạn muốn tạo…"), image: tx("Mô tả ảnh bạn muốn tạo…"), chat: tx("Hỏi Muse điều gì đó…") }[kind];
    const len = p.value.trim().length;
    const over = len > LIMIT[kind];
    $("#count").textContent = uploading ? tx("Đang tải ảnh lên…") : over || len > LIMIT[kind] * 0.8 ? `${len} / ${LIMIT[kind]}` : "";
    $("#count").classList.toggle("over", over);
    $("#send").disabled = !len || over || uploading > 0;
    p.style.height = "auto";
    p.style.height = Math.min(210, p.scrollHeight) + "px";
  }
  async function thumb(file) {
    try {
      const bmp = await createImageBitmap(file);
      const k = 144 / Math.max(bmp.width, bmp.height);
      const cv = el("canvas");
      cv.width = Math.max(1, Math.round(bmp.width * k));
      cv.height = Math.max(1, Math.round(bmp.height * k));
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close();
      return cv.toDataURL("image/jpeg", 0.7);
    } catch { return ""; }
  }
  async function addFiles(files) {
    for (const f of files) {
      if (!/^image\/(png|jpeg|webp)$/.test(f.type)) { toast(Tx`"${f.name}" không phải ảnh PNG, JPG hoặc WebP.`, true); continue; }
      if (f.size > MAX_FILE) { toast(Tx`"${f.name}" lớn hơn 15 MB.`, true); continue; }
      if (refs.length + uploading >= MAX_REFS) { toast(Tx`Tối đa ${MAX_REFS} ảnh tham chiếu.`, true); break; }
      uploading++;
      refreshSend();
      try {
        const t = await thumb(f);
        const r = await api("/v1/references", { method: "POST", body: f, headers: { "Content-Type": f.type, "X-File-Name": encodeURIComponent(f.name || "anh.png") } });
        refs.push({ id: r.reference_id, name: f.name || tx("ảnh dán"), thumb: t });
      } catch (e) { toast(Tx`Không tải được ảnh: ${e.message}`, true); }
      uploading--;
      renderRefs();
      refreshSend();
    }
  }
  function renderRefs() {
    $("#refs").replaceChildren(...refs.map((r, i) => el("div", { class: "ref" },
      el("button", { type: "button", class: "pick", title: Tx`Chèn @Image${i + 1} vào mô tả`, onclick: () => insertText(`@Image${i + 1} `) }, r.thumb ? el("img", { src: r.thumb, alt: r.name }) : Tx`Ảnh ${i + 1}`),
      el("button", { type: "button", class: "rm", "aria-label": Tx`Bỏ ảnh ${i + 1}`, onclick: () => { refs = refs.filter((x) => x !== r); renderRefs(); } }, "×"))),
    ...(refs.length ? [el("span", {}, Tx`${refs.length} ảnh tham chiếu`)] : []));
  }
  function insertText(t) {
    const p = $("#prompt");
    p.setRangeText(t, p.selectionStart, p.selectionEnd, "end");
    p.focus();
    refreshSend();
  }
  function fullPrompt(it) {
    if (it.kind === "chat") return it.prompt;
    const shape = { "9:16": "vertical 9:16", "3:4": "vertical 3:4", "1:1": "square 1:1", "16:9": "horizontal 16:9" }[it.ratio];
    return `${it.prompt}\n\nOutput: one ${it.kind === "image" ? "image" : `${it.dur}-second video`}, ${shape} aspect ratio.`;
  }

  // ---------- Gửi ----------
  const newItem = (base, status = "sending") => ({ rid: `studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, at: Date.now(), refs: [], outputs: [], ...base, status });

  async function send(it, patient) {
    own.add(it.rid);
    busy++;
    it.status = "sending";
    it.error = "";
    save();
    render();
    try {
      if (it.extend) {
        const r = await api(`/v1/assets/${encodeURIComponent(it.extend.asset)}/extend`, {
          method: "POST",
          body: JSON.stringify({ target_seconds: it.extend.target, request_id: it.rid, ...(it.extend.directive ? { mode: "directive", directive: it.extend.directive } : { mode: "auto" }) }),
        });
        const c = r.chain || r;
        if (!c.id) throw new Error(tx("Máy chủ không trả về mã nối dài."));
        it.chain = c.id;
        applyChain(it, c);
      } else {
        const r = await api("/v1/jobs", {
          method: "POST",
          body: JSON.stringify({
            kind: it.kind, prompt: fullPrompt(it), account: it.reply?.account || "auto", request_id: it.rid,
            ...(it.kind === "chat" ? {} : { direct_output: true }),
            ...(it.reply ? { conversation_id: it.reply.conv } : {}),
            ...(it.refs.length ? { reference_ids: it.refs.map((x) => x.id) } : {}),
          }),
        });
        const j = r.jobs?.[0];
        if (!j?.id) throw new Error(tx("Máy chủ không trả về mã job."));
        if (r.prompt_truncated) toast(tx("Mô tả quá dài nên phần cuối bị cắt. Muse nhận tối đa 4.000 ký tự cho ảnh và video."), true);
        applyJob(it, j);
      }
    } catch (e) {
      if (patient && e.status === 429) { it.status = "waiting"; busy--; save(); render(); return e.retry; } // vẫn thuộc tab này
      it.status = e.network ? "unsent" : "failed";
      it.error = e.network ? Tx`${e.message} Bấm "Gửi lại", yêu cầu sẽ không bị tạo trùng.` : e.message;
      toast(it.error, true);
    }
    busy--;
    save();
    own.delete(it.rid);
    render();
    return 0;
  }

  async function submit() {
    if ($("#send").disabled) return;
    const base = { kind, prompt: $("#prompt").value.trim(), ratio: $("#ratio").value, dur: $("#dur").value, refs: refs.slice(), ...(reply ? { reply } : {}) };
    const batch = Array.from({ length: kind === "chat" ? 1 : Number($("#num").value) }, () => newItem({ ...base }));
    batch.forEach((i) => own.add(i.rid));
    items.unshift(...batch);
    $("#prompt").value = "";
    refs = [];
    reply = null;
    renderRefs();
    refreshSend();
    render();
    $("#feed").scrollTop = 1e9;
    for (const it of batch) await send(it);
  }

  const batchLines = () => $("#b-text").value.split("\n").map((s) => s.trim()).filter(Boolean);
  function refreshBatch() {
    const l = batchLines();
    const long = l.findIndex((x) => x.length > LIMIT.video);
    $("#b-count").textContent = l.length > 20 ? Tx`${l.length} dòng, tối đa 20` : long >= 0 ? Tx`Dòng ${long + 1} quá dài` : l.length ? Tx`${l.length} lượt` : "";
    $("#b-count").classList.toggle("over", l.length > 20 || long >= 0);
    $("#b-go").disabled = !l.length || l.length > 20 || long >= 0;
    $("#b-dur").hidden = $("#b-kind").value === "image";
  }
  async function submitBatch() {
    if ($("#b-go").disabled) return;
    const base = { kind: $("#b-kind").value, ratio: $("#b-ratio").value, dur: $("#b-dur").value, batch: $("#b-name").value.trim() || Tx`Lô ${full(Date.now())}` };
    const list = batchLines().map((prompt) => newItem({ ...base, prompt }, "waiting"));
    list.forEach((i) => own.add(i.rid));
    items.unshift(...list);
    save();
    $("#b-text").value = "";
    refreshBatch();
    scope = "mine";
    filter = "all";
    location.hash = "queue";
    toast(Tx`Đang gửi ${list.length} lượt. Giữ trang mở tới khi gửi xong.`);
    for (const it of list) {
      let wait;
      // Hàng chờ máy chủ đầy thì đợi đúng số giây được yêu cầu, rồi gửi lại cùng ID.
      while (it.status === "waiting" && items.includes(it) && (wait = await send(it, true))) await new Promise((r) => setTimeout(r, wait * 1000));
      own.delete(it.rid);
    }
  }

  // ---------- Theo dõi ----------
  const cleanOutputs = (list) => (list || []).filter((o) => o && o.asset_id && o.available !== false).map((o) => ({ asset_id: o.asset_id, mime: o.mime || "", width: o.width, height: o.height, duration_ms: o.duration_ms, bytes: o.bytes }));
  function applyJob(it, j) {
    it.job = j.id;
    it.status = j.status;
    it.started = j.started_at ? Date.parse(j.started_at) : null;
    it.ended = j.completed_at ? Date.parse(j.completed_at) : null;
    it.thread = j.thread_url || "";
    it.conv = j.conversation_id || "";
    it.account = j.account || "";
    it.text = String(j.result?.text || "").slice(0, it.kind === "chat" ? 30000 : 300);
    it.outputs = cleanOutputs(j.outputs);
    it.error = j.error ? tx(String(j.error.message || j.error.code || "Muse không trả về kết quả.")) : "";
  }
  function applyChain(it, c) {
    // latest_output ban đầu là chính video gốc: chỉ coi là kết quả khi đã khác.
    const fresh = c.latest_output && c.latest_output.asset_id !== it.extend.asset;
    if (fresh) it.outputs = cleanOutputs([c.latest_output]);
    it.account = c.account || "";
    if (["running", "queued", "cancelled"].includes(c.status)) { it.status = c.status; return; }
    it.ended = Date.parse(c.updated_at) || Date.now();
    it.status = fresh ? "succeeded" : "failed";
    it.error = c.status === "succeeded" && fresh ? "" : Tx`Dừng sớm: ${c.stop_reason || tx("chưa có video dài hơn")}`;
  }

  let polling = false, polls = 0;
  async function poll() {
    if (polling || document.hidden) return;
    polling = true;
    let changed = false;
    // "Cần xem" có thể được máy chủ lấy lại kết quả sau: đọc lại mỗi phút trong 24 giờ đầu.
    const late = polls++ % 15 === 0;
    for (const it of items.filter((i) => active(i) || (late && i.job && i.status === "needs_review" && Date.now() - i.at < 864e5))) {
      const before = JSON.stringify(it);
      try {
        if (it.chain) { const r = await api(`/v1/extend-chains/${encodeURIComponent(it.chain)}`, {}, true); applyChain(it, r.chain || r); }
        else applyJob(it, await api(`/v1/jobs/${encodeURIComponent(it.job)}`, {}, true));
      } catch (e) {
        if (e.status === 404) { it.status = "failed"; it.error = tx("Máy chủ không còn lưu yêu cầu này."); }
        else break; // mất mạng không phải là job lỗi: lượt sau đọc lại
      }
      if (JSON.stringify(it) !== before) changed = true;
    }
    polling = false;
    if (changed) { save(); render(); }
  }

  async function loadPool() {
    try {
      const s = await api("/api/safety-limits", {}, true);
      const wait = s.waiting_queue_depth || 0;
      $("#pool-dot").className = "dot " + (s.available_slots > 0 && !wait ? "ok" : "busy");
      $("#pool-main").textContent = s.available_slots > 0 && !wait ? tx("Sẵn sàng") : tx("Đang bận");
      $("#pool-sub").textContent = Tx`${s.active_running}/${s.max_global_concurrent} đang tạo · ${wait} đang chờ`;
    } catch (e) {
      $("#pool-dot").className = "dot bad";
      $("#pool-main").textContent = e.status === 401 ? tx("Cần API key") : tx("Mất kết nối");
      $("#pool-sub").textContent = "";
    }
  }

  async function loadServer(more, quiet) {
    if (loadingServer) return;
    loadingServer = true;
    try {
      const r = await api(`/v1/jobs?limit=40${more && cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {}, quiet);
      const mine = new Map(items.filter((x) => x.job).map((x) => [x.job, x]));
      const page = r.jobs.map((j) => {
        if (mine.has(j.id)) return mine.get(j.id);
        const it = { kind: j.kind, prompt: "", refs: [], outputs: [], at: Date.parse(j.created_at), foreign: true };
        applyJob(it, j);
        return it;
      });
      serverItems = more ? serverItems.concat(page) : page;
      pages = more ? pages + 1 : 1;
      cursor = r.next_cursor || null;
    } catch (e) { if (!quiet) toast(e.message, true); }
    loadingServer = false;
    render();
  }

  // ---------- Hiển thị ----------
  const lazy = new IntersectionObserver((list) => list.forEach((x) => { if (x.isIntersecting) { x.target.src = x.target.dataset.src; lazy.unobserve(x.target); } }), { rootMargin: "200px" });
  function preview(o) {
    const n = isVid(o) ? el("video", { "data-src": urlOf(o) + "#t=0.1", preload: "metadata", muted: true, playsinline: true }) : el("img", { "data-src": urlOf(o), alt: "" });
    lazy.observe(n);
    return n;
  }
  const player = (o, alt) => (isVid(o) ? el("video", { src: urlOf(o) + "#t=0.1", controls: true, preload: "metadata", playsinline: true, loop: true }) : el("img", { src: urlOf(o), alt: alt || tx("Ảnh kết quả") }));
  const badge = (it) => el("span", { class: `st ${(LABEL[it.status] || ["", ""])[1]}` }, (LABEL[it.status] || [it.status])[0]);
  const timer = (it) => (live(it) ? el("span", { "data-since": it.started || it.at }, span(Date.now() - (it.started || it.at))) : it.ended ? el("span", {}, span(it.ended - (it.started || it.at))) : "");

  // Giữ nguyên phần tử khi dữ liệu không đổi, để video đang xem không bị ngắt.
  const caches = {};
  function reconcile(box, list, make, emptyTitle, emptyText, head) {
    const cache = (caches[box.id] = caches[box.id] || new Map());
    const next = new Map();
    const nodes = list.map((it) => {
      const id = idOf(it), sig = JSON.stringify(it) + (it.outputs[0] ? favs.has(it.outputs[0].asset_id) : "");
      const old = cache.get(id);
      const entry = old && old.sig === sig ? old : { sig, node: make(it) };
      next.set(id, entry);
      return entry.node;
    });
    caches[box.id] = next;
    if (!nodes.length) nodes.push(el("div", { class: "empty" }, el("b", {}, emptyTitle), emptyText));
    else if (head) nodes.unshift(box.firstElementChild?.classList.contains("th") ? box.firstElementChild : head());
    const keep = new Set(nodes);
    [...box.children].forEach((n) => { if (!keep.has(n)) n.remove(); });
    nodes.forEach((n, i) => { if (box.children[i] !== n) box.insertBefore(n, box.children[i] || null); });
  }

  function actions(it, inDetail) {
    const o = it.outputs[0];
    const a = [];
    if (o) {
      const ext = isVid(o) ? "mp4" : o.mime.includes("png") ? "png" : o.mime.includes("webp") ? "webp" : "jpg";
      a.push(el("a", { class: "btn", href: urlOf(o), download: `memuse-${o.asset_id}.${ext}` }, tx("Tải về")));
      if (isVid(o)) a.push(button(tx("Kéo dài"), () => extend(it, o)));
      else a.push(button(tx("Tạo video từ ảnh này"), () => useImage(o, "video")), button(tx("Dùng làm ảnh tham chiếu"), () => useImage(o)));
    }
    if (it.kind === "chat" && it.status === "succeeded") {
      if (it.conv && it.account) a.push(button(tx("Hỏi tiếp"), () => { closeAll(); location.hash = "studio"; setKind("chat"); reply = { conv: it.conv, account: it.account }; refreshSend(); $("#prompt").focus(); }));
      a.push(button(tx("Chép câu trả lời"), () => copy(it.text)));
    }
    if (it.status === "unsent") a.push(button(tx("Gửi lại"), () => send(it), "btn black"));
    if (it.status === "waiting") {
      a.push(button(tx("Bỏ lượt này"), () => stop([it])));
      if (it.batch) a.push(button(tx("Dừng cả lô"), () => stop(items.filter((x) => x.batch === it.batch && x.status === "waiting"))));
    }
    if (active(it) && !it.foreign) a.push(button(tx("Huỷ"), (b) => cancel(it, b))); // không cho huỷ lượt của người khác
    if (it.status === "needs_review" && /^https:\/\//.test(it.thread || "")) a.push(el("a", { class: "btn", href: it.thread, target: "_blank", rel: "noopener noreferrer" }, tx("Xem trên Muse")));
    if (it.prompt && !it.extend && !live(it)) a.push(button(tx("Dùng lại mô tả"), () => reuse(it)));
    if (inDetail && it.prompt && !it.extend && !it.reply && ["succeeded", "failed", "cancelled"].includes(it.status)) a.push(button(tx("Tạo lại"), () => again(it), "btn black"));
    if (inDetail && !it.foreign && !live(it)) a.push(button(tx("Bỏ khỏi danh sách"), () => { items = items.filter((x) => x !== it); save(); closeAll(); render(); }, "btn plain"));
    return a;
  }

  function turn(it) {
    const o = it.outputs[0];
    return el("article", { class: "turn" + (live(it) ? " live" : "") }, el("div", { class: "ava" }, icon(it.kind)),
      el("div", {}, el("div", { class: "p" }, it.prompt),
        el("div", { class: "meta" }, KIND[it.kind], el("span", {}, clock(it.at)), it.batch && el("span", {}, it.batch), badge(it), timer(it), o && o.width ? el("span", {}, `${o.duration_ms ? Math.round(o.duration_ms / 1000) + tx(" giây · ") : ""}${o.width}×${o.height}`) : ""),
        o ? el("div", { class: "media" }, player(o, it.prompt)) : live(it) && it.kind !== "chat" ? el("div", { class: "media" }, el("div", { class: "wait" }, el("span", { class: "spin" }), it.status === "running" ? tx("Muse đang tạo") : it.status === "queued" ? tx("Chờ tài khoản trống") : tx("Đang gửi"))) : "",
        it.kind === "chat" && it.text && el("div", { class: "answer" }, it.text),
        it.status === "needs_review" && el("div", { class: "err" }, tx("Muse có thể đã nhận yêu cầu. Xem trên Muse trước khi tạo lại để không tốn lượt hai lần.")),
        it.error && el("div", { class: "err" }, it.error),
        el("div", { class: "acts" }, actions(it))));
  }

  function row(it) {
    const o = it.outputs[0];
    const cell = o ? [preview(o), isVid(o) && el("span", { class: "tag" }, `▶ ${Math.round((o.duration_ms || 0) / 1000)}s`)] : live(it) ? el("span", { class: "spin" }) : it.kind === "chat" && it.text ? el("span", { class: "quote" }, it.text.slice(0, 90)) : tx("Không có file");
    return el("button", { type: "button", class: "tr", onclick: () => { openId = idOf(it); renderDrawer(true); } }, el("span", { class: "t" }, cell),
      el("span", {}, el("span", { class: "two" }, title(it).slice(0, 300)), el("span", { class: "meta" }, KIND[it.kind], it.batch && el("span", {}, it.batch))),
      badge(it), el("span", { class: "num" }, clock(it.at)), el("span", { class: "num" }, timer(it)));
  }

  function tile(it) {
    const o = it.outputs[0];
    return el("button", { type: "button", class: "tile", "aria-label": title(it).slice(0, 120), onclick: () => { openId = idOf(it); renderViewer(true); } }, preview(o),
      isVid(o) && el("span", { class: "tag" }, `▶ ${Math.round((o.duration_ms || 0) / 1000)}s`), favs.has(o.asset_id) && el("span", { class: "fav" }, "♥"));
  }

  const source = () => (scope === "mine" ? items : serverItems);
  const match = (it, q) => !q || `${it.prompt} ${it.text || ""} ${it.batch || ""}`.toLowerCase().includes(q);

  function renderQueue() {
    const list = source();
    const count = (k) => list.filter(FILTERS[k][1]).length;
    $("#q-sub").textContent = Tx`${list.length} lượt · ${count("run")} đang chạy · ${count("wait")} đang chờ`;
    $("#q-filters").replaceChildren(...Object.keys(FILTERS).map((k) => el("button", { type: "button", class: "chip" + (filter === k ? " on" : ""), "aria-pressed": String(filter === k), onclick: () => { filter = k; render(); } }, FILTERS[k][0], el("span", {}, String(count(k))))));
    const q = $("#q-search").value.trim().toLowerCase();
    reconcile($("#q-list"), list.filter((i) => FILTERS[filter][1](i) && match(i, q)), row, tx("Không có lượt nào"), tx("Tạo ở Studio, hoặc đổi bộ lọc phía trên."),
      () => el("div", { class: "tr th" }, ...[tx("Kết quả"), tx("Prompt"), tx("Trạng thái"), tx("Giờ"), tx("Thời gian")].map((x) => el("span", {}, x))));
  }

  function renderLibrary() {
    const all = source().filter((i) => i.outputs.length);
    const names = [...new Set(all.map((i) => i.batch).filter(Boolean))];
    const sel = $("#l-batch"), cur = names.includes(sel.value) ? sel.value : "";
    sel.replaceChildren(el("option", { value: "" }, tx("Mọi lô")), ...names.map((n) => el("option", { value: n }, n)));
    sel.value = cur;
    sel.hidden = !names.length;
    const q = $("#l-search").value.trim().toLowerCase();
    viewList = all.filter((i) => (libKind === "all" || (libKind === "video") === isVid(i.outputs[0])) && (!cur || i.batch === cur) && (!favOnly || favs.has(i.outputs[0].asset_id)) && match(i, q));
    $("#l-sub").textContent = Tx`${viewList.length} tác phẩm`;
    reconcile($("#l-grid"), viewList, tile, tx("Thư viện trống"), tx("Video và ảnh tạo xong sẽ nằm ở đây."));
  }

  function details(it) {
    const o = it.outputs[0];
    const rows = [[tx("Loại"), `${KIND[it.kind]}${it.extend ? tx(" · Kéo dài") : it.kind === "chat" ? "" : it.refs.length ? tx(" · Từ ảnh") : ""}`], [tx("Lô"), it.batch],
      [tx("Kích thước"), o && o.width ? `${o.width}×${o.height}${o.duration_ms ? Tx` · ${Math.round(o.duration_ms / 1000)} giây` : ""}${o.bytes ? ` · ${(o.bytes / 1048576).toFixed(1)} MB` : ""}` : ""],
      [tx("Tài khoản"), it.account], [tx("Tạo lúc"), full(it.at)], [tx("Kết thúc"), it.ended ? `${full(it.ended)} (${span(it.ended - (it.started || it.at))})` : ""], [tx("Mã lượt"), it.job || it.chain]];
    return el("dl", {}, rows.filter((r) => r[1]).map((r) => [el("dt", {}, r[0]), el("dd", {}, r[1])]));
  }
  const findOpen = () => items.concat(serverItems).find((x) => idOf(x) === openId);

  let drawerSig = "";
  function renderDrawer(focus) {
    const it = openId && view === "queue" ? findOpen() : null;
    const d = $("#drawer");
    d.hidden = !it;
    if (!it) { d.replaceChildren(); drawerSig = ""; return; }
    const sig = JSON.stringify(it);
    if (sig === drawerSig) return;
    drawerSig = sig;
    const o = it.outputs[0];
    const x = el("button", { type: "button", class: "x", "aria-label": tx("Đóng"), onclick: closeAll }, "×");
    d.replaceChildren(el("div", { class: "d-head" }, el("b", {}, tx("Chi tiết lượt")), badge(it), x), el("div", { class: "full" }, title(it)), details(it),
      it.kind === "chat" && it.text && it.prompt ? el("div", { class: "answer" }, it.text) : "", o ? el("div", { class: "media" }, player(o, it.prompt)) : "",
      it.error ? el("div", { class: "err" }, it.error) : "", el("div", { class: "acts" }, actions(it, true)));
    if (focus) x.focus();
  }

  let viewerSig = "";
  function renderViewer(focus) {
    const v = $("#viewer");
    const i = openId && view === "library" ? viewList.findIndex((x) => idOf(x) === openId) : -1;
    v.hidden = i < 0;
    if (i < 0) { v.replaceChildren(); viewerSig = ""; return; }
    const it = viewList[i], o = it.outputs[0], fav = favs.has(o.asset_id);
    const sig = JSON.stringify(it) + fav + i + viewList.length;
    if (sig === viewerSig) return;
    viewerSig = sig;
    const x = el("button", { type: "button", class: "x", "aria-label": tx("Đóng"), onclick: closeAll }, "×");
    v.replaceChildren(
      el("div", { class: "stage" }, player(o, it.prompt), i > 0 && el("button", { type: "button", class: "arrow l", "aria-label": tx("Trước"), onclick: () => step(-1) }, "‹"), i < viewList.length - 1 && el("button", { type: "button", class: "arrow r", "aria-label": tx("Sau"), onclick: () => step(1) }, "›")),
      el("div", { class: "info" }, el("div", { class: "d-head" }, el("span", { class: "num" }, `${i + 1}/${viewList.length}`), x), el("div", { class: "full" }, title(it)), details(it),
        el("div", { class: "stack" }, button(fav ? tx("♥ Bỏ yêu thích") : tx("♡ Yêu thích"), () => { fav ? favs.delete(o.asset_id) : favs.add(o.asset_id); try { localStorage.setItem(LS_FAV, JSON.stringify([...favs])); } catch { /* đầy bộ nhớ */ } render(); }),
          actions(it, true), !it.foreign && button(tx("Chuyển vào thùng rác"), () => trash(it, o), "btn plain"))));
    if (focus) x.focus();
  }
  function step(d) {
    const i = viewList.findIndex((x) => idOf(x) === openId) + d;
    if (viewList[i]) { openId = idOf(viewList[i]); renderViewer(true); }
  }
  function closeAll() { openId = null; renderDrawer(); renderViewer(); }

  function render() {
    const n = items.filter(live).length;
    const b = $("#nav .n");
    b.hidden = !n;
    b.textContent = n;
    $$(".scope button").forEach((x) => { x.classList.toggle("on", x.dataset.v === scope); x.setAttribute("aria-pressed", String(x.dataset.v === scope)); });
    $$(".more").forEach((x) => { x.hidden = scope === "mine" || !cursor; });
    if (view === "studio") {
      const f = $("#feed"), stick = f.scrollHeight - f.scrollTop - f.clientHeight < 90;
      reconcile(f, items.slice(0, 40).reverse(), turn, tx("Bạn muốn tạo gì hôm nay?"), tx("Nhập mô tả bên dưới. Kéo thả hoặc dán ảnh để làm ảnh tham chiếu."));
      if (stick) f.scrollTop = f.scrollHeight;
    } else if (view === "queue") { renderQueue(); renderDrawer(); }
    else if (view === "library") { renderLibrary(); renderViewer(); }
  }

  // ---------- Thao tác ----------
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast("Đã chép."); }
    catch { toast("Trình duyệt không cho chép ở địa chỉ này. Hãy bôi đen rồi Ctrl+C.", true); }
  }
  function stop(list) { // chỉ các lượt chưa gửi, nên không tốn lượt Muse
    list.forEach((x) => { x.status = "cancelled"; });
    save();
    render();
    toast(Tx`Đã dừng ${list.length} lượt chưa gửi.`);
  }
  async function cancel(it, btn) {
    btn.disabled = true;
    try {
      const r = await api(it.chain ? `/v1/extend-chains/${encodeURIComponent(it.chain)}/cancel` : `/v1/jobs/${encodeURIComponent(it.job)}/cancel`, { method: "POST", body: "{}" });
      // Theo trạng thái máy chủ trả về: video có thể vừa xong trước khi lệnh huỷ tới.
      if (it.chain) { const c = r.chain || r; if (c.status) applyChain(it, c); else it.status = "cancelled"; }
      else if (r.status) applyJob(it, r);
      else it.status = "cancelled";
      if (it.status === "succeeded") toast("Lượt này đã xong trước khi huỷ.");
      save();
      render();
    } catch (e) { btn.disabled = false; toast(Tx`Chưa huỷ được: ${e.message}`, true); }
  }
  function reuse(it) {
    closeAll();
    location.hash = "studio";
    $("#prompt").value = it.prompt;
    refs = (it.refs || []).slice();
    if (it.ratio) $("#ratio").value = it.ratio;
    if (it.dur) $("#dur").value = it.dur;
    setKind(it.kind);
    renderRefs();
    $("#prompt").focus();
  }
  function again(it) {
    const n = newItem({ kind: it.kind, prompt: it.prompt, ratio: it.ratio, dur: it.dur, refs: it.refs, batch: it.batch });
    items.unshift(n);
    closeAll();
    toast("Đã gửi tạo lại.");
    send(n);
  }
  function useImage(o, k) {
    if (refs.length >= MAX_REFS) return toast(Tx`Tối đa ${MAX_REFS} ảnh tham chiếu.`, true);
    // Server nhận thẳng asset_id làm ảnh tham chiếu, không cần tải lên lại.
    if (!refs.some((r) => r.id === o.asset_id)) refs.push({ id: o.asset_id, name: tx("ảnh đã tạo"), thumb: urlOf(o) });
    closeAll();
    location.hash = "studio";
    if (k) setKind(k);
    renderRefs();
    $("#prompt").focus();
  }
  async function trash(it, o) {
    const ok = await dialog(tx("Chuyển vào thùng rác?"), (b) => { b.append(el("p", {}, tx("File được chuyển vào thư mục output/trash trên máy chủ và biến mất khỏi thư viện."))); return () => true; }, tx("Chuyển vào thùng rác"));
    if (!ok) return;
    try {
      await api(`/v1/assets/${encodeURIComponent(o.asset_id)}`, { method: "DELETE" });
      it.outputs = it.outputs.filter((x) => x !== o);
      save();
      closeAll();
      render();
    } catch (e) { toast(Tx`Chưa xoá được: ${e.message}`, true); }
  }
  async function extend(it, o) {
    const now = Math.round((o.duration_ms || 0) / 1000);
    const targets = [15, 20, 30, 45, 60].filter((s) => s >= now + 5);
    if (!targets.length) return toast("Video đã gần mức tối đa 60 giây.", true);
    const r = await dialog(tx("Kéo dài video"), (body) => {
      body.append(el("p", {}, Tx`Video hiện dài ${now} giây. Muse nối từng đoạn, mỗi đoạn tốn thêm lượt. Video gốc giữ nguyên.`),
        el("label", { for: "dlg-target" }, tx("Độ dài mong muốn")), el("select", { id: "dlg-target" }, ...targets.map((s) => el("option", { value: s }, Tx`${s} giây`))),
        el("label", { for: "dlg-dir" }, tx("Đoạn sau diễn ra thế nào (có thể bỏ trống)")), el("textarea", { id: "dlg-dir", rows: 3, maxlength: 1500 }));
      return () => ({ target: Number($("#dlg-target").value), directive: $("#dlg-dir").value.trim() });
    }, tx("Kéo dài"));
    if (!r) return;
    const n = newItem({ kind: "video", prompt: Tx`Kéo dài tới ${r.target} giây${r.directive ? ": " + r.directive : ""}`, extend: { asset: o.asset_id, ...r } });
    items.unshift(n);
    closeAll();
    location.hash = "studio";
    send(n);
  }

  // ---------- Khởi động ----------
  function route() {
    const v = location.hash.slice(1);
    view = ["queue", "batch", "library"].includes(v) ? v : "studio";
    openId = null;
    renderDrawer();
    renderViewer();
    for (const x of ["studio", "queue", "batch", "library"]) $(`#v-${x}`).hidden = x !== view;
    $$("#nav a").forEach((a) => (a.dataset.v === (view === "batch" ? "studio" : view) ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
    if (scope === "all" && ["queue", "library"].includes(view)) loadServer(false);
    render();
    if (view === "studio") $("#feed").scrollTop = 1e9;
  }
  $("#nav").append(...[["studio", "Studio"], ["queue", tx("Hàng chờ")], ["library", tx("Thư viện")]].map(([v, t]) => el("a", { href: `#${v}`, "data-v": v }, icon(v), t, v === "queue" && el("span", { class: "n", hidden: true }))),
    ...[["/import.html", "users", tx("Tài khoản")], ["/", "gear", tx("Cài đặt")]].map(([h, i, t]) => el("a", { href: h }, icon(i), t)));
  $("#kinds").append(...["image", "video", "chat"].map((k) => el("button", { type: "button", "data-v": k, onclick: () => setKind(k) }, icon(k), KIND[k])));
  $("#btn-ref").append(icon("addimg"));
  $("#send").append(icon("up"));
  $$(".scope").forEach((s) => s.append(...[["mine", tx("Của tôi")], ["all", tx("Cả máy chủ")]].map(([v, t]) => el("button", { type: "button", "data-v": v, onclick: () => { scope = v; closeAll(); if (v === "all") loadServer(false); render(); } }, t))));
  $("#l-kind").append(...[["all", tx("Tất cả")], ["image", tx("Ảnh")], ["video", tx("Video")]].map(([v, t]) => el("button", { type: "button", class: v === "all" ? "on" : "", onclick: (e) => { libKind = v; $$("#l-kind button").forEach((b) => b.classList.toggle("on", b === e.currentTarget)); render(); } }, t)));
  $$(".more").forEach((b) => b.addEventListener("click", () => loadServer(true)));
  const dark = (on) => { document.documentElement.classList.toggle("dark", on); $$("[data-mode]").forEach((b) => b.classList.toggle("on", (b.dataset.mode === "1") === on)); };
  dark(document.documentElement.classList.contains("dark"));
  $$("[data-mode]").forEach((b) => b.addEventListener("click", () => { dark(b.dataset.mode === "1"); try { localStorage.setItem("memuse.studio.dark", b.dataset.mode); } catch { /* bỏ qua */ } }));
  $("#l-fav").addEventListener("click", (e) => { favOnly = !favOnly; e.currentTarget.classList.toggle("on", favOnly); e.currentTarget.setAttribute("aria-pressed", String(favOnly)); render(); });
  $("#l-batch").addEventListener("change", render);
  $("#l-search").addEventListener("input", render);
  $("#q-search").addEventListener("input", render);
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); submit(); });
  $("#prompt").addEventListener("input", refreshSend);
  // isComposing: đang gõ dấu tiếng Việt thì Enter chỉ chốt chữ, không gửi.
  $("#prompt").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  $("#batch").addEventListener("submit", (e) => { e.preventDefault(); submitBatch(); });
  $("#batch").addEventListener("input", refreshBatch);
  $("#btn-ref").addEventListener("click", () => $("#file").click());
  $("#file").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; addFiles(f); });
  document.addEventListener("dragover", (e) => { e.preventDefault(); $("#composer").classList.add("over"); });
  document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("#composer").classList.remove("over"); });
  document.addEventListener("drop", (e) => { e.preventDefault(); $("#composer").classList.remove("over"); if (view === "studio" && e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });
  document.addEventListener("paste", (e) => { const f = [...(e.clipboardData?.files || [])]; if (view === "studio" && f.length) { e.preventDefault(); addFiles(f); } });
  document.addEventListener("keydown", (e) => {
    if ($("#dlg").open || !openId) return;
    if (e.key === "Escape") closeAll();
    else if (view === "library" && e.target.tagName !== "VIDEO" && ["ArrowLeft", "ArrowRight"].includes(e.key)) step(e.key === "ArrowLeft" ? -1 : 1);
  });
  window.addEventListener("beforeunload", (e) => { if (busy || items.some((i) => i.status === "waiting")) e.preventDefault(); });
  window.addEventListener("hashchange", route);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { poll(); loadPool(); } });
  setInterval(() => $$("[data-since]").forEach((n) => { n.textContent = span(Date.now() - Number(n.dataset.since)); }), 1000);
  setInterval(poll, 4000);
  setInterval(() => {
    if (document.hidden) return;
    loadPool();
    if (scope === "all" && pages === 1 && ["queue", "library"].includes(view)) loadServer(false, true);
  }, 12000);
  setKind("video");
  refreshBatch();
  route();
  loadPool();
  poll();
})();
