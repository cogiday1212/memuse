/**
 * MeMuse.exe entry point (Node single executable application). One binary, three ways to use it:
 *
 *   MeMuse-<version>-Setup-win-x64.exe   installs itself: copies to %LOCALAPPDATA%\Programs\MeMuse, adds Desktop and
 *                                        Start Menu shortcuts and an entry in "Installed apps", then starts.
 *   MeMuse.exe (installed)               runs the app; data lives in %LOCALAPPDATA%\MeMuse.
 *   MeMuse.exe + MeMuse.portable         portable: data lives next to the exe.
 *
 * The exe carries the whole app as assets. On start it unpacks them to `<home>/app/<version>-<build>/`, repairs any
 * file that no longer matches, and runs `server.mjs` from there. Accounts and settings are in `<home>/data`,
 * generated media in `<home>/output`, and neither is ever touched by installing or updating.
 *
 * Opening a newer exe while an older one runs replaces it in place: the old copy is asked to stop, the database is
 * backed up to `<home>/backup`, and the new copy starts on the same data.
 */
"use strict";

const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const sea = require("node:sea");

const manifest = JSON.parse(sea.getAsset("manifest.json", "utf8"));
const exePath = process.execPath;
const exeDir = path.dirname(exePath);
const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const DEFAULT_INSTALL_DIR = path.join(localAppData, "Programs", "MeMuse");
const DEFAULT_HOME = process.env.MEMUSE_HOME ? path.resolve(process.env.MEMUSE_HOME) : path.join(localAppData, "MeMuse");
const UNINSTALL_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MeMuse";
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

const HELP = `MeMuse ${manifest.version}

  MeMuse.exe              Mở MeMuse và trình duyệt (chỉ máy này truy cập được)
  MeMuse.exe --lan        Cho máy khác trong mạng LAN truy cập (máy khác cần key mmk_...)
  MeMuse.exe --port 48000 Đổi cổng (mặc định 47899)
  MeMuse.exe --no-open    Không tự mở trình duyệt
  MeMuse.exe --portable   Lưu dữ liệu ngay cạnh file exe thay vì %LOCALAPPDATA%\\MeMuse
  MeMuse.exe --home <dir> Chọn thư mục dữ liệu
  MeMuse.exe --install    Cài vào máy (bản Setup tự làm việc này khi bấm đúp)
  MeMuse.exe --uninstall  Gỡ khỏi máy; dữ liệu được giữ lại trừ khi bạn chọn xoá
  MeMuse.exe --version
`;

function readArgs(argv) {
  const opts = { open: true, lan: false, portable: false, port: null, home: null, help: false, version: false, install: false, uninstall: false, installDir: null, yes: false, shortcuts: true };
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].indexOf("=");
    const name = eq > 0 ? argv[i].slice(0, eq) : argv[i];
    const value = () => {
      const v = eq > 0 ? argv[i].slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") throw new Error(`${name} cần một giá trị\n\n${HELP}`);
      return v;
    };
    if (name === "--no-open") opts.open = false;
    else if (name === "--lan") opts.lan = true;
    else if (name === "--portable") opts.portable = true;
    else if (name === "--port") opts.port = Number(value());
    else if (name === "--home") opts.home = value();
    else if (name === "--install") opts.install = true;
    else if (name === "--uninstall") opts.uninstall = true;
    else if (name === "--install-dir") opts.installDir = value();
    else if (name === "--no-shortcuts") opts.shortcuts = false;
    else if (name === "--yes" || name === "-y") opts.yes = true;
    else if (name === "--help" || name === "-h" || name === "/?") opts.help = true;
    else if (name === "--version" || name === "-v") opts.version = true;
    else throw new Error(`Tham số lạ: ${argv[i]}\n\n${HELP}`);
  }
  if (opts.port !== null && !(Number.isInteger(opts.port) && opts.port > 0 && opts.port < 65536)) {
    throw new Error("--port cần một số từ 1 đến 65535");
  }
  return opts;
}

const isPortable = (opts) => opts.portable || fs.existsSync(path.join(exeDir, "MeMuse.portable"));

function resolveHome(opts) {
  if (opts.home) return path.resolve(opts.home);
  if (!process.env.MEMUSE_HOME && isPortable(opts)) return exeDir;
  return DEFAULT_HOME;
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
/** Must match homeIdOf() in server.mjs: the running copy only steps aside for a launcher that names its data folder. */
const homeIdOf = (dataDir) => sha256(path.resolve(dataDir).toLowerCase()).slice(0, 16);

/**
 * A running copy leaves `.running-<pid>` in its app folder, so another copy never deletes files it is serving.
 * Returns whether another live copy uses `dir`; markers left by copies that are gone are dropped on the way.
 */
function usedByAnotherCopy(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((name) => {
    const m = /^\.running-(\d+)$/.exec(name);
    if (!m || Number(m[1]) === process.pid) return false;
    try {
      process.kill(Number(m[1]), 0);
      return true;
    } catch (err) {
      if (err.code === "EPERM") return true;
      fs.rmSync(path.join(dir, name), { force: true }); // that copy is gone: drop its marker
      return false;
    }
  });
}

/** Writes every packed file that is missing or changed, then removes app folders left by older versions. */
function unpackApp(home) {
  const appRoot = path.join(home, "app");
  const appDir = path.join(appRoot, `${manifest.version}-${manifest.buildId}`);
  let written = 0;
  for (const file of manifest.files) {
    const target = path.join(appDir, file.path);
    let current = null;
    try {
      current = fs.readFileSync(target);
    } catch {
      // missing: written below
    }
    if (current && current.length === file.size && sha256(current) === file.sha256) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(sea.getRawAsset(`app/${file.path}`)));
    written += 1;
  }
  usedByAnotherCopy(appDir); // called for its clean-up of stale markers in our own folder
  for (const entry of fs.readdirSync(appRoot, { withFileTypes: true })) {
    const dir = path.join(appRoot, entry.name);
    if (!entry.isDirectory() || dir === appDir || usedByAnotherCopy(dir)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // locked by something else: it is removed on a later start
    }
  }
  const marker = path.join(appDir, `.running-${process.pid}`);
  fs.writeFileSync(marker, "");
  process.on("exit", () => fs.rmSync(marker, { force: true }));
  return { appDir, written };
}

/**
 * Before a version runs on this data for the first time, copy the database to `<home>/backup`.
 * Returns the backup path (or null) and a function that records the version once the app has started.
 */
function backupBeforeNewVersion(dataDir) {
  const versionFile = path.join(dataDir, ".last-version");
  const dbFile = path.join(dataDir, "memuse.sqlite");
  let last = "";
  try {
    last = fs.readFileSync(versionFile, "utf8").trim();
  } catch {
    // first run of a version that records it
  }
  let made = null;
  if (last !== manifest.version && fs.existsSync(dbFile)) {
    const dir = path.join(path.dirname(dataDir), "backup");
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const out = path.join(dir, `memuse-${(last || "ban-cu").replace(/[^\w.-]/g, "")}-${stamp}.sqlite`);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(dbFile);
      db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`); // a complete, consistent copy even with a write-ahead log
      db.close();
      made = out;
      const old = fs.readdirSync(dir).filter((n) => /^memuse-.*\.sqlite$/.test(n)).sort().reverse().slice(5);
      for (const n of old) fs.rmSync(path.join(dir, n), { force: true });
    } catch (err) {
      console.warn(`[MeMuse] Chưa sao lưu được dữ liệu trước khi chạy bản mới (${err.message}). Dữ liệu vẫn được giữ nguyên.`);
    }
  }
  return { made, record: () => fs.writeFileSync(versionFile, manifest.version) };
}

/** Resolves to the health JSON if a MeMuse is already answering on this port, else null. */
function probeRunning(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/healthz", timeout: 1200 }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const json = JSON.parse(body);
          resolve(json && json.service === "memuse" ? json : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

/** Asks the copy on this port to stop. Resolves to the HTTP status (200 = it is stopping), or 0 if it did not answer. */
function requestShutdown(port, dataDir) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ home: homeIdOf(dataDir) });
    const req = http.request(
      { host: "127.0.0.1", port, path: "/api/app/shutdown", method: "POST", timeout: 4000, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode || 0));
      }
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(0));
    req.end(body);
  });
}

async function waitUntilStopped(port, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!(await probeRunning(port))) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function openBrowser(url) {
  try {
    childProcess.spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {
    // The address is printed below; the user can open it by hand.
  }
}

/** A double-clicked exe owns its console window: keep it open so the message can be read. */
function waitForKey(message = "Nhấn Enter để đóng cửa sổ này...") {
  if (!process.stdin.isTTY) return Promise.resolve("");
  console.log(`\n${message}`);
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once("data", (d) => {
      process.stdin.pause();
      resolve(String(d).trim());
    });
  });
}

/**
 * Starts MeMuse.exe in a console window of its own. A plain detached spawn would give it no window at all,
 * leaving the person with nothing to look at and nothing to close.
 */
function startInOwnWindow(exe, args = []) {
  const quote = (s) => `"${String(s).replace(/"/g, "")}"`;
  const line = `start "MeMuse" /D ${quote(path.dirname(exe))} ${quote(exe)} ${args.map((a) => (/[\s&^%]/.test(a) ? quote(a) : a)).join(" ")}`.trim();
  childProcess.spawn("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).unref();
}

// ---------- Install / uninstall ----------
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
function powershell(script) {
  return childProcess.spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true, timeout: 30000, encoding: "utf8" });
}
const reg = (...args) => childProcess.spawnSync("reg.exe", args, { windowsHide: true, timeout: 15000 });

function writeShortcuts(target) {
  const r = powershell(
    `$sh = New-Object -ComObject WScript.Shell; ` +
      `foreach ($folder in 'Desktop','Programs') { $lnk = Join-Path ([Environment]::GetFolderPath($folder)) 'MeMuse.lnk'; ` +
      `$s = $sh.CreateShortcut($lnk); $s.TargetPath = ${psQuote(target)}; $s.WorkingDirectory = ${psQuote(path.dirname(target))}; ` +
      `$s.IconLocation = ${psQuote(`${target},0`)}; $s.Description = 'MeMuse'; $s.Save() }`
  );
  return r.status === 0;
}

function removeShortcuts() {
  powershell(`foreach ($folder in 'Desktop','Programs') { Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath($folder)) 'MeMuse.lnk') -Force -ErrorAction SilentlyContinue }`);
}

async function install(opts) {
  const dir = path.resolve(opts.installDir || DEFAULT_INSTALL_DIR);
  const target = path.join(dir, "MeMuse.exe");
  console.log(`MeMuse ${manifest.version}: cài đặt`);
  console.log(`  Chương trình : ${target}`);
  console.log(`  Dữ liệu      : ${DEFAULT_HOME}  (giữ nguyên nếu đã có)`);
  if (!opts.yes) {
    if (!process.stdin.isTTY) throw new Error("Cần cửa sổ dòng lệnh để xác nhận cài đặt, hoặc thêm --yes.");
    await waitForKey("Nhấn Enter để cài, hoặc đóng cửa sổ này để huỷ...");
  }

  // A copy already running from this data must stop first, or it would keep serving the old version.
  const port = opts.port || Number(process.env.MEMUSE_PORT || 47899);
  const running = await probeRunning(port);
  if (running && (await requestShutdown(port, path.join(DEFAULT_HOME, "data"))) === 200) await waitUntilStopped(port);

  fs.mkdirSync(dir, { recursive: true });
  if (!samePath(exePath, target)) {
    // Windows lets a running exe be renamed but not overwritten.
    fs.rmSync(`${target}.old`, { force: true });
    if (fs.existsSync(target)) fs.renameSync(target, `${target}.old`);
    fs.copyFileSync(exePath, target);
    try {
      fs.rmSync(`${target}.old`, { force: true });
    } catch {
      // still running: the new copy removes it on its next start
    }
  }
  if (opts.shortcuts) {
    const ok = writeShortcuts(target);
    const set = (name, type, data) => reg("add", UNINSTALL_KEY, "/v", name, "/t", type, "/d", String(data), "/f");
    set("DisplayName", "REG_SZ", "MeMuse");
    set("DisplayVersion", "REG_SZ", manifest.version);
    set("Publisher", "REG_SZ", "MeMuse contributors");
    set("InstallLocation", "REG_SZ", dir);
    set("DisplayIcon", "REG_SZ", target);
    set("UninstallString", "REG_SZ", `"${target}" --uninstall`);
    set("NoModify", "REG_DWORD", 1);
    set("NoRepair", "REG_DWORD", 1);
    set("EstimatedSize", "REG_DWORD", Math.round(fs.statSync(target).size / 1024));
    console.log(ok ? "  Đã tạo shortcut MeMuse trên Desktop và trong Start Menu." : "  Chưa tạo được shortcut; hãy mở file ở đường dẫn trên.");
  }
  console.log("\nCài xong. Đang mở MeMuse...");
  const pass = [...(opts.port ? ["--port", String(opts.port)] : []), ...(opts.lan ? ["--lan"] : []), ...(opts.open ? [] : ["--no-open"])];
  startInOwnWindow(target, pass);
}

async function uninstall(opts) {
  const dir = path.resolve(opts.installDir || DEFAULT_INSTALL_DIR);
  const target = path.join(dir, "MeMuse.exe");
  console.log(`Gỡ MeMuse khỏi ${dir}`);
  if (!opts.yes) {
    if (!process.stdin.isTTY) throw new Error("Cần cửa sổ dòng lệnh để xác nhận gỡ, hoặc thêm --yes.");
    await waitForKey("Nhấn Enter để gỡ, hoặc đóng cửa sổ này để huỷ...");
  }
  const port = opts.port || Number(process.env.MEMUSE_PORT || 47899);
  if ((await probeRunning(port)) && (await requestShutdown(port, path.join(DEFAULT_HOME, "data"))) === 200) await waitUntilStopped(port);
  if (opts.shortcuts) {
    removeShortcuts();
    reg("delete", UNINSTALL_KEY, "/f");
  }

  let dataNote = `Dữ liệu (tài khoản, video) được giữ lại ở ${DEFAULT_HOME}. Muốn xoá thì xoá thư mục đó.`;
  if (!opts.yes && fs.existsSync(DEFAULT_HOME)) {
    const answer = await waitForKey(`Dữ liệu của bạn ở ${DEFAULT_HOME}.\nGõ XOA rồi Enter để xoá cả dữ liệu, hoặc chỉ nhấn Enter để giữ lại:`);
    if (answer === "XOA") {
      fs.rmSync(DEFAULT_HOME, { recursive: true, force: true });
      dataNote = "Đã xoá cả dữ liệu.";
    }
  }
  // An exe cannot delete itself while it runs: a short-lived helper removes our two files, then the folder if empty.
  if (fs.existsSync(target)) {
    const script = `ping -n 3 127.0.0.1 >nul & del /f /q "${target}" "${target}.old" 2>nul & rmdir "${dir}" 2>nul`;
    childProcess.spawn("cmd.exe", ["/d", "/s", "/c", `"${script}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).unref();
  }
  console.log(`Đã gỡ MeMuse. ${dataNote}`);
}

// ---------- Run ----------
async function run(opts) {
  process.title = `MeMuse ${manifest.version}`;
  const port = opts.port || Number(process.env.MEMUSE_PORT || 47899);
  const host = opts.lan ? "0.0.0.0" : process.env.MEMUSE_HOST || "127.0.0.1";
  const localUrl = `http://127.0.0.1:${port}`;
  const home = resolveHome(opts);
  const dataDir = path.resolve(process.env.MEMUSE_DATA_DIR || path.join(home, "data"));

  const running = await probeRunning(port);
  if (running && running.version === manifest.version) {
    console.log(`MeMuse ${running.version} đang chạy sẵn tại ${localUrl}.`);
    if (opts.open) openBrowser(`${localUrl}/studio.html`);
    return;
  }
  if (running) {
    // Another version is running: take its place if it owns the same data, otherwise explain.
    console.log(`MeMuse ${running.version} đang chạy tại ${localUrl}. Đang thay bằng bản ${manifest.version}...`);
    const status = await requestShutdown(port, dataDir);
    if (status !== 200 || !(await waitUntilStopped(port))) {
      if (status === 409) {
        console.log(`\nMeMuse đang chạy ở cổng ${port} dùng một thư mục dữ liệu khác, nên bản này không thay nó.`);
        console.log(`Muốn chạy song song, mở bản này ở cổng khác: MeMuse.exe --port ${port + 1}`);
      } else {
        console.log(`\nBản đang chạy không tự nhường chỗ được. Hãy đóng cửa sổ MeMuse đang chạy rồi mở lại file này.`);
      }
      await waitForKey();
      return;
    }
  }

  fs.mkdirSync(home, { recursive: true });
  try {
    fs.rmSync(`${exePath}.old`, { force: true }); // left by an update; gone once the old copy has exited
  } catch {
    // still in use: removed on a later start
  }
  const backup = backupBeforeNewVersion(dataDir);
  const { appDir } = unpackApp(home);
  process.env.MEMUSE_DATA_DIR = dataDir;
  process.env.MEMUSE_OUTPUT_DIR = process.env.MEMUSE_OUTPUT_DIR || path.join(home, "output");
  process.env.MEMUSE_EXE_PATH = exePath;
  process.env.MEMUSE_EXE_ARGS = JSON.stringify(process.argv.slice(2));
  process.chdir(home); // optional extras are looked up here: bin\ffmpeg.exe

  // import() of a file on disk is not available to the packed entry script; require() of an ES module is.
  const serverPath = path.join(appDir, "server.mjs");
  const server = createRequire(serverPath)(serverPath);
  let started;
  try {
    started = await server.startMeMuseServer({ port, host });
  } catch (err) {
    if (err && err.code === "EADDRINUSE") {
      throw new Error(`Cổng ${port} đang bị chương trình khác dùng. Chạy lại với cổng khác, ví dụ: MeMuse.exe --port ${port + 1}`);
    }
    throw err;
  }
  server.stopOnExitSignals(started.app);
  backup.record();

  const ready = started.app.kameleo.listReadyProfiles().length;
  console.log("");
  console.log(`  Dữ liệu (tài khoản, cài đặt) : ${dataDir}`);
  console.log(`  Video và ảnh tạo ra          : ${process.env.MEMUSE_OUTPUT_DIR}`);
  if (backup.made) console.log(`  Bản sao lưu trước khi cập nhật: ${backup.made}`);
  console.log(`  Tài khoản Muse sẵn sàng      : ${ready}`);
  console.log("");
  console.log("  Giữ cửa sổ này mở trong lúc dùng. Đóng cửa sổ (hoặc Ctrl+C) là tắt MeMuse.");
  if (opts.open) openBrowser(`${localUrl}${ready > 0 ? "/studio.html" : "/import.html"}`);
}

async function main() {
  const opts = readArgs(process.argv.slice(2));
  if (opts.help) return console.log(HELP);
  if (opts.version) return console.log(manifest.version);
  if (opts.uninstall) {
    await uninstall(opts);
    return waitForKey();
  }
  // The Setup file installs when double-clicked. An installed or portable copy, whatever its name, just runs.
  const setupFile = /setup/i.test(path.basename(exePath)) && !isPortable(opts) && !opts.home && !samePath(exeDir, DEFAULT_INSTALL_DIR);
  if (opts.install || setupFile) return install(opts);
  return run(opts);
}

main().catch(async (err) => {
  console.error(`\n[MeMuse] ${err && err.message ? err.message : err}`);
  await waitForKey();
  process.exit(1);
});
