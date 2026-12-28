/**
 * MeMuse — Pure-Node Native Browser CDP Engine.
 *
 * Runs isolated per-account Chrome / Microsoft Edge / Brave / Chromium profiles
 * directly via built-in Node 22+ `globalThis.WebSocket` over `--remote-debugging-port`
 * — ZERO Kameleo required, ZERO `npm install`, ZERO `playwright-core` required.
 */
import childProcess from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function discoverSystemBrowser(customPath = "") {
  const candidates = [];
  if (customPath && String(customPath).trim()) {
    candidates.push({ kind: "custom", path: String(customPath).trim() });
  }
  if (process.env.MEMUSE_CHROME_BIN) {
    candidates.push({ kind: "env", path: process.env.MEMUSE_CHROME_BIN });
  }

  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    candidates.push(
      { kind: "chrome", path: path.join(pf, "Google", "Chrome", "Application", "chrome.exe") },
      { kind: "chrome", path: path.join(pf86, "Google", "Chrome", "Application", "chrome.exe") },
      { kind: "chrome", path: path.join(local, "Google", "Chrome", "Application", "chrome.exe") },
      { kind: "brave", path: path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { kind: "brave", path: path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { kind: "edge", path: path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe") },
      { kind: "edge", path: path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe") }
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      { kind: "chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { kind: "brave", path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
      { kind: "edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { kind: "chromium", path: "/Applications/Chromium.app/Contents/MacOS/Chromium" }
    );
  } else {
    candidates.push(
      { kind: "chrome", path: "/usr/bin/google-chrome" },
      { kind: "chromium", path: "/usr/bin/chromium" },
      { kind: "chromium", path: "/usr/bin/chromium-browser" },
      { kind: "brave", path: "/usr/bin/brave-browser" },
      { kind: "edge", path: "/usr/bin/microsoft-edge" }
    );
  }

  for (const c of candidates) {
    try {
      if (c.path && fs.existsSync(c.path) && fs.statSync(c.path).isFile()) {
        return { found: true, kind: c.kind, executablePath: c.path };
      }
    } catch {}
  }
  return { found: false, kind: null, executablePath: null };
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

function httpJson(url, { method = "GET", timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, data: body ? JSON.parse(body) : null });
        } catch {
          resolve({ status: res.statusCode, data: null });
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("cdp_http_timeout")));
    req.on("error", reject);
    req.end();
  });
}

function sanitizeProfileDirName(key) {
  return (
    String(key || "default")
      .replace(/^native:/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "default"
  );
}

function toCdpCookie(c) {
  if (!c || !c.name) return null;
  const out = {
    name: String(c.name),
    value: String(c.value ?? ""),
  };
  if (c.url) out.url = String(c.url);
  else {
    out.domain = String(c.domain || ".muse.ai");
    out.path = String(c.path || "/");
  }
  if (typeof c.secure === "boolean") out.secure = c.secure;
  if (typeof c.httpOnly === "boolean") out.httpOnly = c.httpOnly;
  if (c.sameSite && ["Strict", "Lax", "None"].includes(c.sameSite)) out.sameSite = c.sameSite;
  if (Number.isFinite(c.expires) && c.expires > 0) out.expires = Number(c.expires);
  return out;
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async open(timeoutMs = 10000) {
    if (typeof globalThis.WebSocket !== "function") {
      throw new Error("Node.js >= 22 (globalThis.WebSocket) is required for Native CDP Engine");
    }
    const ws = new globalThis.WebSocket(this.wsUrl);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("CDP WebSocket open timeout")), timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(t);
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(t);
        reject(new Error("CDP WebSocket connection error"));
      });
    });

    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data || ""));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) {
          reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          resolve(msg.result || {});
        }
      } else if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const cb of [...set]) {
            try { cb(msg.params || {}); } catch {}
          }
        }
      }
    });

    ws.addEventListener("close", () => {
      this.closed = true;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(cb);
    return () => this.listeners.get(method)?.delete(cb);
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.closed || !this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error(`CDP socket closed (${method})`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }
}

function buildLocatorShim(page, selector, filters = [], pickMode = null) {
  const queryCode = `(() => {
    const sel = ${JSON.stringify(selector)};
    const filters = ${JSON.stringify(filters.map((f) => ({ source: f.source, flags: f.flags })))};
    const pickMode = ${JSON.stringify(pickMode)};
    let els = Array.from(document.querySelectorAll(sel));
    for (const fl of filters) {
      const re = new RegExp(fl.source, fl.flags);
      els = els.filter((el) => re.test((el.innerText || el.textContent || "").trim()));
    }
    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const target = pickMode === "first" ? els[0] : (els.find(isVis) || els[0] || null);
    return { elsCount: els.length, hasTarget: Boolean(target), targetVisible: isVis(target) };
  })()`;

  const withTargetCode = (bodyJs) => `(() => {
    const sel = ${JSON.stringify(selector)};
    const filters = ${JSON.stringify(filters.map((f) => ({ source: f.source, flags: f.flags })))};
    const pickMode = ${JSON.stringify(pickMode)};
    let els = Array.from(document.querySelectorAll(sel));
    for (const fl of filters) {
      const re = new RegExp(fl.source, fl.flags);
      els = els.filter((el) => re.test((el.innerText || el.textContent || "").trim()));
    }
    const isVis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const el = pickMode === "first" ? els[0] : (els.find(isVis) || els[0] || null);
    if (!el) return { __missing: true };
    ${bodyJs}
  })()`;

  return {
    first() {
      return buildLocatorShim(page, selector, filters, "first");
    },
    filter({ hasText } = {}) {
      if (!hasText) return this;
      const re = hasText instanceof RegExp ? hasText : new RegExp(String(hasText).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      return buildLocatorShim(page, selector, [...filters, { source: re.source, flags: re.flags }], pickMode);
    },
    async count() {
      const res = await page.evaluate(queryCode);
      return Number(res?.elsCount || 0);
    },
    async isVisible({ timeout = 0 } = {}) {
      const deadline = Date.now() + Math.max(0, timeout);
      do {
        const res = await page.evaluate(queryCode).catch(() => null);
        if (res?.targetVisible) return true;
        if (Date.now() >= deadline) return false;
        await sleep(150);
      } while (true);
    },
    async waitFor({ state = "visible", timeout = 5000 } = {}) {
      const ok = state === "visible" ? await this.isVisible({ timeout }) : (await this.count()) > 0;
      if (!ok) throw new Error(`locator.waitFor timeout: ${selector}`);
    },
    async isDisabled() {
      const res = await page.evaluate(withTargetCode("return { val: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true') };"));
      return res?.__missing ? true : Boolean(res?.val);
    },
    async innerText() {
      const res = await page.evaluate(withTargetCode("return { val: String(el.innerText || el.textContent || '') };"));
      return res?.__missing ? "" : String(res?.val || "");
    },
    async inputValue() {
      const res = await page.evaluate(withTargetCode("return { val: String('value' in el ? el.value : (el.textContent || '')) };"));
      return res?.__missing ? "" : String(res?.val || "");
    },
    async click({ timeout = 4000 } = {}) {
      await this.waitFor({ state: "visible", timeout }).catch(() => {});
      await page.evaluate(withTargetCode("el.scrollIntoView?.({block:'center'}); el.focus?.(); el.click(); return { ok: true };"));
    },
    async fill(value) {
      await page.evaluate(
        withTargetCode(`
          const v = ${JSON.stringify(String(value ?? ""))};
          el.focus?.();
          if (el.isContentEditable) {
            el.textContent = v;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: v }));
          } else {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, v); else el.value = v;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return { ok: true };
        `)
      );
    },
    async pressSequentially(text, { delay = 20 } = {}) {
      await this.click().catch(() => {});
      await page.keyboard.type(String(text || ""), { delay });
    },
    async press(key) {
      await this.click().catch(() => {});
      await page.keyboard.press(key);
    },
    async setInputFiles(files) {
      const list = (Array.isArray(files) ? files : [files]).map((p) => path.resolve(String(p)));
      const doc = await page._cdp.send("DOM.getDocument", { depth: 1 });
      const q = await page._cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector });
      if (!q?.nodeId) throw new Error(`File input not found: ${selector}`);
      await page._cdp.send("DOM.setFileInputFiles", { nodeId: q.nodeId, files: list });
    },
  };
}

function createPageShim(cdp, cdpPort) {
  const responseHandlers = new Set();
  let lastUrl = "about:blank";

  cdp.on("Page.frameNavigated", (params) => {
    if (!params?.frame?.parentId && params?.frame?.url) lastUrl = params.frame.url;
  });
  cdp.on("Network.responseReceived", (params) => {
    const r = params?.response;
    if (!r) return;
    const wrapped = {
      url: () => r.url || "",
      status: () => Number(r.status || 0),
      ok: () => Number(r.status || 0) >= 200 && Number(r.status || 0) < 300,
    };
    for (const cb of [...responseHandlers]) {
      try { cb(wrapped); } catch {}
    }
  });

  const page = {
    _cdp: cdp,
    url() {
      return lastUrl;
    },
    async bringToFront() {
      await cdp.send("Page.bringToFront").catch(() => {});
    },
    frames() {
      return [page];
    },
    mainFrame() {
      return page;
    },
    on(event, cb) {
      if (event === "response") responseHandlers.add(cb);
    },
    off(event, cb) {
      if (event === "response") responseHandlers.delete(cb);
    },
    async evaluate(fnOrStr, arg) {
      let expr;
      if (typeof fnOrStr === "string") {
        expr = fnOrStr;
      } else if (typeof fnOrStr === "function") {
        expr = arg === undefined ? `(${fnOrStr.toString()})()` : `(${fnOrStr.toString()})(${JSON.stringify(arg)})`;
      } else {
        throw new Error("page.evaluate expects function or string");
      }
      const res = await cdp.send(
        "Runtime.evaluate",
        {
          expression: expr,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        },
        180_000
      );
      if (res.exceptionDetails) {
        const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "evaluate error";
        throw new Error(msg);
      }
      return res.result?.value;
    },
    async goto(url, { timeout = 45000 } = {}) {
      const target = String(url);
      let loadedResolve;
      const loaded = new Promise((resolve) => (loadedResolve = resolve));
      const off = cdp.on("Page.domContentEventFired", () => loadedResolve());
      const nav = await cdp.send("Page.navigate", { url: target }, timeout);
      if (nav.errorText) {
        off();
        throw new Error(`page.goto: ${nav.errorText} at ${target}`);
      }
      await Promise.race([loaded, sleep(Math.min(timeout, 25000))]);
      off();
      lastUrl = await page.evaluate(() => location.href).catch(() => target);
      return { url: lastUrl };
    },
    async reload({ timeout = 20000 } = {}) {
      await cdp.send("Page.reload", {}, timeout).catch(() => {});
      await sleep(1200);
      lastUrl = await page.evaluate(() => location.href).catch(() => lastUrl);
    },
    async waitForFunction(fn, { timeout = 10000 } = {}) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const ok = await page.evaluate(fn).catch(() => false);
        if (ok) return true;
        await sleep(250);
      }
      return false;
    },
    async waitForResponse(predicate, { timeout = 10000 } = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          responseHandlers.delete(onResp);
          reject(new Error("waitForResponse timeout"));
        }, timeout);
        const onResp = (r) => {
          let match = false;
          try { match = typeof predicate === "function" ? predicate(r) : String(r.url()).includes(String(predicate)); } catch {}
          if (match) {
            clearTimeout(timer);
            responseHandlers.delete(onResp);
            resolve(r);
          }
        };
        responseHandlers.add(onResp);
      });
    },
    async waitForURL(predicate, { timeout = 15000 } = {}) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const u = await page.evaluate(() => location.href).catch(() => lastUrl);
        lastUrl = u;
        let urlObj;
        try { urlObj = new URL(u); } catch { urlObj = { href: u }; }
        const ok = predicate instanceof RegExp ? predicate.test(u) : typeof predicate === "function" ? predicate(urlObj) : u.includes(String(predicate));
        if (ok) return true;
        await sleep(300);
      }
      throw new Error("waitForURL timeout");
    },
    keyboard: {
      async insertText(text) {
        await cdp.send("Input.insertText", { text: String(text || "") });
      },
      async type(text, { delay = 20 } = {}) {
        for (const ch of String(text || "")) {
          await cdp.send("Input.dispatchKeyEvent", { type: "char", text: ch });
          if (delay > 0) await sleep(delay);
        }
      },
      async press(key) {
        const keyMap = {
          Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
          Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
          Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
          Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
        };
        const spec = keyMap[key] || { key: String(key), code: String(key), text: String(key).length === 1 ? String(key) : undefined };
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...spec });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...spec });
      },
    },
    locator(selector) {
      return buildLocatorShim(page, selector);
    },
    async close() {
      cdp.close();
      void cdpPort;
    },
  };
  return page;
}

/**
 * Leaves out browser parts an account window never uses. Measured on muse.ai (2026-12-28, private memory):
 * Edge window 368 -> 269 MB and 19 -> 11 processes; in the background Edge 282 -> 248 MB, Chrome 280 -> 237 MB.
 * Site isolation, the sandbox and image loading are left as they are.
 */
export const LIGHT_BROWSER_FLAGS = [
  "--disable-features=Translate,MediaRouter,OptimizationHints,msEdgeSidebarV2,msHubApps,msUndersideButton,msStartupBoost,BraveRewards,BraveWallet,BraveVPN",
  "--disable-extensions",
  "--disable-component-extensions-with-background-pages",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-breakpad",
  "--mute-audio",
  "--renderer-process-limit=1",
  "--disk-cache-size=52428800",
];

export class NativeBrowserEngine {
  constructor(profilesRootDir) {
    this.profilesRootDir = profilesRootDir;
    this.running = new Map(); // profileKey -> { child, cdpPort, pid, headless, profileDir, language, timezone, executablePath }
  }

  runningCount() {
    return this.running.size;
  }

  isRunning(profileKey) {
    return this.running.has(String(profileKey || ""));
  }

  async startProfile(profileKey, { executablePath = "", proxyUrl = "", headless = true, language = "en-US", timezone = "America/New_York", startUrl = "about:blank", extraArgs = [] } = {}) {
    const key = String(profileKey || "native:default");
    const existing = this.running.get(key);
    if (existing && existing.child && existing.child.exitCode === null) {
      return { ok: true, cdpPort: existing.cdpPort, wsEndpoint: `http://127.0.0.1:${existing.cdpPort}`, reused: true, headless: existing.headless };
    }

    const bin = executablePath || discoverSystemBrowser().executablePath;
    if (!bin || !fs.existsSync(bin)) {
      throw new Error("Không tìm thấy trình duyệt Chrome / Edge / Brave trên máy. Hãy cài Google Chrome hoặc Microsoft Edge.");
    }

    const dirName = sanitizeProfileDirName(key);
    const profileDir = path.join(this.profilesRootDir, dirName);
    fs.mkdirSync(profileDir, { recursive: true });
    const cdpPort = await getFreeLoopbackPort();

    const args = [
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-dev-shm-usage",
      "--password-store=basic",
      ...LIGHT_BROWSER_FLAGS,
      `--lang=${language || "en-US"}`,
      ...(proxyUrl ? [`--proxy-server=${proxyUrl}`] : []),
      ...(headless ? ["--headless=new", "--disable-gpu"] : ["--window-size=1100,820"]),
      ...extraArgs,
      startUrl || "about:blank",
    ];

    const child = childProcess.spawn(bin, args, {
      stdio: "ignore",
      windowsHide: Boolean(headless),
      detached: false,
    });
    child.on("exit", () => {
      if (this.running.get(key)?.child === child) {
        this.running.delete(key);
      }
    });

    const entry = { child, cdpPort, pid: child.pid, headless: Boolean(headless), profileDir, language, timezone, executablePath: bin };
    this.running.set(key, entry);

    const deadline = Date.now() + 18_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        this.running.delete(key);
        throw new Error(`Browser exited early (code=${child.exitCode})`);
      }
      try {
        const res = await httpJson(`http://127.0.0.1:${cdpPort}/json/version`, { timeoutMs: 1200 });
        if (res.status === 200 && res.data?.webSocketDebuggerUrl) {
          return { ok: true, cdpPort, pid: child.pid, wsEndpoint: `http://127.0.0.1:${cdpPort}`, headless: Boolean(headless), profileDir };
        }
      } catch {}
      await sleep(250);
    }

    await this.stopProfile(key);
    throw new Error(`Native browser CDP did not respond on :${cdpPort} within 18s`);
  }

  async stopProfile(profileKey) {
    const key = String(profileKey || "");
    const entry = this.running.get(key);
    if (!entry) return { ok: true, alreadyStopped: true };
    this.running.delete(key);
    const pid = entry.pid || entry.child?.pid;
    if (pid) {
      if (process.platform === "win32") {
        try {
          childProcess.spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 6000 });
        } catch {}
      } else {
        try { entry.child.kill("SIGTERM"); } catch {}
        await sleep(300);
        try { entry.child.kill("SIGKILL"); } catch {}
      }
    }
    return { ok: true, stopped: key };
  }

  async stopIdleProfiles(busyKeys = new Set()) {
    let stopped = 0;
    for (const key of [...this.running.keys()]) {
      if (busyKeys.has(key)) continue;
      await this.stopProfile(key);
      stopped += 1;
    }
    return stopped;
  }

  async connectCdp(cdpPort, { timezone = "America/New_York", language = "en-US" } = {}) {
    let target = null;
    try {
      const listRes = await httpJson(`http://127.0.0.1:${cdpPort}/json/list`, { timeoutMs: 3000 });
      const pages = Array.isArray(listRes.data) ? listRes.data.filter((t) => t.type === "page" && t.webSocketDebuggerUrl) : [];
      target = pages[0] || null;
    } catch {}

    if (!target) {
      const created = await httpJson(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: "PUT", timeoutMs: 4000 });
      target = created.data;
    }
    if (!target?.webSocketDebuggerUrl) {
      throw new Error(`No CDP page target available on :${cdpPort}`);
    }

    const cdp = new CdpSession(target.webSocketDebuggerUrl);
    await cdp.open();

    await cdp.send("Page.enable").catch(() => {});
    await cdp.send("Runtime.enable").catch(() => {});
    await cdp.send("Network.enable").catch(() => {});
    await cdp.send("DOM.enable").catch(() => {});

    // Scrub HeadlessChrome UA & align language/timezone cleanly
    try {
      const ver = await cdp.send("Browser.getVersion");
      const rawUa = String(ver?.userAgent || "");
      const cleanUa = rawUa.replace(/HeadlessChrome\//g, "Chrome/");
      if (cleanUa) {
        await cdp.send("Network.setUserAgentOverride", {
          userAgent: cleanUa,
          acceptLanguage: `${language || "en-US"},en;q=0.9`,
        });
      }
    } catch {}

    if (timezone) {
      await cdp.send("Emulation.setTimezoneOverride", { timezoneId: timezone }).catch(() => {});
    }
    await cdp
      .send("Page.addScriptToEvaluateOnNewDocument", {
        source: "try{Object.defineProperty(navigator,'webdriver',{get:()=>false});}catch(e){}",
      })
      .catch(() => {});

    const page = createPageShim(cdp, cdpPort);
    const ctx = {
      pages: () => [page],
      newPage: async () => page,
      waitForEvent: async (_ev, { timeout = 3000 } = {}) => {
        await sleep(Math.min(timeout, 1500));
        return null;
      },
      async addCookies(rawCookies = []) {
        const cookies = rawCookies.map(toCdpCookie).filter(Boolean);
        if (!cookies.length) return;
        await cdp.send("Network.setCookies", { cookies });
      },
      async cookies(urls = []) {
        const params = Array.isArray(urls) && urls.length ? { urls } : {};
        const r = await cdp.send("Network.getCookies", params);
        return (r?.cookies || []).map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: Boolean(c.httpOnly),
          secure: Boolean(c.secure),
          sameSite: c.sameSite || undefined,
        }));
      },
      async clearCookies() {
        await cdp.send("Network.clearBrowserCookies").catch(() => {});
      },
    };

    return {
      contexts: () => [ctx],
      newContext: async () => ctx,
      close: async () => {
        cdp.close();
      },
    };
  }
}
