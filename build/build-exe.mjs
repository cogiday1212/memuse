/**
 * Builds dist/MeMuse.exe: a copy of the Node runtime with the whole app packed inside (Node SEA).
 *
 *   node build/build-exe.mjs            # needs Node >= 25.5 on Windows x64
 *   node build/build-exe.mjs --no-icon  # skip the icon step (which downloads the rcedit tool once)
 *
 * Also writes dist/MeMuse-<version>-win-x64.exe, a .zip with the helper scripts, and a .sha256.txt for each.
 */
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const WORK = path.join(DIST, ".work");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const withIcon = !process.argv.includes("--no-icon");

/** Everything the running app reads from its own folder. */
const APP_PATHS = ["server.mjs", "package.json", "LICENSE", "src", "public", "scripts", "skill"];
/** Extra files that go in the zip next to the exe. */
const ZIP_EXTRAS = ["README.md", "LICENSE", "1-CLICK-START-LAN.bat", "1-CLICK-OPEN-FIREWALL-47899.bat"];

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function run(cmd, args, opts = {}) {
  const res = childProcess.spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`${path.basename(cmd)} exited with ${res.status}`);
}

function listFiles(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) throw new Error(`Missing ${rel}`);
  if (fs.statSync(abs).isFile()) return [rel];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => listFiles(path.posix.join(rel, e.name)));
}

/** A copy of node.exe that shows as MeMuse in Explorer and Task Manager. Falls back to the plain copy. */
function prepareBaseExe() {
  const base = path.join(WORK, "base.exe");
  fs.copyFileSync(process.execPath, base);
  if (!withIcon) return base;
  try {
    const tools = path.join(WORK, "tools");
    fs.mkdirSync(tools, { recursive: true });
    fs.writeFileSync(path.join(tools, "package.json"), JSON.stringify({ name: "memuse-build-tools", private: true }));
    run("npm install --no-audit --no-fund --silent rcedit@4", [], { cwd: tools, shell: true });
    const rcedit = path.join(tools, "node_modules", "rcedit", "bin", "rcedit-x64.exe");
    const strings = {
      FileDescription: "MeMuse",
      ProductName: "MeMuse",
      CompanyName: "MeMuse contributors",
      LegalCopyright: "MIT License. Includes the Node.js runtime (c) Node.js contributors.",
      OriginalFilename: "MeMuse.exe",
      InternalName: "MeMuse",
    };
    run(rcedit, [
      base,
      "--set-icon", path.join(ROOT, "public", "favicon.ico"),
      "--set-file-version", pkg.version,
      "--set-product-version", pkg.version,
      ...Object.entries(strings).flatMap(([k, v]) => ["--set-version-string", k, v]),
    ]);
  } catch (err) {
    console.warn(`[build] Icon step skipped (${err.message}). The exe will carry the Node icon.`);
    fs.copyFileSync(process.execPath, base);
  }
  return base;
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

const files = APP_PATHS.flatMap(listFiles).map((rel) => {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  return { path: rel, size: buf.length, sha256: sha256(buf) };
});
const buildId = sha256(JSON.stringify(files)).slice(0, 10);
const manifestPath = path.join(WORK, "manifest.json");
fs.writeFileSync(manifestPath, JSON.stringify({ version: pkg.version, buildId, files }));

const exePath = path.join(DIST, "MeMuse.exe");
// Paths are relative to the repo root on purpose: the entry script's path is stored inside the exe,
// and an absolute one would publish the name of the folder it was built in.
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join("/");
const seaConfig = {
  main: "build/launcher.cjs",
  executable: rel(prepareBaseExe()),
  output: rel(exePath),
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  assets: {
    "manifest.json": rel(manifestPath),
    ...Object.fromEntries(files.map((f) => [`app/${f.path}`, f.path])),
  },
};
const seaConfigPath = path.join(WORK, "sea-config.json");
fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));
run(process.execPath, [`--build-sea=${rel(seaConfigPath)}`], { cwd: ROOT });

const stem = `MeMuse-${pkg.version}-win-x64`;
const releaseExe = path.join(DIST, `${stem}.exe`);
fs.copyFileSync(exePath, releaseExe);

const zipDir = path.join(WORK, stem);
fs.mkdirSync(zipDir, { recursive: true });
fs.copyFileSync(exePath, path.join(zipDir, "MeMuse.exe"));
for (const rel of ZIP_EXTRAS) fs.copyFileSync(path.join(ROOT, rel), path.join(zipDir, rel));
const releaseZip = path.join(DIST, `${stem}.zip`);
run("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${zipDir}\\*' -DestinationPath '${releaseZip}' -CompressionLevel Optimal -Force`]);

for (const artifact of [releaseExe, releaseZip]) {
  const sum = sha256(fs.readFileSync(artifact));
  fs.writeFileSync(`${artifact}.sha256.txt`, `${sum}  ${path.basename(artifact)}\n`);
  console.log(`[build] ${path.basename(artifact)}  ${(fs.statSync(artifact).size / 1048576).toFixed(1)} MB  sha256 ${sum}`);
}
fs.rmSync(WORK, { recursive: true, force: true });
console.log(`[build] MeMuse ${pkg.version} (build ${buildId}, ${files.length} files packed, Node ${process.version})`);
