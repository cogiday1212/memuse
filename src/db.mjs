/**
 * MeMuse Unified SQLite WAL Core, Cascading Memory/Forget Engine, Goals Tracker,
 * Secret-Redacting Audit Logger, and Zero-Lock Muse4AI Live Reader.
 *
 * Integrates & upgrades:
 * - nano-muse/nanoMuse (persistent agent persona, episodic memory, irreversible-action guard)
 * - win4r/MuseAI-Skills (goals domain lifecycle, cascading `forget` across derived artifacts, self-awareness)
 * - yincongcyincong/MuseBot (auto-compressing chat history, cron tasks, secret-redacting logger)
 * - Muse4AI Team Edition v2.0 (read-only live telemetry of accounts, <=3/proxy load, quotas, employees)
 */
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SECRET_PATTERNS = [
  /\b(msk_[A-Za-z0-9_-]{12,})\b/g,
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(mmk_[A-Za-z0-9_-]{16,})\b/g,
  /\b(\d{8,11}:[A-Za-z0-9_-]{30,})\b/g, // Telegram bot token
  /(Authorization:\s*Bearer\s+)[^\s"']+/gi,
  /(SAPISID|__Secure-1PSID|__Secure-3PSID)=[^;\s"']+/gi,
];

export function redactSecrets(input) {
  let text = typeof input === "string" ? input : JSON.stringify(input ?? "");
  for (const re of SECRET_PATTERNS) {
    text = text.replace(re, (_m, prefix) =>
      prefix && prefix.toLowerCase().startsWith("authorization")
        ? `${prefix}[REDACTED]`
        : "[REDACTED]"
    );
  }
  return text;
}

export class MeMuseDB {
  constructor(dataDir) {
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, "memuse.sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 15000;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this._initSchema();
  }

  _initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'user',
        importance INTEGER NOT NULL DEFAULT 3,
        tags TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        domain TEXT NOT NULL,
        title TEXT NOT NULL,
        commitment TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        progress INTEGER NOT NULL DEFAULT 0,
        milestones TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL DEFAULT 'web',
        persona TEXT NOT NULL DEFAULT 'MeMuse',
        summary TEXT NOT NULL DEFAULT '',
        turn_count INTEGER NOT NULL DEFAULT 0,
        muse_conversation_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        meta TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rag_docs (
        id TEXT PRIMARY KEY,
        collection TEXT NOT NULL DEFAULT 'default',
        title TEXT NOT NULL,
        lang TEXT NOT NULL DEFAULT 'auto',
        content TEXT NOT NULL,
        vec_json TEXT NOT NULL,
        meta TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS link_tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_sha256 TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL DEFAULT '["read","generate"]',
        allowed_roots TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );

      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        agent TEXT NOT NULL DEFAULT 'local',
        prompt TEXT NOT NULL,
        depends_on TEXT NOT NULL DEFAULT '[]',
        risk_tier TEXT NOT NULL DEFAULT 'safe',
        status TEXT NOT NULL DEFAULT 'queued',
        approval_state TEXT NOT NULL DEFAULT 'not_required',
        worktree_path TEXT,
        git_evidence TEXT NOT NULL DEFAULT '{}',
        result TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cron_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        interval_sec INTEGER NOT NULL,
        action_kind TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_status TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        level TEXT NOT NULL,
        module TEXT NOT NULL,
        event TEXT NOT NULL,
        detail TEXT NOT NULL
      );
    `);

    // Seed default persona if empty
    if (!this.getSetting("persona")) {
      this.setSetting("persona", {
        name: "MeMuse",
        role: "Unified Creative, Agentic & Quant Studio",
        askBeforeIrreversible: true,
        maxAccountsPerProxy: 3,
        autoCompressTurns: 16,
      });
    }
  }

  now() {
    return new Date().toISOString();
  }

  log(moduleName, event, detail = "", level = "info") {
    const clean = redactSecrets(detail);
    this.db
      .prepare(
        "INSERT INTO audit_logs (ts, level, module, event, detail) VALUES (?, ?, ?, ?, ?)"
      )
      .run(this.now(), level, moduleName, event, clean.slice(0, 4000));
  }

  getLogs(limit = 80) {
    return this.db
      .prepare(
        "SELECT id, ts, level, module, event, detail FROM audit_logs ORDER BY id DESC LIMIT ?"
      )
      .all(Math.max(1, Math.min(500, Number(limit) || 80)));
  }

  getSetting(key, fallback = null) {
    const row = this.db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value);
    } catch {
      return row.value;
    }
  }

  setSetting(key, value) {
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), ts);
    return value;
  }

  // --- Episodic Memory + MuseAI-Skills Cascading `forget` ---
  addMemory({ topic, content, source = "user", importance = 3, tags = [] }) {
    const id = "mem_" + crypto.randomBytes(6).toString("hex");
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO memories (id, topic, content, source, importance, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        String(topic || "general").trim(),
        redactSecrets(String(content || "").trim()),
        source,
        Math.max(1, Math.min(5, Number(importance) || 3)),
        JSON.stringify(Array.isArray(tags) ? tags : []),
        ts,
        ts
      );
    this.log("memory", "memory.added", `${id} (${topic})`);
    return { id, topic, content, source, importance, tags, created_at: ts };
  }

  listMemories(query = "") {
    const rows = this.db
      .prepare("SELECT * FROM memories ORDER BY importance DESC, updated_at DESC")
      .all();
    const q = String(query || "").trim().toLowerCase();
    return rows
      .map((r) => ({ ...r, tags: JSON.parse(r.tags || "[]") }))
      .filter(
        (r) =>
          !q ||
          r.topic.toLowerCase().includes(q) ||
          r.content.toLowerCase().includes(q) ||
          r.tags.some((t) => String(t).toLowerCase().includes(q))
      );
  }

  /**
   * Implements `win4r/MuseAI-Skills` `forget` contract:
   * Purges matching memories AND cascades across derived conversation summaries,
   * messages, RAG chunks, and recurring cron jobs that might re-inject the forgotten fact.
   */
  cascadingForget(keyword) {
    const needle = String(keyword || "").trim();
    if (!needle || needle.length < 2) {
      throw new Error("Forget keyword must be at least 2 characters");
    }
    const like = `%${needle}%`;
    const memDel = this.db
      .prepare("DELETE FROM memories WHERE topic LIKE ? OR content LIKE ? OR tags LIKE ?")
      .run(like, like, like).changes;
    const msgDel = this.db
      .prepare("DELETE FROM messages WHERE content LIKE ?")
      .run(like).changes;
    const ragDel = this.db
      .prepare("DELETE FROM rag_docs WHERE title LIKE ? OR content LIKE ?")
      .run(like, like).changes;
    const cronPaused = this.db
      .prepare("UPDATE cron_jobs SET enabled = 0 WHERE name LIKE ? OR payload LIKE ?")
      .run(like, like).changes;
    const convScrubbed = this.db
      .prepare("UPDATE conversations SET summary = '' WHERE summary LIKE ?")
      .run(like).changes;

    const report = {
      keyword: needle,
      memories_purged: Number(memDel),
      messages_purged: Number(msgDel),
      rag_docs_purged: Number(ragDel),
      cron_jobs_disabled: Number(cronPaused),
      summaries_scrubbed: Number(convScrubbed),
    };
    this.log("memory", "memory.cascading_forget", report);
    return report;
  }

  // --- Goals Engine (`win4r/MuseAI-Skills` `goals`) ---
  upsertGoal({ id, domain = "work", title, commitment = "", status = "active", progress = 0, milestones = [] }) {
    const gid = id || "goal_" + crypto.randomBytes(5).toString("hex");
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO goals (id, domain, title, commitment, status, progress, milestones, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           domain = excluded.domain,
           title = excluded.title,
           commitment = excluded.commitment,
           status = excluded.status,
           progress = excluded.progress,
           milestones = excluded.milestones,
           updated_at = excluded.updated_at`
      )
      .run(
        gid,
        domain,
        String(title || "Untitled Goal"),
        commitment,
        status,
        Math.max(0, Math.min(100, Number(progress) || 0)),
        JSON.stringify(milestones),
        ts,
        ts
      );
    return this.listGoals().find((g) => g.id === gid);
  }

  listGoals() {
    return this.db
      .prepare("SELECT * FROM goals ORDER BY updated_at DESC")
      .all()
      .map((g) => ({ ...g, milestones: JSON.parse(g.milestones || "[]") }));
  }

  // --- Auto-Compressing Conversation Store (`MuseBot` long-term memory compression) ---
  appendMessage(conversationId, role, content, channel = "web", meta = {}) {
    const cid = conversationId || "conv_" + crypto.randomBytes(6).toString("hex");
    const ts = this.now();
    const existing = this.db
      .prepare("SELECT * FROM conversations WHERE id = ?")
      .get(cid);
    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO conversations (id, channel, persona, summary, turn_count, created_at, updated_at)
           VALUES (?, ?, 'MeMuse', '', 0, ?, ?)`
        )
        .run(cid, channel, ts, ts);
    }
    const mid = "msg_" + crypto.randomBytes(6).toString("hex");
    this.db
      .prepare(
        "INSERT INTO messages (id, conversation_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(cid ? mid : mid, cid, role, redactSecrets(String(content)), JSON.stringify(meta), ts);

    const countRow = this.db
      .prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?")
      .get(cid);
    const total = Number(countRow?.c || 0);
    this.db
      .prepare("UPDATE conversations SET turn_count = ?, updated_at = ? WHERE id = ?")
      .run(total, ts, cid);

    // Auto-compress oldest turns if > 16 messages
    if (total > 16) {
      const oldest = this.db
        .prepare(
          "SELECT id, role, content FROM messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 8"
        )
        .all(cid);
      if (oldest.length >= 6) {
        const prev = this.db
          .prepare("SELECT summary FROM conversations WHERE id = ?")
          .get(cid)?.summary || "";
        const digest = oldest
          .map((m) => `[${m.role}] ${m.content.replace(/\s+/g, " ").slice(0, 110)}`)
          .join(" | ");
        const mergedSummary = [prev, digest].filter(Boolean).join(" || ").slice(-2000);
        const delStmt = this.db.prepare("DELETE FROM messages WHERE id = ?");
        for (const m of oldest) delStmt.run(m.id);
        const newTotal = Number(
          this.db
            .prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?")
            .get(cid)?.c || 0
        );
        this.db
          .prepare("UPDATE conversations SET summary = ?, turn_count = ? WHERE id = ?")
          .run(mergedSummary, newTotal, cid);
      }
    }
    return { conversation_id: cid, message_id: mid };
  }

  getConversationContext(conversationId) {
    const conv = this.db
      .prepare("SELECT * FROM conversations WHERE id = ?")
      .get(conversationId);
    if (!conv) return null;
    const messages = this.db
      .prepare(
        "SELECT id, role, content, meta, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC"
      )
      .all(conversationId)
      .map((m) => ({ ...m, meta: JSON.parse(m.meta || "{}") }));
    return { ...conv, messages };
  }

  // --- Read-Only Muse4AI Live Pool Snapshot (Zero Lock Contention) ---
  readMuse4AISnapshot() {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const sqlitePath = path.join(appData, "MuseStudio", "data", "muse.sqlite");
    if (!fs.existsSync(sqlitePath)) {
      return { available: false, sqlitePath, accounts: [], proxies: [], employees: [], settings: {} };
    }
    let ro = null;
    try {
      ro = new DatabaseSync(sqlitePath, { readOnly: true });
      const settingsRows = ro.prepare("SELECT key, value FROM settings").all();
      const settings = {};
      for (const r of settingsRows) {
        if (!/key|secret|token/i.test(r.key)) {
          try {
            settings[r.key] = JSON.parse(r.value);
          } catch {
            settings[r.key] = r.value;
          }
        }
      }

      const accCols = ro.prepare("PRAGMA table_info(accounts)").all().map((c) => c.name);
      const prxCols = ro.prepare("PRAGMA table_info(proxies)").all().map((c) => c.name);
      const accountsRaw = ro.prepare("SELECT * FROM accounts").all();
      const proxiesRaw = ro.prepare("SELECT * FROM proxies").all();
      let employeesRaw = [];
      try {
        const empCols = ro.prepare("PRAGMA table_info(employees)").all().map((c) => c.name);
        const hasAccountCol = empCols.includes("account_id");
        const hasStatusCol = empCols.includes("status");
        const selectSql = hasStatusCol
          ? "SELECT id, handle, name, description, status FROM employees"
          : hasAccountCol
            ? "SELECT id, handle, name, description, account_id FROM employees"
            : "SELECT id, handle, name, description FROM employees";
        employeesRaw = ro.prepare(selectSql).all().map((e) => ({
          id: e.id,
          handle: e.handle,
          name: e.name,
          description: e.description,
          accountId: e.account_id ?? null,
          status: e.status || (e.account_id ? "ready" : "needs_account"),
        }));
      } catch {
        employeesRaw = [];
      }

      // Normalize proxy load (enforcing <= 3 accounts per proxy visibility)
      const loadByProxy = new Map();
      const accounts = accountsRaw.map((a) => {
        const pid = a.proxy_id ?? a.proxyId ?? null;
        if (pid) loadByProxy.set(pid, (loadByProxy.get(pid) || 0) + 1);
        let quota = null;
        for (const qk of ["quota", "quota_json", "usage_json"]) {
          if (accCols.includes(qk) && a[qk]) {
            try {
              quota = typeof a[qk] === "string" ? JSON.parse(a[qk]) : a[qk];
              break;
            } catch {
              quota = null;
            }
          }
        }
        let recentFails = 0;
        if (a.fail_times) {
          try {
            const arr = typeof a.fail_times === "string" ? JSON.parse(a.fail_times) : a.fail_times;
            if (Array.isArray(arr)) {
              const cutoff = Date.now() - 6 * 3600 * 1000;
              recentFails = arr.filter((t) => Number(t) > cutoff).length;
            }
          } catch {}
        }
        const stateStr = String(a.state || a.status || "unknown");
        return {
          id: a.id,
          alias: a.alias || a.name || a.email || String(a.id).slice(0, 8),
          state: stateStr,
          proxyId: pid,
          todayCount: Number(a.today_count ?? 0) || 0,
          recentFails,
          lastUsedAt: a.last_active_at ?? a.last_used_at ?? a.updated_at ?? null,
          paused: stateStr === "paused" || Boolean(a.paused),
          quota,
        };
      });

      const proxies = proxiesRaw
        .filter((p) => !(p.host === "127.0.0.1" && Number(p.port) === 9))
        .map((p) => {
          const assigned = loadByProxy.get(p.id) || 0;
          const status = p.health || p.status || (p.ok || p.last_check_ok ? "healthy" : "untested");
          return {
            id: p.id,
            label: p.label ? `${p.label} (${p.host}:${p.port})` : `${p.host || p.server || "proxy"}:${p.port || ""}`,
            protocol: p.scheme || p.protocol || "http",
            status,
            country: p.country || null,
            latencyMs: Number(p.latency_ms ?? p.latencyMs ?? p.rtt_ms ?? 0) || null,
            assignedCount: assigned,
            maxSlots: 3,
            remainingSlots: Math.max(0, 3 - assigned),
            overloaded: assigned > 3,
            prxColsCount: prxCols.length,
          };
        });

      const healthyProxies = proxies.filter((p) =>
        /^(healthy|ok)$/i.test(String(p.status))
      );
      const totalCapacityAt3 = healthyProxies.length * 3;
      const readyAccounts = accounts.filter(
        (a) => /^(ready|idle|ok|active)$/i.test(String(a.state)) && !a.paused
      );

      return {
        available: true,
        sqlitePath,
        settings,
        summary: {
          totalAccounts: accounts.length,
          readyAccounts: readyAccounts.length,
          totalProxies: proxies.length,
          healthyProxies: healthyProxies.length,
          hardMaxPerProxy: 3,
          maxAccountCapacity: totalCapacityAt3,
          remainingProxySlots: healthyProxies.reduce((s, p) => s + p.remainingSlots, 0),
          overloadedProxies: proxies.filter((p) => p.overloaded).length,
          employeesCount: employeesRaw.length,
        },
        accounts,
        proxies,
        employees: employeesRaw,
      };
    } catch (err) {
      return { available: false, sqlitePath, error: String(err.message || err), accounts: [], proxies: [], employees: [] };
    } finally {
      try {
        ro?.close();
      } catch {}
    }
  }
}
