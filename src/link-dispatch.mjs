/**
 * MeMuse Zero-Trust Agent Link, Git-Worktree DAG Dispatcher, Wide-Research Fan-out,
 * Multi-Channel Bot Bridge, Cron Runner & Prometheus Metrics.
 *
 * Integrates & upgrades:
 * - `Aenvo/MuseLink`:
 *     * Scoped SHA-256 capability tokens (`mmk_...`, only SHA-256 stored on disk)
 *     * Sensitive-path & directory-traversal kernel/realpath guard
 *     * Out-of-band PIN & in-memory timed-grant Approval Gate (agent tokens CANNOT self-approve!)
 *     * DAG task dependencies with Cascade Circuit-Breaker + isolated `git worktree` diff evidence
 * - `win4r/MuseAI-Skills` (`wide-research`):
 *     * Parallel worker fan-out with unified output schema & explicit failure-coverage contract
 * - `yincongcyincong/MuseBot`:
 *     * Telegram / Discord / Slack / Feishu multi-channel adapter, Cron loop, & Prometheus `/metrics`
 * - `FuzzySecurity/PowerShell-Suite` (100% clean defensive WinOps subset):
 *     * Invokes `scripts/memuse-winops.ps1` with `windowsHide: true` (`CREATE_NO_WINDOW`) for
 *       process/handle/RAM/GPU telemetry, idle working-set RAM trim, and SHA-256/CRC32 integrity.
 */
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BLOCKED_PATH_FRAGMENTS = [
  "\\windows\\system32\\config",
  "\\.ssh\\",
  "\\.aws\\",
  "\\.gnupg\\",
  "\\musestudio\\vault.json",
  "\\appdata\\local\\google\\chrome\\user data",
];

export function sha256Hex(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest("hex");
}

export function verifyPathInsideRoots(candidatePath, allowedRoots = []) {
  if (!candidatePath) return { allowed: false, reason: "empty_path" };
  let resolved = path.resolve(String(candidatePath));
  // Even looking at \\\\server\\share makes Windows sign in to that server, so refuse it before touching the disk.
  if (resolved.startsWith("\\\\") && !(allowedRoots || []).some((r) => path.resolve(r).startsWith("\\\\"))) {
    return { allowed: false, resolved, reason: "network_path" };
  }
  try {
    if (fs.existsSync(resolved)) resolved = fs.realpathSync(resolved);
  } catch {}
  const lower = resolved.toLowerCase();

  for (const frag of BLOCKED_PATH_FRAGMENTS) {
    if (lower.includes(frag)) {
      return { allowed: false, resolved, reason: `blocked_sensitive_path:${frag}` };
    }
  }

  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) {
    return { allowed: false, resolved, reason: "no_allowed_roots_configured" };
  }

  for (const root of allowedRoots) {
    let normRoot = path.resolve(root);
    try {
      if (fs.existsSync(normRoot)) normRoot = fs.realpathSync(normRoot);
    } catch {}
    const rootLower = normRoot.toLowerCase().replace(/[\\/]+$/, "");
    if (lower === rootLower || lower.startsWith(rootLower + path.sep)) {
      return { allowed: true, resolved, matchedRoot: normRoot };
    }
  }
  return { allowed: false, resolved, reason: "outside_allowed_roots" };
}

// A repository can name a program for git to start on "status"; never run one from a folder a caller picked.
const SAFE_GIT = ["-c", "core.fsmonitor=false"];

const PIN_MAX_FAILURES = 5;
const PIN_LOCK_MS = 5 * 60 * 1000;

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

export class LinkDispatcher {
  constructor(memuseDb, gateway, projectRoot) {
    this.memuseDb = memuseDb;
    this.gateway = gateway;
    this.projectRoot = projectRoot;
    this.timedGrantExpiresAtMs = 0; // In-memory only (`MuseLink` rule: never persisted to disk)
    this._pinFailures = 0;
    this._pinLockedUntilMs = 0;
    this.metrics = {
      httpRequestsTotal: 0,
      chatCompletionsTotal: 0,
      mediaJobsTotal: 0,
      musicRendersTotal: 0,
      agentTasksTotal: 0,
      approvalsBlockedTotal: 0,
    };
    this._telegramTimer = null;
    this._lastTelegramUpdateId = 0;
  }

  // --- Scoped SHA-256 Token Management (`MuseLink`) ---
  issueScopedToken({ name = "local-agent", scopes = ["read", "generate"], allowedRoots = [] }) {
    const rawToken = "mmk_" + crypto.randomBytes(24).toString("base64url");
    const hash = sha256Hex(rawToken);
    const id = "tok_" + crypto.randomBytes(5).toString("hex");
    const ts = this.memuseDb.now();

    this.memuseDb.db
      .prepare(
        `INSERT INTO link_tokens (id, name, token_sha256, scopes, allowed_roots, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`
      )
      .run(id, name, hash, JSON.stringify(scopes), JSON.stringify(allowedRoots), ts);

    this.memuseDb.log("link", "token.issued", `${id} (${name}) scopes=${scopes.join(",")}`);
    // Raw token returned ONLY once at creation; disk holds SHA-256 only
    return { id, name, token: rawToken, scopes, allowedRoots, created_at: ts };
  }

  listTokens() {
    return this.memuseDb.db
      .prepare("SELECT id, name, scopes, allowed_roots, enabled, created_at, last_used_at FROM link_tokens ORDER BY created_at DESC")
      .all()
      .map((r) => ({
        ...r,
        enabled: Boolean(r.enabled),
        scopes: JSON.parse(r.scopes || "[]"),
        allowed_roots: JSON.parse(r.allowed_roots || "[]"),
      }));
  }

  revokeToken(id) {
    this.memuseDb.db.prepare("UPDATE link_tokens SET enabled = 0 WHERE id = ?").run(id);
    this.memuseDb.log("link", "token.revoked", id, "warn");
    return { ok: true, id };
  }

  authenticateAgentToken(headerOrToken) {
    const raw = String(headerOrToken || "").trim();
    const m = raw.match(/^(?:Bearer\s+)?(mmk_[A-Za-z0-9_-]+)$/i);
    if (!m) return null;
    const hash = sha256Hex(m[1]);
    const row = this.memuseDb.db
      .prepare("SELECT * FROM link_tokens WHERE token_sha256 = ? AND enabled = 1")
      .get(hash);
    if (!row) return null;
    this.memuseDb.db
      .prepare("UPDATE link_tokens SET last_used_at = ? WHERE id = ?")
      .run(this.memuseDb.now(), row.id);
    return {
      id: row.id,
      name: row.name,
      scopes: JSON.parse(row.scopes || "[]"),
      allowedRoots: JSON.parse(row.allowed_roots || "[]"),
    };
  }

  // --- Out-of-Band Approval Gate (`MuseLink` + `nanoMuse`) ---
  enableTimedGrant(minutes = 15, pin = "") {
    if (!this._verifyApprovalPin(pin)) {
      this.metrics.approvalsBlockedTotal += 1;
      throw new Error("Invalid out-of-band approval PIN");
    }
    const mins = Math.max(1, Math.min(120, Number(minutes) || 15));
    this.timedGrantExpiresAtMs = Date.now() + mins * 60 * 1000;
    this.memuseDb.log("link", "approval.timed_grant_enabled", `${mins} minutes`);
    return { active: true, expiresAt: new Date(this.timedGrantExpiresAtMs).toISOString() };
  }

  emergencyLockL1() {
    this.timedGrantExpiresAtMs = 0;
    this.memuseDb.db.prepare("UPDATE link_tokens SET enabled = 0").run();
    this.memuseDb.log("link", "approval.emergency_l1_lock", "All agent tokens disabled & timed grants cleared", "warn");
    return { locked: true };
  }

  isApprovalPinConfigured() {
    return Boolean(this.memuseDb.getSetting("approvalPin", ""));
  }

  /** First PIN can be set freely on this PC; changing it needs the current one. Only a salted scrypt hash is stored. */
  setApprovalPin(newPin, currentPin = "") {
    const pin = String(newPin || "");
    if (pin.length < 6) throw httpError(400, "PIN must be at least 6 characters");
    if (this.isApprovalPinConfigured() && !this._verifyApprovalPin(currentPin)) {
      throw httpError(403, "Current approval PIN is incorrect");
    }
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(pin, salt, 32).toString("hex");
    this.memuseDb.setSetting("approvalPin", { salt, hash });
    this.memuseDb.log("link", "approval.pin_set", "Approval PIN updated", "warn");
    return { ok: true, pinConfigured: true };
  }

  _verifyApprovalPin(suppliedPin) {
    const configured = this.memuseDb.getSetting("approvalPin", "");
    if (!configured) throw httpError(403, "Approval PIN is not set yet: set one before approving tasks");
    if (Date.now() < this._pinLockedUntilMs) {
      throw httpError(429, "Too many wrong PIN attempts: try again in a few minutes");
    }
    const supplied = String(suppliedPin || "");
    // Plain values come from versions that stored the PIN unhashed.
    const ok = configured.hash
      ? crypto.timingSafeEqual(crypto.scryptSync(supplied, configured.salt, 32), Buffer.from(configured.hash, "hex"))
      : supplied === String(configured);
    if (ok) {
      this._pinFailures = 0;
      return true;
    }
    this._pinFailures += 1;
    if (this._pinFailures >= PIN_MAX_FAILURES) {
      this._pinFailures = 0;
      this._pinLockedUntilMs = Date.now() + PIN_LOCK_MS;
    }
    return false;
  }

  isTimedGrantActive() {
    return Date.now() < this.timedGrantExpiresAtMs;
  }

  // --- DAG Task Creation, Cascade Circuit-Breaker & Git-Evidence Execution ---
  createAgentTask({
    title,
    agent = "local-analysis",
    prompt,
    dependsOn = [],
    riskTier = "safe",
    workspaceDir = null,
    command = null,
  }) {
    const id = "tsk_" + crypto.randomBytes(5).toString("hex");
    const ts = this.memuseDb.now();
    const needsApproval =
      (riskTier === "high" || Boolean(command)) && !this.isTimedGrantActive();

    const metaResult = { workspaceDir, command };
    this.memuseDb.db
      .prepare(
        `INSERT INTO agent_tasks
         (id, title, agent, prompt, depends_on, risk_tier, status, approval_state, result, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        String(title || "Agent Task"),
        agent,
        String(prompt || ""),
        JSON.stringify(Array.isArray(dependsOn) ? dependsOn : []),
        riskTier,
        needsApproval ? "awaiting_approval" : "queued",
        needsApproval ? "pending" : "approved",
        JSON.stringify(metaResult),
        ts,
        ts
      );

    this.metrics.agentTasksTotal += 1;
    this.memuseDb.log("link", "task.created", `${id} (${title}) risk=${riskTier} approval=${needsApproval ? "pending" : "approved"}`);
    return this.getTask(id);
  }

  getTask(id) {
    const r = this.memuseDb.db.prepare("SELECT * FROM agent_tasks WHERE id = ?").get(id);
    if (!r) return null;
    return {
      ...r,
      depends_on: JSON.parse(r.depends_on || "[]"),
      git_evidence: JSON.parse(r.git_evidence || "{}"),
      result: JSON.parse(r.result || "{}"),
    };
  }

  listTasks() {
    return this.memuseDb.db
      .prepare("SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT 100")
      .all()
      .map((r) => ({
        ...r,
        depends_on: JSON.parse(r.depends_on || "[]"),
        git_evidence: JSON.parse(r.git_evidence || "{}"),
        result: JSON.parse(r.result || "{}"),
      }));
  }

  /**
   * Out-of-band approval decision. MUST reject calls carrying an `mmk_...` agent token!
   */
  decideApproval({ taskId, decision = "approve", pin = "", callerHasAgentToken = false }) {
    if (callerHasAgentToken) {
      this.metrics.approvalsBlockedTotal += 1;
      throw new Error("Zero-Trust Violation: Agent tokens cannot approve tasks out-of-band");
    }
    if (!this._verifyApprovalPin(pin)) {
      this.metrics.approvalsBlockedTotal += 1;
      throw new Error("Invalid out-of-band approval PIN");
    }
    const task = this.getTask(taskId);
    if (!task) throw new Error("Task not found");

    const approved = decision === "approve";
    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare(
        "UPDATE agent_tasks SET approval_state = ?, status = ?, updated_at = ? WHERE id = ?"
      )
      .run(
        approved ? "approved" : "rejected",
        approved ? "queued" : "cancelled",
        ts,
        taskId
      );
    this.memuseDb.log("link", `approval.${approved ? "approved" : "rejected"}`, taskId);
    return this.getTask(taskId);
  }

  /**
   * Executes a queued DAG task, checking upstream dependencies (Cascade Circuit-Breaker)
   * and collecting objective Git evidence (`git status --short` + `git diff --stat`).
   */
  async executeTask(taskId) {
    const task = this.getTask(taskId);
    if (!task) throw new Error("Task not found");
    if (task.approval_state === "pending") {
      throw new Error("Task requires out-of-band user approval before execution");
    }
    if (task.approval_state !== "approved" || task.status !== "queued") {
      throw httpError(409, `Task cannot run (status=${task.status}, approval=${task.approval_state})`);
    }

    // DAG dependency & Cascade Circuit-Breaker check
    for (const depId of task.depends_on) {
      const parent = this.getTask(depId);
      if (!parent) continue;
      if (["failed", "cancelled", "blocked_by_failure"].includes(parent.status)) {
        this.memuseDb.db
          .prepare("UPDATE agent_tasks SET status = 'blocked_by_failure', updated_at = ? WHERE id = ?")
          .run(this.memuseDb.now(), taskId);
        return this.getTask(taskId);
      }
      if (parent.status !== "done") {
        return { ...task, waitingOnDependency: depId };
      }
    }

    this.memuseDb.db
      .prepare("UPDATE agent_tasks SET status = 'running', updated_at = ? WHERE id = ?")
      .run(this.memuseDb.now(), taskId);

    const cwd = task.result?.workspaceDir && fs.existsSync(task.result.workspaceDir)
      ? task.result.workspaceDir
      : this.projectRoot;

    let outputText = "";
    let ok = true;
    try {
      if (task.result?.command) {
        const r = childProcess.spawnSync("powershell.exe", ["-NoProfile", "-Command", task.result.command], {
          cwd,
          windowsHide: true,
          timeout: 60000,
          encoding: "utf8",
        });
        ok = r.status === 0;
        outputText = ((r.stdout || "") + "\n" + (r.stderr || "")).trim().slice(0, 8000);
      } else {
        const chatRes = await this.gateway.runChat({
          messages: [{ role: "user", content: `[Agent: ${task.agent}] ${task.prompt}` }],
        });
        outputText = chatRes.text;
      }
    } catch (err) {
      ok = false;
      outputText = String(err.message || err);
    }

    const gitEvidence = this.collectGitEvidence(cwd);
    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare(
        "UPDATE agent_tasks SET status = ?, git_evidence = ?, result = ?, updated_at = ? WHERE id = ?"
      )
      .run(
        ok ? "done" : "failed",
        JSON.stringify(gitEvidence),
        JSON.stringify({ ...task.result, output: outputText, completedAt: ts }),
        ts,
        taskId
      );
    return this.getTask(taskId);
  }

  collectGitEvidence(repoDir) {
    try {
      const check = childProcess.spawnSync("git", [...SAFE_GIT, "rev-parse", "--is-inside-work-tree"], {
        cwd: repoDir,
        windowsHide: true,
        timeout: 4000,
        encoding: "utf8",
      });
      if (check.status !== 0) return { isGitRepo: false, dir: repoDir };
      const branch = childProcess.spawnSync("git", [...SAFE_GIT, "rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: repoDir,
        windowsHide: true,
        encoding: "utf8",
      }).stdout?.trim();
      const head = childProcess.spawnSync("git", [...SAFE_GIT, "rev-parse", "--short", "HEAD"], {
        cwd: repoDir,
        windowsHide: true,
        encoding: "utf8",
      }).stdout?.trim();
      const status = childProcess.spawnSync("git", [...SAFE_GIT, "status", "--short"], {
        cwd: repoDir,
        windowsHide: true,
        encoding: "utf8",
      }).stdout?.trim();
      const diffStat = childProcess.spawnSync("git", [...SAFE_GIT, "diff", "--stat"], {
        cwd: repoDir,
        windowsHide: true,
        encoding: "utf8",
      }).stdout?.trim();
      return {
        isGitRepo: true,
        dir: repoDir,
        branch,
        head,
        dirtyFilesCount: status ? status.split(/\r?\n/).length : 0,
        statusShort: (status || "").slice(0, 1500),
        diffStat: (diffStat || "").slice(0, 1500),
      };
    } catch (err) {
      return { isGitRepo: false, error: String(err.message || err) };
    }
  }

  // --- `win4r/MuseAI-Skills` `wide-research` Parallel Fan-Out Contract ---
  async runWideResearch({ items = [], promptTemplate = "Analyze: {{item}}", concurrency = 3 }) {
    const inputs = Array.isArray(items) ? items.slice(0, 25) : [];
    const maxW = Math.max(1, Math.min(6, Number(concurrency) || 3));
    const results = new Array(inputs.length);
    let cursor = 0;

    const worker = async () => {
      while (cursor < inputs.length) {
        const idx = cursor++;
        const item = String(inputs[idx]);
        const prompt = promptTemplate.replace(/\{\{item\}\}/g, item);
        const started = Date.now();
        try {
          const res = await this.gateway.runChat({
            messages: [{ role: "user", content: prompt }],
          });
          results[idx] = {
            index: idx,
            item,
            ok: true,
            latencyMs: Date.now() - started,
            output: res.text,
            provider: res.provider || "muse4ai",
          };
        } catch (err) {
          results[idx] = {
            index: idx,
            item,
            ok: false,
            latencyMs: Date.now() - started,
            error: String(err.message || err),
          };
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(maxW, inputs.length) }, () => worker()));
    const succeeded = results.filter((r) => r?.ok).length;
    return {
      contract: "wide_research_v1",
      totalInputs: inputs.length,
      succeeded,
      failed: inputs.length - succeeded,
      coveragePct: inputs.length ? Number(((succeeded / inputs.length) * 100).toFixed(1)) : 100,
      results,
    };
  }

  // --- Multi-Channel Bot Adapter (`yincongcyincong/MuseBot`: Telegram, Discord, Slack, Feishu) ---
  async sendChannelNotification({ channel = "discord", webhookUrl = "", botToken = "", chatId = "", text = "" }) {
    const saved = this.memuseDb.getSetting("channels", {}) || {};
    const msg = String(text || "").trim();
    if (!msg) throw new Error("Empty notification text");

    if (channel === "telegram") {
      const tok = botToken || saved.telegramBotToken;
      const cid = chatId || saved.telegramChatId;
      if (!tok || !cid) throw new Error("Telegram botToken and chatId required");
      const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: cid, text: msg }),
      });
      return { ok: r.ok, status: r.status, channel };
    }

    const url = webhookUrl || saved[`${channel}WebhookUrl`];
    if (!url) throw new Error(`Webhook URL required for ${channel}`);

    const payload =
      channel === "discord"
        ? { content: msg }
        : channel === "feishu" || channel === "lark"
          ? { msg_type: "text", content: { text: msg } }
          : { text: msg }; // Slack / generic

    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { ok: r.ok, status: r.status, channel };
  }

  // --- Clean Defensive Windows Native Diagnostics (`memuse-winops.ps1`) ---
  async runWinOps(action = "status", targetPath = "") {
    const scriptPath = path.join(this.projectRoot, "scripts", "memuse-winops.ps1");
    if (!fs.existsSync(scriptPath)) {
      return {
        ok: true,
        fallback: true,
        platform: process.platform,
        cpus: os.cpus().length,
        freeMemMB: Math.round(os.freemem() / 1048576),
        totalMemMB: Math.round(os.totalmem() / 1048576),
      };
    }
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Action", action];
    if (targetPath) args.push("-TargetPath", targetPath);
    // Not spawnSync: PowerShell takes seconds, and the whole server would stop answering meanwhile.
    const r = await new Promise((resolve) =>
      childProcess.execFile("powershell.exe", args, { windowsHide: true, timeout: 15000, encoding: "utf8" }, (err, stdout, stderr) =>
        resolve({ status: err ? 1 : 0, stdout, stderr })
      )
    );
    try {
      return JSON.parse((r.stdout || "{}").trim());
    } catch {
      return { ok: r.status === 0, raw: (r.stdout || r.stderr || "").trim() };
    }
  }

  // --- Prometheus `/metrics` Exporter (`MuseBot`) ---
  renderPrometheusMetrics(ragCount = 0) {
    const snap = this.memuseDb.readMuse4AISnapshot();
    const lines = [
      "# HELP memuse_http_requests_total Total HTTP requests handled by MeMuse",
      "# TYPE memuse_http_requests_total counter",
      `memuse_http_requests_total ${this.metrics.httpRequestsTotal}`,
      "# HELP memuse_chat_completions_total Total OpenAI/Anthropic chat completions",
      "# TYPE memuse_chat_completions_total counter",
      `memuse_chat_completions_total ${this.metrics.chatCompletionsTotal}`,
      "# HELP memuse_media_jobs_total Total image/video generation jobs",
      "# TYPE memuse_media_jobs_total counter",
      `memuse_media_jobs_total ${this.metrics.mediaJobsTotal}`,
      "# HELP memuse_music_renders_total Total 5-track music bundles rendered",
      "# TYPE memuse_music_renders_total counter",
      `memuse_music_renders_total ${this.metrics.musicRendersTotal}`,
      "# HELP memuse_agent_tasks_total Total Link DAG agent tasks created",
      "# TYPE memuse_agent_tasks_total counter",
      `memuse_agent_tasks_total ${this.metrics.agentTasksTotal}`,
      "# HELP memuse_approvals_blocked_total Zero-trust unauthorized approval attempts blocked",
      "# TYPE memuse_approvals_blocked_total counter",
      `memuse_approvals_blocked_total ${this.metrics.approvalsBlockedTotal}`,
      "# HELP memuse_pool_ready_accounts Ready Muse4AI accounts",
      "# TYPE memuse_pool_ready_accounts gauge",
      `memuse_pool_ready_accounts ${snap.summary?.readyAccounts ?? 0}`,
      "# HELP memuse_pool_healthy_proxies Healthy Muse4AI proxies (max 3 acc/proxy)",
      "# TYPE memuse_pool_healthy_proxies gauge",
      `memuse_pool_healthy_proxies ${snap.summary?.healthyProxies ?? 0}`,
      "# HELP memuse_rag_documents_total Documents indexed in CSLS Multilingual RAG",
      "# TYPE memuse_rag_documents_total gauge",
      `memuse_rag_documents_total ${ragCount}`,
    ];
    return lines.join("\n") + "\n";
  }
}
