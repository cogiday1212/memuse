/**
 * MeMuse Native Employees & Tasks Engine (Muse4AI 2.1.1-beta.4 parity).
 *
 * Manages persistent Muse identities (`em_*`) with ProfileFS file scope enforcement,
 * monotonic `V-0001` task codes, `request_id` idempotency, multi-turn replies on the
 * same Muse conversation, and opt-in `autonomous` choice continuation (up to 6 turns).
 */
import crypto from "node:crypto";
import {
  HOME_FILES,
  PROFILE_WRITE_CHUNK,
  checkProfilePath,
  profileGroupOf,
} from "./muse-noise-channel.mjs";

const MAX_AUTONOMOUS_TURNS = 6;
const TERMINAL_TASK_STATES = new Set(["done", "failed", "cancelled"]);

function slugifyHandle(input) {
  const s = String(input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || `emp-${crypto.randomBytes(3).toString("hex")}`;
}

export class MuseEmployeeService {
  constructor(memuseDb, gateway, kameleoBridge) {
    this.memuseDb = memuseDb;
    this.gateway = gateway;
    this.kameleo = kameleoBridge;
    this.waiters = new Map();
    this._initTables();
  }

  _initTables() {
    this.memuseDb.db.exec(`
      CREATE TABLE IF NOT EXISTS muse_employees (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        avatar INTEGER NOT NULL DEFAULT 0,
        account_alias TEXT,
        swap_mode TEXT NOT NULL DEFAULT 'merge',
        auto_swap INTEGER NOT NULL DEFAULT 0,
        last_sync_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS muse_employee_files (
        employee_id TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        grp TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        content_b64 TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (employee_id, rel_path)
      );

      CREATE TABLE IF NOT EXISTS muse_tasks (
        code TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        request_id TEXT,
        employee_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        autonomous INTEGER NOT NULL DEFAULT 0,
        account_alias TEXT,
        conversation_id TEXT,
        current_job_id TEXT,
        turns_json TEXT NOT NULL DEFAULT '[]',
        result_json TEXT,
        error_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_muse_tasks_req ON muse_tasks(request_id);
      CREATE INDEX IF NOT EXISTS idx_muse_tasks_emp ON muse_tasks(employee_id);
    `);
  }

  _notify(code) {
    const set = this.waiters.get(code);
    if (!set) return;
    for (const r of set) {
      try { r(); } catch {}
    }
    this.waiters.delete(code);
  }

  _nextTaskCode() {
    const row = this.memuseDb.db.prepare("SELECT MAX(seq) AS mx FROM muse_tasks").get();
    const seq = Number(row?.mx || 0) + 1;
    return { seq, code: `V-${String(seq).padStart(4, "0")}` };
  }

  _resolveEmployeeRow(ref) {
    const q = String(ref || "").trim();
    if (!q) return null;
    return (
      this.memuseDb.db
        .prepare("SELECT * FROM muse_employees WHERE LOWER(id) = LOWER(?) OR LOWER(handle) = LOWER(?) OR LOWER(name) = LOWER(?) LIMIT 1")
        .get(q, q, q) || null
    );
  }

  _formatEmployee(row) {
    if (!row) return null;
    const counts = this.memuseDb.db
      .prepare(
        `SELECT
          SUM(CASE WHEN status IN ('queued','running','waiting_account') THEN 1 ELSE 0 END) AS open_cnt,
          SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS run_cnt
         FROM muse_tasks WHERE employee_id = ?`
      )
      .get(row.id);
    const fileCnt = this.memuseDb.db
      .prepare("SELECT COUNT(*) AS cnt FROM muse_employee_files WHERE employee_id = ?")
      .get(row.id);
    const running = Number(counts?.run_cnt || 0);
    const open = Number(counts?.open_cnt || 0);
    const status = !row.account_alias ? "needs_account" : running > 0 ? "working" : "idle";
    return {
      id: row.id,
      handle: row.handle,
      name: row.name,
      description: row.description,
      avatar: Number(row.avatar || 0),
      account: row.account_alias || null,
      swap_mode: row.swap_mode || "merge",
      auto_swap: Boolean(row.auto_swap),
      status,
      open_tasks: open,
      running_tasks: running,
      files_count: Number(fileCnt?.cnt || 0),
      last_sync_at: row.last_sync_at || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  _formatTask(row) {
    if (!row) return null;
    const emp = this.memuseDb.db.prepare("SELECT handle, name FROM muse_employees WHERE id = ?").get(row.employee_id);
    return {
      id: row.code,
      code: row.code,
      request_id: row.request_id || null,
      employee_id: row.employee_id,
      employee: emp?.handle || row.employee_id,
      employee_name: emp?.name || null,
      title: row.title,
      status: row.status,
      autonomous: Boolean(row.autonomous),
      account: row.account_alias || null,
      conversation_id: row.conversation_id || null,
      current_job_id: row.current_job_id || null,
      turns: JSON.parse(row.turns_json || "[]"),
      result: row.result_json ? JSON.parse(row.result_json) : null,
      error: row.error_json ? JSON.parse(row.error_json) : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  _getProfileRowByAlias(alias) {
    if (!alias) return null;
    return this.memuseDb.db
      .prepare("SELECT * FROM kameleo_profiles WHERE LOWER(alias) = LOWER(?) OR LOWER(email) = LOWER(?) LIMIT 1")
      .get(alias, alias) || null;
  }

  listEmployees() {
    const rows = this.memuseDb.db.prepare("SELECT * FROM muse_employees ORDER BY created_at ASC").all();
    return { ok: true, employees: rows.map((r) => this._formatEmployee(r)) };
  }

  getEmployee(ref) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) return null;
    return { ok: true, employee: this._formatEmployee(row) };
  }

  createEmployee(body = {}) {
    const name = String(body.name || "").trim().slice(0, 60);
    if (!name) throw new Error("Employee name is required");
    const handle = slugifyHandle(body.handle || name);
    const existing = this.memuseDb.db.prepare("SELECT id FROM muse_employees WHERE LOWER(handle) = LOWER(?)").get(handle);
    if (existing) throw new Error(`Employee handle already exists: ${handle}`);

    let accountAlias = null;
    if (body.account) {
      const prof = this._getProfileRowByAlias(body.account);
      if (!prof) throw new Error(`Account not found: ${body.account}`);
      const taken = this.memuseDb.db
        .prepare("SELECT handle FROM muse_employees WHERE LOWER(account_alias) = LOWER(?)")
        .get(prof.alias);
      if (taken) throw new Error(`Account ${prof.alias} is already assigned to employee @${taken.handle}`);
      accountAlias = prof.alias;
    }

    const id = "em_" + crypto.randomBytes(6).toString("hex");
    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare(
        `INSERT INTO muse_employees
         (id, handle, name, description, avatar, account_alias, swap_mode, auto_swap, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        handle,
        name,
        String(body.description || "").slice(0, 280),
        Number.isInteger(body.avatar) ? body.avatar : 0,
        accountAlias,
        body.swap_mode === "clean" ? "clean" : "merge",
        body.auto_swap ? 1 : 0,
        ts,
        ts
      );
    return { ok: true, employee: this._formatEmployee(this._resolveEmployeeRow(id)) };
  }

  updateEmployee(ref, body = {}) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    const name = body.name !== undefined ? String(body.name).trim().slice(0, 60) : row.name;
    if (!name) throw new Error("Employee name cannot be empty");
    const handle = body.handle !== undefined ? slugifyHandle(body.handle) : row.handle;
    if (handle.toLowerCase() !== row.handle.toLowerCase()) {
      const dup = this.memuseDb.db
        .prepare("SELECT id FROM muse_employees WHERE LOWER(handle) = LOWER(?) AND id != ?")
        .get(handle, row.id);
      if (dup) throw new Error(`Employee handle already exists: ${handle}`);
    }
    this.memuseDb.db
      .prepare(
        `UPDATE muse_employees
         SET name = ?, handle = ?, description = ?, avatar = ?, swap_mode = ?, auto_swap = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        name,
        handle,
        body.description !== undefined ? String(body.description).slice(0, 280) : row.description,
        Number.isInteger(body.avatar) ? body.avatar : row.avatar,
        body.swap_mode === "clean" ? "clean" : body.swap_mode === "merge" ? "merge" : row.swap_mode,
        body.auto_swap !== undefined ? (body.auto_swap ? 1 : 0) : row.auto_swap,
        this.memuseDb.now(),
        row.id
      );
    return { ok: true, employee: this._formatEmployee(this._resolveEmployeeRow(row.id)) };
  }

  setAccount(ref, account, mode = null) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    let newAlias = null;
    if (account !== null && account !== undefined && String(account).trim() !== "") {
      const prof = this._getProfileRowByAlias(account);
      if (!prof) throw new Error(`Account not found: ${account}`);
      const taken = this.memuseDb.db
        .prepare("SELECT handle FROM muse_employees WHERE LOWER(account_alias) = LOWER(?) AND id != ?")
        .get(prof.alias, row.id);
      if (taken) throw new Error(`Account ${prof.alias} is already assigned to employee @${taken.handle}`);
      newAlias = prof.alias;
    }
    this.memuseDb.db
      .prepare("UPDATE muse_employees SET account_alias = ?, swap_mode = ?, updated_at = ? WHERE id = ?")
      .run(newAlias, mode === "clean" || mode === "merge" ? mode : row.swap_mode, this.memuseDb.now(), row.id);
    return { ok: true, employee: this._formatEmployee(this._resolveEmployeeRow(row.id)) };
  }

  deleteEmployee(ref, { confirm_name = "" } = {}) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    if (String(confirm_name || "").trim() !== row.name) {
      throw new Error(`confirm_name must exactly match "${row.name}"`);
    }
    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare("UPDATE muse_tasks SET status = 'cancelled', updated_at = ? WHERE employee_id = ? AND status IN ('queued','running','waiting_account')")
      .run(ts, row.id);
    this.memuseDb.db.prepare("DELETE FROM muse_employee_files WHERE employee_id = ?").run(row.id);
    this.memuseDb.db.prepare("DELETE FROM muse_employees WHERE id = ?").run(row.id);
    return { ok: true, deleted: row.id, handle: row.handle };
  }

  listEmployeeFiles(ref) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    const files = this.memuseDb.db
      .prepare("SELECT rel_path AS path, grp, bytes, sha256, updated_at FROM muse_employee_files WHERE employee_id = ? ORDER BY rel_path ASC")
      .all(row.id);
    return { ok: true, employee: row.handle, files };
  }

  readEmployeeFile(ref, relPath) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    const check = checkProfilePath("read", relPath);
    if (!check.ok) throw new Error(check.reason);
    const f = this.memuseDb.db
      .prepare("SELECT * FROM muse_employee_files WHERE employee_id = ? AND rel_path = ?")
      .get(row.id, check.path);
    if (!f) return null;
    const buf = Buffer.from(f.content_b64, "base64");
    const isText = buf.length <= 256 * 1024 && !buf.includes(0);
    return {
      ok: true,
      employee: row.handle,
      path: f.rel_path,
      grp: f.grp,
      bytes: f.bytes,
      sha256: f.sha256,
      ...(isText ? { text: buf.toString("utf8") } : { base64: f.content_b64 }),
      updated_at: f.updated_at,
    };
  }

  async writeEmployeeFile(ref, relPath, { text = undefined, base64 = undefined } = {}) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    const check = checkProfilePath("write", relPath);
    if (!check.ok) throw new Error(check.reason);
    let buf;
    if (typeof base64 === "string") buf = Buffer.from(base64, "base64");
    else if (typeof text === "string") buf = Buffer.from(text, "utf8");
    else throw new Error("Provide text or base64");
    if (buf.length > 4 * 1024 * 1024) throw new Error("Profile file exceeds 4 MiB limit");

    let syncedRemote = false;
    if (row.account_alias && this.kameleo?.noiseManager?.pfs) {
      const prof = this._getProfileRowByAlias(row.account_alias);
      if (prof) {
        for (let off = 0; off < Math.max(1, buf.length); off += PROFILE_WRITE_CHUNK) {
          const piece = buf.subarray(off, Math.min(buf.length, off + PROFILE_WRITE_CHUNK));
          const wr = await this.kameleo.noiseManager.pfs(prof, "write", {
            path: check.path,
            b64: piece.toString("base64"),
            append: off > 0,
            makeParent: off === 0 && check.path.includes("/"),
          });
          if (!wr?.ok) throw new Error(`Remote ProfileFS write failed: ${wr?.message || wr?.code}`);
        }
        syncedRemote = true;
      }
    }

    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare(
        `INSERT INTO muse_employee_files (employee_id, rel_path, grp, bytes, sha256, content_b64, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(employee_id, rel_path) DO UPDATE SET grp = excluded.grp, bytes = excluded.bytes, sha256 = excluded.sha256, content_b64 = excluded.content_b64, updated_at = excluded.updated_at`
      )
      .run(row.id, check.path, profileGroupOf(check.path), buf.length, sha256, buf.toString("base64"), ts);

    return { ok: true, employee: row.handle, path: check.path, bytes: buf.length, sha256, synced_remote: syncedRemote };
  }

  async syncEmployeeFiles(ref) {
    const row = this._resolveEmployeeRow(ref);
    if (!row) throw new Error(`Employee not found: ${ref}`);
    if (!row.account_alias) throw new Error(`Employee @${row.handle} has no account attached`);
    const prof = this._getProfileRowByAlias(row.account_alias);
    if (!prof || !this.kameleo?.noiseManager?.pfs) throw new Error(`ProfileFS unavailable for ${row.account_alias}`);

    const candidates = [...HOME_FILES];
    for (const rootDir of ["memory", "workspace/custom-skills", "config"]) {
      const lr = await this.kameleo.noiseManager.pfs(prof, "list", { path: rootDir });
      if (!lr?.ok || !Array.isArray(lr.entries)) continue;
      for (const e of lr.entries) {
        if (e.kind === "file") {
          const rp = `${rootDir}/${e.name}`;
          if (checkProfilePath("read", rp).ok) candidates.push(rp);
        }
      }
    }

    let changed = 0;
    const ts = this.memuseDb.now();
    for (const rp of candidates) {
      const rd = await this.kameleo.noiseManager.pfsReadRaw(prof, rp);
      if (!rd?.ok || !rd.buffer) continue;
      const sha256 = crypto.createHash("sha256").update(rd.buffer).digest("hex");
      const prev = this.memuseDb.db
        .prepare("SELECT sha256 FROM muse_employee_files WHERE employee_id = ? AND rel_path = ?")
        .get(row.id, rp);
      if (prev?.sha256 === sha256) continue;
      this.memuseDb.db
        .prepare(
          `INSERT INTO muse_employee_files (employee_id, rel_path, grp, bytes, sha256, content_b64, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(employee_id, rel_path) DO UPDATE SET grp = excluded.grp, bytes = excluded.bytes, sha256 = excluded.sha256, content_b64 = excluded.content_b64, updated_at = excluded.updated_at`
        )
        .run(row.id, rp, profileGroupOf(rp), rd.buffer.length, sha256, rd.buffer.toString("base64"), ts);
      changed += 1;
    }
    this.memuseDb.db.prepare("UPDATE muse_employees SET last_sync_at = ?, updated_at = ? WHERE id = ?").run(ts, ts, row.id);
    return { ok: true, employee: row.handle, checked: candidates.length, changed, synced_at: ts };
  }

  async createTask(body = {}, { headerIdempotencyKey = "" } = {}) {
    const reqId = String(body.request_id || body.idempotency_key || headerIdempotencyKey || "").trim();
    if (reqId) {
      const existing = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE request_id = ? LIMIT 1").get(reqId);
      if (existing) return { ok: true, deduped: true, task: this._formatTask(existing) };
    }
    const emp = this._resolveEmployeeRow(body.employee);
    if (!emp) throw new Error(`Employee not found: ${body.employee}`);
    const prompt = String(body.prompt || "").trim();
    if (!prompt || prompt.length > 32000) throw new Error("prompt must be 1–32,000 characters");

    const { seq, code } = this._nextTaskCode();
    const title = String(body.title || prompt.slice(0, 80)).trim().slice(0, 120);
    const ts = this.memuseDb.now();
    const turns = [{ role: "user", text: prompt, at: ts }];

    this.memuseDb.db
      .prepare(
        `INSERT INTO muse_tasks
         (code, seq, request_id, employee_id, title, status, autonomous, account_alias, conversation_id, current_job_id, turns_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`
      )
      .run(
        code,
        seq,
        reqId || null,
        emp.id,
        title,
        emp.account_alias ? "running" : "waiting_account",
        body.autonomous ? 1 : 0,
        emp.account_alias || null,
        JSON.stringify(turns),
        ts,
        ts
      );

    if (emp.account_alias) {
      this._runTaskTurnAsync({ code, emp, prompt, conversationId: null });
    }
    return { ok: true, task: this._formatTask(this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE code = ?").get(code)) };
  }

  _runTaskTurnAsync({ code, emp, prompt, conversationId }) {
    (async () => {
      let curConv = conversationId || null;
      let curPrompt = prompt;
      for (let hop = 0; hop < MAX_AUTONOMOUS_TURNS; hop++) {
        const curTask = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE code = ?").get(code);
        if (!curTask || curTask.status === "cancelled") return;
        let sub;
        try {
          sub = await this.gateway.createMuseJob({
            kind: "chat",
            prompt: curPrompt,
            account: curTask.account_alias || emp.account_alias || "auto",
            conversation_id: curConv,
            request_id: `${code}-t${hop + 1}-${crypto.randomBytes(2).toString("hex")}`,
          });
        } catch (err) {
          this.memuseDb.db
            .prepare("UPDATE muse_tasks SET status = 'failed', error_json = ?, updated_at = ? WHERE code = ? AND status != 'cancelled'")
            .run(JSON.stringify({ code: "SUBMIT_FAILED", message: String(err.message || err) }), this.memuseDb.now(), code);
          this._notify(code);
          return;
        }
        const job = sub.jobs?.[0];
        if (!job?.id) {
          this.memuseDb.db
            .prepare("UPDATE muse_tasks SET status = 'failed', error_json = ?, updated_at = ? WHERE code = ? AND status != 'cancelled'")
            .run(JSON.stringify({ code: "NO_JOB", message: "No job created" }), this.memuseDb.now(), code);
          this._notify(code);
          return;
        }

        this.memuseDb.db
          .prepare("UPDATE muse_tasks SET current_job_id = ?, updated_at = ? WHERE code = ? AND status != 'cancelled'")
          .run(job.id, this.memuseDb.now(), code);
        this._notify(code);

        const finished = await this.gateway._waitLocalMuseJobUntilDone(job.id, 1200);
        const checkAfter = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE code = ?").get(code);
        if (!checkAfter || checkAfter.status === "cancelled") return;

        if (finished?.conversation_id) curConv = finished.conversation_id;
        const turns = JSON.parse(checkAfter.turns_json || "[]");
        if (finished?.status !== "succeeded") {
          this.memuseDb.db
            .prepare("UPDATE muse_tasks SET status = 'failed', conversation_id = COALESCE(?, conversation_id), error_json = ?, updated_at = ? WHERE code = ? AND status != 'cancelled'")
            .run(curConv, JSON.stringify(finished?.error || { code: "FAILED", message: `status=${finished?.status}` }), this.memuseDb.now(), code);
          this._notify(code);
          return;
        }

        const resObj = {
          text: finished.result?.text || "",
          files: finished.outputs || [],
          choices: finished.result?.choices || [],
        };
        turns.push({ role: "assistant", text: resObj.text, files: resObj.files, choices: resObj.choices, at: this.memuseDb.now() });

        const nextOpt = checkAfter.autonomous && resObj.choices?.[0]?.options?.[0];
        if (nextOpt && hop + 1 < MAX_AUTONOMOUS_TURNS) {
          turns.push({ role: "user", text: nextOpt, auto: true, at: this.memuseDb.now() });
          this.memuseDb.db
            .prepare("UPDATE muse_tasks SET conversation_id = ?, turns_json = ?, result_json = ?, updated_at = ? WHERE code = ?")
            .run(curConv, JSON.stringify(turns), JSON.stringify(resObj), this.memuseDb.now(), code);
          this._notify(code);
          curPrompt = nextOpt;
          continue;
        }

        this.memuseDb.db
          .prepare("UPDATE muse_tasks SET status = 'done', conversation_id = ?, turns_json = ?, result_json = ?, error_json = NULL, updated_at = ? WHERE code = ? AND status != 'cancelled'")
          .run(curConv, JSON.stringify(turns), JSON.stringify(resObj), this.memuseDb.now(), code);
        this._notify(code);
        return;
      }
    })();
  }

  getTask(code) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE UPPER(code) = UPPER(?)").get(String(code || "").trim());
    return row ? { ok: true, task: this._formatTask(row) } : null;
  }

  async waitTask(code, timeoutSec = 50) {
    const getRow = () => this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE UPPER(code) = UPPER(?)").get(String(code || "").trim());
    let row = getRow();
    if (!row) return null;
    const maxMs = Math.max(0, Math.min(120, Number(timeoutSec) || 50)) * 1000;
    const deadline = Date.now() + maxMs;
    while (maxMs > 0 && Date.now() < deadline && !TERMINAL_TASK_STATES.has(row.status)) {
      const rem = Math.max(200, Math.min(2500, deadline - Date.now()));
      await new Promise((resolve) => {
        if (!this.waiters.has(row.code)) this.waiters.set(row.code, new Set());
        const set = this.waiters.get(row.code);
        let timer = null;
        const done = () => { clearTimeout(timer); set.delete(done); resolve(); };
        set.add(done);
        timer = setTimeout(done, rem);
      });
      row = getRow();
      if (!row) return null;
    }
    return { ok: true, task: this._formatTask(row) };
  }

  listTasks({ employee = "", status = "", before = "", limit = 30 } = {}) {
    const cap = Math.max(1, Math.min(100, Number(limit) || 30));
    const where = [];
    const params = [];
    if (employee) {
      const emp = this._resolveEmployeeRow(employee);
      if (!emp) return { ok: true, tasks: [] };
      where.push("employee_id = ?");
      params.push(emp.id);
    }
    if (status) {
      where.push("status = ?");
      params.push(status);
    }
    if (before) {
      const br = this.memuseDb.db.prepare("SELECT seq FROM muse_tasks WHERE UPPER(code) = UPPER(?)").get(before);
      if (br) {
        where.push("seq < ?");
        params.push(br.seq);
      }
    }
    params.push(cap);
    const sql = `SELECT * FROM muse_tasks ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq DESC LIMIT ?`;
    const rows = this.memuseDb.db.prepare(sql).all(...params);
    return { ok: true, tasks: rows.map((r) => this._formatTask(r)) };
  }

  replyTask(code, message) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE UPPER(code) = UPPER(?)").get(String(code || "").trim());
    if (!row) throw new Error(`Task not found: ${code}`);
    if (row.status !== "done") throw new Error(`Task ${row.code} is ${row.status}; only done tasks accept replies`);
    const msg = String(message || "").trim();
    if (!msg) throw new Error("message is required");
    const emp = this._resolveEmployeeRow(row.employee_id);
    if (!emp?.account_alias) throw new Error("Employee has no attached account");
    const turns = JSON.parse(row.turns_json || "[]");
    turns.push({ role: "user", text: msg, at: this.memuseDb.now() });
    this.memuseDb.db
      .prepare("UPDATE muse_tasks SET status = 'running', turns_json = ?, updated_at = ? WHERE code = ?")
      .run(JSON.stringify(turns), this.memuseDb.now(), row.code);
    this._runTaskTurnAsync({ code: row.code, emp, prompt: msg, conversationId: row.conversation_id });
    return { ok: true, task: this._formatTask(this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE code = ?").get(row.code)) };
  }

  cancelTask(code) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE UPPER(code) = UPPER(?)").get(String(code || "").trim());
    if (!row) throw new Error(`Task not found: ${code}`);
    if (!TERMINAL_TASK_STATES.has(row.status)) {
      if (row.current_job_id) {
        try { this.gateway.cancelMuseJob(row.current_job_id); } catch {}
      }
      this.memuseDb.db
        .prepare("UPDATE muse_tasks SET status = 'cancelled', updated_at = ? WHERE code = ?")
        .run(this.memuseDb.now(), row.code);
      this._notify(row.code);
    }
    return { ok: true, task: this._formatTask(this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE code = ?").get(row.code)) };
  }

  rerunTask(code) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE UPPER(code) = UPPER(?)").get(String(code || "").trim());
    if (!row) throw new Error(`Task not found: ${code}`);
    if (row.status !== "failed" && row.status !== "cancelled") {
      throw new Error(`Only failed or cancelled tasks can be rerun (current: ${row.status})`);
    }
    const emp = this._resolveEmployeeRow(row.employee_id);
    if (!emp?.account_alias) throw new Error("Employee has no attached account");
    const turns = JSON.parse(row.turns_json || "[]");
    const lastUser = [...turns].reverse().find((t) => t.role === "user");
    if (!lastUser?.text) throw new Error("No user prompt found to rerun");
    this.memuseDb.db
      .prepare("UPDATE muse_tasks SET status = 'running', error_json = NULL, updated_at = ? WHERE code = ?")
      .run(this.memuseDb.now(), row.code);
    this._runTaskTurnAsync({ code: row.code, emp, prompt: lastUser.text, conversationId: row.conversation_id });
    return { ok: true, task: this._formatTask(this.memuseDb.db.prepare("SELECT * FROM muse_tasks WHERE code = ?").get(row.code)) };
  }
}
