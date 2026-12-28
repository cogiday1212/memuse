(() => {
  const $ = (id) => document.getElementById(id);

  let info = null;
  let activeAgent = "claude";
  let freshKey = "";
  let cachedSkillData = null;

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
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    if (!res.ok) throw new Error(json.error?.message || json.error || `HTTP ${res.status}`);
    return json;
  }

  function copyText(text, label = "Đã chép") {
    if (!text) return toast("Không có nội dung để chép.", true);
    navigator.clipboard.writeText(text)
      .then(() => toast(label))
      .catch(() => toast("Không chép được — hãy chọn chữ và bấm Ctrl+C.", true));
  }

  function currentBaseUrl() {
    return $("sel-base-url").value || info?.localUrl || location.origin;
  }

  function currentKeyPlaceholder() {
    return freshKey || "mmk_YOUR_KEY";
  }

  function buildSnippet(agent) {
    const base = currentBaseUrl();
    const key = currentKeyPlaceholder();
    switch (agent) {
      case "claude":
        return {
          hint: "Chạy lệnh này trong terminal để gắn thẳng MeMuse MCP vào Claude Code:",
          code: `claude mcp add --transport http memuse ${base}/mcp --header "Authorization: Bearer ${key}"`,
        };
      case "cursor":
        return {
          hint: "Dán vào Cursor › Settings › MCP › ~/.cursor/mcp.json:",
          code: JSON.stringify({
            mcpServers: {
              memuse: {
                url: `${base}/mcp`,
                headers: { Authorization: `Bearer ${key}` },
              },
            },
          }, null, 2),
        };
      case "codex":
        return {
          hint: "Thêm vào ~/.codex/config.toml (OpenAI Responses + MCP):",
          code: `[model_providers.memuse]\nname = "MeMuse"\nbase_url = "${base}/v1"\nenv_key = "MEMUSE_API_KEY"\nwire_api = "responses"\n\n[mcp_servers.memuse]\nurl = "${base}/mcp"\nhttp_headers = { Authorization = "Bearer ${key}" }`,
        };
      case "cline":
        return {
          hint: "Cline / Windsurf › MCP Servers › Configure JSON:",
          code: JSON.stringify({
            mcpServers: {
              memuse: {
                type: "streamableHttp",
                url: `${base}/mcp`,
                headers: { Authorization: `Bearer ${key}` },
              },
            },
          }, null, 2),
        };
      case "openclaw":
        return {
          hint: "Kết nối OpenClaw Gateway tới địa chỉ MeMuse mà Gateway truy cập được:",
          code: JSON.stringify({
            mcp: {
              servers: {
                memuse: {
                  transport: "http",
                  url: `${base}/mcp`,
                  headers: { Authorization: `Bearer ${key}` },
                },
              },
            },
          }, null, 2),
        };
      case "n8n":
        return {
          hint: "Dùng HTTP Request Node trong n8n (Authentication: Generic Credential Type / Header Auth):",
          code: `# 1. Kiểm tra pool\nGET ${base}/v1/status\nHeader: Authorization = Bearer ${key}\n\n# 2. Gửi job tạo video / ảnh / chat\nPOST ${base}/v1/jobs\nHeader: Authorization = Bearer ${key}\nHeader: Content-Type  = application/json\nBody:\n{\n  "kind": "video",\n  "prompt": "{{ $json.prompt }}",\n  "account": "auto",\n  "request_id": "{{ $execution.id }}"\n}\n\n# 3. Long-poll kết quả\nGET ${base}/v1/jobs/{{ $json.jobs[0].id }}?wait=30`,
        };
      case "sdk":
        return {
          hint: "Tương thích trực tiếp OpenAI SDK & Anthropic SDK:",
          code: `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${base}/v1",\n  apiKey: "${key}",\n});\n\nconst res = await client.chat.completions.create({\n  model: "memuse-chat",\n  messages: [{ role: "user", content: "Viết hook video 10 giây về cà phê sáng" }],\n});\nconsole.log(res.choices[0].message.content);`,
        };
      case "rest":
      default:
        return {
          hint: "Ví dụ gọi trực tiếp bằng PowerShell hoặc Python:",
          code: `# PowerShell\n$base = "${base}"\n$hdr  = @{ Authorization = "Bearer ${key}" }\nInvoke-RestMethod "$base/v1/status" -Headers $hdr\n$sub = Invoke-RestMethod -Method Post "$base/v1/jobs" -Headers $hdr -ContentType "application/json" -Body (@{\n  kind = "video"; prompt = "Cinematic vertical coffee pour"; account = "auto"\n} | ConvertTo-Json)\n$job = Invoke-RestMethod "$base/v1/jobs/$($sub.jobs[0].id)?wait=30" -Headers $hdr\n\n# Python\nimport requests\nBASE = "${base}"\nHDR = {"Authorization": "Bearer ${key}"}\nsub = requests.post(f"{BASE}/v1/jobs", headers=HDR, json={"kind": "video", "prompt": "Slow pan coffee pour", "account": "auto"}).json()\njob = requests.get(f"{BASE}/v1/jobs/{sub['jobs'][0]['id']}?wait=30", headers=HDR).json()`,
        };
    }
  }

  function renderSnippet() {
    const out = buildSnippet(activeAgent);
    $("agent-hint").textContent = out.hint;
    $("agent-snippet-box").textContent = out.code;
    $("snippet-key-indicator").textContent = freshKey ? "Đang dùng: khoá vừa tạo" : "Đang dùng: mmk_YOUR_KEY";
    $("snippet-key-indicator").className = "chip " + (freshKey ? "ok" : "");
    document.querySelectorAll("#agent-tabs .a-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.agent === activeAgent);
    });
  }

  function syncModeCards() {
    const isLocal = $("rad-local").checked;
    $("card-mode-local").classList.toggle("active", isLocal);
    $("card-mode-lan").classList.toggle("active", !isLocal);
  }

  function renderInfo(data) {
    info = data;
    $("pill-live").textContent = `Trực tuyến · :${data.port}`;
    $("pill-pool").textContent = `Pool: ${data.pool?.ready ?? 0}/${data.pool?.total ?? 0} · Cap ${data.pool?.activeRunning ?? 0}/${data.pool?.maxConcurrent ?? 5}`;
    $("pill-mcp").textContent = `MCP: ${data.mcpToolsCount ?? 0} tools`;

    const isLocal = data.accessMode === "localhost_only";
    $("rad-local").checked = isLocal;
    $("rad-lan").checked = !isLocal;
    $("chk-require-key").checked = Boolean(data.requireApiKey);
    const lanReachable = !isLocal && data.lanOpen !== false;
    $("access-mode-badge").textContent = lanReachable ? "Mạng riêng (LAN / Tailscale)" : "Chỉ máy này (127.0.0.1)";
    $("access-mode-badge").className = "chip " + (lanReachable ? "ok" : "");
    $("lan-closed-hint").hidden = data.lanOpen !== false;
    syncModeCards();

    const urls = [data.localUrl, ...(data.lanAddresses || [])].filter(Boolean);
    $("addr-list").innerHTML = urls
      .map((u, idx) => {
        const label = idx === 0 ? "Local" : "LAN";
        return `<div class="addr-item">
          <span><span class="chip ${idx === 0 ? "" : "ok"}">${label}</span>${esc(u)}</span>
          <button class="btn" style="padding:4px 9px;font-size:11.5px" data-copy-addr="${esc(u)}">Chép địa chỉ</button>
        </div>`;
      })
      .join("");

    const sel = $("sel-base-url");
    const prev = sel.value;
    sel.innerHTML = urls.map((u) => `<option value="${esc(u)}">${esc(u)}</option>`).join("");
    if (prev && urls.includes(prev)) sel.value = prev;
    else if (data.lanAddresses?.length && !isLocal) sel.value = data.lanAddresses[0];

    $("fw-cmd-box").textContent = data.firewallCommand || "";

    const activeTokens = (data.tokens || []).filter((t) => t.enabled);
    $("key-count-badge").textContent = `${activeTokens.length} hoạt động / ${(data.tokens || []).length} tổng`;

    const tbody = $("keys-tbody");
    const tokens = data.tokens || [];
    if (!tokens.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:var(--muted);text-align:center;padding:18px">Chưa có khoá API nào. Hãy tạo khoá đầu tiên ở trên.</td></tr>`;
    } else {
      tbody.innerHTML = tokens
        .map((t) => {
          const scopeChips = (t.scopes || []).map((s) => `<span class="chip">${esc(s)}</span>`).join("");
          const stChip = t.enabled ? `<span class="chip ok">Đang mở</span>` : `<span class="chip err">Đã thu hồi</span>`;
          const lastUsed = t.last_used_at ? new Date(t.last_used_at).toLocaleString("vi-VN") : "Chưa dùng";
          const actionBtn = t.enabled
            ? `<button class="btn btn-danger" style="padding:4px 9px;font-size:11.5px" data-revoke-id="${esc(t.id)}" data-revoke-name="${esc(t.name)}">Thu hồi</button>`
            : `<span class="stat-sub">—</span>`;
          return `<tr>
            <td style="font-weight:600">${esc(t.name)}</td>
            <td class="mono" style="color:var(--muted)">${esc(t.id)}</td>
            <td>${scopeChips}</td>
            <td>${stChip}</td>
            <td style="color:var(--muted)">${esc(lastUsed)}</td>
            <td>${actionBtn}</td>
          </tr>`;
        })
        .join("");
    }

    const sk = data.skill || {};
    $("skill-status-pill").textContent = sk.claudeInstalled ? "Đã cài Claude Code" : sk.available ? "Sẵn sàng" : "Thiếu SKILL.md";
    $("skill-status-pill").className = "chip " + (sk.claudeInstalled ? "ok" : "");
    $("skill-path-line").textContent = sk.claudeInstalled
      ? `Đã cài tại ${sk.claudeDisplayPath}`
      : `Chưa cài vào ${sk.claudeDisplayPath}`;

    renderSnippet();
  }

  async function loadInfo(silent = false) {
    try {
      const data = await api("/api/agent-setup/info");
      renderInfo(data);
    } catch (err) {
      if (!silent) toast(`Lỗi tải API & Agent: ${err.message}`, true);
    }
  }

  function bindEvents() {
    $("btn-refresh").onclick = () => loadInfo(false);
    $("rad-local").onchange = syncModeCards;
    $("rad-lan").onchange = syncModeCards;
    $("sel-base-url").onchange = renderSnippet;

    $("addr-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-copy-addr]");
      if (btn) copyText(btn.dataset.copyAddr, "Đã chép địa chỉ.");
    });

    $("btn-copy-fw").onclick = () => copyText($("fw-cmd-box").textContent, "Đã chép lệnh mở tường lửa.");

    $("btn-save-access").onclick = async () => {
      const accessMode = $("rad-local").checked ? "localhost_only" : "private_network";
      const requireApiKey = $("chk-require-key").checked;
      try {
        await api("/api/agent-setup/access", {
          method: "POST",
          body: JSON.stringify({ accessMode, requireApiKey }),
        });
        toast("Đã lưu thiết lập phạm vi truy cập.");
        await loadInfo(true);
      } catch (err) {
        toast(`Lỗi lưu truy cập: ${err.message}`, true);
      }
    };

    $("btn-test-conn").onclick = async () => {
      const apiKey = ($("inp-test-key").value || "").trim();
      const box = $("test-conn-out");
      box.style.display = "block";
      box.textContent = "Đang kiểm tra...";
      try {
        const res = await api("/api/agent-setup/test", {
          method: "POST",
          body: JSON.stringify({ apiKey }),
        });
        box.textContent = JSON.stringify(res, null, 2);
        if (apiKey && res.keyValid === false) toast("Khoá API không hợp lệ hoặc đã thu hồi.", true);
        else toast(`Kết nối OK (${res.latencyMs}ms).`);
      } catch (err) {
        box.textContent = `Lỗi: ${err.message}`;
        toast(`Lỗi kiểm tra: ${err.message}`, true);
      }
    };

    $("btn-create-key").onclick = async () => {
      const name = ($("inp-key-name").value || "").trim() || "agent-key";
      const scopes = $("sel-key-scope").value.split(",").map((s) => s.trim()).filter(Boolean);
      try {
        const res = await api("/api/link/tokens", {
          method: "POST",
          body: JSON.stringify({ name, scopes }),
        });
        freshKey = res.token || "";
        $("new-key-name").textContent = res.name || name;
        $("new-key-val").textContent = freshKey;
        $("new-key-banner").classList.add("show");
        $("inp-key-name").value = "";
        toast(`Đã tạo khoá "${res.name || name}".`);
        await loadInfo(true);
      } catch (err) {
        toast(`Lỗi tạo khoá: ${err.message}`, true);
      }
    };

    $("btn-copy-new-key").onclick = () => copyText(freshKey, "Đã chép khoá API.");
    $("btn-dismiss-new-key").onclick = () => {
      freshKey = "";
      $("new-key-val").textContent = "";
      $("new-key-banner").classList.remove("show");
      renderSnippet();
    };

    $("keys-tbody").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-revoke-id]");
      if (!btn) return;
      const id = btn.dataset.revokeId;
      const name = btn.dataset.revokeName || id;
      if (!confirm(`Thu hồi khoá "${name}"? Agent dùng khoá này sẽ bị chặn ngay lần gọi kế tiếp.`)) return;
      try {
        await api("/api/link/tokens/revoke", {
          method: "POST",
          body: JSON.stringify({ id }),
        });
        toast(`Đã thu hồi "${name}".`);
        await loadInfo(true);
      } catch (err) {
        toast(`Lỗi thu hồi: ${err.message}`, true);
      }
    });

    $("agent-tabs").addEventListener("click", (e) => {
      const btn = e.target.closest(".a-tab");
      if (!btn) return;
      activeAgent = btn.dataset.agent;
      renderSnippet();
    });

    $("btn-copy-snippet").onclick = () => copyText($("agent-snippet-box").textContent, "Đã chép cấu hình agent.");

    $("btn-copy-skill-note").onclick = async () => {
      try {
        if (!cachedSkillData) cachedSkillData = await api("/api/agent-setup/skill");
        copyText(cachedSkillData.agentInstructions, "Đã chép lời dặn cho agent (không chứa API key).");
      } catch (err) {
        toast(`Lỗi đọc skill: ${err.message}`, true);
      }
    };

    $("btn-install-claude-skill").onclick = async () => {
      try {
        const res = await api("/api/agent-setup/install-claude-skill", { method: "POST", body: "{}" });
        toast(`Đã cài skill tại ${res.displayPath}`);
        await loadInfo(true);
      } catch (err) {
        toast(`Lỗi cài skill: ${err.message}`, true);
      }
    };

    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.onclick = async () => {
        const p = btn.dataset.preset;
        const out = $("tester-out");
        out.textContent = "Đang gọi...";
        try {
          let res;
          if (p === "status") res = await api("/v1/status");
          else if (p === "mcp_tools") res = await api("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
          else if (p === "employees") res = await api("/v1/employees");
          else if (p === "jobs") res = await api("/v1/jobs?limit=5");
          out.textContent = JSON.stringify(res, null, 2).slice(0, 12000);
        } catch (err) {
          out.textContent = `Lỗi: ${err.message}`;
        }
      };
    });

    $("btn-try-job").onclick = async () => {
      const kind = $("sel-try-kind").value;
      const prompt = ($("inp-try-prompt").value || "").trim();
      if (!prompt) return toast("Nhập prompt trước khi gửi.", true);
      const out = $("tester-out");
      out.textContent = "Đang gửi job...";
      try {
        const res = await api("/v1/jobs", {
          method: "POST",
          body: JSON.stringify({ kind, prompt, account: "auto", request_id: `ui-try-${Date.now()}` }),
        });
        out.textContent = JSON.stringify(res, null, 2);
        toast(`Đã gửi job ${res.jobs?.[0]?.id || ""}.`);
      } catch (err) {
        out.textContent = `Lỗi: ${err.message}`;
        toast(`Lỗi gửi job: ${err.message}`, true);
      }
    };
  }

  bindEvents();
  loadInfo(false);
})();
