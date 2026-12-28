/**
 * "Start with Windows" for MeMuse.exe: one entry in the current user's Run key, no admin rights.
 * The entry runs a small script that opens `MeMuse.exe --background` without a window; that process restarts the
 * server if it crashes. Nothing here changes who can reach the server: LAN sharing still needs `--lan`.
 */
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const reg = (...args) => childProcess.spawnSync("reg.exe", args, { windowsHide: true, timeout: 15000, encoding: "utf8" });

/** The options worth repeating at sign-in: port, LAN, data folder. One-off switches are dropped. */
export function autostartArgs(args = []) {
  const keep = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i].split("=")[0];
    if (name === "--port" || name === "--home") {
      keep.push(args[i]);
      if (!args[i].includes("=") && args[i + 1] !== undefined) keep.push(args[++i]);
    } else if (name === "--lan" || name === "--portable") keep.push(args[i]);
  }
  return [...keep, "--background"];
}

export function autostartScript(exePath, args) {
  const quote = (s) => `""${String(s).replace(/"/g, "")}""`;
  return `CreateObject("WScript.Shell").Run "${[exePath, ...args].map(quote).join(" ")}", 0, False\r\n`;
}

export class Autostart {
  constructor({ exePath, home, args = [], valueName = "MeMuse" }) {
    this.exePath = exePath;
    this.args = args;
    this.valueName = valueName;
    this.script = path.join(home, "autostart.vbs");
    this.supported = process.platform === "win32" && Boolean(exePath);
  }

  /** On only when the entry points at this copy's script: another copy's entry is not ours to report or remove. */
  isEnabled() {
    if (!this.supported || !fs.existsSync(this.script)) return false;
    const r = reg("query", RUN_KEY, "/v", this.valueName);
    return r.status === 0 && String(r.stdout).toLowerCase().includes(path.basename(path.dirname(this.script)).toLowerCase()) && String(r.stdout).includes("autostart.vbs");
  }

  set(enabled) {
    if (!this.supported) throw new Error("Chỉ bản MeMuse.exe mới tự mở cùng Windows được.");
    if (enabled) {
      // UTF-16 with a mark: the only encoding Windows Script Host reads correctly for any user name.
      fs.writeFileSync(this.script, `\ufeff${autostartScript(this.exePath, autostartArgs(this.args))}`, "utf16le");
      const r = reg("add", RUN_KEY, "/v", this.valueName, "/t", "REG_SZ", "/d", `wscript.exe "${this.script}"`, "/f");
      if (r.status !== 0) throw new Error("Windows không cho ghi mục tự mở cùng Windows.");
    } else {
      if (this.isEnabled()) reg("delete", RUN_KEY, "/v", this.valueName, "/f");
      fs.rmSync(this.script, { force: true });
    }
    return this.isEnabled();
  }
}
