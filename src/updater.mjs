/**
 * Update check and one-click update for the Windows exe.
 *
 * The only source is this project's own GitHub releases. A download is used only if its SHA-256 matches the
 * checksum file published with the release. Accounts and settings live in the data folder, which an update
 * never touches; the launcher also backs the database up before a new version runs for the first time.
 */
import crypto from "node:crypto";
import fs from "node:fs";

export const UPDATE_REPO = "cogiday1212/memuse";
const DEFAULT_API = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${UPDATE_REPO}/releases/download/`;
const CHECK_EVERY_MS = 30 * 60 * 1000;

/** -1, 0 or 1. A version with a suffix ("1.8.0-dev") is older than the same version without one. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, ...pre] = String(v || "0").trim().replace(/^v/i, "").split("-");
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre.join("-") };
  };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre > y.pre ? 1 : -1;
}

/** Picks the Windows exe and its checksum file out of a GitHub "release" object. */
export function readRelease(release) {
  const version = String(release?.tag_name || "").replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error("Bản phát hành mới nhất không có số phiên bản đọc được.");
  const assets = Array.isArray(release.assets) ? release.assets : [];
  // The Setup file is the app itself under a name that makes it install when double-clicked; put in place of the
  // running exe it simply runs, so it serves installed and portable copies alike.
  const exe = assets.find((a) => a.name === `MeMuse-${version}-Setup-win-x64.exe`);
  const sum = assets.find((a) => a.name === `MeMuse-${version}-Setup-win-x64.exe.sha256.txt`);
  return {
    version,
    releaseUrl: String(release.html_url || `https://github.com/${UPDATE_REPO}/releases/latest`),
    notes: String(release.body || "").slice(0, 1200),
    exe: exe ? { name: exe.name, size: Number(exe.size) || 0, url: String(exe.browser_download_url || "") } : null,
    checksumUrl: sum ? String(sum.browser_download_url || "") : null,
  };
}

export class AppUpdater {
  /**
   * @param exePath the running MeMuse.exe, or null when started from source (then only the check is offered)
   * @param relaunch called with the exe path after the new file is in place; it must start it
   */
  constructor({ currentVersion, exePath = null, relaunch = null, apiUrl = process.env.MEMUSE_UPDATE_API || "", log = () => {} } = {}) {
    this.currentVersion = currentVersion;
    this.exePath = exePath;
    this.relaunch = relaunch;
    // A custom address is for tests and mirrors: only then may the files come from another host.
    this.apiUrl = apiUrl || DEFAULT_API;
    this.trustAnyHost = Boolean(apiUrl);
    this.log = log;
    this.latest = null;
    this.checkedAt = 0;
    this.error = null;
    this.progress = { state: "idle", received: 0, total: 0, error: null };
    this._checking = null;
  }

  status() {
    const l = this.latest;
    return {
      current: this.currentVersion,
      latest: l ? l.version : null,
      hasUpdate: Boolean(l && compareVersions(l.version, this.currentVersion) > 0),
      releaseUrl: l ? l.releaseUrl : `https://github.com/${UPDATE_REPO}/releases/latest`,
      notes: l ? l.notes : "",
      asset: l && l.exe ? { name: l.exe.name, size: l.exe.size } : null,
      selfUpdate: Boolean(this.exePath && this.relaunch && l && l.exe && l.checksumUrl),
      checkedAt: this.checkedAt ? new Date(this.checkedAt).toISOString() : null,
      error: this.error,
      progress: { ...this.progress },
    };
  }

  /** Asks GitHub at most once every 30 minutes unless `force`. A failed check keeps the last good answer. */
  async check({ force = false } = {}) {
    if (!force && this.checkedAt && Date.now() - this.checkedAt < CHECK_EVERY_MS) return this.status();
    if (this._checking) return this._checking;
    this._checking = (async () => {
      try {
        const res = await fetch(this.apiUrl, { headers: { Accept: "application/vnd.github+json", "User-Agent": "MeMuse-updater" }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`GitHub trả về ${res.status}`);
        this.latest = readRelease(await res.json());
        this.error = null;
      } catch (err) {
        this.error = `Chưa kiểm tra được bản mới: ${String(err.message || err).slice(0, 160)}`;
      } finally {
        this.checkedAt = Date.now();
        this._checking = null;
      }
      return this.status();
    })();
    return this._checking;
  }

  _allowed(url) {
    return this.trustAnyHost ? /^https?:\/\//i.test(url) : String(url).startsWith(DOWNLOAD_PREFIX);
  }

  /** Downloads the newest exe next to the running one, checks it, swaps the files and starts the new one. */
  async install() {
    if (["downloading", "verifying", "swapping", "restarting"].includes(this.progress.state)) return this.status();
    const fail = (message) => {
      this.progress = { ...this.progress, state: "failed", error: message };
      this.log("update.failed", message);
      throw new Error(message);
    };
    this.progress = { state: "downloading", received: 0, total: 0, error: null };
    await this.check({ force: true });
    const rel = this.latest;
    if (!this.exePath || !this.relaunch) fail("Bản đang chạy không phải file MeMuse.exe nên không tự cập nhật được. Hãy tải bản mới về.");
    if (!rel || compareVersions(rel.version, this.currentVersion) <= 0) fail("Bạn đang dùng bản mới nhất.");
    if (!rel.exe || !rel.checksumUrl) fail("Bản phát hành này thiếu file exe hoặc file mã băm.");
    if (!this._allowed(rel.exe.url) || !this._allowed(rel.checksumUrl)) fail("Địa chỉ tải không thuộc trang phát hành của MeMuse.");

    const tmp = `${this.exePath}.download`;
    const old = `${this.exePath}.old`;
    try {
      const sumRes = await fetch(rel.checksumUrl, { headers: { "User-Agent": "MeMuse-updater" }, signal: AbortSignal.timeout(20_000) });
      if (!sumRes.ok) throw new Error(`không tải được file mã băm (${sumRes.status})`);
      const expected = (String(await sumRes.text()).match(/\b[a-f0-9]{64}\b/i) || [""])[0].toLowerCase();
      if (!expected) throw new Error("file mã băm không có mã SHA-256");

      const res = await fetch(rel.exe.url, { headers: { "User-Agent": "MeMuse-updater" }, signal: AbortSignal.timeout(20 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`không tải được file exe (${res.status})`);
      this.progress.total = Number(res.headers.get("content-length")) || rel.exe.size || 0;
      const hash = crypto.createHash("sha256");
      const fd = fs.openSync(tmp, "w");
      try {
        for await (const chunk of res.body) {
          hash.update(chunk);
          fs.writeSync(fd, chunk);
          this.progress.received += chunk.length;
        }
      } finally {
        fs.closeSync(fd);
      }

      this.progress.state = "verifying";
      const actual = hash.digest("hex");
      if (actual !== expected) throw new Error("file tải về không khớp mã băm đã công bố, đã bỏ");

      // Windows lets a running exe be renamed but not overwritten: move it aside, put the new one in its place.
      this.progress.state = "swapping";
      fs.rmSync(old, { force: true });
      fs.renameSync(this.exePath, old);
      try {
        fs.renameSync(tmp, this.exePath);
      } catch (err) {
        fs.renameSync(old, this.exePath);
        throw err;
      }
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      fail(`Cập nhật chưa thành công: ${String(err.message || err).slice(0, 200)}`);
    }

    this.progress.state = "restarting";
    this.log("update.installed", `${this.currentVersion} -> ${rel.version}`);
    this.relaunch(this.exePath);
    return this.status();
  }
}
