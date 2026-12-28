async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Tab switching
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`#tab-${btn.dataset.tab}`)?.classList.add("active");
  });
});

function describeEngine(st = {}) {
  if (st.activeEngine === "kameleo") return `Trình duyệt: Kameleo (${st.memuseReadyTotal ?? 0} tài khoản sẵn sàng)`;
  if (st.nativeBrowser?.found) return `Trình duyệt: ${st.nativeBrowser.kind || "Chrome/Edge"} trên máy (${st.memuseReadyTotal ?? 0} tài khoản sẵn sàng)`;
  return "Trình duyệt: chưa thấy Chrome / Edge";
}

async function loadOverview() {
  try {
    const ov = await api("/api/overview");
    const m = ov.muse4ai || {};
    const p = ov.pool || {};
    const pillM = $("#pill-muse4ai");
    pillM.textContent = !ov.muse4aiFallback ? "Muse4AI: không dùng" : m.online ? "Muse4AI: đang mở" : "Muse4AI: chưa mở";
    pillM.className = `pill ${ov.muse4aiFallback ? (m.online ? "ok" : "warn") : ""}`;
    $("#chk-m4-fallback").checked = Boolean(ov.muse4aiFallback);

    const km = ov.kameleo || {};
    const pillK = $("#pill-kameleo");
    if (pillK) {
      pillK.textContent = describeEngine(km);
      pillK.className = `pill ${km.activeEngine && km.activeEngine !== "none" ? "ok" : "warn"}`;
    }

    const c171 = ov.countryPool171 || {};
    const pill171 = $("#pill-171");
    if (pill171) {
      pill171.textContent = c171.totalPorts
        ? `Proxy: ${c171.healthyPorts ?? 0}/${c171.totalPorts} sống · ${c171.countriesCount ?? 0} nước`
        : "Proxy: chưa nhập";
    }

    $("#overview-kpis").innerHTML = [
      {
        title: "Tài khoản sẵn sàng tạo",
        val: `${km.memuseReadyTotal ?? 0} / ${km.memuseProfilesTotal ?? 0}`,
        sub: `${c171.healthyPorts ?? 0} proxy đang sống`,
      },
      {
        title: "Tài khoản Muse4AI nên dùng",
        val: ov.quantPool?.recommendedAccount || "auto",
        sub: `${ov.quantPool?.eligibleCount ?? 0} tài khoản dùng được · FFmpeg: ${ov.ffmpeg ? "Sẵn sàng" : "Chưa có"}`,
      },
      {
        title: "Tài liệu và ghi nhớ",
        val: `${ov.ragDocsCount} tài liệu`,
        sub: `${ov.memoriesCount} ghi nhớ · ${ov.goalsCount} mục tiêu`,
      },
      {
        title: "Việc rủi ro của agent",
        val: ov.timedGrantActive ? "Đang cho phép tạm thời" : "Hỏi trước",
        sub: `${ov.metrics?.httpRequestsTotal ?? 0} yêu cầu từ lúc mở`,
      },
    ]
      .map(
        (k) => `<div class="card"><h3>${esc(k.title)}</h3><div class="stat-val">${esc(k.val)}</div><div class="stat-sub">${esc(k.sub)}</div></div>`
      )
      .join("");

    const tbody = $("#tbl-quant-accounts tbody");
    tbody.innerHTML = (ov.quantPool?.ranked || [])
      .slice(0, 18)
      .map(
        (r) => `<tr>
          <td><strong>${esc(r.alias)}</strong></td>
          <td>${esc(r.compositeScore)}</td>
          <td>${(r.allocationWeight * 100).toFixed(1)}%</td>
          <td>${esc(r.proxyLabel)}</td>
          <td><span class="tag ${r.eligible ? "ok" : "err"}">${r.eligible ? "Sẵn sàng" : esc(r.blockedReason)}</span></td>
        </tr>`
      )
      .join("");

    // Populate employee models in chat selector
    const sel = $("#sel-chat-model");
    const existing = new Set(Array.from(sel.options).map((o) => o.value));
    for (const emp of ov.employees || []) {
      const val = `employee:${emp.handle || emp.id}`;
      if (!existing.has(val)) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = `Nhân viên Muse: @${emp.handle || emp.name}`;
        sel.appendChild(opt);
      }
    }
  } catch (err) {
    console.error(err);
  }
}

async function loadWinOps() {
  try {
    const w = await api("/api/winops/status");
    $("#winops-box").textContent = JSON.stringify(w, null, 2);
  } catch (err) {
    $("#winops-box").textContent = err.message;
  }
}

async function loadRepos() {
  const d = await api("/api/repos");
  $("#tbl-repos tbody").innerHTML = d.repos
    .map(
      (r) => `<tr>
        <td>${esc(r.id)}</td>
        <td><strong>${esc(r.repo)}</strong><br/><span class="stat-sub">★ ${esc(r.stars)}</span></td>
        <td><span class="tag">${esc(r.domain)}</span></td>
        <td>${esc(r.cons)}</td>
        <td>${esc(r.memuseUpgrade)}</td>
      </tr>`
    )
    .join("");
}

async function loadTasks() {
  const d = await api("/api/link/tasks");
  $("#tbl-tasks tbody").innerHTML = d.items
    .map(
      (t) => `<tr>
        <td><strong>${esc(t.title)}</strong><br/><span class="stat-sub">${esc(t.id)} · ${esc(t.agent)}</span>${
          t.result?.command ? `<pre class="codebox">${esc(t.result.command)}</pre>` : ""
        }</td>
        <td><span class="tag ${t.risk_tier === "high" ? "err" : "ok"}">${esc(t.risk_tier)}</span></td>
        <td>${esc(t.status)} (${esc(t.approval_state)})</td>
        <td>
          ${
            t.approval_state === "pending"
              ? `<button class="btn btn-primary" data-task-action="approve" data-id="${esc(t.id)}">Duyệt</button>
                 <button class="btn btn-danger" data-task-action="reject" data-id="${esc(t.id)}">Từ chối</button>`
              : t.status === "queued"
                ? `<button class="btn btn-primary" data-task-action="run" data-id="${esc(t.id)}">Chạy</button>`
                : `<span class="stat-sub">${t.git_evidence?.head ? "Git @" + esc(t.git_evidence.head) : "Hoàn tất"}</span>`
          }
        </td>
      </tr>`
    )
    .join("");
}

// Password-style PIN dialog; resolves to the PIN, or null when cancelled.
function askPin(title) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "card";
    dlg.style.color = "var(--text)";
    dlg.innerHTML = `<form method="dialog">
      <label for="dlg-pin">${esc(title)}</label>
      <input id="dlg-pin" type="password" autocomplete="off" required minlength="6" />
      <div class="row" style="margin-top:10px">
        <button class="btn btn-primary" value="ok">Xác nhận</button>
        <button class="btn" value="cancel" formnovalidate>Huỷ</button>
      </div>
    </form>`;
    dlg.addEventListener("close", () => {
      const pin = dlg.returnValue === "ok" ? dlg.querySelector("input").value : null;
      dlg.remove();
      resolve(pin);
    });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

async function decideTask(taskId, decision) {
  const { pinConfigured } = await api("/api/approval/status");
  const pin = await askPin(pinConfigured ? "Nhập PIN duyệt" : "Chưa có PIN duyệt. Đặt PIN mới (ít nhất 6 ký tự)");
  if (pin === null) return;
  if (!pinConfigured) await api("/api/approval/pin", { method: "POST", body: JSON.stringify({ pin }) });
  await api("/api/approval/decide", { method: "POST", body: JSON.stringify({ taskId, decision, pin }) });
}

async function runTask(id) {
  const r = await api("/api/link/tasks/run", { method: "POST", body: JSON.stringify({ id }) });
  $("#token-output").textContent = JSON.stringify(r, null, 2);
}

$("#tbl-tasks tbody").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-task-action]");
  if (!btn) return;
  btn.disabled = true;
  try {
    if (btn.dataset.taskAction === "run") await runTask(btn.dataset.id);
    else await decideTask(btn.dataset.id, btn.dataset.taskAction);
    await loadTasks();
  } catch (err) {
    $("#token-output").textContent = `Lỗi: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

// Event bindings
$("#btn-refresh").addEventListener("click", () => {
  loadOverview();
  loadWinOps();
});

$("#btn-trim-ram").addEventListener("click", async () => {
  const r = await api("/api/winops/trim-ram", { method: "POST", body: "{}" });
  $("#winops-box").textContent = JSON.stringify(r, null, 2);
});

$("#btn-save-key").addEventListener("click", async () => {
  const apiKey = $("#inp-muse-key").value.trim();
  await api("/api/settings", { method: "POST", body: JSON.stringify({ muse4ai: { apiKey } }) });
  $("#inp-muse-key").value = "";
  await loadOverview();
});

// Gateway chat & Wide research
$("#btn-send-chat").addEventListener("click", async () => {
  $("#chat-output").textContent = "Đang hỏi Muse…";
  try {
    const r = await api("/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: $("#sel-chat-model").value,
        messages: [{ role: "user", content: $("#inp-chat-prompt").value }],
      }),
    });
    $("#chat-output").textContent = r.choices?.[0]?.message?.content || JSON.stringify(r, null, 2);
  } catch (e) {
    $("#chat-output").textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-preview-guard").addEventListener("click", async () => {
  const r = await api("/api/gateway/preview-prompt", {
    method: "POST",
    body: JSON.stringify({ prompt: $("#inp-chat-prompt").value, kind: "video", referenceCount: 2 }),
  });
  $("#chat-output").textContent = r.prepared;
});

$("#btn-run-wide").addEventListener("click", async () => {
  $("#wide-output").textContent = "Đang hỏi các chủ đề…";
  const items = $("#inp-wide-items").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const r = await api("/api/research/wide", {
    method: "POST",
    body: JSON.stringify({ items, promptTemplate: $("#inp-wide-tpl").value }),
  });
  $("#wide-output").textContent = JSON.stringify(r, null, 2);
});

// Music 5-track & Museeks player
function drawPianoroll(sparse) {
  const svg = $("#svg-pianoroll");
  const colors = ["#f87171", "#fbbf24", "#34d399", "#38bdf8", "#a78bfa"];
  const rects = (sparse || []).map(([bar, step, tIdx, pitch]) => {
    const x = (bar * 16 + step) * 8 + 8;
    const y = 150 - Math.max(0, Math.min(140, (pitch - 32) * 2.2));
    return `<rect x="${x}" y="${y}" width="6" height="4" rx="1.5" fill="${colors[tIdx % colors.length]}" />`;
  });
  svg.innerHTML = rects.join("");
}

$("#sel-playback-rate").addEventListener("change", (e) => {
  $("#audio-player").playbackRate = Number(e.target.value) || 1;
});

async function loadLibrary() {
  const d = await api("/api/media/library");
  const tbody = $("#tbl-media-lib tbody");
  tbody.innerHTML = d.items
    .slice(0, 60)
    .map(
      (it) => `<tr>
        <td>${esc(it.name)}</td>
        <td><span class="tag">${esc(it.kind)}</span></td>
        <td>${(it.bytes / 1024).toFixed(1)} KB</td>
        <td>${
          it.kind === "audio"
            ? `<button class="btn js-play-audio" data-url="${esc(it.streamUrl)}">Phát</button>`
            : `<a class="btn" href="${esc(it.streamUrl)}" target="_blank" rel="noopener">Mở</a>`
        }</td>
      </tr>`
    )
    .join("");
  tbody.querySelectorAll(".js-play-audio").forEach((btn) => {
    btn.addEventListener("click", () => {
      const player = $("#audio-player");
      player.src = btn.dataset.url;
      player.play().catch(() => {});
    });
  });
}

$("#btn-compose-music").addEventListener("click", async () => {
  const r = await api("/api/music/compose", {
    method: "POST",
    body: JSON.stringify({
      title: $("#inp-music-title").value,
      style: $("#sel-music-style").value,
      bars: Number($("#inp-music-bars").value) || 4,
    }),
  });
  const player = $("#audio-player");
  player.src = r.files.wav;
  player.playbackRate = Number($("#sel-playback-rate").value) || 1;
  player.play().catch(() => {});
  $("#music-downloads").innerHTML = `
    <a class="btn btn-primary" href="${esc(r.files.wav)}" download>WAV (${(r.bytes.wav / 1024).toFixed(0)} KB)</a>
    <a class="btn" href="${esc(r.files.midi)}" download>MIDI (.mid)</a>
    <a class="btn" href="${esc(r.files.musicxml)}" download>MuseScore (.musicxml)</a>
  `;
  drawPianoroll(r.arrangement?.sparsePianoroll || []);
  await loadLibrary();
});

$("#btn-scan-lib").addEventListener("click", loadLibrary);
$("#btn-export-m3u8").addEventListener("click", async () => {
  const r = await api("/api/media/m3u8", { method: "POST", body: "{}" });
  window.open(r.url, "_blank");
});

// Avatar & QA
function drawSkeleton(pts) {
  const bones = [[1,0],[1,2],[2,3],[3,4],[1,5],[5,6],[6,7],[1,8],[8,9],[9,10],[1,11],[11,12],[12,13]];
  const lines = bones
    .map(([a, b]) => `<line x1="${pts[a][0]*300}" y1="${pts[a][1]*210}" x2="${pts[b][0]*300}" y2="${pts[b][1]*210}" stroke="#38bdf8" stroke-width="3" stroke-linecap="round"/>`)
    .join("");
  const dots = pts
    .slice(0, 14)
    .map((p) => `<circle cx="${p[0]*300}" cy="${p[1]*210}" r="4" fill="#34d399"/>`)
    .join("");
  $("#svg-pose").innerHTML = lines + dots;
}

$("#btn-avatar-plan").addEventListener("click", async () => {
  const r = await api("/api/avatar/plan", {
    method: "POST",
    body: JSON.stringify({
      script: $("#inp-avatar-script").value,
      aspectRatio: $("#sel-avatar-aspect").value,
      targetDurationSec: Number($("#inp-avatar-dur").value) || 24,
      bboxShift: Number($("#inp-avatar-shift").value) || 4,
    }),
  });
  $("#avatar-output").textContent = JSON.stringify(r, null, 2);
});

$("#btn-pose-align").addEventListener("click", async () => {
  const r = await api("/api/avatar/pose-align", { method: "POST", body: "{}" });
  drawSkeleton(r.alignedFrames[0]);
  $("#avatar-output").textContent = JSON.stringify({ boneScaleRatios: r.boneScaleRatios, framesAligned: r.framesAligned }, null, 2);
});

$("#btn-run-qa").addEventListener("click", async () => {
  const fp = $("#inp-qa-path").value.trim();
  const body = fp ? { filePath: fp } : { content: $("#avatar-output").textContent || "Clean deliverable sample" };
  const r = await api("/api/qa/verify", { method: "POST", body: JSON.stringify(body) });
  $("#qa-output").textContent = JSON.stringify(r, null, 2);
});

// Link & Zero-Trust
$("#btn-create-task").addEventListener("click", async () => {
  await api("/api/link/tasks", {
    method: "POST",
    body: JSON.stringify({
      title: $("#inp-task-title").value,
      riskTier: $("#sel-task-risk").value,
      prompt: $("#inp-task-prompt").value,
    }),
  });
  await loadTasks();
});

$("#btn-issue-token").addEventListener("click", async () => {
  const r = await api("/api/link/tokens", {
    method: "POST",
    body: JSON.stringify({
      name: "local-cli-agent",
      scopes: ["read", "generate", "workspace"],
    }),
  });
  $("#token-output").textContent = `Lưu ngay, key chỉ hiện một lần:\n${JSON.stringify(r, null, 2)}`;
});

$("#btn-l1-lock").addEventListener("click", async () => {
  const r = await api("/api/approval/emergency-lock", { method: "POST", body: "{}" });
  $("#token-output").textContent = JSON.stringify(r, null, 2);
  await loadOverview();
});

// CSLS RAG & Memory
$("#btn-rag-search").addEventListener("click", async () => {
  const r = await api("/api/rag/search", {
    method: "POST",
    body: JSON.stringify({ query: $("#inp-rag-query").value, topK: 5 }),
  });
  $("#rag-output").textContent = JSON.stringify(r, null, 2);
});

$("#btn-rag-add").addEventListener("click", async () => {
  const r = await api("/api/rag/index", {
    method: "POST",
    body: JSON.stringify({ title: $("#inp-rag-title").value, content: $("#inp-rag-content").value }),
  });
  $("#rag-output").textContent = JSON.stringify(r, null, 2);
  await loadOverview();
});

async function refreshMemories() {
  const d = await api("/api/memory");
  $("#mem-output").textContent = JSON.stringify(d.items, null, 2);
}

$("#btn-mem-add").addEventListener("click", async () => {
  await api("/api/memory", {
    method: "POST",
    body: JSON.stringify({ topic: $("#inp-mem-topic").value || "note", content: $("#inp-mem-text").value }),
  });
  $("#inp-mem-text").value = "";
  await refreshMemories();
  await loadOverview();
});

$("#btn-mem-forget").addEventListener("click", async () => {
  const r = await api("/api/memory/forget", {
    method: "POST",
    body: JSON.stringify({ keyword: $("#inp-forget-kw").value }),
  });
  $("#mem-output").textContent = JSON.stringify(r, null, 2);
  await loadOverview();
});

// Quant analytics
$("#btn-run-quant").addEventListener("click", async () => {
  const returns = $("#inp-quant-rets").value
    .split(",")
    .map((x) => parseFloat(x.trim()))
    .filter(Number.isFinite);
  const r = await api("/api/quant/analyze", { method: "POST", body: JSON.stringify({ returns }) });
  $("#quant-output").textContent = JSON.stringify(r, null, 2);
  if (r.equityCurve?.length > 1) {
    const min = Math.min(...r.equityCurve);
    const max = Math.max(...r.equityCurve);
    const span = max - min || 0.01;
    const pts = r.equityCurve
      .map((v, i) => {
        const x = 15 + (i / (r.equityCurve.length - 1)) * 610;
        const y = 135 - ((v - min) / span) * 115;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    $("#svg-equity").innerHTML = `<polyline fill="none" stroke="#34d399" stroke-width="2.5" points="${pts}" />`;
  }
});

// Initial boot
async function loadCountryPool171() {
  try {
    const [sum, portsRes, profsRes] = await Promise.all([
      api("/api/proxies171/summary"),
      api("/api/proxies171/ports"),
      api("/api/proxies171/profiles"),
    ]);

    const sel = $("#sel-prf-country");
    const selKam = $("#sel-kam-country");
    const entries = Object.entries(sum.countries || {}).sort((a, b) => b[1] - a[1]);
    const optsHtml =
      `<option value="">Tự chọn proxy nhanh nhất (${sum.healthyPorts} đang sống)</option>` +
      entries.map(([cc, cnt]) => `<option value="${esc(cc)}">${esc(cc)} (${cnt} proxy sống, tối đa ${cnt * 3} tài khoản)</option>`).join("");
    if (sel) {
      const prev = sel.value;
      sel.innerHTML = optsHtml;
      if (prev) sel.value = prev;
    }
    if (selKam) {
      const prevK = selKam.value;
      selKam.innerHTML = optsHtml;
      if (prevK) selKam.value = prevK;
    }
    const profTbody = $("#tbl-chrome-profiles tbody");
    if (profTbody) {
      profTbody.innerHTML = (profsRes.items || [])
        .map(
          (pr) => `<tr>
            <td><strong>${esc(pr.alias)}</strong><br/><span class="stat-sub">${esc(pr.emailHint || pr.state)}</span></td>
            <td><span class="tag ok">${esc(pr.country || "?")} · :${esc(pr.proxyPort)}</span></td>
            <td>${pr.latencyMs ? pr.latencyMs + " ms" : "--"}<br/><span class="stat-sub">${esc(pr.exitIpMasked || "")}</span></td>
            <td>
              <button class="btn btn-primary js-reopen-prf" data-id="${esc(pr.id)}">Mở Chrome</button>
              <button class="btn js-rebind-prf" data-id="${esc(pr.id)}">Đổi proxy</button>
            </td>
          </tr>`
        )
        .join("");
      profTbody.querySelectorAll(".js-reopen-prf").forEach((b) =>
        b.addEventListener("click", async () => {
          const r = await api("/api/proxies171/login", { method: "POST", body: JSON.stringify({ profileId: b.dataset.id }) });
          $("#login171-status").textContent = JSON.stringify(r, null, 2);
          await loadCountryPool171();
        })
      );
      profTbody.querySelectorAll(".js-rebind-prf").forEach((b) =>
        b.addEventListener("click", async () => {
          const r = await api("/api/proxies171/rebind", {
            method: "POST",
            body: JSON.stringify({ profileId: b.dataset.id, country: $("#sel-prf-country").value }),
          });
          $("#login171-status").textContent = JSON.stringify(r, null, 2);
          await loadCountryPool171();
        })
      );
    }

    const portsTbody = $("#tbl-ports-171 tbody");
    if (portsTbody) {
      portsTbody.innerHTML = (portsRes.items || [])
        .map(
          (pt) => `<tr>
            <td><code>${esc(pt.host ? `${pt.host}:${pt.port}` : `:${pt.port}`)}</code></td>
            <td><strong>${esc(pt.country || "--")}</strong></td>
            <td><span class="tag ${pt.health === "healthy" ? "ok" : "err"}">${esc(pt.health)}</span></td>
            <td>${pt.latencyMs ? pt.latencyMs + " ms" : "--"}</td>
            <td><code>${esc(pt.exitIpMasked || "--")}</code></td>
            <td>${pt.assignedCount} / ${pt.maxSlots}</td>
            <td>${esc((pt.assignedAliases || []).join(", ") || "-")}</td>
          </tr>`
        )
        .join("");
    }
  } catch (err) {
    console.error(err);
  }
}

$("#btn-open-login-chrome")?.addEventListener("click", async () => {
  $("#login171-status").textContent = "Đang mở Chrome qua proxy…";
  try {
    const r = await api("/api/proxies171/login", {
      method: "POST",
      body: JSON.stringify({
        alias: $("#inp-prf-alias").value,
        country: $("#sel-prf-country").value,
        emailHint: $("#inp-prf-email").value,
      }),
    });
    $("#login171-status").textContent = JSON.stringify(r, null, 2);
    await loadCountryPool171();
    await loadOverview();
  } catch (e) {
    $("#login171-status").textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-probe-171")?.addEventListener("click", async () => {
  $("#login171-status").textContent = "Đang kiểm tra proxy…";
  const r = await api("/api/proxies171/probe", { method: "POST", body: "{}" });
  $("#login171-status").textContent = JSON.stringify(r, null, 2);
  await loadCountryPool171();
  await loadOverview();
});

$("#btn-xp-compile")?.addEventListener("click", async () => {
  const stepVal = $("#sel-xp-stepback").value;
  const r = await api("/api/xuong/compile-shot", {
    method: "POST",
    body: JSON.stringify({
      kind: $("#sel-xp-kind").value,
      horizontal: $("#sel-xp-horiz").value === "1",
      stepBackTier: stepVal === "" ? null : Number(stepVal),
      promptKf: $("#inp-xp-clip").value,
      promptClip: $("#inp-xp-clip").value,
      dialogueVi: $("#inp-xp-dialogue").value,
      r10: true,
    }),
  });
  $("#xp-output").textContent = JSON.stringify(r, null, 2);
});

$("#btn-xp-cutplan")?.addEventListener("click", async () => {
  const r = await api("/api/xuong/cut-plan", {
    method: "POST",
    body: JSON.stringify({
      targetSec: 5.5,
      clipDurationSec: 10.0,
      speechStartSec: 0.8,
      speechEndSec: 4.4,
      internalJumpCutsSec: [6.2],
      shots: [
        { startSec: 0.45, durationSec: 5.0, clipDurationSec: 10, hasDialogue: true },
        { startSec: 0.8, durationSec: 4.5, clipDurationSec: 10, hasDialogue: false },
        { startSec: 0.5, durationSec: 5.2, clipDurationSec: 10, hasDialogue: true },
      ],
    }),
  });
  $("#xp-output").textContent = JSON.stringify(r, null, 2);
});

async function loadKameleoPanel() {
  try {
    const [st, profs] = await Promise.all([
      api("/api/kameleo/status"),
      api("/api/kameleo/profiles"),
    ]);
    const line = $("#kam-status-line");
    if (line) {
      line.textContent = `${describeEngine(st)} · ${st.memuseProfilesTotal ?? 0} tài khoản đã lưu, ${st.memuseRunningCount ?? 0} cửa sổ đang mở`;
    }
    const selMode = $("#sel-runtime-mode");
    if (selMode && document.activeElement !== selMode) selMode.value = st.runtimeMode || "auto";
    const inpPath = $("#inp-browser-path");
    if (inpPath && document.activeElement !== inpPath) {
      inpPath.value = st.browserPath || "";
      if (st.nativeBrowser?.executablePath) inpPath.placeholder = st.nativeBrowser.executablePath;
    }
    const tb = $("#tbl-kam-profiles tbody");
    if (tb) {
      tb.innerHTML = (profs.items || [])
        .map(
          (p) => `<tr>
            <td><strong>${esc(p.alias)}</strong><br/><span class="stat-sub">${esc(p.email || p.kameleoProfileId || "")}</span></td>
            <td><span class="tag ok">${esc(p.country || "?")} · :${esc(p.proxyPort || "?")}</span><br/><span class="stat-sub">${esc(p.sessionProxyUser || p.proxyKey || "")}</span></td>
            <td><span class="tag ${p.museReady ? "ok" : ""}">${esc(p.state)}</span></td>
            <td>${p.hasTeamBundle ? "MUSE4AI_TEAM_V2" : "--"}</td>
            <td>
              <button class="btn js-kam-open" data-id="${esc(p.id)}">Mở cửa sổ</button>
              <button class="btn btn-danger js-kam-stop" data-id="${esc(p.id)}">Đóng</button>
            </td>
          </tr>`
        )
        .join("");

      const selAcc = $("#sel-njob-acc");
      if (selAcc) {
        const cur = selAcc.value;
        const readyList = (profs.items || []).filter((x) => x.museReady);
        selAcc.innerHTML =
          `<option value="auto">Tự chọn tài khoản sẵn sàng (${readyList.length})</option>` +
          readyList
            .map((x) => `<option value="${esc(x.alias)}">${esc(x.alias)} (${esc(x.country || "?")} · ${esc(x.sessionProxyUser || "")})</option>`)
            .join("");
        if (cur) selAcc.value = cur;
      }
      tb.querySelectorAll(".js-kam-open").forEach((b) =>
        b.addEventListener("click", async () => {
          const r = await api("/api/kameleo/open", { method: "POST", body: JSON.stringify({ profileId: b.dataset.id, action: "open", headless: false }) });
          $("#kam-autologin-out").textContent = JSON.stringify(r, null, 2);
        })
      );
      tb.querySelectorAll(".js-kam-stop").forEach((b) =>
        b.addEventListener("click", async () => {
          const r = await api("/api/kameleo/open", { method: "POST", body: JSON.stringify({ profileId: b.dataset.id, action: "stop" }) });
          $("#kam-autologin-out").textContent = JSON.stringify(r, null, 2);
          await loadKameleoPanel();
        })
      );
    }
  } catch (err) {
    const line = $("#kam-status-line");
    if (line) line.textContent = `Lỗi: ${err.message}`;
  }
}

let kamPoll = null;
$("#btn-kam-autologin")?.addEventListener("click", async () => {
  $("#kam-autologin-out").textContent = "Đang đăng nhập lần lượt…";
  try {
    const r = await api("/api/kameleo/autologin", {
      method: "POST",
      body: JSON.stringify({
        text: $("#inp-kam-accs").value,
        proxyText: $("#inp-kam-proxies")?.value || "",
        maxPerProxy: Number($("#inp-kam-maxpx")?.value) || 3,
        country: $("#sel-kam-country").value,
        concurrency: Number($("#inp-kam-conc").value) || 3,
        headless: $("#chk-kam-headless").checked,
      }),
    });
    $("#kam-autologin-out").textContent = JSON.stringify(r, null, 2);
    if (kamPoll) clearInterval(kamPoll);
    kamPoll = setInterval(async () => {
      const st = await api("/api/kameleo/autologin");
      $("#kam-autologin-out").textContent = JSON.stringify(st, null, 2);
      if (!st.running) {
        clearInterval(kamPoll);
        kamPoll = null;
        await loadKameleoPanel();
        await loadOverview();
      }
    }, 1500);
  } catch (e) {
    $("#kam-autologin-out").textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-kam-save-direct")?.addEventListener("click", async () => {
  $("#kam-autologin-out").textContent = "Đang lưu tài khoản…";
  try {
    const r = await api("/v1/accounts", {
      method: "POST",
      body: JSON.stringify({
        text: $("#inp-kam-accs").value,
        country: $("#sel-kam-country").value || "US",
        proxyMode: "auto",
      }),
    });
    $("#kam-autologin-out").textContent = JSON.stringify(r, null, 2);
    await loadKameleoPanel();
    await loadOverview();
  } catch (e) {
    $("#kam-autologin-out").textContent = `Lỗi: ${e.message}`;
  }
});

let njPoll = null;
$("#btn-njob-send")?.addEventListener("click", async () => {
  $("#njob-out").textContent = "Đang gửi…";
  try {
    const body = {
      kind: $("#sel-njob-kind").value,
      prompt: $("#inp-njob-prompt").value.trim(),
      account: $("#sel-njob-acc").value || "auto",
      r10: $("#chk-njob-r10").checked,
    };
    const rid = $("#inp-njob-reqid").value.trim();
    if (rid) body.request_id = rid;
    const sub = await api("/v1/jobs", { method: "POST", body: JSON.stringify(body) });
    $("#njob-out").textContent = JSON.stringify(sub, null, 2);
    const jid = sub.jobs?.[0]?.id;
    if (jid) {
      if (njPoll) clearInterval(njPoll);
      njPoll = setInterval(async () => {
        const j = await api(`/v1/jobs/${encodeURIComponent(jid)}`);
        $("#njob-out").textContent = JSON.stringify(j, null, 2);
        if (["succeeded", "failed", "cancelled", "needs_review"].includes(j.status)) {
          clearInterval(njPoll);
          njPoll = null;
          await loadKameleoPanel();
        }
      }, 2500);
    }
  } catch (e) {
    $("#njob-out").textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-njob-refresh")?.addEventListener("click", async () => {
  const r = await api("/v1/jobs?limit=20");
  $("#njob-out").textContent = JSON.stringify(r, null, 2);
});

$("#btn-kam-export")?.addEventListener("click", async () => {
  const r = await api("/api/kameleo/export-team-pack");
  $("#kam-autologin-out").textContent = r.count
    ? `Đã xuất ${r.count} gói. Dán vào Muse4AI (Ctrl+Shift+I):\n\n${r.text}`
    : "Chưa có tài khoản nào sẵn sàng để xuất.";
});

$("#btn-kam-stop-idle")?.addEventListener("click", async () => {
  const r = await api("/api/kameleo/stop-idle", { method: "POST", body: "{}" });
  $("#kam-autologin-out").textContent = JSON.stringify(r, null, 2);
  await loadKameleoPanel();
  await loadOverview();
});

let kbatPoll = null;
$("#btn-kbat-run")?.addEventListener("click", async () => {
  const lines = $("#inp-kbat-shots").value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const kind = $("#sel-kbat-kind").value;
  const shots = lines.map((p, i) => ({ id: `shot_${String(i + 1).padStart(2, "0")}`, kind, prompt: p }));
  try {
    const r = await api("/api/kameleo/fast-batch", {
      method: "POST",
      body: JSON.stringify({
        shots,
        maxProfiles: Number($("#inp-kbat-maxprof").value) || 4,
        r10: $("#chk-kbat-r10").checked,
        headless: true,
      }),
    });
    $("#kbat-out").textContent = JSON.stringify(r, null, 2);
    if (kbatPoll) clearInterval(kbatPoll);
    kbatPoll = setInterval(async () => {
      const st = await api("/api/kameleo/fast-batch");
      $("#kbat-out").textContent = JSON.stringify(st, null, 2);
      if (!st.running) {
        clearInterval(kbatPoll);
        kbatPoll = null;
      }
    }, 2000);
  } catch (e) {
    $("#kbat-out").textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-kbat-poll")?.addEventListener("click", async () => {
  const st = await api("/api/kameleo/fast-batch");
  $("#kbat-out").textContent = JSON.stringify(st, null, 2);
});

// Sign in to an account you already own, in a visible browser window.
let ilPoll = null;
$("#btn-il-open")?.addEventListener("click", async () => {
  const out = $("#il-out");
  out.textContent = "Đang mở trình duyệt…";
  try {
    const r = await api("/api/accounts/interactive-login", {
      method: "POST",
      body: JSON.stringify({ alias: $("#inp-il-alias").value.trim() }),
    });
    out.textContent = r.job?.note || "Đã mở cửa sổ đăng nhập.";
    if (ilPoll) clearInterval(ilPoll);
    ilPoll = setInterval(async () => {
      try {
        const st = await api("/api/accounts/interactive-login");
        out.textContent = `${st.alias ? st.alias + ": " : ""}${st.note || st.state}`;
        if (!st.running) {
          clearInterval(ilPoll);
          ilPoll = null;
          await loadKameleoPanel();
          await loadOverview();
        }
      } catch (e) {
        out.textContent = `Lỗi: ${e.message}`;
      }
    }, 2000);
  } catch (e) {
    out.textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-runtime-save")?.addEventListener("click", async () => {
  const out = $("#il-out");
  try {
    await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({
        runtimeMode: $("#sel-runtime-mode").value,
        browserPath: $("#inp-browser-path").value.trim(),
      }),
    });
    out.textContent = "Đã lưu lựa chọn trình duyệt.";
    await loadKameleoPanel();
    await loadOverview();
  } catch (e) {
    out.textContent = `Lỗi: ${e.message}`;
  }
});

$("#btn-px-import")?.addEventListener("click", async () => {
  const out = $("#px-import-out");
  const text = $("#inp-px-import").value.trim();
  if (!text) {
    out.textContent = "Chưa dán proxy nào.";
    return;
  }
  try {
    const r = await api("/api/proxies171/import", { method: "POST", body: JSON.stringify({ text }) });
    out.textContent = `Đã nhập ${r.imported ?? r.count ?? 0} proxy. Bấm "Kiểm tra proxy đã nhập" để xem cái nào sống.`;
    $("#inp-px-import").value = "";
    await loadCountryPool171();
    await loadOverview();
  } catch (e) {
    out.textContent = `Lỗi: ${e.message}`;
  }
});

// This PC: start with Windows, and whether Muse4AI may take over
async function loadAppCard() {
  const box = $("#chk-autostart");
  try {
    const st = await api("/api/app/autostart");
    box.checked = st.enabled;
    box.disabled = !st.supported;
    if (!st.supported) $("#autostart-note").textContent = "Chỉ có ở bản MeMuse.exe.";
  } catch (e) {
    $("#autostart-note").textContent = `Lỗi: ${e.message}`;
  }
}
$("#chk-autostart").addEventListener("change", async (e) => {
  const want = e.target.checked;
  try {
    const st = await api("/api/app/autostart", { method: "POST", body: JSON.stringify({ enabled: want }) });
    e.target.checked = st.enabled;
    $("#autostart-note").textContent = st.enabled ? "Đã bật: lần sau đăng nhập Windows, MeMuse tự chạy ngầm." : "Đã tắt.";
  } catch (err) {
    e.target.checked = !want;
    $("#autostart-note").textContent = `Lỗi: ${err.message}`;
  }
});
$("#chk-m4-fallback").addEventListener("change", async (e) => {
  const want = e.target.checked;
  try {
    await api("/api/settings", { method: "POST", body: JSON.stringify({ muse4aiFallback: want }) });
  } catch {
    e.target.checked = !want;
  }
  await loadOverview();
});

loadAppCard();
loadOverview();
loadCountryPool171();
loadKameleoPanel();
loadWinOps();
loadRepos();
loadTasks();
loadLibrary();
refreshMemories();
$("#btn-pose-align").click();
$("#btn-run-quant").click();
