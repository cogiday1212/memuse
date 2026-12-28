/**
 * MeMuse.exe entry point (Node single executable application).
 *
 * The exe carries the whole app as assets. On start it unpacks them to
 * `<home>/app/<version>-<build>/`, repairs any file that no longer matches, and runs `server.mjs` from there.
 * Accounts and settings live in `<home>/data`, generated media in `<home>/output`.
 *
 * <home> is `%LOCALAPPDATA%\MeMuse`, or the exe's own folder in portable mode
 * (`--portable`, or a file named `MeMuse.portable` next to the exe).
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
const exeDir = path.dirname(process.execPath);

const HELP = `MeMuse ${manifest.version}

  MeMuse.exe              Mở MeMuse và trình duyệt (chỉ máy này truy cập được)
  MeMuse.exe --lan        Cho máy khác trong mạng LAN truy cập (máy khác cần key mmk_...)
  MeMuse.exe --port 48000 Đổi cổng (mặc định 47899)
  MeMuse.exe --no-open    Không tự mở trình duyệt
  MeMuse.exe --portable   Lưu dữ liệu ngay cạnh file exe thay vì %LOCALAPPDATA%\\MeMuse
  MeMuse.exe --home <dir> Chọn thư mục dữ liệu
  MeMuse.exe --version
`;

function readArgs(argv) {
  const opts = { open: true, lan: false, portable: false, port: null, home: null, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].split("=", 2);
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (name === "--no-open") opts.open = false;
    else if (name === "--lan") opts.lan = true;
    else if (name === "--portable") opts.portable = true;
    else if (name === "--port") opts.port = Number(value());
    else if (name === "--home") opts.home = value();
    else if (name === "--help" || name === "-h" || name === "/?") opts.help = true;
    else if (name === "--version" || name === "-v") opts.version = true;
    else throw new Error(`Tham số lạ: ${argv[i]}\n\n${HELP}`);
  }
  if (opts.port !== null && !(Number.isInteger(opts.port) && opts.port > 0 && opts.port < 65536)) {
    throw new Error("--port cần một số từ 1 đến 65535");
  }
  return opts;
}

function resolveHome(opts) {
  if (opts.home) return path.resolve(opts.home);
  if (process.env.MEMUSE_HOME) return path.resolve(process.env.MEMUSE_HOME);
  if (opts.portable || fs.existsSync(path.join(exeDir, "MeMuse.portable"))) return exeDir;
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "MeMuse");
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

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
  for (const entry of fs.readdirSync(appRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && path.join(appRoot, entry.name) !== appDir) {
      try {
        fs.rmSync(path.join(appRoot, entry.name), { recursive: true, force: true });
      } catch {
        // still in use by another running copy: leave it
      }
    }
  }
  return { appDir, written };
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

function openBrowser(url) {
  try {
    childProcess.spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {
    // The address is printed below; the user can open it by hand.
  }
}

/** A double-clicked exe owns its console window: keep it open so the message can be read. */
function waitForKey() {
  if (!process.stdin.isTTY) return Promise.resolve();
  console.log("\nNhấn Enter để đóng cửa sổ này...");
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once("data", resolve);
  });
}

async function main() {
  const opts = readArgs(process.argv.slice(2));
  if (opts.help) return console.log(HELP);
  if (opts.version) return console.log(manifest.version);

  process.title = `MeMuse ${manifest.version}`;
  const port = opts.port || Number(process.env.MEMUSE_PORT || 47899);
  const host = opts.lan ? "0.0.0.0" : process.env.MEMUSE_HOST || "127.0.0.1";
  const localUrl = `http://127.0.0.1:${port}`;

  const running = await probeRunning(port);
  if (running) {
    console.log(`MeMuse ${running.version} đang chạy sẵn tại ${localUrl}.`);
    if (opts.open) openBrowser(`${localUrl}/studio.html`);
    return;
  }

  const home = resolveHome(opts);
  fs.mkdirSync(home, { recursive: true });
  const { appDir } = unpackApp(home);
  process.env.MEMUSE_DATA_DIR = process.env.MEMUSE_DATA_DIR || path.join(home, "data");
  process.env.MEMUSE_OUTPUT_DIR = process.env.MEMUSE_OUTPUT_DIR || path.join(home, "output");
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

  const ready = started.app.kameleo.listReadyProfiles().length;
  console.log("");
  console.log(`  Dữ liệu (tài khoản, cài đặt) : ${process.env.MEMUSE_DATA_DIR}`);
  console.log(`  Video và ảnh tạo ra          : ${process.env.MEMUSE_OUTPUT_DIR}`);
  console.log(`  Tài khoản Muse sẵn sàng      : ${ready}`);
  console.log("");
  console.log("  Giữ cửa sổ này mở trong lúc dùng. Đóng cửa sổ (hoặc Ctrl+C) là tắt MeMuse.");
  if (opts.open) openBrowser(`${localUrl}${ready > 0 ? "/studio.html" : "/guide.html"}`);
}

main().catch(async (err) => {
  console.error(`\n[MeMuse] ${err && err.message ? err.message : err}`);
  await waitForKey();
  process.exit(1);
});
