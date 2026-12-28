/**
 * MeMuse 171-Port Multi-Country Proxy Pool, Zero-Popup Local Auth-Forwarding HTTP/CONNECT Tunnel,
 * and Persistent Multi-Account Chrome Login Engine (`HARD_MAX_ACCOUNTS_PER_PROXY = 3`).
 *
 * Solves:
 * - Replaces global Brave VPN toggling when logging into or running multiple Muse accounts.
 * - Eliminates Chrome's Basic-Auth proxy password popup by running a lightweight per-port
 *   `127.0.0.1:<localPort>` HTTP + HTTPS/WSS `CONNECT` tunnel that injects `Proxy-Authorization`
 *   upstream to user-configured HTTP/SOCKS5 proxy ports (optional sticky session tags).
 * - Enforces `max 3 accounts / 1 proxy port` (`0 -> 1 -> 2 -> 3` least-loaded balancing),
 *   supports filtering by country (`US`, `GB`, `FR`, `SG`, `JP`, `DE`, `VN`, `KR`, `AU`, `HK`, ...),
 *   and binds each `.muse-profile-<alias>` permanently to its assigned proxy port.
 * - Works seamlessly with real `chrome.exe` / `msedge.exe`, `Muse-Chat-MCP`, `lan-muse.mjs`, and `Muse4AI`.
 */
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { discoverSystemBrowser } from "./native-browser-engine.mjs";

export const HARD_MAX_PROFILES_PER_PORT = 3;
export const MEMUSE_PROXY_HOST = "";

export function sanitizeSessionTag(alias = "") {
  const stem = String(alias || "acc")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 12) || "acc";
  const hash = crypto.createHash("sha1").update(String(alias || Math.random())).digest("hex").slice(0, 6);
  return `${stem}${hash}`;
}

export function isSessionCapableProxy(row) {
  if (!row) return false;
  const user = String(row.username || "");
  return /(?:-session-|_session_|sess-|-sid-|\{session\})/i.test(user) || Boolean(row.sessionCapable);
}

export function buildMemuseSessionUsername(baseUser, { sessionTag = "" } = {}) {
  const user = String(baseUser || "").trim();
  const tag = String(sessionTag || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!tag) return user;
  if (user.includes("{session}")) return user.replace(/\{session\}/gi, tag);
  if (/-session-[A-Za-z0-9]*/i.test(user)) return user.replace(/-session-[A-Za-z0-9]*/i, `-session-${tag}`);
  if (/_session_[A-Za-z0-9]*/i.test(user)) return user.replace(/_session_[A-Za-z0-9]*/i, `_session_${tag}`);
  if (/-sid-[A-Za-z0-9]*/i.test(user)) return user.replace(/-sid-[A-Za-z0-9]*/i, `-sid-${tag}`);
  return user;
}

export function locateChromeBinary() {
  return discoverSystemBrowser().executablePath;
}

export function locatePlaywrightCore() {
  const candidates = [
    process.env.MEMUSE_PLAYWRIGHT_CORE,
    path.resolve("node_modules", "playwright-core", "index.mjs"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function parseProxyLine(line) {
  const s = String(line || "").trim();
  if (!s || s.startsWith("#")) return null;
  // Format 1: scheme://user:pass@host:port or scheme://host:port (http, https, socks5, socks5h)
  const urlMatch = s.match(/^(https?|socks5h?):\/\/(?:([^:@\s]+):([^@\s]+)@)?([A-Za-z0-9.-]+):(\d{2,5})\/?$/i);
  if (urlMatch) {
    return {
      scheme: urlMatch[1].toLowerCase().replace(/^socks5h$/, "socks5"),
      username: urlMatch[2] || "",
      password: urlMatch[3] || "",
      host: urlMatch[4],
      port: Number(urlMatch[5]),
    };
  }
  // Format 2: user:pass@host:port
  const atMatch = s.match(/^([^:@\s]+):([^@\s]+)@([A-Za-z0-9.-]+):(\d{2,5})$/);
  if (atMatch) {
    return {
      scheme: "http",
      username: atMatch[1],
      password: atMatch[2],
      host: atMatch[3],
      port: Number(atMatch[4]),
    };
  }
  // Format 3: host:port:user:pass (e.g. proxy.example.com:8080:user:pass)
  const parts = s.split(":");
  if (parts.length >= 2 && /^\d{2,5}$/.test(parts[1])) {
    return {
      scheme: "http",
      host: parts[0],
      port: Number(parts[1]),
      username: parts[2] || "",
      password: parts.slice(3).join(":") || "",
    };
  }
  return null;
}

/**
 * Probes an HTTP proxy via HTTP CONNECT -> TLS -> `www.cloudflare.com/cdn-cgi/trace`
 * using pure Node stdlib (`node:net` + `node:tls`), returning `{ ok, latencyMs, country, exitIpMasked }`.
 */
export function probeHttpProxyPort(proxy, timeoutMs = 7500) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {}
      resolve(res);
    };

    const sock = net.connect({ host: proxy.host, port: Number(proxy.port) });
    sock.setTimeout(timeoutMs);
    sock.on("timeout", () => finish({ ok: false, error: "connect_timeout" }));
    sock.on("error", (e) => finish({ ok: false, error: String(e.code || e.message || e).slice(0, 60) }));

    sock.on("connect", () => {
      const authHdr =
        proxy.username || proxy.password
          ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}\r\n`
          : "";
      sock.write(
        `CONNECT www.cloudflare.com:443 HTTP/1.1\r\nHost: www.cloudflare.com:443\r\n${authHdr}Proxy-Connection: Keep-Alive\r\n\r\n`
      );

      let hdrBuf = "";
      const onData = (chunk) => {
        hdrBuf += chunk.toString("latin1");
        const endIdx = hdrBuf.indexOf("\r\n\r\n");
        if (endIdx < 0) {
          if (hdrBuf.length > 8192) finish({ ok: false, error: "oversized_proxy_header" });
          return;
        }
        sock.removeListener("data", onData);
        const statusLine = hdrBuf.slice(0, hdrBuf.indexOf("\r\n"));
        if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
          return finish({ ok: false, error: statusLine.slice(0, 64) });
        }

        const tlsSock = tls.connect({
          socket: sock,
          servername: "www.cloudflare.com",
          rejectUnauthorized: true,
        });
        tlsSock.setTimeout(timeoutMs);
        tlsSock.on("timeout", () => finish({ ok: false, error: "tls_timeout" }));
        tlsSock.on("error", (e) => finish({ ok: false, error: String(e.code || e.message).slice(0, 60) }));
        tlsSock.on("secureConnect", () => {
          tlsSock.write(
            "GET /cdn-cgi/trace HTTP/1.1\r\nHost: www.cloudflare.com\r\nUser-Agent: MeMuse/1.0\r\nConnection: close\r\n\r\n"
          );
          let resp = "";
          tlsSock.on("data", (d) => {
            resp += d.toString("utf8");
          });
          tlsSock.on("end", () => {
            const latencyMs = Date.now() - t0;
            const kv = {};
            for (const ln of resp.split(/\r?\n/)) {
              const eq = ln.indexOf("=");
              if (eq > 0) kv[ln.slice(0, eq).trim()] = ln.slice(eq + 1).trim();
            }
            const ip = kv.ip || "";
            const segs = ip.split(".");
            const exitIpMasked = segs.length === 4 ? `${segs[0]}.${segs[1]}.***.${segs[3]}` : ip || null;
            finish({
              ok: Boolean(kv.loc || kv.ip),
              latencyMs,
              country: kv.loc || null,
              exitIp: ip || null,
              exitIpMasked,
            });
          });
        });
      };
      sock.on("data", onData);
    });
  });
}

/**
 * Verifies an HTTP proxy can actually tunnel TLS + HTTP to `auth.meta.com:443`.
 * Some exit ports pass `www.cloudflare.com:443` yet drop or 502 `auth.meta.com:443`.
 */
export function probeMetaAuthPort(proxy, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    let tlsSock = null;
    const sock = net.connect({ host: proxy.host, port: Number(proxy.port) });
    const finish = (res) => {
      if (settled) return;
      settled = true;
      try {
        tlsSock?.destroy();
      } catch {}
      try {
        sock.destroy();
      } catch {}
      resolve(res);
    };

    sock.setTimeout(timeoutMs);
    sock.on("timeout", () => finish({ ok: false, error: "connect_timeout" }));
    sock.on("error", (e) => finish({ ok: false, error: String(e.code || e.message || e).slice(0, 60) }));

    sock.on("connect", () => {
      const authHdr =
        proxy.username || proxy.password
          ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}\r\n`
          : "";
      sock.write(
        `CONNECT auth.meta.com:443 HTTP/1.1\r\nHost: auth.meta.com:443\r\n${authHdr}Proxy-Connection: Keep-Alive\r\n\r\n`
      );

      let hdrBuf = "";
      const onData = (chunk) => {
        hdrBuf += chunk.toString("latin1");
        const endIdx = hdrBuf.indexOf("\r\n\r\n");
        if (endIdx < 0) {
          if (hdrBuf.length > 8192) finish({ ok: false, error: "oversized_proxy_header" });
          return;
        }
        sock.removeListener("data", onData);
        const statusLine = hdrBuf.slice(0, hdrBuf.indexOf("\r\n"));
        if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
          return finish({ ok: false, error: statusLine.slice(0, 64) });
        }

        tlsSock = tls.connect({
          socket: sock,
          servername: "auth.meta.com",
          rejectUnauthorized: true,
        });
        tlsSock.setTimeout(timeoutMs);
        tlsSock.on("timeout", () => finish({ ok: false, error: "tls_timeout" }));
        tlsSock.on("error", (e) => finish({ ok: false, error: String(e.code || e.message).slice(0, 60) }));
        tlsSock.on("secureConnect", () => {
          tlsSock.write(
            "HEAD / HTTP/1.1\r\nHost: auth.meta.com\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n"
          );
          let resp = "";
          tlsSock.on("data", (d) => {
            resp += d.toString("latin1");
            const firstLine = resp.slice(0, resp.indexOf("\r\n") > 0 ? resp.indexOf("\r\n") : resp.length);
            if (/^HTTP\/1\.[01]\s+[234]\d\d\b/i.test(firstLine)) {
              finish({ ok: true, latencyMs: Date.now() - t0 });
            }
          });
          tlsSock.on("end", () => {
            const firstLine = resp.slice(0, resp.indexOf("\r\n") > 0 ? resp.indexOf("\r\n") : resp.length);
            if (/^HTTP\/1\.[01]\s+[234]\d\d\b/i.test(firstLine)) {
              finish({ ok: true, latencyMs: Date.now() - t0 });
            } else {
              finish({ ok: false, error: firstLine.slice(0, 64) || "empty_response" });
            }
          });
        });
      };
      sock.on("data", onData);
    });
  });
}

export async function resolveIpGeo(ip) {
  if (!ip) return null;
  try {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,timezone,lat,lon,isp,proxy,hosting`,
      { signal: AbortSignal.timeout(2500) }
    );
    if (!res.ok) return null;
    const j = await res.json();
    if (j.status !== "success") return null;
    return {
      countryCode: j.countryCode || null,
      timezone: j.timezone || null,
      lat: typeof j.lat === "number" ? j.lat : null,
      lon: typeof j.lon === "number" ? j.lon : null,
      isp: j.isp || null,
      proxy: Boolean(j.proxy),
      hosting: Boolean(j.hosting),
    };
  } catch {
    return null;
  }
}

export class CountryProxyLoginPool {
  constructor(memuseDb, dataDir) {
    this.memuseDb = memuseDb;
    this.dataDir = dataDir;
    this.profilesRoot = path.join(dataDir, "profiles");
    this.poolFile = path.join(dataDir, "proxies-171.json");
    this.tunnels = new Map(); // key `${host}:${port}` -> { server, localPort, upstream }
    this.activeBrowsers = new Map(); // profileId -> childProcess
    this.metaAuthBlockedUntil = new Map(); // proxyKey -> epochMs
    this.inFlightPorts = new Set(); // proxyKey reserved by concurrent workers
    this.inFlightExitIps = new Set(); // exitIpMasked reserved by concurrent workers
    fs.mkdirSync(this.profilesRoot, { recursive: true });
    this._initTables();
    this._loadFromJsonSeed();
  }

  _initTables() {
    this.memuseDb.db.exec(`
      CREATE TABLE IF NOT EXISTS country_proxies (
        key TEXT PRIMARY KEY,
        scheme TEXT NOT NULL DEFAULT 'http',
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        password TEXT NOT NULL DEFAULT '',
        health TEXT NOT NULL DEFAULT 'untested',
        country TEXT,
        latency_ms INTEGER,
        exit_ip_masked TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chrome_profiles (
        id TEXT PRIMARY KEY,
        alias TEXT NOT NULL UNIQUE,
        profile_dir TEXT NOT NULL,
        proxy_key TEXT NOT NULL,
        session_tag TEXT,
        country TEXT,
        state TEXT NOT NULL DEFAULT 'created',
        muse_email_hint TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_opened_at TEXT
      );
    `);
    try {
      this.memuseDb.db.exec("ALTER TABLE chrome_profiles ADD COLUMN session_tag TEXT;");
    } catch {}
  }

  _loadFromJsonSeed() {
    if (!fs.existsSync(this.poolFile)) return;
    try {
      const seed = JSON.parse(fs.readFileSync(this.poolFile, "utf8"));
      const countRow = this.memuseDb.db
        .prepare("SELECT COUNT(*) AS c FROM country_proxies")
        .get();
      if (Number(countRow?.c || 0) > 0) return;

      const stmt = this.memuseDb.db.prepare(`
        INSERT OR REPLACE INTO country_proxies
        (key, scheme, host, port, username, password, health, country, latency_ms, exit_ip_masked, last_error, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const ts = this.memuseDb.now();
      for (const p of seed.ports || []) {
        const key = `${p.host.toLowerCase()}:${Number(p.port)}`;
        stmt.run(
          key,
          p.scheme || "http",
          p.host,
          Number(p.port),
          p.username || "",
          p.password || "",
          p.health || "untested",
          p.country || null,
          p.latencyMs || null,
          p.exitIpMasked || null,
          p.lastError || null,
          ts
        );
      }
      this.memuseDb.log("proxy171", "seed.loaded", `Loaded ${(seed.ports || []).length} ports (${seed.host || "custom"})`);
    } catch (err) {
      this.memuseDb.log("proxy171", "seed.error", err.message, "warn");
    }
  }

  importProxyText(rawText) {
    const lines = String(rawText || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const stmt = this.memuseDb.db.prepare(`
      INSERT INTO country_proxies
      (key, scheme, host, port, username, password, health, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'untested', ?)
      ON CONFLICT(key) DO UPDATE SET
        scheme = excluded.scheme,
        username = excluded.username,
        password = excluded.password,
        updated_at = excluded.updated_at
    `);
    const ts = this.memuseDb.now();
    let imported = 0;
    for (const ln of lines) {
      const parsed = parseProxyLine(ln);
      if (!parsed) continue;
      const key = `${parsed.host.toLowerCase()}:${parsed.port}`;
      stmt.run(key, parsed.scheme, parsed.host, parsed.port, parsed.username, parsed.password, ts);
      imported++;
    }
    this.memuseDb.log("proxy171", "proxies.imported", `${imported} ports`);
    return { imported, summary: this.getSummary() };
  }

  listPorts({ country = "", onlyHealthy = false } = {}) {
    const profiles = this.memuseDb.db.prepare("SELECT id, alias, proxy_key FROM chrome_profiles").all();
    const loadMap = new Map();
    const aliasesMap = new Map();
    for (const pr of profiles) {
      loadMap.set(pr.proxy_key, (loadMap.get(pr.proxy_key) || 0) + 1);
      if (!aliasesMap.has(pr.proxy_key)) aliasesMap.set(pr.proxy_key, []);
      aliasesMap.get(pr.proxy_key).push(pr.alias);
    }
    try {
      const kProfiles = this.memuseDb.db.prepare("SELECT alias, proxy_key FROM kameleo_profiles").all();
      for (const kp of kProfiles) {
        loadMap.set(kp.proxy_key, (loadMap.get(kp.proxy_key) || 0) + 1);
        if (!aliasesMap.has(kp.proxy_key)) aliasesMap.set(kp.proxy_key, []);
        aliasesMap.get(kp.proxy_key).push(kp.alias);
      }
    } catch {}

    const rows = this.memuseDb.db
      .prepare("SELECT key, scheme, host, port, has_auth, health, country, latency_ms, exit_ip_masked, last_error, updated_at FROM (SELECT *, (CASE WHEN username != '' THEN 1 ELSE 0 END) AS has_auth FROM country_proxies) ORDER BY port ASC")
      .all();

    const cFilter = String(country || "").trim().toUpperCase();
    return rows
      .map((r) => {
        const assigned = loadMap.get(r.key) || 0;
        const tunnel = this.tunnels.get(r.key);
        return {
          key: r.key,
          scheme: r.scheme,
          host: r.host,
          port: r.port,
          hasAuth: Boolean(r.has_auth),
          health: r.health,
          country: r.country,
          latencyMs: r.latency_ms,
          exitIpMasked: r.exit_ip_masked,
          assignedCount: assigned,
          maxSlots: HARD_MAX_PROFILES_PER_PORT,
          remainingSlots: Math.max(0, HARD_MAX_PROFILES_PER_PORT - assigned),
          assignedAliases: aliasesMap.get(r.key) || [],
          localTunnelPort: tunnel ? tunnel.localPort : null,
        };
      })
      .filter((r) => (!onlyHealthy || r.health === "healthy") && (!cFilter || r.country === cFilter));
  }

  getSummary() {
    const all = this.listPorts();
    const healthy = all.filter((p) => p.health === "healthy");
    const countries = {};
    for (const p of healthy) {
      const c = p.country || "UNKNOWN";
      countries[c] = (countries[c] || 0) + 1;
    }
    const profiles = this.listProfiles();
    return {
      totalPorts: all.length,
      healthyPorts: healthy.length,
      failedPorts: all.length - healthy.length,
      hardMaxPerPort: HARD_MAX_PROFILES_PER_PORT,
      totalHealthySlots: healthy.length * HARD_MAX_PROFILES_PER_PORT,
      remainingHealthySlots: healthy.reduce((s, p) => s + p.remainingSlots, 0),
      countriesCount: Object.keys(countries).length,
      countries,
      profilesCount: profiles.length,
      activeTunnelsCount: this.tunnels.size,
      chromeAvailable: Boolean(locateChromeBinary()),
      playwrightAvailable: Boolean(locatePlaywrightCore()),
    };
  }

  async probeAllPorts({ concurrency = 32, onlyFailedOrUntested = false } = {}) {
    const rows = this.memuseDb.db.prepare("SELECT * FROM country_proxies ORDER BY port ASC").all();
    const targets = onlyFailedOrUntested ? rows.filter((r) => r.health !== "healthy") : rows;
    let cursor = 0;
    const upd = this.memuseDb.db.prepare(`
      UPDATE country_proxies
      SET health = ?, country = COALESCE(?, country), latency_ms = ?, exit_ip_masked = COALESCE(?, exit_ip_masked), last_error = ?, updated_at = ?
      WHERE key = ?
    `);

    const worker = async () => {
      while (cursor < targets.length) {
        const row = targets[cursor++];
        const res = await probeHttpProxyPort(row, 7500);
        upd.run(
          res.ok ? "healthy" : "failed",
          res.country || null,
          res.ok ? res.latencyMs : null,
          res.exitIpMasked || null,
          res.ok ? null : res.error || "probe_failed",
          this.memuseDb.now(),
          row.key
        );
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, targets.length)) }, () => worker())
    );
    const summary = this.getSummary();
    this.memuseDb.log("proxy171", "probe.completed", `Probed ${targets.length} ports -> ${summary.healthyPorts} healthy across ${summary.countriesCount} countries`);
    return summary;
  }

  /**
   * Picks the least-loaded (`0 -> 1 -> 2 -> 3`), lowest-latency healthy port
   * optionally matching a 2-letter ISO country code (`US`, `FR`, `SG`, `VN`, `GB`, ...).
   * Strictly enforces `HARD_MAX_PROFILES_PER_PORT = 3`.
   */
  pickOptimalPort({ country = "", proxyKey = "" } = {}) {
    const ports = this.listPorts({ onlyHealthy: !proxyKey });
    if (proxyKey) {
      const exact = this.listPorts().find((p) => p.key === proxyKey || String(p.port) === String(proxyKey));
      if (!exact) throw new Error(`Không tìm thấy cổng proxy: ${proxyKey}`);
      if (exact.assignedCount >= HARD_MAX_PROFILES_PER_PORT) {
        throw new Error(`Cổng ${exact.key} đã kín ${HARD_MAX_PROFILES_PER_PORT}/${HARD_MAX_PROFILES_PER_PORT} acc (luật max 3 acc/proxy)`);
      }
      return exact;
    }

    const wantCountry = String(country || "").trim().toUpperCase();
    const candidates = ports
      .filter((p) => Number(p.port) !== 30000 && p.remainingSlots > 0 && (!wantCountry || p.country === wantCountry))
      .sort((a, b) => a.assignedCount - b.assignedCount || (a.latencyMs || 9999) - (b.latencyMs || 9999));

    if (!candidates.length) {
      throw new Error(
        wantCountry
          ? `Không còn cổng khoẻ trống (< 3 acc) cho nước ${wantCountry}`
          : "Toàn bộ cổng khoẻ đều đã kín 3/3 tài khoản — hãy quét lại cổng hoặc thêm cổng mới"
      );
    }
    return candidates[0];
  }

  releaseInFlightReservation({ proxyKey = "", exitIpMasked = "" } = {}) {
    if (proxyKey) this.inFlightPorts.delete(proxyKey);
    if (exitIpMasked) this.inFlightExitIps.delete(exitIpMasked);
  }

  /**
   * Finds a live, verified proxy port + unique exit IP (`memuse-session-<tag>`) while
   * skipping previously failed ports or already-seen/rejected exit IPs.
   */
  async pickVerifiedUniqueSessionProxy({
    country = "US",
    proxyMode = "pool171",
    sessionTag = "",
    excludePorts = [],
    excludeExitIps = [],
    fastLogin = false,
    strictUniqueExitIp = false,
    strictUniquePort = false,
    ownerAlias = "",
  } = {}) {
    const want = String(country || "").trim().toUpperCase();
    const skipPorts = new Set((excludePorts || []).map((x) => Number(x)));
    const usedPortKeys = new Set(strictUniquePort ? this.inFlightPorts : []);
    const skipIps = new Set([...(excludeExitIps || []).filter(Boolean), ...this.inFlightExitIps]);
    const ownerLc = String(ownerAlias || "").toLowerCase();

    if (strictUniquePort || strictUniqueExitIp) {
      if (strictUniquePort) {
        const cRows = this.memuseDb.db.prepare("SELECT alias, proxy_key FROM chrome_profiles").all();
        for (const r of cRows) {
          if (ownerLc && String(r.alias || "").toLowerCase() === ownerLc) continue;
          if (r.proxy_key && !String(r.proxy_key).endsWith(":30000")) usedPortKeys.add(r.proxy_key);
        }
      }
      try {
        const kRows = this.memuseDb.db.prepare("SELECT alias, proxy_key, exit_ip_masked FROM kameleo_profiles").all();
        for (const r of kRows) {
          if (ownerLc && String(r.alias || "").toLowerCase() === ownerLc) continue;
          if (strictUniquePort && r.proxy_key && !String(r.proxy_key).endsWith(":30000")) {
            usedPortKeys.add(r.proxy_key);
          }
          if (r.exit_ip_masked) skipIps.add(r.exit_ip_masked);
        }
      } catch {}
    }

    const allPorts = this.listPorts({ onlyHealthy: true }).filter(
      (p) => (this.metaAuthBlockedUntil.get(p.key) || 0) <= Date.now()
    );

    let candidates = [];
    if (proxyMode === "memuse_global" || proxyMode === "global_session") {
      candidates = allPorts.filter((p) => Number(p.port) === 30000 || isSessionCapableProxy(p));
    } else {
      const sameCountry = allPorts.filter((p) => Number(p.port) !== 30000 && (!want || p.country === want));
      const sameNoSkip = sameCountry
        .filter((p) => !skipPorts.has(Number(p.port)) && (!strictUniquePort || !usedPortKeys.has(p.key)))
        .sort((a, b) => a.assignedCount - b.assignedCount || (a.latencyMs || 9999) - (b.latencyMs || 9999));
      if (fastLogin && !want && sameNoSkip.length > 1) {
        const enSet = new Set(["US", "GB", "SG", "AU", "CA", "IE", "NZ"]);
        const enPorts = sameNoSkip
          .filter((p) => enSet.has(String(p.country || "").toUpperCase()))
          .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999));
        const nonEnPorts = sameNoSkip.filter((p) => !enSet.has(String(p.country || "").toUpperCase()));
        let rotatedEn = enPorts;
        if (enPorts.length > 1) {
          const span = Math.min(12, enPorts.length);
          const offset = crypto.randomInt(span);
          const head = enPorts.slice(0, span);
          rotatedEn = [...head.slice(offset), ...head.slice(0, offset), ...enPorts.slice(span)];
        }
        candidates = strictUniquePort
          ? [...rotatedEn, ...nonEnPorts]
          : [...rotatedEn, ...nonEnPorts, ...sameCountry.filter((p) => skipPorts.has(Number(p.port)))];
      } else if (sameNoSkip.length > 1) {
        const span = Math.min(12, sameNoSkip.length);
        const offset = crypto.randomInt(span);
        const rotated = [...sameNoSkip.slice(offset), ...sameNoSkip.slice(0, offset)];
        candidates = strictUniquePort
          ? [...rotated]
          : [...rotated, ...sameCountry.filter((p) => skipPorts.has(Number(p.port)))];
      } else {
        candidates = strictUniquePort
          ? [...sameNoSkip]
          : [...sameNoSkip, ...sameCountry.filter((p) => skipPorts.has(Number(p.port)))];
      }
      // Only append global 30000 if not in strict unique port mode or no unique country ports remain
      if (!strictUniquePort || candidates.length === 0) {
        const port30000 = allPorts.find((p) => Number(p.port) === 30000);
        if (port30000) candidates.push(port30000);
      }
    }

    const upd = this.memuseDb.db.prepare(
      "UPDATE country_proxies SET health = ?, country = COALESCE(?, country), latency_ms = ?, exit_ip_masked = COALESCE(?, exit_ip_masked), last_error = ?, updated_at = ? WHERE key = ?"
    );

    let fallbackLive = null;
    let softFallback = null;
    const DIRTY_LOGIN_SUBNETS = new Set(["149.143", "63.245", "23.168", "23.234", "23.162", "178.249", "149.22", "185.98", "104.28", "85.203", "62.93"]);
    const isDirtySubnet = (ip) => DIRTY_LOGIN_SUBNETS.has(String(ip || "").split(".").slice(0, 2).join("."));
    const isPortFree = (key) => !strictUniquePort || (!usedPortKeys.has(key) && !this.inFlightPorts.has(key));
    const isIpFree = (ip) => !ip || (!skipIps.has(ip) && !this.inFlightExitIps.has(ip));
    const reservePicked = (picked) => {
      if (strictUniquePort && picked.proxyKey) this.inFlightPorts.add(picked.proxyKey);
      if (picked.exitIpMasked) this.inFlightExitIps.add(picked.exitIpMasked);
      return picked;
    };

    const enSetFast = new Set(["US", "GB", "SG", "AU", "CA", "IE", "NZ"]);
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      if (!isPortFree(cand.key)) continue;
      const row = this.memuseDb.db.prepare("SELECT * FROM country_proxies WHERE key = ?").get(cand.key);
      if (!row) continue;

      const isEnCand = enSetFast.has(String(row.country || cand.country || "").toUpperCase());
      const maxSessionTries = fastLogin && isEnCand && !strictUniquePort ? 4 : 1;

      for (let sTry = 0; sTry < maxSessionTries; sTry++) {
        // Rotate sub-tag per candidate/retry so fast rotating ports can spin out a fresh sticky exit IP gate
        const tryTag = sanitizeSessionTag(`${sessionTag}-${i}-${sTry}-${cand.port}-${crypto.randomInt(9999)}`);
        const effUser = buildMemuseSessionUsername(row.username, { sessionTag: tryTag });
        const res = await probeHttpProxyPort(
          { host: row.host, port: row.port, username: effUser, password: row.password },
          5500
        );
        if (!res.ok) {
          upd.run("failed", null, null, null, res.error || "reset", this.memuseDb.now(), row.key);
          break;
        }
        upd.run("healthy", res.country || null, res.latencyMs, res.exitIpMasked || null, null, this.memuseDb.now(), row.key);
        if (!isPortFree(row.key)) break;
        if (!isIpFree(res.exitIpMasked)) {
          // Port returned an already-used exit IP gate — retry a new session tag once on fast EN ports
          continue;
        }
        if (isDirtySubnet(res.exitIpMasked) && sTry + 1 < maxSessionTries) {
          continue;
        }
        const metaRes = await probeMetaAuthPort(
          { host: row.host, port: row.port, username: effUser, password: row.password },
          6000
        );
        if (!metaRes.ok) {
          this.metaAuthBlockedUntil.set(row.key, Date.now() + 15 * 60 * 1000);
          break;
        }
        if (!isPortFree(row.key) || !isIpFree(res.exitIpMasked)) {
          continue;
        }
        if (fastLogin) {
          const fastPicked = {
            proxyKey: row.key,
            port: row.port,
            country: res.country || row.country || want || "US",
            geo: null,
            sessionTag: tryTag,
            upstreamUser: effUser,
            exitIpMasked: res.exitIpMasked || null,
            latencyMs: res.latencyMs,
          };
          if (isDirtySubnet(res.exitIpMasked)) {
            if (!fallbackLive) fallbackLive = fastPicked;
            continue;
          }
          return reservePicked(fastPicked);
        }
        const geo = res.exitIp ? await resolveIpGeo(res.exitIp) : null;
        const picked = {
          proxyKey: row.key,
          port: row.port,
          country: geo?.countryCode || res.country || row.country || want || "US",
          geo,
          sessionTag: tryTag,
          upstreamUser: effUser,
          exitIpMasked: res.exitIpMasked || null,
          latencyMs: res.latencyMs,
        };
        if (!fallbackLive && isPortFree(row.key) && isIpFree(res.exitIpMasked)) fallbackLive = picked;
        // Prefer clean residential IP (!proxy && !hosting); keep VPN/hosting as secondary candidate if no clean IP appears in 8 probes
        if (!geo || (!geo.proxy && !geo.hosting)) {
          return reservePicked(picked);
        }
        if (!softFallback && !geo.hosting && isPortFree(row.key) && isIpFree(res.exitIpMasked)) softFallback = picked;
        if (i >= 5 && softFallback && isPortFree(softFallback.proxyKey) && isIpFree(softFallback.exitIpMasked)) {
          return reservePicked(softFallback);
        }
        if (i >= 8 && fallbackLive && isPortFree(fallbackLive.proxyKey) && isIpFree(fallbackLive.exitIpMasked)) {
          return reservePicked(fallbackLive);
        }
        break;
      }
    }

    // If all matching country ports were VPN/hosting or reused IPs, scan up to 10 sessions on port 30000 preferring !proxy && !hosting
    const row30000 = this.memuseDb.db.prepare("SELECT * FROM country_proxies WHERE port = 30000").get();
    if (row30000 && (!strictUniquePort || !fallbackLive)) {
      for (let k = 0; k < 10; k++) {
        const tryTag = sanitizeSessionTag(`${sessionTag}-g-${Date.now()}-${k}`);
        const effUser = buildMemuseSessionUsername(row30000.username, { sessionTag: tryTag });
        const res = await probeHttpProxyPort(
          { host: row30000.host, port: 30000, username: effUser, password: row30000.password },
          5500
        );
        if (res.ok && isIpFree(res.exitIpMasked)) {
          const metaRes = await probeMetaAuthPort(
            { host: row30000.host, port: 30000, username: effUser, password: row30000.password },
            6000
          );
          if (!metaRes.ok) continue;
          const geo = res.exitIp ? await resolveIpGeo(res.exitIp) : null;
          const gPicked = {
            proxyKey: row30000.key,
            port: 30000,
            country: geo?.countryCode || res.country || want || "US",
            geo,
            sessionTag: tryTag,
            upstreamUser: effUser,
            exitIpMasked: res.exitIpMasked || null,
            latencyMs: res.latencyMs,
          };
          if (!geo || (!geo.proxy && !geo.hosting)) return reservePicked(gPicked);
          if (!softFallback && !geo.hosting) softFallback = gPicked;
          if (!fallbackLive) fallbackLive = gPicked;
        }
      }
    }

    if (softFallback && isPortFree(softFallback.proxyKey) && isIpFree(softFallback.exitIpMasked)) {
      return reservePicked(softFallback);
    }
    if (fallbackLive && isPortFree(fallbackLive.proxyKey) && isIpFree(fallbackLive.exitIpMasked)) {
      return reservePicked(fallbackLive);
    }
    throw new Error(`Không tìm được cổng proxy sống cho ${want || "ALL"} trong danh sách proxy đã nhập`);
  }

  /**
   * Starts (or reuses) a local loopback `127.0.0.1:<ephemeralPort>` HTTP + HTTPS `CONNECT`
   * auth-forwarding tunnel to the upstream authenticated proxy so Chrome opens with ZERO auth popups!
   */
  async ensureLocalTunnel(proxyKey, { sessionTag = "", countrySuffix = "" } = {}) {
    const row = this.memuseDb.db
      .prepare("SELECT * FROM country_proxies WHERE key = ?")
      .get(proxyKey);
    if (!row) throw new Error(`Unknown proxy key: ${proxyKey}`);

    const cleanSession = isSessionCapableProxy(row) && sessionTag
      ? String(sessionTag).toLowerCase().replace(/[^a-z0-9]/g, "")
      : "";
    const effectiveUser = cleanSession
      ? buildMemuseSessionUsername(row.username, {
          sessionTag: cleanSession,
          country: countrySuffix || row.country || "",
          port: row.port,
        })
      : row.username;
    const tunnelKey = cleanSession ? `${proxyKey}#${effectiveUser}` : proxyKey;
    if (this.tunnels.has(tunnelKey)) {
      return this.tunnels.get(tunnelKey);
    }

    const authValue =
      effectiveUser || row.password
        ? `Basic ${Buffer.from(`${effectiveUser}:${row.password}`).toString("base64")}`
        : null;

    const server = http.createServer((clientReq, clientRes) => {
      const headers = { ...clientReq.headers };
      if (authValue) headers["Proxy-Authorization"] = authValue;

      const proxyReq = http.request(
        {
          host: row.host,
          port: Number(row.port),
          method: clientReq.method,
          path: clientReq.url,
          headers,
        },
        (proxyRes) => {
          clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(clientRes);
        }
      );
      proxyReq.on("error", (err) => {
        if (!clientRes.headersSent) clientRes.writeHead(502, { "Content-Type": "text/plain" });
        clientRes.end(`MeMuse Proxy Tunnel Error: ${err.message}`);
      });
      clientReq.pipe(proxyReq);
    });

    // HTTPS & WSS (`wss://hatch.metaaivm.com/v1/noise`) CONNECT Tunneling
    server.on("connect", (req, clientSocket, head) => {
      const upstream = net.connect(Number(row.port), row.host, () => {
        let connectReq = `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n`;
        if (authValue) connectReq += `Proxy-Authorization: ${authValue}\r\n`;
        connectReq += "Proxy-Connection: Keep-Alive\r\n\r\n";
        upstream.write(connectReq);
      });

      let headerRead = false;
      let buf = Buffer.alloc(0);

      const onUpstreamData = (chunk) => {
        if (headerRead) return;
        buf = Buffer.concat([buf, chunk]);
        const marker = buf.indexOf("\r\n\r\n");
        if (marker < 0) {
          if (buf.length > 16384) {
            clientSocket.destroy();
            upstream.destroy();
          }
          return;
        }
        headerRead = true;
        upstream.removeListener("data", onUpstreamData);
        const statusLine = buf.subarray(0, buf.indexOf("\r\n")).toString("latin1");
        if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
          clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
          clientSocket.destroy();
          upstream.destroy();
          return;
        }
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        const leftover = buf.subarray(marker + 4);
        if (leftover.length) clientSocket.write(leftover);
        if (head && head.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      };

      upstream.on("data", onUpstreamData);
      upstream.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => upstream.destroy());
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    const localPort = server.address().port;
    const upstreamUri = row.password || effectiveUser
      ? `${row.scheme || "http"}://${effectiveUser}:${row.password}@${row.host}:${row.port}`
      : `${row.scheme || "http"}://${row.host}:${row.port}`;
    const entry = {
      proxyKey,
      tunnelKey,
      sessionTag: cleanSession || null,
      upstreamUser: effectiveUser,
      upstreamUri,
      localPort,
      localUrl: `http://127.0.0.1:${localPort}`,
      upstreamPort: row.port,
      country: row.country,
      server,
    };
    this.tunnels.set(tunnelKey, entry);
    return entry;
  }

  // --- Chrome Account Profile Registry & 1-Click Country Login Launcher ---
  listProfiles() {
    const rows = this.memuseDb.db
      .prepare(
        `SELECT cp.*, p.port AS proxy_port, p.health AS proxy_health, p.latency_ms, p.exit_ip_masked
         FROM chrome_profiles cp
         LEFT JOIN country_proxies p ON p.key = cp.proxy_key
         ORDER BY cp.created_at DESC`
      )
      .all();
    return rows.map((r) => ({
      id: r.id,
      alias: r.alias,
      profileDir: r.profile_dir,
      proxyKey: r.proxy_key,
      sessionTag: r.session_tag || sanitizeSessionTag(r.alias),
      proxyPort: r.proxy_port,
      country: r.country,
      proxyHealth: r.proxy_health,
      latencyMs: r.latency_ms,
      exitIpMasked: r.exit_ip_masked,
      state: r.state,
      emailHint: r.muse_email_hint,
      browserOpen: this.activeBrowsers.has(r.id),
      createdAt: r.created_at,
      lastOpenedAt: r.last_opened_at,
    }));
  }

  createOrGetProfile({ alias, country = "", proxyKey = "", emailHint = "" }) {
    const cleanAlias =
      String(alias || "")
        .trim()
        .replace(/[^A-Za-z0-9_.-]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 36) || `muse-acc-${Date.now().toString(36)}`;

    const existing = this.memuseDb.db
      .prepare("SELECT * FROM chrome_profiles WHERE LOWER(alias) = LOWER(?)")
      .get(cleanAlias);
    if (existing) {
      return this.listProfiles().find((x) => x.id === existing.id);
    }

    const picked = this.pickOptimalPort({ country, proxyKey });
    const id = "prf_" + crypto.randomBytes(5).toString("hex");
    const sessionTag = sanitizeSessionTag(cleanAlias);
    const profileDir = path.join(this.profilesRoot, `.muse-profile-${cleanAlias}`);
    fs.mkdirSync(profileDir, { recursive: true });
    const ts = this.memuseDb.now();

    this.memuseDb.db
      .prepare(
        `INSERT INTO chrome_profiles (id, alias, profile_dir, proxy_key, session_tag, country, state, muse_email_hint, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ready_to_login', ?, ?)`
      )
      .run(id, cleanAlias, profileDir, picked.key, sessionTag, picked.country, String(emailHint || ""), ts);

    this.memuseDb.log(
      "proxy171",
      "profile.created",
      `${cleanAlias} -> ${picked.key} session=${sessionTag} (${picked.country || "?"})`
    );
    return this.listProfiles().find((x) => x.id === id);
  }

  /**
   * Reassigns a profile onto a fresh healthy port (`<= 3/port`) if its port went offline.
   */
  rebindProfileProxy({ profileId, country = "", proxyKey = "" }) {
    const row = this.memuseDb.db.prepare("SELECT * FROM chrome_profiles WHERE id = ?").get(profileId);
    if (!row) throw new Error("Profile not found");
    const picked = this.pickOptimalPort({ country, proxyKey });
    this.memuseDb.db
      .prepare("UPDATE chrome_profiles SET proxy_key = ?, country = ? WHERE id = ?")
      .run(picked.key, picked.country, profileId);
    return this.listProfiles().find((x) => x.id === profileId);
  }

  /**
   * Launches real Chrome / Edge isolated to `profile_dir` routed through the zero-popup
   * local auth tunnel -> assigned upstream proxy -> `https://muse.ai`.
   */
  async launchLoginBrowser({ alias = "", profileId = "", country = "", proxyKey = "", emailHint = "", targetUrl = "https://muse.ai/" }) {
    let profile = profileId
      ? this.listProfiles().find((x) => x.id === profileId)
      : this.createOrGetProfile({ alias, country, proxyKey, emailHint });
    if (!profile) throw new Error("Could not resolve or create profile");

    // If assigned port is currently marked failed and user didn't force it, auto-heal to a healthy port!
    if (profile.proxyHealth === "failed" && !proxyKey) {
      profile = this.rebindProfileProxy({ profileId: profile.id, country: country || profile.country || "" });
    }

    const tunnel = await this.ensureLocalTunnel(profile.proxyKey, {
      sessionTag: profile.sessionTag,
      countrySuffix: profile.country || "",
    });
    const chromeBin = locateChromeBinary();
    if (!chromeBin) {
      throw new Error("Không tìm thấy Google Chrome hoặc Microsoft Edge trên máy");
    }

    const args = [
      `--user-data-dir=${profile.profileDir}`,
      `--proxy-server=${tunnel.localUrl}`,
      "--proxy-bypass-list=<-loopback>",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-blink-features=AutomationControlled",
      targetUrl,
    ];

    const child = childProcess.spawn(chromeBin, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.unref();
    this.activeBrowsers.set(profile.id, child);
    child.on("exit", () => {
      this.activeBrowsers.delete(profile.id);
    });

    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare("UPDATE chrome_profiles SET state = 'login_opened', last_opened_at = ? WHERE id = ?")
      .run(ts, profile.id);

    this.memuseDb.log(
      "proxy171",
      "browser.login_launched",
      `${profile.alias} via ${profile.proxyKey} (${profile.country || "?"}) tunnel=${tunnel.localUrl}`
    );

    return {
      ok: true,
      profile: this.listProfiles().find((x) => x.id === profile.id),
      tunnel: {
        localUrl: tunnel.localUrl,
        upstreamKey: profile.proxyKey,
        country: profile.country,
      },
      chromeBin,
    };
  }

  /**
   * Exports raw `host:port:user:pass` lines (local loopback only!) so Muse4AI Team Edition
   * (`Ctrl+Shift+I`) can import every proxy (or only the healthy ones) in 1 click.
   */
  exportRawLinesForLocalMuse4AI({ onlyHealthy = false, country = "" } = {}) {
    const cFilter = String(country || "").trim().toUpperCase();
    const rows = this.memuseDb.db
      .prepare("SELECT * FROM country_proxies ORDER BY port ASC")
      .all()
      .filter((r) => (!onlyHealthy || r.health === "healthy") && (!cFilter || r.country === cFilter));
    return rows
      .map((r) =>
        r.username
          ? `${r.host}:${r.port}:${r.username}:${r.password}`
          : `${r.host}:${r.port}`
      )
      .join("\n");
  }

  closeAllTunnels() {
    for (const t of this.tunnels.values()) {
      try {
        t.server.closeAllConnections?.();
        t.server.close();
      } catch {}
    }
    this.tunnels.clear();
  }
}
