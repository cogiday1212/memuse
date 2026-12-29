/**
 * MeMuse account and browser bridge: Chrome / Edge on the PC over CDP, or Kameleo when the user runs it.
 *
 * CRITICAL COEXISTENCE INVARIANT:
 *   Kameleo's port 5055 may be shared with profiles that belong to other tools.
 *   NEVER call `/api/v1/sessions/kill-all`, `/general/terminate`, or `taskkill` on Kameleo.Engine.exe!
 *   Every profile created/managed by MeMuse carries `tags: ["memuse", "muse_studio", ...]` and prefix `memuse_`.
 *   Only profiles carrying that tag/prefix may be started, stopped, updated, or listed as ours.
 */
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  buildMemuseSessionUsername,
  isSessionCapableProxy,
  locatePlaywrightCore,
  parseProxyLine,
  probeHttpProxyPort,
  probeMetaAuthPort,
  sanitizeSessionTag,
} from "./proxy-login-pool.mjs";
import { pollSmvMailOtp } from "./smvmail.mjs";
import {
  extractCustomWebmailApiBase,
  extractTempMailPlusEpin,
  getCustomWebmailBaseline,
  getTempMailPlusMaxId,
  isTempMailPlusDomain,
  normalizeMultiLineAccountBlocks,
  pollCustomWebmailOtp,
  pollTempMailPlusOtp,
} from "./tempmail-plus.mjs";
import {
  HET_TOKEN_RE,
  NHAC_RE,
  compileXuongShotPrompt,
  phanLoaiViec,
} from "./xuong-phim-lane.mjs";
import { MuseNoiseChannelManager } from "./muse-noise-channel.mjs";
import { NativeBrowserEngine, discoverSystemBrowser } from "./native-browser-engine.mjs";

const require = createRequire(import.meta.url);

const BULK_CORE_CANDIDATES = [
  path.resolve("addons", "bulk-core.cjs"),
];

const KAMELEO_APPSETTINGS_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA || "", "Programs", "Kameleo", "appsettings.json"),
];

const KAMELEO_CLI_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA || "", "Programs", "Kameleo", "Kameleo.CLI.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Programs", "Kameleo", "Kameleo.Engine.exe"),
];

const MEMUSE_TAG = "memuse";
const MEMUSE_PREFIX = "memuse_";
const TEAM_BUNDLE_PREFIX = "MUSE4AI_TEAM_V2|";
const STAGGER_LAUNCH_MS = 400;
const COOLDOWN_EXHAUSTED_MS = 3 * 3600 * 1000;

const COUNTRY_LOCALE_MAP = {
  US: { timezone: "America/New_York", language: "en-US" },
  CA: { timezone: "America/Toronto", language: "en-CA" },
  GB: { timezone: "Europe/London", language: "en-GB" },
  IE: { timezone: "Europe/Dublin", language: "en-IE" },
  FR: { timezone: "Europe/Paris", language: "fr-FR" },
  DE: { timezone: "Europe/Berlin", language: "de-DE" },
  NL: { timezone: "Europe/Amsterdam", language: "nl-NL" },
  BE: { timezone: "Europe/Brussels", language: "fr-BE" },
  ES: { timezone: "Europe/Madrid", language: "es-ES" },
  IT: { timezone: "Europe/Rome", language: "it-IT" },
  PT: { timezone: "Europe/Lisbon", language: "pt-PT" },
  CH: { timezone: "Europe/Zurich", language: "de-CH" },
  AT: { timezone: "Europe/Vienna", language: "de-AT" },
  SE: { timezone: "Europe/Stockholm", language: "sv-SE" },
  NO: { timezone: "Europe/Oslo", language: "nb-NO" },
  DK: { timezone: "Europe/Copenhagen", language: "da-DK" },
  FI: { timezone: "Europe/Helsinki", language: "fi-FI" },
  PL: { timezone: "Europe/Warsaw", language: "pl-PL" },
  CZ: { timezone: "Europe/Prague", language: "cs-CZ" },
  HU: { timezone: "Europe/Budapest", language: "hu-HU" },
  GR: { timezone: "Europe/Athens", language: "el-GR" },
  BG: { timezone: "Europe/Sofia", language: "bg-BG" },
  HR: { timezone: "Europe/Zagreb", language: "hr-HR" },
  RS: { timezone: "Europe/Belgrade", language: "sr-RS" },
  LU: { timezone: "Europe/Luxembourg", language: "fr-LU" },
  CY: { timezone: "Asia/Nicosia", language: "el-CY" },
  AL: { timezone: "Europe/Tirane", language: "sq-AL" },
  GE: { timezone: "Asia/Tbilisi", language: "ka-GE" },
  SG: { timezone: "Asia/Singapore", language: "en-SG" },
  VN: { timezone: "Asia/Ho_Chi_Minh", language: "vi-VN" },
  JP: { timezone: "Asia/Tokyo", language: "ja-JP" },
  KR: { timezone: "Asia/Seoul", language: "ko-KR" },
  HK: { timezone: "Asia/Hong_Kong", language: "zh-HK" },
  TW: { timezone: "Asia/Taipei", language: "zh-TW" },
  TH: { timezone: "Asia/Bangkok", language: "th-TH" },
  MY: { timezone: "Asia/Kuala_Lumpur", language: "ms-MY" },
  PH: { timezone: "Asia/Manila", language: "en-PH" },
  ID: { timezone: "Asia/Jakarta", language: "id-ID" },
  AU: { timezone: "Australia/Sydney", language: "en-AU" },
  NZ: { timezone: "Pacific/Auckland", language: "en-NZ" },
  AE: { timezone: "Asia/Dubai", language: "en-AE" },
  ZA: { timezone: "Africa/Johannesburg", language: "en-ZA" },
  KE: { timezone: "Africa/Nairobi", language: "en-KE" },
  BR: { timezone: "America/Sao_Paulo", language: "pt-BR" },
  AR: { timezone: "America/Argentina/Buenos_Aires", language: "es-AR" },
  CL: { timezone: "America/Santiago", language: "es-CL" },
  CO: { timezone: "America/Bogota", language: "es-CO" },
  PE: { timezone: "America/Lima", language: "es-PE" },
  GT: { timezone: "America/Guatemala", language: "es-GT" },
  SV: { timezone: "America/El_Salvador", language: "es-SV" },
};

const BLACKLISTED_FLAG_RE =
  /^--(enable-automation|disable-blink-features=AutomationControlled|test-type|incognito|remote-debugging-port|user-data-dir)/i;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function localeForCountry(countryCode) {
  const cc = String(countryCode || "").trim().toUpperCase();
  return COUNTRY_LOCALE_MAP[cc] || { timezone: "America/New_York", language: "en-US" };
}

function loadExternalBulkCore() {
  for (const fp of BULK_CORE_CANDIDATES) {
    try {
      if (fs.existsSync(fp)) {
        return require(fp);
      }
    } catch {}
  }
  return null;
}

// --- Built-in lightweight fallbacks when standalone MeMuse runs without bulk-core.cjs ---
function decodeBase32Fallback(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = String(input || "").replace(/[\s=-]+/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = alphabet.indexOf(clean[i]);
    if (idx < 0) throw new Error("Invalid Base32 TOTP secret");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function computeTotpFallback(secret, nowMs = Date.now(), stepSec = 30, digits = 6) {
  const key = decodeBase32Fallback(secret);
  const counter = Math.floor(nowMs / 1000 / stepSec);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    Math.pow(10, digits);
  return String(code).padStart(digits, "0");
}

function encodeTeamBundleFallback({ alias, cookies, proxy }) {
  const payload = JSON.stringify({
    v: 2,
    alias: alias || "",
    proxy: proxy || null,
    cookies: cookies || [],
  });
  return `${TEAM_BUNDLE_PREFIX}${Buffer.from(payload, "utf8").toString("base64")}`;
}

function parseCookieHeaderFallback(raw) {
  const clean = String(raw || "").trim().replace(/^cookie\s*:\s*/i, "");
  const out = [];
  for (const part of clean.split(";")) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf("=");
    if (eq <= 0) continue;
    const name = p.slice(0, eq).trim();
    const value = p.slice(eq + 1).trim();
    if (!name) continue;
    out.push({
      name,
      value,
      domain: ".muse.ai",
      path: "/",
      secure: true,
      httpOnly: false,
    });
  }
  return out;
}

export function formatMaskedProxyLabel(rawOrParsed) {
  const p = typeof rawOrParsed === "string" ? parseProxyLine(rawOrParsed) : rawOrParsed;
  if (!p || !p.host || !p.port) return "";
  return `${p.scheme || "http"}://${p.host}:${p.port}`;
}

export function parseProxyList(proxyText = "") {
  const lines = String(proxyText || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
  const out = [];
  for (const raw of lines) {
    const parsed = parseProxyLine(raw);
    if (!parsed) continue;
    out.push({
      raw,
      parsed,
      label: formatMaskedProxyLabel(parsed),
      rotating: isSessionCapableProxy(parsed),
    });
  }
  return out;
}

/** The pasted lines exactly as the parser numbers them: `account.line` is a 1-based index into this list. */
export function importLines(text) {
  return normalizeMultiLineAccountBlocks(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
}

export function assignProxyListToAccounts(accounts = [], proxyText = "", { maxPerProxy = 3, requireProxyList = false, pairByLine = false } = {}) {
  const cap = Math.max(1, Math.min(20, Math.floor(Number(maxPerProxy) || 3)));
  if (pairByLine) {
    // One proxy per account, matched by position: the account on line N uses the proxy on line N.
    // A missing or unreadable proxy stops the import instead of quietly shifting every later pair.
    const proxyLines = importLines(proxyText);
    for (const a of accounts) {
      if (a.proxy) {
        a.proxyLabel = a.proxyLabel || formatMaskedProxyLabel(a.proxy);
        continue;
      }
      const raw = proxyLines[(a.line || 0) - 1];
      if (!raw) {
        throw new Error(`Mỗi tài khoản một proxy: tài khoản ở dòng ${a.line} chưa có proxy cùng dòng (danh sách proxy có ${proxyLines.length} dòng).`);
      }
      const parsed = parseProxyLine(raw);
      if (!parsed) throw new Error(`Mỗi tài khoản một proxy: dòng proxy ${a.line} không đọc được.`);
      a.proxy = raw;
      a.proxyLabel = formatMaskedProxyLabel(parsed);
    }
    return { accounts, proxyCount: proxyLines.length, maxPerProxy: 1 };
  }
  const list = parseProxyList(proxyText);
  const needing = accounts.filter((a) => !a.proxy);
  if (requireProxyList && list.length === 0 && needing.length > 0) {
    throw new Error("Chưa dán danh sách proxy nào (chế độ chỉ dùng list proxy dán)");
  }
  if (list.length > 0 && needing.length > 0) {
    const hasRotating = list.some((p) => p.rotating);
    if (!hasRotating && needing.length > list.length * cap) {
      throw new Error(
        `Quá tải proxy: có ${needing.length} acc nhưng chỉ ${list.length} proxy tĩnh (giới hạn tối đa ${cap} acc/proxy = ${list.length * cap} slot). Hãy dán thêm proxy hoặc tăng giới hạn.`
      );
    }
    let rr = 0;
    for (const a of accounts) {
      if (a.proxy) {
        a.proxyLabel = a.proxyLabel || formatMaskedProxyLabel(a.proxy);
        continue;
      }
      const picked = list[rr++ % list.length];
      a.proxy = picked.raw;
      a.proxyLabel = picked.label;
    }
  } else {
    for (const a of accounts) {
      if (a.proxy && !a.proxyLabel) a.proxyLabel = formatMaskedProxyLabel(a.proxy);
    }
  }
  return { accounts, proxyCount: list.length, maxPerProxy: cap };
}

function ensurePersistentCookiesLocal(rawCookies = []) {
  const nowSec = Math.floor(Date.now() / 1000);
  return (Array.isArray(rawCookies) ? rawCookies : [])
    .filter((c) => c && c.name)
    .map((c) => {
      const exp = Number(c.expires || c.expirationDate || 0);
      if (Number.isFinite(exp) && exp > 0) return c;
      return {
        ...c,
        expires: nowSec + (c.name === "hatch_native_auth_temp" ? 3600 : 30 * 86400),
      };
    });
}

export function parseBulkFallback(text) {
  const lines = normalizeMultiLineAccountBlocks(text)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
  const accounts = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith(TEAM_BUNDLE_PREFIX)) {
      try {
        const obj = JSON.parse(Buffer.from(line.slice(TEAM_BUNDLE_PREFIX.length), "base64").toString("utf8"));
        if (obj && Array.isArray(obj.cookies)) {
          accounts.push({
            line: i + 1,
            kind: "cookie",
            aliasHint: obj.alias || "",
            cookies: obj.cookies,
            proxy: obj.proxy || null,
            label: `Team Pack (${obj.alias || obj.cookies.length})`,
          });
          continue;
        }
      } catch {}
    }
    if (line.startsWith("[") || line.startsWith("{")) {
      try {
        const parsed = JSON.parse(line);
        const cks = Array.isArray(parsed) ? parsed : parsed.cookies;
        if (Array.isArray(cks)) {
          accounts.push({ line: i + 1, kind: "cookie", aliasHint: "", cookies: cks, proxy: null, label: "Cookie JSON" });
          continue;
        }
      } catch {}
    }
    // Pipe-delimited with JSON cookie array column: email|pass|link|[{...}] or email|pass|2fa|link|[{...}]
    if (line.includes("|") && /\[(?:\s*\{)/.test(line)) {
      const jsonIdx = line.indexOf("[{");
      const jsonAlt = jsonIdx >= 0 ? jsonIdx : line.search(/\[\s*\{/);
      if (jsonAlt > 0) {
        const prefixParts = line.slice(0, jsonAlt).split("|").map((s) => s.trim());
        const jsonRaw = line.slice(jsonAlt).trim();
        if (prefixParts[0] && prefixParts[0].includes("@")) {
          let parsedCookies = null;
          try {
            const p = JSON.parse(jsonRaw);
            if (Array.isArray(p) && p.length) parsedCookies = p;
          } catch {}
          if (parsedCookies) {
            const email = prefixParts[0];
            const password = prefixParts[1] && !/^https?:\/\//i.test(prefixParts[1]) ? prefixParts[1] : "";
            let tempmailEpin = "";
            let webmailUrl = "";
            let totpSecret = null;
            for (let j = 2; j < prefixParts.length; j++) {
              const tok = prefixParts[j];
              if (!tok) continue;
              if (/^tempmail_epin:/i.test(tok)) tempmailEpin = tok.slice("tempmail_epin:".length).trim();
              else if (/tempmail\.plus/i.test(tok)) tempmailEpin = extractTempMailPlusEpin(tok) || tempmailEpin;
              else if (!webmailUrl && /^https?:\/\//i.test(tok)) webmailUrl = tok;
              else if (isTempMailPlusDomain(email) && !tempmailEpin && /^[A-Za-z0-9]{4,16}$/.test(tok)) tempmailEpin = tok;
              else if (!totpSecret && /^[A-Z2-7]{12,}$/i.test(tok.replace(/\s+/g, ""))) totpSecret = tok;
            }
            accounts.push({
              line: i + 1,
              kind: "cookie",
              email,
              login: email,
              password,
              tempmailEpin,
              webmailUrl,
              totpSecret,
              aliasHint: email.split("@")[0],
              cookies: parsedCookies,
              proxy: null,
              label: `Cookie+Creds (${parsedCookies.length})`,
            });
            continue;
          }
        }
      }
    }
    if (line.includes("=") && (line.includes(";") || /^cookie\s*:/i.test(line)) && !/^https?:\/\//i.test(line.split("|")[1]?.trim() || "")) {
      let aliasHint = "";
      let ckRaw = line;
      const bar = line.indexOf("|");
      if (bar > 0 && !line.slice(0, bar).includes("=")) {
        aliasHint = line.slice(0, bar).trim();
        ckRaw = line.slice(bar + 1).trim();
      }
      accounts.push({
        line: i + 1,
        kind: "cookie",
        aliasHint,
        cookies: parseCookieHeaderFallback(ckRaw),
        proxy: null,
        label: "Cookie Header",
      });
      continue;
    }
    const parts = line.split(/[|\t]/).map((s) => s.trim());
    let cols = parts;
    if (parts.length === 1) {
      if (line.includes(":")) {
        cols = line.split(":").map((s) => s.trim());
      } else {
        const ws = line.split(/\s+/).map((s) => s.trim()).filter(Boolean);
        if (ws.length >= 2 && ws[0].includes("@")) cols = ws;
      }
    }
    // "email:matkhau|2FA": dòng lẫn hai kiểu dấu ngăn. Email không chứa dấu ":" nên phần sau nó là mật khẩu.
    const mixed = cols.length >= 2 ? /^([^\s:|]+@[^\s:|]+):(.+)$/.exec(cols[0]) : null;
    if (mixed) cols = [mixed[1], mixed[2].trim(), ...cols.slice(1)];
    if (cols.length >= 2 && cols[0].includes("@")) {
      const email = cols[0];
      const secondIsTempMail = /tempmail\.plus/i.test(cols[1]);
      const secondIsHttpLink = /^https?:\/\//i.test(cols[1]);
      const secondIsLink = secondIsHttpLink || secondIsTempMail;
      const password = secondIsLink ? "" : cols[1];
      let totpSecret = null;
      let tempmailEpin = secondIsTempMail ? extractTempMailPlusEpin(cols[1]) || "" : "";
      let webmailUrl = secondIsHttpLink && !secondIsTempMail ? cols[1] : "";
      let inlineProxy = null;
      let inlineProxyLabel = "";
      for (let j = 2; j < cols.length; j++) {
        const tok = cols[j];
        if (!tok) continue;
        if (/^tempmail_epin:/i.test(tok)) {
          tempmailEpin = tok.slice("tempmail_epin:".length).trim();
          continue;
        }
        if (/tempmail\.plus/i.test(tok)) {
          tempmailEpin = extractTempMailPlusEpin(tok) || tempmailEpin;
          continue;
        }
        if (!webmailUrl && /^https?:\/\//i.test(tok) && (/[/?#].+/.test(tok.replace(/^https?:\/\//i, "")) || /:8025\b|\/\/mail\./i.test(tok))) {
          webmailUrl = tok;
          continue;
        }
        if (!inlineProxy) {
          const parsedPx = parseProxyLine(tok);
          if (parsedPx && parsedPx.host && parsedPx.port && (parsedPx.host.includes(".") || parsedPx.host === "localhost")) {
            inlineProxy = tok;
            inlineProxyLabel = formatMaskedProxyLabel(parsedPx);
            continue;
          }
        }
        if (isTempMailPlusDomain(email) && !tempmailEpin && /^[A-Za-z0-9]{4,16}$/.test(tok)) tempmailEpin = tok;
        else if (!totpSecret && /^[A-Z2-7]{12,}$/i.test(tok.replace(/\s+/g, ""))) totpSecret = tok;
      }
      const customMailBase = extractCustomWebmailApiBase(webmailUrl);
      const isWebmailOtp = Boolean(customMailBase);
      const isTmp = Boolean(!isWebmailOtp && (secondIsTempMail || tempmailEpin || isTempMailPlusDomain(email)));
      accounts.push({
        line: i + 1,
        kind: isWebmailOtp ? "webmail_otp" : isTmp ? "tempmail_plus" : "credentials",
        email,
        login: email,
        password,
        tempmailEpin,
        webmailUrl,
        totpSecret,
        aliasHint: email.split("@")[0],
        proxy: inlineProxy,
        proxyLabel: inlineProxyLabel,
        label: isWebmailOtp ? "Webmail OTP" : isTmp ? (password ? "TempMail+ OTP" : "TempMail+ Passwordless") : "Email/Pass",
      });
      continue;
    }
    accounts.push({ line: i + 1, kind: "slot", aliasHint: line.slice(0, 32), proxy: null, label: "Manual Slot" });
  }
  return { accounts, discoveredProxies: [] };
}

export function normalizePlaywrightCookies(rawCookies) {
  const nowSec = Math.floor(Date.now() / 1000) - 5;
  const out = [];
  for (const c of rawCookies || []) {
    if (!c || !c.name) continue;
    const rawExp =
      typeof c.expirationDate === "number" && Number.isFinite(c.expirationDate) && c.expirationDate > 0
        ? Math.floor(c.expirationDate)
        : typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0
          ? Math.floor(c.expires)
          : 0;
    if (rawExp > 0 && rawExp < nowSec) continue;

    const name = String(c.name);
    const rawDomain = String(c.domain || ".muse.ai").trim();
    const rawPath = String(c.path || "/");
    const isHostPrefix = name.startsWith("__Host-");
    const isHostOnly = !rawDomain.startsWith(".") && rawPath === "/" && !/^\d+\.\d+\.\d+\.\d+$/.test(rawDomain);
    let cookie;
    if (isHostPrefix) {
      const hostOnly = rawDomain.replace(/^\.+/, "") || "muse.ai";
      cookie = {
        name,
        value: String(c.value ?? ""),
        url: `https://${hostOnly}/`,
        secure: true,
        httpOnly: Boolean(c.httpOnly),
      };
    } else if (isHostOnly) {
      cookie = {
        name,
        value: String(c.value ?? ""),
        url: `https://${rawDomain}/`,
        secure: c.secure !== false,
        httpOnly: Boolean(c.httpOnly),
      };
    } else {
      const domain = !rawDomain.startsWith(".") && !/^\d+\.\d+\.\d+\.\d+$/.test(rawDomain) ? "." + rawDomain : rawDomain;
      cookie = {
        name,
        value: String(c.value ?? ""),
        domain,
        path: rawPath,
        secure: c.secure !== false,
        httpOnly: Boolean(c.httpOnly),
      };
    }
    if (rawExp > 0) cookie.expires = rawExp;
    else cookie.expires = nowSec + (name === "hatch_native_auth_temp" ? 3600 : 30 * 86400);
    const ss = String(c.sameSite || "").toLowerCase();
    if (ss === "strict") cookie.sameSite = "Strict";
    else if (ss === "lax") cookie.sameSite = "Lax";
    else if (ss === "none" || ss === "no_restriction") {
      cookie.sameSite = "None";
      cookie.secure = true;
    }
    out.push(cookie);
  }
  return out;
}

export function isMeMuseProfile(profile) {
  if (!profile) return false;
  const tags = Array.isArray(profile.tags) ? profile.tags.map((t) => String(t).toLowerCase()) : [];
  const name = String(profile.name || "").toLowerCase();
  return tags.includes(MEMUSE_TAG) || name.startsWith(MEMUSE_PREFIX);
}

export function discoverKameleoConfig(memuseDb) {
  const saved = memuseDb?.getSetting("kameleo", {}) || {};
  let baseUrl = (process.env.MEMUSE_KAMELEO_URL || saved.baseUrl || "").trim().replace(/\/+$/, "");
  let pat = (process.env.MEMUSE_KAMELEO_PAT || saved.pat || "").trim();
  let cliPath = (process.env.MEMUSE_KAMELEO_CLI || saved.cliPath || "").trim();

  if (!baseUrl || !pat) {
    for (const cfgPath of KAMELEO_APPSETTINGS_CANDIDATES) {
      if (!fs.existsSync(cfgPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
        const port = Number(parsed.ListeningPort || 5050);
        if (!baseUrl && Number.isInteger(port) && port > 0) {
          baseUrl = `http://127.0.0.1:${port}`;
        }
        if (!pat && parsed.PAT) {
          pat = String(parsed.PAT).trim();
        }
        break;
      } catch {}
    }
  }

  if (!baseUrl) baseUrl = "http://127.0.0.1:5055";
  if (!cliPath) {
    cliPath = KAMELEO_CLI_CANDIDATES.find((p) => fs.existsSync(p)) || "";
  }

  let port = 5055;
  try {
    port = Number(new URL(baseUrl).port) || 80;
  } catch {}

  return {
    baseUrl,
    port,
    pat,
    hasPat: Boolean(pat),
    patPreview: pat ? `${pat.slice(0, 7)}...${pat.slice(-4)}` : null,
    cliPath,
    cliAvailable: Boolean(cliPath && fs.existsSync(cliPath)),
  };
}

export class KameleoBridge {
  constructor(memuseDb, proxyPool, outputDir) {
    this.memuseDb = memuseDb;
    this.proxyPool = proxyPool;
    this.outputDir = outputDir;
    this.bulkCore = loadExternalBulkCore();
    this._launchChain = Promise.resolve();
    this.autologinJob = {
      running: false,
      startedAt: null,
      finishedAt: null,
      total: 0,
      done: 0,
      readyCount: 0,
      manualCount: 0,
      failedCount: 0,
      items: [],
    };
    this.batchJob = {
      running: false,
      startedAt: null,
      finishedAt: null,
      total: 0,
      done: 0,
      succeededCount: 0,
      failedCount: 0,
      uncertainCount: 0,
      items: [],
    };
    this._uiAuthFails = new Map();
    this._busyKameleoIds = new Set();
    this._replacedKameleoIds = new Map();
    this._activeStarts = 0;
    this._maxConcurrentStarts = 3;
    this._startWaiters = [];
    this._lastStartAt = 0;
    this.nativeBrowser = new NativeBrowserEngine(path.join(this.memuseDb.dataDir, "browser-profiles"));
    this.interactiveLoginJob = {
      running: false,
      alias: null,
      state: "idle",
      note: "",
      startedAt: null,
      finishedAt: null,
    };
    this.noiseManager = new MuseNoiseChannelManager(this);
    this._initTables();
  }

  _initTables() {
    this.memuseDb.db.exec(`
      CREATE TABLE IF NOT EXISTS kameleo_profiles (
        id TEXT PRIMARY KEY,
        alias TEXT NOT NULL UNIQUE,
        kameleo_profile_id TEXT,
        proxy_key TEXT NOT NULL,
        session_tag TEXT,
        country TEXT,
        kernel_id TEXT,
        state TEXT NOT NULL DEFAULT 'created',
        muse_ready INTEGER NOT NULL DEFAULT 0,
        email TEXT DEFAULT '',
        password TEXT DEFAULT '',
        cookies_json TEXT,
        today_count INTEGER NOT NULL DEFAULT 0,
        fail_count INTEGER NOT NULL DEFAULT 0,
        source TEXT DEFAULT 'kameleo',
        team_bundle TEXT,
        last_used_at INTEGER,
        cooldown_until INTEGER,
        notes TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kameleo_jobs (
        id TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        prompt TEXT NOT NULL,
        profile_alias TEXT,
        kameleo_profile_id TEXT,
        thread_url TEXT,
        state TEXT NOT NULL DEFAULT 'queued',
        files_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    for (const colSql of [
      "ALTER TABLE kameleo_profiles ADD COLUMN session_tag TEXT;",
      "ALTER TABLE kameleo_profiles ADD COLUMN email TEXT DEFAULT '';",
      "ALTER TABLE kameleo_profiles ADD COLUMN password TEXT DEFAULT '';",
      "ALTER TABLE kameleo_profiles ADD COLUMN cookies_json TEXT;",
      "ALTER TABLE kameleo_profiles ADD COLUMN today_count INTEGER NOT NULL DEFAULT 0;",
      "ALTER TABLE kameleo_profiles ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0;",
      "ALTER TABLE kameleo_profiles ADD COLUMN source TEXT DEFAULT 'kameleo';",
      "ALTER TABLE kameleo_profiles ADD COLUMN exit_ip_masked TEXT;",
    ]) {
      try {
        this.memuseDb.db.exec(colSql);
      } catch {}
    }
    this._profileQueues = new Map();
  }

  _headers(cfg, extra = {}) {
    const h = { Accept: "application/json", ...extra };
    if (cfg.pat) {
      h.Authorization = `Bearer ${cfg.pat}`;
      h["X-Kameleo-PAT"] = cfg.pat;
    }
    return h;
  }

  async _kFetch(pathname, { method = "GET", body = undefined, timeoutMs = 20000 } = {}) {
    const cfg = discoverKameleoConfig(this.memuseDb);
    const headers = this._headers(
      cfg,
      body !== undefined ? { "Content-Type": "application/json" } : {}
    );
    const res = await fetch(`${cfg.baseUrl}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data, cfg };
  }

  async _staggered(fn) {
    if (this._activeStarts >= this._maxConcurrentStarts) {
      await new Promise((resolve) => this._startWaiters.push(resolve));
    }
    this._activeStarts += 1;
    try {
      const waitMs = Math.max(0, 350 - (Date.now() - this._lastStartAt));
      if (waitMs > 0) await sleep(waitMs);
      this._lastStartAt = Date.now();
      return await fn();
    } finally {
      this._activeStarts = Math.max(0, this._activeStarts - 1);
      const next = this._startWaiters.shift();
      if (next) next();
    }
  }

  async getStatus() {
    const cfg = discoverKameleoConfig(this.memuseDb);
    const localProfiles = this.listProfiles();
    let online = false;
    let version = null;
    let chromaKernel = null;
    let chromaCount = 0;
    let memuseRunningCount = 0;
    let externalRunningCount = 0;
    let totalRemoteProfiles = 0;

    try {
      const hc = await this._kFetch("/general/healthcheck", { timeoutMs: 1200 });
      if (hc.ok && hc.data) {
        online = hc.data.status === "healthy" || hc.data.status === "online" || Boolean(hc.data.version);
        version = hc.data.version || null;
      }
    } catch {}

    if (online) {
      try {
        const kr = await this._kFetch("/kernels", { timeoutMs: 4000 });
        if (kr.ok && Array.isArray(kr.data)) {
          const chromas = kr.data.filter((k) => k.browser === "chroma" && k.isInstalled);
          chromaCount = chromas.length;
          const def = chromas.find((k) => k.id === "chroma-portable-default");
          const sorted = [...chromas].sort((a, b) => Number(b.major || 0) - Number(a.major || 0));
          chromaKernel = def?.id || sorted[0]?.id || null;
        }
      } catch {}
      try {
        const pr = await this._kFetch("/profiles", { timeoutMs: 4000 });
        if (pr.ok && Array.isArray(pr.data)) {
          totalRemoteProfiles = pr.data.length;
          for (const p of pr.data) {
            const running = p.status?.lifetimeState === "running";
            if (!running) continue;
            if (isMeMuseProfile(p)) memuseRunningCount++;
            else externalRunningCount++;
          }
        }
      } catch {}
    }

    const sysBrowser = discoverSystemBrowser(this.memuseDb.getSetting("browserPath", ""));
    const runtimePref = String(this.memuseDb.getSetting("runtimeMode", "auto") || "auto").toLowerCase();
    const activeEngine =
      runtimePref === "native"
        ? (sysBrowser.found ? "native-cdp" : "none")
        : online
          ? "kameleo"
          : sysBrowser.found
            ? "native-cdp"
            : "none";

    return {
      online,
      activeEngine,
      nativeBrowser: sysBrowser,
      nativeRunningCount: this.nativeBrowser.runningCount(),
      baseUrl: cfg.baseUrl,
      port: cfg.port,
      version,
      hasPat: cfg.hasPat,
      cliAvailable: cfg.cliAvailable,
      cliPath: cfg.cliPath,
      chromaKernel,
      chromaCount,
      memuseProfilesTotal: localProfiles.length,
      memuseReadyTotal: localProfiles.filter((p) => p.museReady).length,
      memuseRunningCount: memuseRunningCount + this.nativeBrowser.runningCount(),
      externalRunningCount,
      totalRemoteProfiles,
      bulkCoreAvailable: Boolean(this.bulkCore),
      playwrightAvailable: Boolean(locatePlaywrightCore()),
      headlessRamMode: activeEngine === "kameleo" ? "Kameleo Chroma headless (~220MB/luồng)" : `Native ${sysBrowser.kind || "Chrome/Edge"} CDP (~160MB/luồng, không cần Kameleo)`,
      coexistenceSafe: true,
    };
  }

  /**
   * Dual-runtime check: uses Kameleo when online (or explicitly configured);
   * seamlessly falls back to pure-Node Native Chrome/Edge/Brave CDP when Kameleo isn't installed!
   */
  async ensureEngineOnline() {
    const st = await this.getStatus();
    if (st.activeEngine === "kameleo" && st.online) return st;

    const runtimePref = String(this.memuseDb.getSetting("runtimeMode", "auto") || "auto").toLowerCase();
    const cfg = discoverKameleoConfig(this.memuseDb);
    if (runtimePref === "kameleo" && cfg.cliPath && fs.existsSync(cfg.cliPath)) {
      const args = [
        "ListeningHost=127.0.0.1",
        `ListeningPort=${cfg.port}`,
        "NoBrowser=1",
        "NoKill=1",
        "Verbose=1",
      ];
      const child = childProcess.spawn(cfg.cliPath, args, {
        cwd: path.dirname(cfg.cliPath),
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();

      for (let i = 0; i < 30; i++) {
        await sleep(500);
        const check = await this.getStatus();
        if (check.online) {
          this.memuseDb.log("kameleo", "engine.started_headless", `${cfg.cliPath} on :${cfg.port}`);
          return check;
        }
      }
      throw new Error(`Kameleo Headless CLI không phản hồi sau 15 giây tại ${cfg.baseUrl}`);
    }

    if (st.nativeBrowser?.found) {
      return { ...st, activeEngine: "native-cdp" };
    }
    throw new Error("Không tìm thấy Kameleo lẫn Chrome / Edge / Brave trên máy. Hãy cài Google Chrome hoặc Microsoft Edge.");
  }

  _readProfileRows() {
    return this.memuseDb.db
      .prepare(
        // Never kp.*: cookies and session bundles are megabytes, and this runs on every status request.
        `SELECT kp.id, kp.alias, kp.kameleo_profile_id, kp.proxy_key, kp.session_tag, kp.country, kp.kernel_id, kp.state, kp.muse_ready,
                kp.email, kp.today_count, kp.fail_count, kp.source, kp.last_used_at, kp.cooldown_until, kp.notes, kp.created_at, kp.updated_at,
                octet_length(kp.password) > 0 AS password, octet_length(kp.cookies_json) > 0 AS cookies_json, octet_length(kp.team_bundle) > 0 AS team_bundle,
                p.port AS proxy_port, p.host AS proxy_host, p.username AS proxy_user, p.health AS proxy_health, p.latency_ms, COALESCE(kp.exit_ip_masked, p.exit_ip_masked) AS resolved_exit_ip_masked
         FROM kameleo_profiles kp
         LEFT JOIN country_proxies p ON p.key = kp.proxy_key
         ORDER BY kp.updated_at DESC`
      )
      .all();
  }

  listProfiles() {
    // Read the table again only after something was written, by this process or another.
    const db = this.memuseDb.db;
    const stamp = `${db.prepare("SELECT total_changes() AS n").get().n}/${db.prepare("PRAGMA data_version").get().data_version}`;
    if (this._profileRows?.stamp !== stamp) this._profileRows = { stamp, rows: this._readProfileRows() };
    return this._profileRows.rows.map((r) => {
      const sessionTag = r.session_tag || sanitizeSessionTag(r.alias);
      const sessionUser = r.proxy_host
        ? buildMemuseSessionUsername(r.proxy_user || "memuse", {
            sessionTag,
            country: r.country || "",
            port: r.proxy_port || 30001,
          })
        : null;
      return {
        id: r.id,
        alias: r.alias,
        kameleoProfileId: r.kameleo_profile_id,
        proxyKey: r.proxy_key,
        proxyPort: r.proxy_port,
        sessionTag,
        sessionProxyUser: sessionUser,
        country: r.country,
        proxyHealth: r.proxy_health,
        latencyMs: r.latency_ms,
        exitIpMasked: r.resolved_exit_ip_masked || null,
        kernelId: r.kernel_id,
        state: r.state,
        museReady: Boolean(r.muse_ready),
        email: r.email || "",
        hasPassword: Boolean(r.password),
        hasCookies: Boolean(r.cookies_json),
        todayCount: Number(r.today_count || 0),
        failCount: Number(r.fail_count || 0),
        source: r.source || "kameleo",
        hasTeamBundle: Boolean(r.team_bundle),
        lastUsedAt: r.last_used_at,
        cooldownUntil: r.cooldown_until,
        notes: r.notes,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });
  }

  /** An account out of video quota still makes images, until Muse refuses an image too. */
  restForImages(alias, untilMs) {
    (this._imageRestUntil ||= new Map()).set(String(alias).toLowerCase(), untilMs);
  }

  listReadyProfiles({ kind = "video" } = {}) {
    const nowMs = Date.now();
    return this.listProfiles().filter((p) => {
      if (!p.museReady) return false;
      const isCooling = Boolean(p.cooldownUntil && Number(p.cooldownUntil) >= nowMs);
      if (!isCooling) return true;
      if (kind === "video" || String(p.notes || "").trim() !== "HET_TOKEN_3H") return false;
      return kind !== "image" || !((this._imageRestUntil?.get(p.alias.toLowerCase()) || 0) > nowMs);
    });
  }

  _withProfileLock(alias, fn) {
    const key = String(alias || "default").toLowerCase();
    const prev = this._profileQueues.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    this._profileQueues.set(
      key,
      next.catch(() => {})
    );
    return next;
  }

  async _pickFingerprint(country) {
    const { language } = localeForCountry(country);
    const res = await this._kFetch(
      `/fingerprints?deviceType=desktop&osFamily=windows&browserProduct=chrome`,
      { timeoutMs: 8000 }
    );
    if (!res.ok || !Array.isArray(res.data) || !res.data.length) {
      throw new Error("Không lấy được mẫu fingerprint từ Kameleo Engine");
    }
    const match = res.data.find((f) => String(f.language || "").toLowerCase() === language.toLowerCase());
    return match || res.data[0];
  }

  _sanitizeCustomArgs(args = []) {
    return (Array.isArray(args) ? args : []).filter((a) => !BLACKLISTED_FLAG_RE.test(String(a || "").trim()));
  }

  _getUpstreamProxyString(proxyKey, sessionTag = "", country = "") {
    const row = this.memuseDb.db
      .prepare("SELECT scheme, host, port, username, password FROM country_proxies WHERE key = ?")
      .get(proxyKey);
    if (!row) return null;
    const scheme = row.scheme || "http";
    const effUser = buildMemuseSessionUsername(row.username, {
      sessionTag,
      country,
      port: row.port,
    });
    if (effUser) {
      return `${scheme}://${effUser}:${row.password}@${row.host}:${row.port}`;
    }
    return `${scheme}://${row.host}:${row.port}`;
  }

  /**
   * Creates or retrieves a persistent MeMuse-tagged Kameleo profile bound to its own
   * dedicated sticky session IP (`memuse-session-<tag>`, 1 account = 1 IP) via zero-popup local tunnel.
   */
  async ensureKameleoProfile({ alias, country = "", proxyKey = "", proxyMode = "auto", customProxy = "", sessionTag: forcedSessionTag = "", geo = null, emailHint = "", password = "", source = "native", extraTags = [] }) {
    const engSt = await this.ensureEngineOnline();
    const useNative = engSt.activeEngine !== "kameleo";
    const cleanAlias =
      String(alias || "")
        .trim()
        .replace(/[^A-Za-z0-9_.-]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || `acc-${Date.now().toString(36)}`;

    const existing = this.memuseDb.db
      .prepare("SELECT * FROM kameleo_profiles WHERE LOWER(alias) = LOWER(?)")
      .get(cleanAlias);
    const sessionTag = String(forcedSessionTag || existing?.session_tag || sanitizeSessionTag(cleanAlias))
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");

    // Resolve Proxy Configuration (`auto` | `pool171` | `memuse_global` | `vpn_direct` | `custom`)
    let proxySpec = { value: "none" };
    let storedProxyKey = "vpn:direct";
    let targetCountry = String(country || "").trim().toUpperCase() || "US";
    let localTunnel = null;
    const availablePorts = this.proxyPool.listPorts({ onlyHealthy: true });

    if (proxyMode === "vpn_direct" || ((proxyMode === "auto" || proxyMode === "pool171") && !proxyKey && availablePorts.length === 0)) {
      proxySpec = { value: "none" };
      storedProxyKey = "vpn:direct";
    } else if (proxyMode === "memuse_global" || proxyMode === "global_session") {
      const globalPort = availablePorts.find((p) => Number(p.port) === 30000 || isSessionCapableProxy(p));
      if (!globalPort) {
        proxySpec = { value: "none" };
        storedProxyKey = "vpn:direct";
      } else {
        localTunnel = await this.proxyPool.ensureLocalTunnel(globalPort.key, {
          sessionTag,
          countrySuffix: targetCountry,
        });
        storedProxyKey = globalPort.key;
        proxySpec = { value: "http", extra: { host: "127.0.0.1", port: localTunnel.localPort } };
      }
    } else if (proxyMode === "custom" && customProxy) {
      const parsed = parseProxyLine(customProxy);
      if (!parsed) throw new Error(`Proxy/VPN không hợp lệ: ${customProxy}`);
      const uHash =
        parsed.username && !isSessionCapableProxy(parsed)
          ? ":" + crypto.createHash("sha1").update(`${parsed.username}:${parsed.password || ""}`).digest("hex").slice(0, 6)
          : "";
      if (parsed.scheme === "http" || parsed.scheme === "https") {
        storedProxyKey = `custom:${parsed.host}:${parsed.port}${uHash}`;
        this.memuseDb.db
          .prepare(
            `INSERT OR REPLACE INTO country_proxies
             (key, scheme, host, port, username, password, health, country, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'healthy', ?, ?)`
          )
          .run(storedProxyKey, parsed.scheme, parsed.host, parsed.port, parsed.username || "", parsed.password || "", targetCountry, this.memuseDb.now());
        localTunnel = await this.proxyPool.ensureLocalTunnel(storedProxyKey, {
          sessionTag: isSessionCapableProxy(parsed) ? sessionTag : "",
          countrySuffix: targetCountry,
        });
        proxySpec = { value: "http", extra: { host: "127.0.0.1", port: localTunnel.localPort } };
      } else {
        const cleanScheme = parsed.scheme.startsWith("socks") ? "socks5" : "http";
        storedProxyKey = `custom:${parsed.host}:${parsed.port}${uHash}`;
        this.memuseDb.db
          .prepare(
            `INSERT OR REPLACE INTO country_proxies
             (key, scheme, host, port, username, password, health, country, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'healthy', ?, ?)`
          )
          .run(storedProxyKey, cleanScheme, parsed.host, parsed.port, parsed.username || "", parsed.password || "", targetCountry, this.memuseDb.now());
        proxySpec = {
          value: cleanScheme,
          extra: {
            host: parsed.host,
            port: parsed.port,
            ...(parsed.username ? { username: parsed.username, password: parsed.password } : {}),
          },
        };
      }
    } else {
      const picked = this._pickOptimalKameleoPort({ country, proxyKey });
      targetCountry = picked.country || targetCountry;
      localTunnel = await this.proxyPool.ensureLocalTunnel(picked.key, {
        sessionTag,
        countrySuffix: targetCountry,
      });
      storedProxyKey = picked.key;
      proxySpec = { value: "http", extra: { host: "127.0.0.1", port: localTunnel.localPort } };
    }

    // Native Chrome / Edge / Brave CDP mode (Zero Kameleo required!)
    if (useNative) {
      const nativeId = `native:${cleanAlias}`;
      const kernelId = engSt.nativeBrowser?.kind ? `native-${engSt.nativeBrowser.kind}` : "native-cdp";
      const id = existing?.id || "kp_" + crypto.randomBytes(5).toString("hex");
      const ts = this.memuseDb.now();
      this.memuseDb.db
        .prepare(
          `INSERT INTO kameleo_profiles
           (id, alias, kameleo_profile_id, proxy_key, session_tag, country, kernel_id, state, muse_ready, email, password, source, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'ready_to_login', 0, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(alias) DO UPDATE SET
             kameleo_profile_id = CASE WHEN kameleo_profiles.kameleo_profile_id IS NULL OR kameleo_profiles.kameleo_profile_id LIKE 'native:%' THEN excluded.kameleo_profile_id ELSE kameleo_profiles.kameleo_profile_id END,
             proxy_key = excluded.proxy_key,
             session_tag = excluded.session_tag,
             country = excluded.country,
             kernel_id = excluded.kernel_id,
             email = CASE WHEN excluded.email != '' THEN excluded.email ELSE kameleo_profiles.email END,
             password = CASE WHEN excluded.password != '' THEN excluded.password ELSE kameleo_profiles.password END,
             updated_at = excluded.updated_at`
        )
        .run(id, cleanAlias, nativeId, storedProxyKey, sessionTag, targetCountry, kernelId, String(emailHint || ""), String(password || ""), source, String(emailHint || ""), ts, ts);
      return {
        profile: this.listProfiles().find((p) => p.alias === cleanAlias),
        tunnel: localTunnel || { localUrl: storedProxyKey },
        reused: Boolean(existing),
      };
    }

    if (existing && existing.kameleo_profile_id) {
      const rem = await this._kFetch(`/profiles/${encodeURIComponent(existing.kameleo_profile_id)}`, {
        timeoutMs: 6000,
      }).catch(() => ({ ok: false }));
      if (rem.ok && rem.data) {
        if (rem.data.status?.lifetimeState !== "running") {
          const { language: newLang } = localeForCountry(targetCountry);
          await this._kFetch(`/profiles/${encodeURIComponent(existing.kameleo_profile_id)}`, {
            method: "PUT",
            body: { proxy: proxySpec, language: newLang },
            timeoutMs: 6000,
          }).catch(() => {});
        }
        this.memuseDb.db
          .prepare(
            `UPDATE kameleo_profiles
             SET proxy_key = ?, session_tag = ?, country = ?, email = CASE WHEN ? != '' THEN ? ELSE email END, updated_at = ?
             WHERE id = ?`
          )
          .run(storedProxyKey, sessionTag, targetCountry, emailHint || "", emailHint || "", this.memuseDb.now(), existing.id);
        return {
          profile: this.listProfiles().find((p) => p.id === existing.id),
          tunnel: localTunnel || { localUrl: storedProxyKey },
          reused: true,
        };
      }
    }

    const { timezone: fallbackTz, language } = localeForCountry(targetCountry);
    const timezone = geo?.timezone || fallbackTz;
    const fp = await this._pickFingerprint(targetCountry);

    const payloadBase = {
      fingerprintId: fp.id,
      name: `${MEMUSE_PREFIX}${cleanAlias}`,
      tags: Array.from(new Set([MEMUSE_TAG, "muse_studio", `country_${targetCountry}`, `sess_${sessionTag}`, ...extraTags])),
      canvas: "intelligent",
      webgl: "off",
      webglMeta: { value: "automatic" },
      audio: "off",
      ...(geo?.lat != null && geo?.lon != null
        ? { geolocation: { value: "manual", extra: { latitude: geo.lat, longitude: geo.lon } } }
        : {}),
      language,
      startPage: "about:blank",
      proxy: proxySpec,
    };

    // Try nested timezone object first; fall back to string timezone per Kameleo 5.x guide §5.2
    let created = await this._kFetch("/profiles/new", {
      method: "POST",
      body: { ...payloadBase, timezone: { value: "manual", extra: timezone } },
      timeoutMs: 12000,
    });
    if (!created.ok) {
      created = await this._kFetch("/profiles/new", {
        method: "POST",
        body: { ...payloadBase, timezone },
        timeoutMs: 12000,
      });
    }
    if (!created.ok || !created.data?.id) {
      throw new Error(
        `Kameleo POST /profiles/new lỗi (${created.status}): ${JSON.stringify(created.data || {}).slice(0, 200)}`
      );
    }

    const kameleoProfileId = created.data.id;
    const kernelId = created.data.browser?.product
      ? `${created.data.browser.product}-${created.data.browser.major || ""}`
      : "chroma-portable-default";
    const id = existing?.id || "kp_" + crypto.randomBytes(5).toString("hex");
    const ts = this.memuseDb.now();

    this.memuseDb.db
      .prepare(
        `INSERT INTO kameleo_profiles
         (id, alias, kameleo_profile_id, proxy_key, session_tag, country, kernel_id, state, muse_ready, email, password, source, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ready_to_login', 0, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(alias) DO UPDATE SET
           kameleo_profile_id = excluded.kameleo_profile_id,
           proxy_key = excluded.proxy_key,
           session_tag = excluded.session_tag,
           country = excluded.country,
           kernel_id = excluded.kernel_id,
           email = CASE WHEN excluded.email != '' THEN excluded.email ELSE kameleo_profiles.email END,
           password = CASE WHEN excluded.password != '' THEN excluded.password ELSE kameleo_profiles.password END,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        cleanAlias,
        kameleoProfileId,
        storedProxyKey,
        sessionTag,
        targetCountry,
        kernelId,
        String(emailHint || ""),
        String(password || ""),
        source,
        String(emailHint || ""),
        ts,
        ts
      );

    this.memuseDb.log(
      "kameleo",
      "profile.created",
      `${cleanAlias} (${kameleoProfileId}) -> ${storedProxyKey} [session=${sessionTag}, ${targetCountry}]`
    );
    return {
      profile: this.listProfiles().find((p) => p.alias === cleanAlias),
      tunnel: localTunnel || { localUrl: storedProxyKey },
      reused: false,
    };
  }

  _pickOptimalKameleoPort({ country = "", proxyKey = "" } = {}) {
    const existingK = this.memuseDb.db.prepare("SELECT proxy_key FROM kameleo_profiles").all();
    const kLoad = new Map();
    for (const r of existingK) {
      kLoad.set(r.proxy_key, (kLoad.get(r.proxy_key) || 0) + 1);
    }
    const allPorts = this.proxyPool.listPorts({ onlyHealthy: !proxyKey });
    if (proxyKey) {
      const exact = this.proxyPool
        .listPorts()
        .find((p) => p.key === proxyKey || String(p.port) === String(proxyKey));
      if (!exact) throw new Error(`Không tìm thấy cổng proxy: ${proxyKey}`);
      const sessionCapable = isSessionCapableProxy(exact);
      const totalUsed = Math.max(exact.assignedCount, 0) + (kLoad.get(exact.key) || 0);
      if (!sessionCapable && totalUsed >= 3) {
        throw new Error(`Cổng ${exact.key} đã kín 3/3 tài khoản (luật max 3 acc/proxy)`);
      }
      return exact;
    }
    const want = String(country || "").trim().toUpperCase();
    const matching = allPorts
      .map((p) => ({
        ...p,
        sessionCapable: isSessionCapableProxy(p),
        combinedLoad: p.assignedCount + (kLoad.get(p.key) || 0),
      }))
      .filter((p) => Number(p.port) !== 30000 && (!want || p.country === want));

    // Prefer least-loaded ports (<3); if all ports >=3 AND host supports memuse-session-*, still spread evenly with 1-acc-1-IP!
    const underCap = matching.filter((p) => p.combinedLoad < 3);
    const pool = underCap.length ? underCap : matching.filter((p) => p.sessionCapable);
    pool.sort((a, b) => a.combinedLoad - b.combinedLoad || (a.latencyMs || 9999) - (b.latencyMs || 9999));
    if (!pool.length) {
      // Fall back to port 30000 rotating gateway if no dedicated country port is healthy
      const globalPort = allPorts.find((p) => Number(p.port) === 30000);
      if (globalPort) return globalPort;
      throw new Error(
        want
          ? `Không còn cổng khoẻ cho nước ${want}`
          : "Không có cổng proxy khoẻ khả dụng"
      );
    }
    return pool[0];
  }

  /** Kameleo lost this profile (404, e.g. after a reinstall): make a new one with the same account, country and proxy. */
  async _recreateKameleoProfileOn404(oldProfileId) {
    if (this._replacedKameleoIds.has(oldProfileId)) return this._replacedKameleoIds.get(oldProfileId); // already done for an earlier caller
    if (!this._recreateLocks) this._recreateLocks = new Map();
    if (this._recreateLocks.has(oldProfileId)) {
      return this._recreateLocks.get(oldProfileId);
    }
    const p = (async () => {
      const row = this.memuseDb.db
        .prepare("SELECT * FROM kameleo_profiles WHERE kameleo_profile_id = ? LIMIT 1")
        .get(oldProfileId);
      if (!row) return null;

      const checkExisting = await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`, {
        timeoutMs: 5000,
      }).catch(() => ({ ok: false }));
      if (checkExisting.ok && checkExisting.data?.id) {
        return checkExisting.data.id;
      }

      const targetCountry = String(row.country || "US").trim().toUpperCase() || "US";
      const sessionTag = String(row.session_tag || sanitizeSessionTag(row.alias))
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");

      let proxySpec = { value: "none" };
      if (row.proxy_key && row.proxy_key !== "vpn:direct") {
        const pRow = this.memuseDb.db
          .prepare("SELECT * FROM country_proxies WHERE key = ?")
          .get(row.proxy_key);
        if (pRow && pRow.scheme === "socks5") {
          proxySpec = {
            value: "socks5",
            extra: {
              host: pRow.host,
              port: Number(pRow.port),
              ...(pRow.username ? { username: pRow.username, password: pRow.password || "" } : {}),
            },
          };
        } else {
          const tun = await this.proxyPool.ensureLocalTunnel(row.proxy_key, {
            sessionTag,
            countrySuffix: targetCountry,
          });
          proxySpec = { value: "http", extra: { host: "127.0.0.1", port: tun.localPort } };
        }
      }

      const { timezone, language } = localeForCountry(targetCountry);
      const fp = await this._pickFingerprint(targetCountry);
      const payloadBase = {
        fingerprintId: fp.id,
        name: `${MEMUSE_PREFIX}${row.alias}`,
        tags: [MEMUSE_TAG, "muse_studio", `country_${targetCountry}`, `sess_${sessionTag}`],
        canvas: "intelligent",
        webgl: "off",
        webglMeta: { value: "automatic" },
        audio: "off",
        language,
        startPage: "about:blank",
        proxy: proxySpec,
      };

      let created = await this._kFetch("/profiles/new", {
        method: "POST",
        body: { ...payloadBase, timezone: { value: "manual", extra: timezone } },
        timeoutMs: 12000,
      });
      if (!created.ok) {
        created = await this._kFetch("/profiles/new", {
          method: "POST",
          body: { ...payloadBase, timezone },
          timeoutMs: 12000,
        });
      }
      if (!created.ok || !created.data?.id) {
        throw new Error(`Recreate 404 profile failed (${created.status})`);
      }

      const newKid = created.data.id;
      this._replacedKameleoIds.set(oldProfileId, newKid); // callers that still hold the old id can stop the new one
      const kernelId = created.data.browser?.product
        ? `${created.data.browser.product}-${created.data.browser.major || ""}`
        : "chroma-portable-default";
      this.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET kameleo_profile_id = ?, kernel_id = ?, updated_at = ? WHERE id = ?")
        .run(newKid, kernelId, this.memuseDb.now(), row.id);

      if (this._busyKameleoIds.has(oldProfileId)) {
        this._busyKameleoIds.delete(oldProfileId);
        this._busyKameleoIds.add(newKid);
      }
      this.memuseDb.log(
        "kameleo",
        "profile.rehydrated_404",
        `${row.alias}: recreated ${oldProfileId} -> ${newKid} (${targetCountry} ${row.proxy_key})`
      );
      return newKid;
    })();
    this._recreateLocks.set(oldProfileId, p);
    try {
      return await p;
    } finally {
      this._recreateLocks.delete(oldProfileId);
    }
  }

  async _startProfileInternal(kameleoProfileId, { headless = true, extraArgs = [] } = {}) {
    if (String(kameleoProfileId || "").startsWith("native:")) {
      const row = this.memuseDb.db
        .prepare("SELECT * FROM kameleo_profiles WHERE kameleo_profile_id = ? LIMIT 1")
        .get(kameleoProfileId);
      let proxyUrl = "";
      if (row && row.proxy_key && row.proxy_key !== "vpn:direct") {
        if (String(row.proxy_key).startsWith("custom:")) {
          const pRow = this.memuseDb.db.prepare("SELECT * FROM country_proxies WHERE key = ?").get(row.proxy_key);
          if (pRow && pRow.scheme === "socks5") {
            proxyUrl = `socks5://${pRow.host}:${pRow.port}`;
          } else if (pRow) {
            const tun = await this.proxyPool.ensureLocalTunnel(row.proxy_key, {
              sessionTag: row.session_tag || sanitizeSessionTag(row.alias),
              countrySuffix: row.country || "",
            });
            proxyUrl = `http://127.0.0.1:${tun.localPort}`;
          } else {
            proxyUrl = `http://${row.proxy_key.split(":").slice(1, 3).join(":")}`;
          }
        } else {
          const tun = await this.proxyPool.ensureLocalTunnel(row.proxy_key, {
            sessionTag: row.session_tag || sanitizeSessionTag(row.alias),
            countrySuffix: row.country || "",
          });
          proxyUrl = `http://127.0.0.1:${tun.localPort}`;
        }
      }
      const { timezone, language } = localeForCountry(row?.country || "US");
      const bin = this.memuseDb.getSetting("browserPath", "") || discoverSystemBrowser().executablePath;
      const st = await this.nativeBrowser.startProfile(kameleoProfileId, {
        executablePath: bin,
        proxyUrl,
        headless,
        language,
        timezone,
        extraArgs: this._sanitizeCustomArgs(extraArgs),
      });
      return { ok: true, kameleoProfileId, wsEndpoint: st.wsEndpoint, cdpPort: st.cdpPort, headless, startData: st };
    }

    const cfg = discoverKameleoConfig(this.memuseDb);
    const args = this._sanitizeCustomArgs([
      ...(headless ? ["--headless=new"] : []),
      ...extraArgs,
    ]);
    const start = () =>
      this._staggered(() =>
        this._kFetch(`/profiles/${encodeURIComponent(kameleoProfileId)}/start`, {
          method: "POST",
          body: { arguments: args },
          timeoutMs: 30000,
        })
      );
    let stRes = await start();
    if (stRes.status === 404) {
      const healedId = await this._recreateKameleoProfileOn404(kameleoProfileId).catch((err) => {
        this.memuseDb.log("kameleo", "profile.recreate_failed", `${kameleoProfileId}: ${err.message || err}`, "error");
        return null;
      });
      if (healedId) {
        kameleoProfileId = healedId;
        stRes = await start();
      }
    }
    if (!stRes.ok && stRes.status !== 409) {
      throw new Error(`Không mở được Kameleo profile ${kameleoProfileId} (${stRes.status})`);
    }
    const wsEndpoint = `ws://127.0.0.1:${cfg.port}/playwright/${encodeURIComponent(kameleoProfileId)}`;
    return { ok: true, kameleoProfileId, wsEndpoint, headless, startData: stRes.data };
  }

  async _stopProfileInternal(kameleoProfileId) {
    if (String(kameleoProfileId || "").startsWith("native:")) {
      return this.nativeBrowser.stopProfile(kameleoProfileId);
    }
    kameleoProfileId = this._replacedKameleoIds.get(kameleoProfileId) || kameleoProfileId;
    // Safety check: ONLY stop if it's a MeMuse-tagged profile!
    const info = await this._kFetch(`/profiles/${encodeURIComponent(kameleoProfileId)}`, {
      timeoutMs: 5000,
    }).catch(() => ({ ok: false }));
    if (info.ok && info.data && !isMeMuseProfile(info.data)) {
      throw new Error(`Zero-Trust Guard: Từ chối đóng profile không thuộc MeMuse (${kameleoProfileId})`);
    }
    const r = await this._kFetch(`/profiles/${encodeURIComponent(kameleoProfileId)}/stop`, {
      method: "POST",
      timeoutMs: 12000,
    }).catch(() => ({ ok: false }));
    return { ok: r.ok, kameleoProfileId };
  }

  async openOrCloseProfile({ profileId, action = "open", headless = false }) {
    const row = this.memuseDb.db
      .prepare("SELECT * FROM kameleo_profiles WHERE id = ? OR alias = ? OR kameleo_profile_id = ?")
      .get(profileId, profileId, profileId);
    if (!row || !row.kameleo_profile_id) {
      throw new Error("Không tìm thấy MeMuse Kameleo profile");
    }
    if (action === "stop") {
      return this._stopProfileInternal(row.kameleo_profile_id);
    }
    if (row.proxy_key && row.proxy_key !== "vpn:direct") {
      const pRow = this.memuseDb.db.prepare("SELECT scheme FROM country_proxies WHERE key = ?").get(row.proxy_key);
      if (pRow && pRow.scheme !== "socks5") {
        const tunnel = await this.proxyPool.ensureLocalTunnel(row.proxy_key, {
          sessionTag: row.session_tag || sanitizeSessionTag(row.alias),
          countrySuffix: row.country || "",
        });
        const rem = await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`).catch(() => ({ ok: false }));
        if (rem.ok && rem.data?.status?.lifetimeState !== "running") {
          await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`, {
            method: "PUT",
            body: { proxy: { value: "http", extra: { host: "127.0.0.1", port: tunnel.localPort } } },
          }).catch(() => {});
        }
      }
    }
    return this._startProfileInternal(row.kameleo_profile_id, { headless });
  }

  /**
   * Stops ONLY running profiles carrying `tags: ["memuse"]` or prefix `memuse_`.
   * NEVER touches profiles that belong to other tools!
   */
  async stopMeMuseProfilesOnly({ force = false } = {}) {
    if (force) await this.noiseManager.closeAll().catch(() => {});
    else await this.noiseManager.closeIdleOnly().catch(() => {});
    const busyKeys = new Set();
    if (!force) {
      for (const id of this._busyKameleoIds) busyKeys.add(id);
      for (const k of this.nativeBrowser.running.keys()) {
        if (this.noiseManager.isBusyProfileId(k)) busyKeys.add(k);
      }
    }
    const nativeStopped = await this.nativeBrowser.stopIdleProfiles(busyKeys);
    const st = await this.getStatus();
    if (!st.online) return { ok: true, stopped: nativeStopped, skippedBusy: busyKeys.size, externalLeftUntouched: 0 };
    const pr = await this._kFetch("/profiles", { timeoutMs: 8000 });
    if (!pr.ok || !Array.isArray(pr.data)) {
      return { ok: false, stopped: 0, error: "Không đọc được danh sách /profiles" };
    }
    let stopped = 0;
    let skippedBusy = 0;
    let externalLeftUntouched = 0;
    for (const p of pr.data) {
      if (p.status?.lifetimeState !== "running") continue;
      if (!isMeMuseProfile(p)) {
        externalLeftUntouched++;
        continue;
      }
      if (!force && (this._busyKameleoIds.has(p.id) || this.noiseManager.isBusyProfileId(p.id))) {
        skippedBusy++;
        continue;
      }
      const r = await this._kFetch(`/profiles/${encodeURIComponent(p.id)}/stop`, {
        method: "POST",
        timeoutMs: 10000,
      }).catch(() => ({ ok: false }));
      if (r.ok) stopped++;
    }
    this.memuseDb.log(
      "kameleo",
      "profiles.stop_memuse_only",
      `Stopped ${stopped} idle MeMuse profile(s); skipped ${skippedBusy} busy; left ${externalLeftUntouched} external profile(s) untouched`
    );
    return { ok: true, stopped, skippedBusy, externalLeftUntouched };
  }

  async _connectPlaywright(wsEndpoint, profileId = "") {
    if (String(wsEndpoint || "").startsWith("http://127.0.0.1:")) {
      const port = Number(new URL(wsEndpoint).port);
      const row = profileId
        ? this.memuseDb.db.prepare("SELECT country FROM kameleo_profiles WHERE kameleo_profile_id = ? LIMIT 1").get(profileId)
        : null;
      const { timezone, language } = localeForCountry(row?.country || "US");
      return this.nativeBrowser.connectCdp(port, { timezone, language });
    }
    const pwEntry = locatePlaywrightCore();
    let chromium = null;
    if (pwEntry) {
      const mod = await import(`file:///${pwEntry.replace(/\\/g, "/")}`);
      chromium = mod.chromium;
    } else {
      chromium = (await import("playwright-core")).chromium;
    }
    return chromium.connectOverCDP(wsEndpoint, { timeout: 25000 });
  }

  async _detectCaptchaOnPage(page) {
    try {
      return await page.evaluate(() => {
        const frames = Array.from(document.querySelectorAll("iframe"));
        const hitFrame = frames.some((f) =>
          /(?:captcha|turnstile|recaptcha|hcaptcha|arkoselabs|funcaptcha)/i.test(
            `${f.src || ""} ${f.title || ""} ${f.id || ""}`
          )
        );
        const body = (document.body?.innerText || "").slice(0, 4000);
        const hitText = /(?:verify you are human|confirm you(?:'|’)re human|i am human|security check.*captcha)/i.test(
          body
        );
        return hitFrame || hitText;
      });
    } catch {
      return false;
    }
  }

  async _checkMuseAuthOnPage(page) {
    try {
      return await page.evaluate(async () => {
        if (!location.hostname.endsWith("muse.ai")) return { ok: false };
        if (document.querySelector("[data-hatch-composer-root], [data-lexical-editor='true']")) {
          await fetch("/api/session?vm_state=live", { headers: { "x-app-id": "hatch-web" }, credentials: "include" }).catch(() => null);
          return { ok: true, source: "dom_composer" };
        }
        try {
          const r = await fetch("/api/auth/check", { method: "POST" });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok) {
              await fetch("/api/session?vm_state=live", { headers: { "x-app-id": "hatch-web" }, credentials: "include" }).catch(() => null);
              return { ok: true, source: "api_auth_check" };
            }
          }
        } catch {}
        return { ok: false };
      });
    } catch {
      return { ok: false };
    }
  }

  async _resolveOtpIfNeeded(item, ctxOpts = {}) {
    const email = String(item.email || item.login || "").trim();
    if (item.totpSecret) {
      const fn = this.bulkCore?.computeTotp || computeTotpFallback;
      return fn(item.totpSecret);
    }
    const customMailBase = extractCustomWebmailApiBase(item.webmailUrl || "");
    if (customMailBase) {
      return pollCustomWebmailOtp({
        apiBase: customMailBase,
        email,
        baselineSigs: ctxOpts.baselineWebmailSigs || [],
        timeoutMs: 65_000,
      });
    }
    if (item.kind === "tempmail_plus" || item.tempmailEpin || isTempMailPlusDomain(email)) {
      return pollTempMailPlusOtp({
        email,
        epin: item.tempmailEpin || "",
        afterMailId: ctxOpts.baselineMailId || 0,
        sinceMs: ctxOpts.sinceMs || Date.now(),
        timeoutMs: 65_000,
      });
    }
    if (/@smvmail\.com$/i.test(email)) {
      const r = await pollSmvMailOtp({ email, timeoutMs: 60_000 });
      return r?.otp || null;
    }
    if (item.kind === "hotmail_oauth" && this.bulkCore?.pollHotmailMuseOtp) {
      return this.bulkCore.pollHotmailMuseOtp({
        email,
        refreshToken: item.refreshToken,
        clientId: item.clientId,
        sinceMs: ctxOpts.sinceMs || Date.now() - 120_000,
        timeoutMs: 45_000,
      });
    }
    if (item.kind === "mailcom_otp" && this.bulkCore?.pollMailComMuseOtp) {
      return this.bulkCore.pollMailComMuseOtp({
        email,
        password: item.mailPassword || item.password,
        sinceMs: ctxOpts.sinceMs || Date.now() - 120_000,
        timeoutMs: 45_000,
      });
    }
    return null;
  }

  /**
   * Auto-login single account inside an isolated Kameleo Headless profile bound to a sticky memuse session IP.
   */
  async autoLoginSingle(item, { country = "", proxyKey = "", customProxy = "", sessionTag = "", exitIpMasked = "", strictUniqueExitIp = false, proxyMode = "pool171", headless = true, keepAlive = false, openOnManual = false, onStep = null } = {}) {
    const email = String(item.email || item.login || "").trim();
    const alias = item.aliasHint || (email ? email.split("@")[0] : `muse-${Date.now().toString(36)}`);
    const isTmpPlus = Boolean(item.kind === "tempmail_plus" || item.tempmailEpin || isTempMailPlusDomain(email));
    const effectiveCustomProxy = String(customProxy || item.proxy || "").trim();
    const effectiveProxyMode = effectiveCustomProxy ? "custom" : proxyMode;
    const maxNetRetries = item.kind === "slot" ? 1 : effectiveProxyMode === "custom" ? 2 : 3;
    const excludePorts = [];

    let lastResult = null;
    for (let attempt = 1; attempt <= maxNetRetries; attempt++) {
      let profile = null;
      let tunnel = null;
      let pickedProxyKey = "";
      let pickedSessionTag = sanitizeSessionTag(`${alias}${attempt > 1 ? `-r${attempt}` : ""}`);
      let pickedCountry = country || "US";
      let verifiedExitIp = null;

      if (effectiveProxyMode === "custom") {
        const parsedPx = parseProxyLine(effectiveCustomProxy);
        if (parsedPx && (parsedPx.scheme === "http" || parsedPx.scheme === "https")) {
          if (typeof onStep === "function") onStep(`[${attempt}/${maxNetRetries}] Kiểm tra proxy ${formatMaskedProxyLabel(parsedPx)}…`);
          const effUser = isSessionCapableProxy(parsedPx)
            ? buildMemuseSessionUsername(parsedPx.username, { sessionTag: pickedSessionTag })
            : parsedPx.username;
          const probe = await probeHttpProxyPort({ ...parsedPx, username: effUser }, 6500).catch(() => ({ ok: false }));
          if (probe.ok) {
            verifiedExitIp = probe.exitIpMasked || null;
            if (probe.country) pickedCountry = String(probe.country).toUpperCase();
          }
        }
      } else if (attempt === 1 && proxyKey && sessionTag && exitIpMasked) {
        pickedProxyKey = proxyKey;
        pickedSessionTag = sessionTag;
        pickedCountry = country || "US";
        verifiedExitIp = exitIpMasked;
      } else if (effectiveProxyMode === "pool171" || effectiveProxyMode === "memuse_global" || effectiveProxyMode === "global_session") {
        try {
          if (typeof onStep === "function") onStep(`[${attempt}/${maxNetRetries}] Chọn IP sạch cho ${email || alias}…`);
          const pre = await this.proxyPool.pickVerifiedUniqueSessionProxy({
            country: country || "",
            proxyMode: effectiveProxyMode,
            sessionTag: pickedSessionTag,
            excludePorts,
            fastLogin: true,
            strictUniqueExitIp: true,
            strictUniquePort: false,
            ownerAlias: alias,
          });
          pickedProxyKey = pre.proxyKey;
          pickedSessionTag = pre.sessionTag;
          pickedCountry = pre.country || pickedCountry;
          verifiedExitIp = pre.exitIpMasked || null;
        } catch (pickErr) {
          if (strictUniqueExitIp) throw pickErr;
          // fallback to normal ensureKameleoProfile allocation
        }
      }

      try {
        const ens = await this.ensureKameleoProfile({
          alias,
          country: pickedCountry,
          proxyKey: effectiveProxyMode === "custom" ? "" : pickedProxyKey,
          proxyMode: effectiveProxyMode === "custom" ? "custom" : pickedProxyKey.endsWith(":30000") ? "memuse_global" : effectiveProxyMode,
          customProxy: effectiveProxyMode === "custom" ? effectiveCustomProxy : "",
          sessionTag: pickedSessionTag,
          emailHint: email,
          password: item.password || "",
          source: item.kind || "autologin",
        });
        profile = ens.profile;
        tunnel = ens.tunnel;
      } catch (ensErr) {
        this.proxyPool.releaseInFlightReservation({ proxyKey: pickedProxyKey, exitIpMasked: verifiedExitIp });
        throw ensErr;
      }
      const kid = profile.kameleoProfileId;
      let startRes;
      try {
        startRes = await this._startProfileInternal(kid, { headless });
      } catch (stErr) {
        this.proxyPool.releaseInFlightReservation({ proxyKey: pickedProxyKey, exitIpMasked: verifiedExitIp });
        throw stErr;
      }
      let browser = null;
      let finalState = "failed";
      let note = "";
      let museReady = false;
      let teamBundle = null;
      let cookiesJson = null;
      let retryNetwork = false;

      const emailSel =
        'input[type="email"], input[aria-label*="Mobile number or email" i], input[placeholder*="Mobile number or email" i], input[name*="email" i], input[placeholder*="email" i], input[placeholder*="e-mail" i], input[aria-label*="email" i], input[aria-label*="e-mail" i], input[placeholder*="courriel" i], input[name*="user" i], form input[type="text"]:not([maxlength="6"]), input:not([type="hidden"]):not([type="password"]):not([type="checkbox"]):not([type="radio"]):not([maxlength="6"])';
      const otpSel =
        'input[aria-label*="security code" i], input[aria-label*="confirmation code" i], input[aria-label*="6-digit" i], input[aria-label*="code" i], input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i], input[placeholder*="code" i], input[inputmode="numeric"]';

      const findVisibleInScope = async (p, selector, timeoutEach = 1000) => {
        const mainLoc = p.locator(selector).first();
        if (await mainLoc.isVisible({ timeout: timeoutEach }).catch(() => false)) {
          return { scope: p, loc: mainLoc };
        }
        for (const fr of p.frames()) {
          if (fr === p.mainFrame()) continue;
          if (/thirdpartypixel|facebook\.com\/tr/i.test(fr.url())) continue;
          const cand = fr.locator(selector).first();
          if (await cand.isVisible({ timeout: 250 }).catch(() => false)) {
            return { scope: fr, loc: cand };
          }
        }
        return null;
      };

      const isChromeNetError = async (p) => {
        try {
          const u = String(p.url() || "");
          if (u.startsWith("chrome-error://")) return true;
          const t = await p.evaluate(() => (document.body?.innerText || "").slice(0, 700)).catch(() => "");
          return /This site can(?:'|’)t be reached|unexpectedly closed the connection|ERR_CONNECTION_|ERR_TUNNEL_|ERR_PROXY_|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT/i.test(
            t
          );
        } catch {
          return false;
        }
      };

      try {
        browser = await this._connectPlaywright(startRes.wsEndpoint);
        const context = browser.contexts()[0] || (await browser.newContext());
        const page = context.pages()[0] || (await context.newPage());

        if (item.kind === "cookie" && Array.isArray(item.cookies) && item.cookies.length > 0) {
          const pwCookies = normalizePlaywrightCookies(item.cookies);
          await context.addCookies(pwCookies);
          await page.goto("https://muse.ai/", { waitUntil: "domcontentloaded", timeout: 45000 });
          await sleep(3000);

          if (await this._detectCaptchaOnPage(page)) {
            finalState = "needs_human_verification";
            note = "Phát hiện CAPTCHA / xác minh người thật — đã dừng tự động.";
          } else {
            const auth = await this._checkMuseAuthOnPage(page);
            if (auth.ok) {
              finalState = "ready";
              museReady = true;
              note = `Đăng nhập Cookie thành công (${auth.source}) · ${profile.country || "?"} :${profile.proxyPort}`;
            } else {
              finalState = "manual";
              note = `Đã nạp ${pwCookies.length} cookie nhưng chưa thấy phiên Muse (hãy mở cửa sổ kiểm tra)`;
            }
          }
        } else if (item.kind === "slot") {
          finalState = "manual";
          note = `Đã tạo Kameleo profile + gắn ${profile.country || "?"} :${profile.proxyPort} (chờ login tay)`;
        } else {
          // Clear stale cookies so expired 401 jars never poison auth.meta.com OIDC login
          await context.clearCookies().catch(() => {});
          // Record baselineMailId BEFORE triggering login email so old OTPs are never reused
          const sinceMs = Date.now();
          let baselineMailId = 0;
          let baselineWebmailSigs = [];
          const customMailBase = extractCustomWebmailApiBase(item.webmailUrl || "");
          if (customMailBase && email) {
            baselineWebmailSigs = await getCustomWebmailBaseline(customMailBase, email);
          } else if (isTmpPlus && email) {
            baselineMailId = await getTempMailPlusMaxId(email, item.tempmailEpin || "");
          }

          let sendOtpSeen = false;
          const watchResp = (resp) => {
            if (/\/api\/auth\/native\/send-otp/i.test(resp.url()) && resp.status() < 400) {
              sendOtpSeen = true;
            }
          };
          page.on("response", watchResp);

          if (typeof onStep === "function") onStep(`Đang mở muse.ai (${email}) qua ${profile.sessionProxyUser || profile.proxyKey}…`);
          const restartPromise = page
            .waitForResponse((r) => /\/api\/auth\/native\/restart/i.test(r.url()), { timeout: 10000 })
            .catch(() => null);
          await page.goto("https://muse.ai/?locale=en_US", { waitUntil: "domcontentloaded", timeout: 45000 });
          await restartPromise;
          await page.waitForFunction(() => document.readyState === "complete", { timeout: 10000 }).catch(() => {});
          await sleep(2000);
          if (await isChromeNetError(page)) {
            throw new Error(`ERR_CONNECTION_CLOSED: chrome-error on initial muse.ai load (${profile.proxyPort})`);
          }

          const closePromoBtn = page.locator('button:has-text("Close")').first();
          if (await closePromoBtn.isVisible({ timeout: 500 }).catch(() => false)) {
            await closePromoBtn.click().catch(() => {});
            await sleep(250);
          }

          if (await this._detectCaptchaOnPage(page)) {
            finalState = "needs_human_verification";
            note = "Phát hiện CAPTCHA ngay trên trang đăng nhập — đã dừng để xử lý tay.";
          } else {
            const already = await this._checkMuseAuthOnPage(page);
            if (already.ok) {
              finalState = "ready";
              museReady = true;
              note = "Profile đã có phiên Muse sẵn sàng";
            } else {
              let activePage = page;
              let emailFound = await findVisibleInScope(activePage, emailSel, 2000);

              if (!emailFound) {
                const authTrigger = activePage
                  .locator('a, button, [role="button"]')
                  .filter({ hasText: /use (?:mobile(?: number)?|phone(?: number)?) or email|continue with email|use email|sign in|log in|get started|connectez-vous|se connecter|anmelden|iniciar sesión|accedi|inloggen/i })
                  .first();
                await authTrigger.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
                if (await authTrigger.isVisible().catch(() => false)) {
                  const popupPromise = context.waitForEvent("page", { timeout: 5000 }).catch(() => null);
                  await authTrigger.click().catch(() => {});
                  const popped = await popupPromise;
                  if (popped) popped.on("response", watchResp);
                  await sleep(2000);
                }
                const allPages = context.pages();
                activePage = allPages[allPages.length - 1] || page;
                await activePage.bringToFront().catch(() => {});

                const emailSwitch = activePage
                  .locator('button, a, [role="tab"], [role="button"]')
                  .filter({ hasText: /^(?:email|use email|continue with email)$/i })
                  .first();
                if (await emailSwitch.isVisible({ timeout: 1500 }).catch(() => false)) {
                  await emailSwitch.click().catch(() => {});
                  await sleep(900);
                }
                emailFound = await findVisibleInScope(activePage, emailSel, 4000);
              }

              if (emailFound && email) {
                for (let fillTry = 0; fillTry < 3; fillTry++) {
                  await emailFound.loc.click().catch(() => {});
                  await emailFound.loc.fill(email).catch(() => {});
                  await sleep(300);
                  const curVal = await emailFound.loc.inputValue().catch(() => "");
                  if (curVal === email) break;
                  await emailFound.loc.pressSequentially(email, { delay: 15 }).catch(() => {});
                  await sleep(300);
                }
                let submitEmailBtn = emailFound.scope
                  .locator('form button[type="submit"], button[type="submit"]')
                  .first();
                if (!(await submitEmailBtn.isVisible({ timeout: 1200 }).catch(() => false))) {
                  submitEmailBtn = emailFound.scope
                    .locator('button, [role="button"]')
                    .filter({ hasText: /continue|next|send|submit|log in|sign in|continuer|weiter|doorgaan|avanti|continuar|繼續|继续|tiếp tục/i })
                    .first();
                }
                if (await submitEmailBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                  await submitEmailBtn.click().catch(() => {});
                } else {
                  await emailFound.loc.press("Enter").catch(() => {});
                }

                for (let w = 0; w < 15; w++) {
                  await sleep(1000);
                  if (sendOtpSeen) break;
                  if (await findVisibleInScope(activePage, otpSel, 250)) break;
                  if (await findVisibleInScope(activePage, 'input[type="password"]', 200)) break;
                  const bodyTxt = await activePage.evaluate(() => document.body?.innerText || "").catch(() => "");
                  if (w === 4 && !/sending code/i.test(bodyTxt)) {
                    const curVal = await emailFound.loc.inputValue().catch(() => "");
                    if (curVal !== email) await emailFound.loc.fill(email).catch(() => {});
                    if (await submitEmailBtn.isVisible().catch(() => false)) {
                      await submitEmailBtn.click().catch(() => {});
                    }
                  }
                }
              }

              // Adaptive login steps (max 4 iterations: password, OTP, harmless post-login prompts)
              let otpUsed = null;
              let otpAttempted = false;
              let pwAttempted = false;
              let authAfter = { ok: false };

              for (let step = 0; step < 6; step++) {
                if (await this._detectCaptchaOnPage(activePage)) {
                  finalState = "needs_human_verification";
                  note = "Phát hiện CAPTCHA trong bước đăng nhập — dừng tự động để người dùng xử lý tay.";
                  break;
                }
                authAfter = await this._checkMuseAuthOnPage(activePage);
                if (authAfter.ok) break;

                // 3. Password input visible
                const pwFound = await findVisibleInScope(activePage, 'input[type="password"]', 700);
                if (pwFound && item.password && !pwAttempted) {
                  pwAttempted = true;
                  if (typeof onStep === "function") onStep(`Đang điền mật khẩu cho ${email}…`);
                  await pwFound.loc.click().catch(() => {});
                  await pwFound.loc.fill(item.password).catch(() => {});
                  await sleep(300);
                  const pwBtn = pwFound.scope
                    .locator('button[type="submit"], button, [role="button"]')
                    .filter({ hasText: /log in|sign in|continue|next|submit/i })
                    .first();
                  if (await pwBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                    const isDis = await pwBtn.isDisabled().catch(() => true);
                    if (!isDis) await pwBtn.click({ timeout: 5000 }).catch(() => {});
                  } else {
                    await pwFound.loc.press("Enter").catch(() => {});
                  }
                  for (let pwWait = 0; pwWait < 8; pwWait++) {
                    await sleep(1000);
                    const pwAuth = await this._checkMuseAuthOnPage(activePage);
                    if (pwAuth.ok) break;
                    if (await findVisibleInScope(activePage, otpSel, 200)) break;
                    const nextPrompt = activePage
                      .locator('button, a, [role="button"]')
                      .filter({ hasText: /^(?:continue|continue as .*|allow|not now|save|get started|skip|done)$/i })
                      .first();
                    if (await nextPrompt.isVisible({ timeout: 200 }).catch(() => false)) break;
                  }
                  continue;
                }
                if (pwFound && !item.password) {
                  const otpSwitchBtn = activePage
                    .locator('button, a, [role="button"]')
                    .filter({ hasText: /code instead|another way|send code|login code|one-time code/i })
                    .first();
                  if (await otpSwitchBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
                    await otpSwitchBtn.click().catch(() => {});
                    await sleep(1500);
                    continue;
                  }
                }

                // 4. OTP input visible (structural fallback if sendOtpSeen and input != email)
                let otpFound = await findVisibleInScope(activePage, otpSel, 900);
                if (!otpFound && sendOtpSeen) {
                  const candOtp = await findVisibleInScope(activePage, 'form input[type="text"]', 600);
                  if (candOtp) {
                    const candVal = await candOtp.loc.inputValue().catch(() => "");
                    if (candVal !== email) otpFound = candOtp;
                  }
                }
                if (otpFound && !otpAttempted) {
                  otpAttempted = true;
                  if (typeof onStep === "function") onStep(`Đang đọc OTP API (${item.kind}) cho ${email}…`);
                  const code = await this._resolveOtpIfNeeded(item, { baselineMailId, baselineWebmailSigs, sinceMs });
                  if (code) {
                    otpUsed = String(code);
                    if (typeof onStep === "function") onStep(`Đã lấy OTP ${otpUsed}, đang xác nhận cho ${email}…`);
                    const otpBoxes = otpFound.scope.locator('input[maxlength="1"]');
                    const boxCount = await otpBoxes.count().catch(() => 0);
                    if (boxCount >= 6) {
                      await otpBoxes.first().click().catch(() => {});
                      await activePage.keyboard.type(otpUsed, { delay: 45 }).catch(() => {});
                    } else {
                      await otpFound.loc.click().catch(() => {});
                      await otpFound.loc.fill(otpUsed).catch(() => {});
                      const filledVal = (await otpFound.loc.inputValue().catch(() => "")).replace(/\D/g, "");
                      if (filledVal.length < 6) {
                        await otpFound.loc.fill("").catch(() => {});
                        await otpFound.loc.pressSequentially(otpUsed, { delay: 40 }).catch(() => {});
                      }
                    }
                    await sleep(2000);
                    let submitOtpBtn = otpFound.scope
                      .locator('form button[type="submit"], button[type="submit"]')
                      .first();
                    if (!(await submitOtpBtn.isVisible({ timeout: 800 }).catch(() => false))) {
                      submitOtpBtn = otpFound.scope
                        .locator('button, [role="button"]')
                        .filter({ hasText: /confirm|verify|continue|submit|確認|确认|xác nhận/i })
                        .first();
                    }
                    const btnTxt = await submitOtpBtn.innerText().catch(() => "");
                    const stillOtp = await otpFound.loc.isVisible().catch(() => false);
                    if (stillOtp && !/confirming|sending|loading/i.test(btnTxt)) {
                      const isDis = await submitOtpBtn.isDisabled().catch(() => true);
                      if (!isDis) await submitOtpBtn.click({ timeout: 4000 }).catch(() => {});
                    }
                    // Poll _checkMuseAuthOnPage up to 39s (every 1.5s) for muse.ai -> auth.meta.com -> muse.ai redirect chain
                    for (let pIdx = 0; pIdx < 26; pIdx++) {
                      await sleep(1500);
                      if (await this._detectCaptchaOnPage(activePage)) {
                        finalState = "needs_human_verification";
                        note = `Phát hiện CAPTCHA sau bước OTP=${otpUsed} — dừng tự động.`;
                        break;
                      }
                      if (await isChromeNetError(activePage)) {
                        await activePage.reload({ waitUntil: "domcontentloaded", timeout: 18000 }).catch(() => {});
                        await sleep(2000);
                        if (await isChromeNetError(activePage)) {
                          await activePage
                            .goto("https://muse.ai/?locale=en_US", { waitUntil: "domcontentloaded", timeout: 20000 })
                            .catch(() => {});
                          await sleep(2500);
                        }
                        authAfter = await this._checkMuseAuthOnPage(activePage);
                        if (authAfter.ok) break;
                        if (await isChromeNetError(activePage)) {
                          throw new Error(`ERR_CONNECTION_CLOSED: auth.meta.com redirect dropped on proxy :${profile.proxyPort}`);
                        }
                      }
                      authAfter = await this._checkMuseAuthOnPage(activePage);
                      if (authAfter.ok) break;
                      const noInputs = (await activePage.locator("input:visible").count().catch(() => 0)) === 0;
                      if (noInputs) {
                        const skipBtn = activePage
                          .locator('button, a, [role="button"]')
                          .filter({ hasText: /^(?:continue|continue as .*|allow|not now|save|get started|skip|done)$/i })
                          .first();
                        if (await skipBtn.isVisible({ timeout: 400 }).catch(() => false)) {
                          const isDis = await skipBtn.isDisabled().catch(() => true);
                          if (!isDis) await skipBtn.click({ timeout: 3000 }).catch(() => {});
                        }
                      }
                    }
                    if (finalState === "needs_human_verification" || authAfter.ok) break;
                    continue;
                  } else if (item.password && !pwAttempted) {
                    // Fallback: OTP timed out -> switch to password login if offered
                    const usePwBtn = activePage
                      .locator('button, a, [role="button"]')
                      .filter({ hasText: /log in with password|use password/i })
                      .first();
                    if (await usePwBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
                      await usePwBtn.click().catch(() => {});
                      await sleep(1200);
                      continue;
                    }
                  }
                }

                // 5. Try "Log in with password" / "Use password" if neither OTP nor PW is visible
                if (item.password && !pwAttempted) {
                  const usePwBtn = activePage
                    .locator('button, a, [role="button"]')
                    .filter({ hasText: /log in with password|use password/i })
                    .first();
                  if (await usePwBtn.isVisible({ timeout: 800 }).catch(() => false)) {
                    await usePwBtn.click().catch(() => {});
                    await sleep(1200);
                    continue;
                  }
                }

                const harmlessBtn = activePage
                  .locator('button, a, [role="button"]')
                  .filter({ hasText: /^(?:continue|continue as .*|allow|not now|save|get started|skip|done|send (?:login |confirmation |security )?code)$/i })
                  .first();
                const hasInputs = (await activePage.locator("input:visible").count().catch(() => 0)) > 0;
                if (!hasInputs && (await harmlessBtn.isVisible({ timeout: 600 }).catch(() => false))) {
                  const isDis = await harmlessBtn.isDisabled().catch(() => true);
                  if (!isDis) {
                    await harmlessBtn.click({ timeout: 3000 }).catch(() => {});
                    await sleep(2500);
                    continue;
                  }
                }
                break;
              }

              if (finalState === "needs_human_verification") {
                // preserve CAPTCHA halt
              } else {
                authAfter = authAfter.ok ? authAfter : await this._checkMuseAuthOnPage(activePage);
                if (authAfter.ok) {
                  finalState = "ready";
                  museReady = true;
                  note = `Auto-login thành công (${authAfter.source})${otpUsed ? " · OTP=" + otpUsed : ""} · ${profile.country || "?"} :${profile.proxyPort}`;
                } else if (await isChromeNetError(activePage)) {
                  throw new Error(`ERR_CONNECTION_CLOSED: chrome-error at end of login (${profile.proxyPort})`);
                } else {
                  const tail = await activePage
                    .evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 140))
                    .catch(() => "");
                  finalState = "manual";
                  note = `Dừng tại ${activePage.url()}${otpUsed ? " · OTP=" + otpUsed : ""} (${tail})`;
                }
              }
            }
          }
        }

        if (museReady) {
          if (item.kind !== "cookie") {
            const warmPage = context.pages()[0] || page;
            await warmPage.goto("https://muse.ai/thread/new", { waitUntil: "domcontentloaded", timeout: 28000 }).catch(() => {});
            await sleep(3200);
            await warmPage
              .evaluate(async () => {
                await fetch("/api/session?vm_state=live", { headers: { "x-app-id": "hatch-web" }, credentials: "include" }).catch(() => null);
              })
              .catch(() => {});
          }
          const rawCks = await context.cookies([
            "https://muse.ai",
            "https://auth.muse.ai",
            "https://auth.meta.com",
            "https://meta.com",
            "https://accountscenter.meta.com",
          ]);
          const cks = ensurePersistentCookiesLocal(rawCks);
          cookiesJson = JSON.stringify(cks);
          const proxyStr = effectiveCustomProxy || this._getUpstreamProxyString(profile.proxyKey, profile.sessionTag, profile.country);
          const enc = this.bulkCore?.encodeTeamBundleLine || encodeTeamBundleFallback;
          teamBundle = enc({ alias: profile.alias, cookies: cks, proxy: proxyStr });
        }
      } catch (err) {
        const msg = String(err.message || err);
        finalState = "failed";
        note = msg.slice(0, 220);
        if (/ERR_CONNECTION_CLOSED|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/i.test(msg)) {
          retryNetwork = true;
          if (profile.proxyPort) excludePorts.push(Number(profile.proxyPort));
        }
      } finally {
        try {
          await browser?.close();
        } catch {}
        if (!keepAlive) {
          await this._stopProfileInternal(kid).catch(() => {});
        }
      }

      if (finalState === "needs_human_verification" && openOnManual && headless) {
        await this._startProfileInternal(kid, { headless: false }).catch(() => {});
      }

      const ts = this.memuseDb.now();
      this.memuseDb.db
        .prepare(
          `UPDATE kameleo_profiles
           SET state = ?, muse_ready = ?, email = CASE WHEN ? != '' THEN ? ELSE email END, password = CASE WHEN ? != '' THEN ? ELSE password END, exit_ip_masked = COALESCE(?, exit_ip_masked), cookies_json = COALESCE(?, cookies_json), team_bundle = COALESCE(?, team_bundle), notes = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(finalState, museReady ? 1 : 0, email, email, item.password || "", item.password || "", verifiedExitIp, cookiesJson, teamBundle, note, ts, profile.id);
      this.proxyPool.releaseInFlightReservation({ proxyKey: pickedProxyKey, exitIpMasked: verifiedExitIp });

      lastResult = {
        alias: profile.alias,
        email,
        kameleoProfileId: kid,
        country: profile.country,
        proxyKey: profile.proxyKey,
        exitIpMasked: verifiedExitIp,
        sessionTag: profile.sessionTag,
        sessionProxyUser: profile.sessionProxyUser,
        tunnelUrl: tunnel.localUrl,
        state: finalState,
        museReady,
        hasTeamBundle: Boolean(teamBundle),
        note,
      };

      if (!retryNetwork || attempt >= maxNetRetries) {
        return lastResult;
      }
    }
    return lastResult;
  }

  /**
   * Directly saves or imports accounts (`MUSE4AI_TEAM_V2`, Cookie JSON, Email|Pass|2FA, or manual alias)
   * right inside MeMuse with 1-acc-1-IP sticky `memuse-session-<tag>` proxy pinning!
   */
  async saveAccountsDirect({ text = "", accounts = [], country = "US", proxyMode = "pool171", verifyLogin = false, headless = true } = {}) {
    let items = Array.isArray(accounts) ? [...accounts] : [];
    if (String(text || "").trim()) {
      const normalized = normalizeMultiLineAccountBlocks(text);
      const fb = parseBulkFallback(normalized);
      const bc = this.bulkCore?.parseBulkInputWithSeparateProxies
        ? this.bulkCore.parseBulkInputWithSeparateProxies(normalized, "")
        : null;
      const countValid = (arr) =>
        (Array.isArray(arr) ? arr : []).filter((a) => a && (a.email || a.login || a.kind === "cookie")).length;
      const chosen =
        bc?.accounts?.length && !(fb.accounts.length && (countValid(fb.accounts) > countValid(bc.accounts) || fb.accounts.some((a) => a.proxy)))
          ? bc.accounts
          : fb.accounts;
      items.push(...(chosen || []));
    }
    if (!items.length) {
      throw new Error("Không tìm thấy tài khoản hợp lệ để lưu vào MeMuse");
    }

    if (verifyLogin) {
      return this.autoLoginBatch({ text, country, headless, wait: true });
    }

    const saved = [];
    for (const item of items) {
      const alias =
        item.alias ||
        item.aliasHint ||
        (item.email ? item.email.split("@")[0] : `muse-${crypto.randomBytes(3).toString("hex")}`);
      const cks = Array.isArray(item.cookies) ? normalizePlaywrightCookies(item.cookies) : null;
      const hasReadyCreds = Boolean(cks?.length || item.ready || item.museReady);
      let customProxy = "";
      let pMode = item.proxyMode || proxyMode;
      if (item.proxy && !item.overrideProxy) {
        customProxy = item.proxy;
        pMode = "custom";
      }

      const { profile } = await this.ensureKameleoProfile({
        alias,
        country: item.country || country || "US",
        proxyMode: pMode,
        customProxy,
        emailHint: item.email || "",
        password: item.password || "",
        source: cks?.length ? "cookie_import" : "direct_save",
        extraTags: ["saved_account"],
      });

      const upstreamProxy = this._getUpstreamProxyString(profile.proxyKey, profile.sessionTag, profile.country);
      const enc = this.bulkCore?.encodeTeamBundleLine || encodeTeamBundleFallback;
      const bundle = cks?.length ? enc({ alias: profile.alias, cookies: cks, proxy: upstreamProxy }) : item.teamBundle || null;

      this.memuseDb.db
        .prepare(
          `UPDATE kameleo_profiles
           SET cookies_json = COALESCE(?, cookies_json),
               team_bundle = COALESCE(?, team_bundle),
               muse_ready = ?,
               state = ?,
               notes = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          cks?.length ? JSON.stringify(cks) : null,
          bundle,
          hasReadyCreds ? 1 : 0,
          hasReadyCreds ? "ready" : "saved_needs_login",
          item.email ? `${item.email} (saved in MeMuse)` : "Saved in MeMuse",
          this.memuseDb.now(),
          profile.id
        );

      saved.push(this.listProfiles().find((p) => p.id === profile.id));
    }
    return { ok: true, count: saved.length, accounts: saved };
  }

  async deleteSavedAccount(ref) {
    const row = this.memuseDb.db
      .prepare("SELECT * FROM kameleo_profiles WHERE id = ? OR LOWER(alias) = LOWER(?) OR LOWER(email) = LOWER(?)")
      .get(ref, ref, ref);
    if (!row) throw new Error(`Không tìm thấy tài khoản: ${ref}`);
    if (row.kameleo_profile_id) {
      await this._stopProfileInternal(row.kameleo_profile_id).catch(() => {});
      const info = await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`).catch(() => ({ ok: false }));
      if (info.ok && info.data && isMeMuseProfile(info.data)) {
        await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`, { method: "DELETE" }).catch(() => {});
      }
    }
    this.memuseDb.db.prepare("DELETE FROM kameleo_profiles WHERE id = ?").run(row.id);
    return { ok: true, deletedAlias: row.alias, id: row.id };
  }

  /**
   * Guarantees every saved Kameleo profile owns a DISTINCT verified `auth.meta.com`-reachable
   * `exit_ip_masked` gate. Rotating ports MAY be shared across accounts as long as each
   * account's `memuse-session-<tag>` resolves to a unique exit IP gate!
   */
  async rebalanceUniqueGates() {
    const rows = this.memuseDb.db
      .prepare("SELECT * FROM kameleo_profiles ORDER BY muse_ready DESC, updated_at ASC")
      .all();
    const claimedPorts = new Set();
    const claimedIps = new Set();
    const needsRebind = [];

    for (const row of rows) {
      const pRow = this.memuseDb.db.prepare("SELECT * FROM country_proxies WHERE key = ?").get(row.proxy_key);
      if (!pRow) {
        needsRebind.push(row);
        continue;
      }
      const sessionTag = row.session_tag || sanitizeSessionTag(row.alias);
      const effUser = buildMemuseSessionUsername(pRow.username, { sessionTag });
      const res = await probeHttpProxyPort(
        { host: pRow.host, port: pRow.port, username: effUser, password: pRow.password },
        6000
      );
      if (!res.ok || !res.exitIpMasked || claimedIps.has(res.exitIpMasked)) {
        needsRebind.push(row);
        continue;
      }
      const metaRes = await probeMetaAuthPort(
        { host: pRow.host, port: pRow.port, username: effUser, password: pRow.password },
        6000
      );
      if (!metaRes.ok) {
        needsRebind.push(row);
        continue;
      }
      claimedPorts.add(row.proxy_key);
      claimedIps.add(res.exitIpMasked);
      this.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET exit_ip_masked = ?, country = COALESCE(?, country), updated_at = ? WHERE id = ?")
        .run(res.exitIpMasked, res.country || row.country || null, this.memuseDb.now(), row.id);
    }

    const rebound = [];
    for (const row of needsRebind) {
      const pre = await this.proxyPool.pickVerifiedUniqueSessionProxy({
        country: "",
        proxyMode: "pool171",
        sessionTag: sanitizeSessionTag(`${row.alias}-ug-${crypto.randomInt(9999)}`),
        excludeExitIps: Array.from(claimedIps),
        strictUniqueExitIp: true,
        strictUniquePort: false,
        ownerAlias: row.alias,
        fastLogin: true,
      });
      try {
        if (row.kameleo_profile_id) {
          await this._stopProfileInternal(row.kameleo_profile_id).catch(() => {});
          const tunnel = await this.proxyPool.ensureLocalTunnel(pre.proxyKey, {
            sessionTag: pre.sessionTag,
            countrySuffix: pre.country,
          });
          await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`, {
            method: "PUT",
            body: { proxy: { value: "http", extra: { host: "127.0.0.1", port: tunnel.localPort } } },
            timeoutMs: 8000,
          }).catch(() => {});
        }
        let nextBundle = null;
        if (row.cookies_json) {
          try {
            const cks = JSON.parse(row.cookies_json);
            const upstream = this._getUpstreamProxyString(pre.proxyKey, pre.sessionTag, pre.country);
            const enc = this.bulkCore?.encodeTeamBundleLine || encodeTeamBundleFallback;
            nextBundle = enc({ alias: row.alias, cookies: cks, proxy: upstream });
          } catch {}
        }
        this.memuseDb.db
          .prepare(
            `UPDATE kameleo_profiles
             SET proxy_key = ?, session_tag = ?, country = ?, exit_ip_masked = ?, team_bundle = COALESCE(?, team_bundle), updated_at = ?
             WHERE id = ?`
          )
          .run(pre.proxyKey, pre.sessionTag, pre.country || row.country || "US", pre.exitIpMasked || null, nextBundle, this.memuseDb.now(), row.id);
        claimedPorts.add(pre.proxyKey);
        if (pre.exitIpMasked) claimedIps.add(pre.exitIpMasked);
        rebound.push({
          alias: row.alias,
          email: row.email,
          fromPort: row.proxy_key,
          toPort: pre.proxyKey,
          country: pre.country,
          sessionUser: pre.upstreamUser,
          exitIpMasked: pre.exitIpMasked,
        });
      } finally {
        this.proxyPool.releaseInFlightReservation({ proxyKey: pre.proxyKey, exitIpMasked: pre.exitIpMasked });
      }
    }

    return {
      ok: true,
      total: rows.length,
      reboundCount: rebound.length,
      uniquePorts: claimedPorts.size,
      uniqueExitIps: claimedIps.size,
      rebound,
    };
  }

  /**
   * Executes a single Muse.ai video / image / chat job directly through a saved MeMuse account
   * (with its pinned 1-acc-1-IP sticky `memuse-session-*` proxy) and returns downloaded media bytes!
   */
  getDirectBridgeStatus() {
    return this.noiseManager.getBridgeStatus();
  }

  async probeDirectChannels({ limit = 3, account = "" } = {}) {
    return this.noiseManager.probeAccounts({ limit, account });
  }

  async executeNativeMuseJob({
    jobId,
    kind = "video",
    prompt,
    accountAlias,
    referenceFiles = [],
    conversationId = null,
    resumeOnly = false,
    existingSessionId = null,
    headless = true,
    execMode = "auto",
    precompressImageFn = null,
    onProgress = null,
    isCancelled = null,
  }) {
    return this._withProfileLock(accountAlias, async () => {
      const row = this.memuseDb.db
        .prepare("SELECT * FROM kameleo_profiles WHERE LOWER(alias) = LOWER(?)")
        .get(accountAlias);
      if (!row || !row.kameleo_profile_id) {
        throw Object.assign(new Error(`Tài khoản ${accountAlias} chưa có Kameleo profile sẵn sàng`), { notStarted: true });
      }

      this._busyKameleoIds.add(row.kameleo_profile_id);
      try {
      // Path A: Direct Noise Tunnel (`robots.txt` + `wss://hatch.metaaivm.com/v1/noise`)
      if (execMode !== "ui" && (resumeOnly || this.noiseManager.usable(row.alias))) {
        try {
          return await this.noiseManager.runJob({
            jobId,
            kind,
            prompt,
            row,
            referenceFiles,
            conversationId,
            resumeOnly,
            existingSessionId,
            headless,
            precompressImageFn,
            onProgress,
            isCancelled,
          });
        } catch (noiseErr) {
          if (resumeOnly || noiseErr?.noUiFallback || execMode === "http") throw noiseErr;
          if (noiseErr?.notStarted && this.noiseManager.usable(row.alias)) {
            // Still healthy enough to fail over to another account on Direct Noise rather than bloating RAM with UI DOM
            throw noiseErr;
          }
          if (!noiseErr?.notStarted) throw noiseErr;
          this.memuseDb.log("noise", "fallback.ui", `${row.alias}: Direct Noise down -> UI DOM fallback (${noiseErr.message})`);
        }
      } else if (execMode === "http" || resumeOnly) {
        throw Object.assign(new Error(`Direct Noise channel down on ${row.alias}`), { code: "HTTP_DOWN", notStarted: true });
      }

      // Path B: UI DOM Fallback (`/thread/new`)
      const sessionTag = row.session_tag || sanitizeSessionTag(row.alias);
      if (row.proxy_key !== "vpn:direct") {
        const tunnel = await this.proxyPool.ensureLocalTunnel(row.proxy_key, {
          sessionTag,
          countrySuffix: row.country || "",
        });
        const rem = await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`).catch(() => ({ ok: false }));
        if (rem.ok && rem.data?.status?.lifetimeState !== "running") {
          await this._kFetch(`/profiles/${encodeURIComponent(row.kameleo_profile_id)}`, {
            method: "PUT",
            body: { proxy: { value: "http", extra: { host: "127.0.0.1", port: tunnel.localPort } } },
            timeoutMs: 6000,
          }).catch(() => {});
        }
      }
      const startRes = await this._startProfileInternal(row.kameleo_profile_id, { headless });
      let browser = null;

      try {
        browser = await this._connectPlaywright(startRes.wsEndpoint);
        const ctx = browser.contexts()[0] || (await browser.newContext());
        const page = ctx.pages()[0] || (await ctx.newPage());

        if (row.cookies_json) {
          try {
            const parsedCookies = JSON.parse(row.cookies_json);
            if (Array.isArray(parsedCookies) && parsedCookies.length) {
              await ctx.addCookies(normalizePlaywrightCookies(parsedCookies));
            }
          } catch {}
        }

        const startUrl =
          conversationId && /^[0-9a-f-]{32,40}$/i.test(String(conversationId))
            ? `https://muse.ai/thread/${conversationId}`
            : "https://muse.ai/thread/new";

        await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
        await sleep(1800);

        const editor = page.locator('[data-lexical-editor="true"], [data-hatch-composer-root] [contenteditable="true"], [data-hatch-composer-root] textarea').first();
        let edVisible = await editor.isVisible({ timeout: 6000 }).catch(() => false);
        if (!edVisible) {
          const welcomeBtn = page
            .locator('button, a, [role="button"]')
            .filter({ hasText: /^(?:get started|continue|skip|start chatting|got it|not now)$/i })
            .first();
          if (await welcomeBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
            await welcomeBtn.click().catch(() => {});
            await sleep(1500);
          }
          edVisible = await editor.isVisible({ timeout: 20000 }).catch(() => false);
        }
        if (!edVisible) {
          const auth = await this._checkMuseAuthOnPage(page);
          if (!auth.ok) {
            const fails = (this._uiAuthFails.get(row.id) || 0) + 1;
            this._uiAuthFails.set(row.id, fails);
            if (fails >= 2) {
              this.memuseDb.db
                .prepare("UPDATE kameleo_profiles SET muse_ready = 0, state = 'manual', notes = ? WHERE id = ?")
                .run("Hết hạn phiên đăng nhập Muse (2x liên tiếp) — cần re-login", row.id);
              const err = new Error("ACCOUNT_SESSION_EXPIRED");
              err.code = "ACCOUNT_SESSION_EXPIRED";
              err.notStarted = true;
              throw err;
            }
            const err = new Error("UI_CONNECT_TRANSIENT");
            err.code = "UI_CONNECT_TRANSIENT";
            err.notStarted = true;
            throw err;
          }
        }
        this._uiAuthFails.delete(row.id);

        if (Array.isArray(referenceFiles) && referenceFiles.length > 0) {
          const fileInput = page.locator('[data-hatch-composer-root] input[type="file"]').first();
          await fileInput.setInputFiles(referenceFiles, { timeout: 15000 });
          await sleep(1200);
        }

        const beforeMsgCount = await page.locator('[data-message-item][data-message-role="assistant"]').count().catch(() => 0);
        await editor.click({ timeout: 10000 });
        await page.keyboard.insertText(String(prompt || "").trim());
        await sleep(250);
        await page.keyboard.press("Enter");
        await sleep(2500);

        // Wait briefly for new UUID thread allocation on /thread/new
        let threadUrl = page.url();
        if (threadUrl.endsWith("/thread/new")) {
          await page
            .waitForURL((u) => /\/thread\/[0-9a-f-]{32,40}/i.test(u.href), { timeout: 15000 })
            .catch(() => {});
          threadUrl = page.url();
        }
        const mCid = threadUrl.match(/\/thread\/([0-9a-f-]{32,40})/i);
        const finalCid = mCid ? mCid[1] : conversationId || null;
        if (onProgress) onProgress({ status: "running", threadUrl, conversationId: finalCid });

        const normKind = kind === "image" || kind === "anh" ? "anh" : kind === "chat" ? "chat" : "video";
        const deadline = Date.now() + (normKind === "video" ? 600_000 : normKind === "anh" ? 240_000 : 120_000);
        let gotMedia = [];
        let assistantText = "";
        let stableTextSince = Date.now();
        let sawBusy = false;
        let exhausted = false;
        let rateHit = false;
        let needsReview = false;

        while (Date.now() < deadline) {
          if (isCancelled?.()) return { status: "cancelled", text: "", files: [], choices: [] };
          const snap = await page.evaluate(
            ({ k, beforeIdx }) => {
              const items = Array.from(document.querySelectorAll('[data-message-item][data-message-role="assistant"]'));
              const after = items.slice(beforeIdx);
              const text = after.map((m) => (m.innerText || "").trim()).filter(Boolean).join("\n\n");
              const urls = [];
              if (k !== "chat") {
                const sel = k === "video" ? "video, video source" : "img";
                for (const m of after) {
                  for (const el of m.querySelectorAll(sel)) {
                    const u = el.currentSrc || el.src || "";
                    if (!u) continue;
                    if (k === "anh" && (el.naturalWidth < 256 || el.naturalHeight < 256)) continue;
                    urls.push(u);
                  }
                }
              }
              const busy = Boolean(document.querySelector('[data-testid="hatch-composer-stop-button"]'));
              const approval = Boolean(document.querySelector("[data-hatch-composer-approval-stack]"));
              const errNotice = Boolean(document.querySelector('[data-testid="assistant-response-error-notice"]'));
              return { urls: Array.from(new Set(urls)), text, busy, approval, errNotice };
            },
            { k: normKind, beforeIdx: beforeMsgCount }
          );

          if (snap.busy) sawBusy = true;
          if (snap.text !== assistantText) {
            assistantText = snap.text;
            stableTextSince = Date.now();
          }

          if (snap.approval) {
            needsReview = true;
            break;
          }
          if (!snap.busy && HET_TOKEN_RE.test(snap.text)) {
            exhausted = true;
            break;
          }
          if (!snap.busy && NHAC_RE.test(snap.text)) {
            rateHit = true;
            break;
          }
          if (normKind !== "chat" && snap.urls.length && !snap.busy) {
            gotMedia = snap.urls;
            break;
          }
          if (normKind === "chat" && snap.text && !snap.busy && ((sawBusy && Date.now() - stableTextSince > 1200) || Date.now() - stableTextSince > 2500)) {
            break;
          }
          if (snap.errNotice && !snap.busy) {
            break;
          }
          await sleep(2200);
        }

        // Refresh saved cookies on every successful turn
        try {
          const freshCookies = await ctx.cookies(["https://muse.ai", "https://auth.muse.ai", "https://auth.meta.com"]);
          if (freshCookies.length) {
            const proxyStr = this._getUpstreamProxyString(row.proxy_key, sessionTag, row.country);
            const enc = this.bulkCore?.encodeTeamBundleLine || encodeTeamBundleFallback;
            this.memuseDb.db
              .prepare(
                "UPDATE kameleo_profiles SET cookies_json = ?, team_bundle = ?, today_count = today_count + 1, last_used_at = ?, updated_at = ? WHERE id = ?"
              )
              .run(
                JSON.stringify(freshCookies),
                enc({ alias: row.alias, cookies: freshCookies, proxy: proxyStr }),
                Date.now(),
                this.memuseDb.now(),
                row.id
              );
          }
        } catch {}

        if (exhausted) {
          this.memuseDb.db
            .prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = 'HET_TOKEN_3H' WHERE id = ?")
            .run(Date.now() + COOLDOWN_EXHAUSTED_MS, row.id);
          return {
            status: "failed",
            errorCode: "HET_TOKEN_3H",
            text: assistantText,
            threadUrl,
            conversationId: finalCid,
            files: [],
          };
        }
        if (rateHit) {
          return {
            status: "failed",
            errorCode: "PRE_SUBMIT_TRANSIENT",
            text: assistantText,
            threadUrl,
            conversationId: finalCid,
            files: [],
          };
        }
        if (needsReview) {
          return {
            status: "needs_review",
            text: assistantText,
            threadUrl,
            conversationId: finalCid,
            files: [],
          };
        }

        const downloaded = [];
        for (let mi = 0; mi < gotMedia.length; mi++) {
          const u = gotMedia[mi];
          let buf = null;
          if (u.startsWith("blob:")) {
            const b64 = await page.evaluate(async (url) => {
              const r = await fetch(url);
              const arr = new Uint8Array(await r.arrayBuffer());
              let s = "";
              for (let i = 0; i < arr.length; i += 32768) {
                s += String.fromCharCode(...arr.subarray(i, i + 32768));
              }
              return btoa(s);
            }, u);
            buf = Buffer.from(b64, "base64");
          } else {
            const r = await ctx.request.get(u, { timeout: 60000 });
            if (r.ok()) buf = await r.body();
          }
          if (buf && buf.length) {
            const ext = normKind === "video" ? ".mp4" : buf[0] === 0x89 ? ".png" : ".webp";
            const mime = ext === ".mp4" ? "video/mp4" : ext === ".png" ? "image/png" : "image/webp";
            downloaded.push({ buffer: buf, ext, mime, sourceUrl: u });
          }
        }

        if (normKind !== "chat" && downloaded.length === 0) {
          return {
            status: "failed",
            errorCode: "PROVIDER_ERROR",
            text: assistantText || `Không thấy output ${normKind} từ Muse (${threadUrl})`,
            threadUrl,
            conversationId: finalCid,
            files: [],
          };
        }

        return {
          status: "succeeded",
          text: assistantText,
          threadUrl,
          conversationId: finalCid,
          files: downloaded,
          jobId,
        };
      } finally {
        try {
          await browser?.close();
        } catch {}
        await this._stopProfileInternal(row.kameleo_profile_id).catch(() => {});
      }
      } finally {
        this._busyKameleoIds.delete(row.kameleo_profile_id);
      }
    });
  }

  /**
   * Starts a parallel headless auto-login batch across 171 country proxy ports (`<= 3 acc/port`).
   */
  /** What an import would do, without starting it: which lines were understood and which proxy each account gets. */
  previewImport({ text = "", proxyText = "", proxyMode = "auto", maxPerProxy = 3 } = {}) {
    const lines = importLines(text);
    const clip = (s) => (String(s || "").length > 28 ? `${String(s).slice(0, 28)}…` : String(s || ""));
    const parsed = parseBulkFallback(text).accounts;
    const accounts = parsed.filter((a) => a.kind !== "slot");
    const unrecognized = parsed.filter((a) => a.kind === "slot").map((a) => ({ line: a.line, preview: clip(lines[a.line - 1]) }));
    const usesList = !["pool171", "vpn_direct"].includes(proxyMode);
    const proxyLines = usesList ? importLines(proxyText) : [];
    const invalidProxies = proxyLines
      .map((raw, i) => ({ line: i + 1, preview: clip(raw), ok: Boolean(parseProxyLine(raw)) }))
      .filter((p) => !p.ok)
      .map(({ line, preview }) => ({ line, preview }));

    let error = null;
    try {
      assignProxyListToAccounts(accounts, usesList ? proxyText : "", {
        maxPerProxy,
        requireProxyList: proxyMode === "custom_list",
        pairByLine: proxyMode === "paired",
      });
    } catch (err) {
      error = String(err.message || err);
    }

    const saved = new Set(
      this.memuseDb.db
        .prepare("SELECT email FROM kameleo_profiles WHERE email IS NOT NULL AND email != ''")
        .all()
        .map((r) => String(r.email).toLowerCase())
    );
    const firstSeen = new Map();
    const rows = accounts.map((a, i) => {
      const email = String(a.email || a.login || "");
      const key = email.toLowerCase();
      const duplicateOfLine = key && firstSeen.has(key) ? firstSeen.get(key) : null;
      if (key && !firstSeen.has(key)) firstSeen.set(key, a.line);
      return {
        index: i + 1,
        line: a.line,
        name: email || a.aliasHint || `dòng ${a.line}`,
        kind: a.kind,
        hasPassword: Boolean(a.password),
        has2fa: Boolean(a.totpSecret),
        hasCookies: Array.isArray(a.cookies) && a.cookies.length > 0,
        proxy: a.proxy ? a.proxyLabel || formatMaskedProxyLabel(a.proxy) : "",
        duplicateOfLine,
        alreadySaved: Boolean(key && saved.has(key)),
      };
    });
    return {
      ok: !error && rows.length > 0,
      error,
      summary: {
        lines: lines.length,
        accounts: rows.length,
        unrecognized: unrecognized.length,
        duplicates: rows.filter((r) => r.duplicateOfLine).length,
        alreadySaved: rows.filter((r) => r.alreadySaved).length,
        proxyLines: proxyLines.length,
        invalidProxies: invalidProxies.length,
        withProxy: rows.filter((r) => r.proxy).length,
      },
      accounts: rows.slice(0, 500),
      unrecognized: unrecognized.slice(0, 100),
      invalidProxies: invalidProxies.slice(0, 100),
    };
  }

  /** Accounts of the last import that did not end ready. `withLines` adds the pasted line, so they can be retried. */
  getImportReport({ withLines = false } = {}) {
    const job = this.autologinJob || {};
    const lines = this._autologinLines || [];
    const problems = (job.items || [])
      .filter((it) => !["ready", "queued", "running"].includes(it.status))
      .map((it) => ({
        index: it.index,
        line: it.line ?? null,
        name: it.email || it.alias || "",
        status: it.status,
        reason: it.note || "",
        proxy: it.proxyLabel || "",
        ...(withLines ? { raw: it.line ? lines[it.line - 1] || "" : "" } : {}),
      }));
    return {
      running: Boolean(job.running),
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null,
      total: job.total || 0,
      done: job.done || 0,
      ready: job.readyCount || 0,
      failed: problems.filter((p) => p.status === "failed"),
      needsAttention: problems.filter((p) => p.status !== "failed"),
    };
  }

  async autoLoginBatch({ text = "", proxyText = "", proxyMode = "auto", maxPerProxy = 3, country = "", concurrency = 3, headless = true, openOnManual = false, wait = false, skipUnrecognized = false } = {}) {
    if (this.autologinJob.running) {
      throw new Error("Đang có 1 phiên Kameleo auto-login chạy — vui lòng chờ xong");
    }
    const normalizedText = normalizeMultiLineAccountBlocks(text);
    const fb = parseBulkFallback(normalizedText);
    const bc = this.bulkCore?.parseBulkInputWithSeparateProxies
      ? this.bulkCore.parseBulkInputWithSeparateProxies(normalizedText, "")
      : null;
    const countValidCreds = (arr) =>
      (Array.isArray(arr) ? arr : []).filter((a) => a && (a.email || a.login || a.kind === "cookie")).length;
    let accounts = bc?.accounts?.length ? bc.accounts : fb.accounts;
    if (fb.accounts.length && (countValidCreds(fb.accounts) > countValidCreds(accounts) || fb.accounts.some((a) => a.proxy))) {
      accounts = fb.accounts;
    }
    // A line nobody could read would otherwise become an empty "manual slot" account named after the raw text.
    if (skipUnrecognized) accounts = accounts.filter((a) => a.kind !== "slot");
    if (!accounts.length) {
      throw new Error("Chưa dán danh sách tài khoản nào");
    }

    const assigned = assignProxyListToAccounts(accounts, proxyMode === "pool171" || proxyMode === "vpn_direct" ? "" : proxyText, {
      maxPerProxy,
      requireProxyList: proxyMode === "custom_list",
      pairByLine: proxyMode === "paired",
    });
    accounts = assigned.accounts;
    this._autologinLines = importLines(text);

    const job = {
      running: true,
      startedAt: this.memuseDb.now(),
      finishedAt: null,
      proxyMode,
      proxyCount: assigned.proxyCount,
      maxPerProxy: assigned.maxPerProxy,
      total: accounts.length,
      done: 0,
      readyCount: 0,
      manualCount: 0,
      failedCount: 0,
      items: accounts.map((a, idx) => {
        const em = a.email || a.login || "";
        const effMode = a.proxy ? "custom" : proxyMode === "vpn_direct" ? "vpn_direct" : "auto";
        return {
          index: idx + 1,
          line: a.line ?? null,
          alias: a.aliasHint || (em ? em.split("@")[0] : `muse-${idx + 1}`),
          email: em,
          kind: a.kind,
          proxyLabel: a.proxyLabel || (effMode === "vpn_direct" ? "Direct/VPN" : "Pool/Auto"),
          status: "queued",
          country: country || "auto",
          note: "Chờ lượt",
        };
      }),
    };
    this.autologinJob = job;

    const maxW = Math.max(1, Math.min(6, Number(concurrency) || 3));
    const runner = (async () => {
      let cursor = 0;
      const worker = async () => {
        while (cursor < accounts.length) {
          const idx = cursor++;
          const acc = accounts[idx];
          const row = job.items[idx];
          const effMode = acc.proxy ? "custom" : proxyMode === "vpn_direct" ? "vpn_direct" : "auto";
          row.status = "running";
          row.note = acc.proxy ? `Đang login qua ${row.proxyLabel}…` : "Đang mở browser headless…";
          try {
            const res = await this.autoLoginSingle(acc, {
              country,
              proxyMode: effMode,
              customProxy: acc.proxy || "",
              headless,
              openOnManual,
              onStep: (msg) => {
                row.note = msg;
              },
            });
            row.status = res.state;
            row.alias = res.alias;
            row.email = res.email || row.email;
            row.country = res.country || row.country;
            row.sessionProxyUser = res.sessionProxyUser;
            row.exitIpMasked = res.exitIpMasked;
            row.kameleoProfileId = res.kameleoProfileId;
            row.note = res.note;
            if (res.state === "ready") job.readyCount++;
            else if (res.state === "failed") job.failedCount++;
            else job.manualCount++;
          } catch (err) {
            row.status = "failed";
            row.note = String(err.message || err).slice(0, 200);
            job.failedCount++;
          } finally {
            job.done++;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(maxW, accounts.length) }, () => worker()));
      job.running = false;
      job.finishedAt = this.memuseDb.now();
    })();

    if (wait) {
      await runner;
    }
    return this.getAutoLoginStatus();
  }

  getAutoLoginStatus() {
    return { ...this.autologinJob };
  }

  /**
   * Exports all `muse_ready` Kameleo sessions as `MUSE4AI_TEAM_V2|...` lines (including the upstream proxy)
   * so He can paste straight into `Muse4AI` (`Ctrl+Shift+I`) in 1 click.
   */
  exportTeamBundles() {
    const rows = this.memuseDb.db
      .prepare("SELECT alias, country, team_bundle FROM kameleo_profiles WHERE muse_ready = 1 AND team_bundle IS NOT NULL ORDER BY updated_at DESC")
      .all();
    const lines = rows.map((r) => r.team_bundle);
    return {
      ok: true,
      count: rows.length,
      profiles: rows.map((r) => ({ alias: r.alias, country: r.country })),
      text: lines.join("\n"),
    };
  }

  /**
   * Runs a parallel headless image/video generation batch across ready Kameleo profiles,
   * preserving `xuong-phim-muse` durable never-resend ledger, `NHAC` downshift, and `HET_TOKEN` 3h cooldown.
   */
  async runParallelMediaBatch({
    shots = [],
    maxProfiles = 4,
    gapSec = 15,
    headless = true,
    r10 = true,
    outDir = null,
    wait = false,
  } = {}) {
    if (this.batchJob.running) {
      throw new Error("Đang có 1 batch gen video/ảnh chạy — chờ hoàn tất rồi gửi tiếp");
    }
    const rawShots = Array.isArray(shots) ? shots.filter((s) => s && String(s.prompt || "").trim()) : [];
    if (!rawShots.length) throw new Error("Danh sách shot trống");

    const nowMs = Date.now();
    const readyProfiles = this.listProfiles().filter(
      (p) => p.museReady && p.kameleoProfileId && (!p.cooldownUntil || Number(p.cooldownUntil) < nowMs)
    );
    if (!readyProfiles.length) {
      throw new Error("Chưa có Kameleo profile nào ở trạng thái Ready (hãy chạy Auto-Login trước)");
    }

    const batchId = "kbat_" + crypto.randomBytes(5).toString("hex");
    const targetDir = outDir || path.join(this.outputDir, batchId);
    fs.mkdirSync(targetDir, { recursive: true });

    const compiledItems = rawShots.map((s, idx) => {
      const id = s.id || `${batchId}_s${String(idx + 1).padStart(2, "0")}`;
      const kind = s.kind === "anh" || s.kind === "image" ? "anh" : "video";
      const prompt = s.rawPrompt
        ? String(s.prompt).trim()
        : compileXuongShotPrompt({
            shotId: id,
            kind,
            promptKf: s.prompt,
            promptClip: s.prompt,
            dialogueVi: s.dialogueVi || "",
            r10,
          }).prompt;
      return { id, kind, prompt, state: "queued", profileAlias: null, files: [], error: null };
    });

    const job = {
      batchId,
      running: true,
      startedAt: this.memuseDb.now(),
      finishedAt: null,
      total: compiledItems.length,
      done: 0,
      succeededCount: 0,
      failedCount: 0,
      uncertainCount: 0,
      outDir: targetDir,
      items: compiledItems,
    };
    this.batchJob = job;

    const chosenProfiles = readyProfiles.slice(0, Math.max(1, Math.min(5, Number(maxProfiles) || 4)));
    const runner = (async () => {
      let cursor = 0;
      const runOnProfile = async (prof) => {
        const kid = prof.kameleoProfileId;
        if (prof.proxyKey !== "vpn:direct") {
          const tunnel = await this.proxyPool.ensureLocalTunnel(prof.proxyKey, {
            sessionTag: prof.sessionTag || sanitizeSessionTag(prof.alias),
            countrySuffix: prof.country || "",
          });
          const rem = await this._kFetch(`/profiles/${encodeURIComponent(kid)}`).catch(() => ({ ok: false }));
          if (rem.ok && rem.data?.status?.lifetimeState !== "running") {
            await this._kFetch(`/profiles/${encodeURIComponent(kid)}`, {
              method: "PUT",
              body: { proxy: { value: "http", extra: { host: "127.0.0.1", port: tunnel.localPort } } },
              timeoutMs: 6000,
            }).catch(() => {});
          }
        }
        const startRes = await this._startProfileInternal(kid, { headless });
        let browser = null;
        let currentGapMs = Math.max(5, Number(gapSec) || 15) * 1000;
        try {
          browser = await this._connectPlaywright(startRes.wsEndpoint);
          const ctx = browser.contexts()[0] || (await browser.newContext());
          const page = ctx.pages()[0] || (await ctx.newPage());

          while (cursor < compiledItems.length) {
            const item = compiledItems[cursor++];
            const ledgerCheck = this.memuseDb.db
              .prepare("SELECT state, thread_url AS threadUrl FROM kameleo_jobs WHERE id = ?")
              .get(item.id);
            const action = phanLoaiViec(ledgerCheck || null);
            if (action === "bo_qua" || action === "treo") {
              item.state = action === "treo" ? "uncertain" : "succeeded";
              job.done++;
              continue;
            }

            item.profileAlias = prof.alias;
            item.state = "running";
            this.memuseDb.db
              .prepare(
                `INSERT OR REPLACE INTO kameleo_jobs
                 (id, batch_id, kind, prompt, profile_alias, kameleo_profile_id, state, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, 'submitting', ?, ?)`
              )
              .run(item.id, batchId, item.kind, item.prompt, prof.alias, kid, this.memuseDb.now(), this.memuseDb.now());

            try {
              if (action === "doi_soat" && ledgerCheck?.threadUrl) {
                await page.goto(ledgerCheck.threadUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
              } else {
                await page.goto("https://muse.ai/thread/new", { waitUntil: "domcontentloaded", timeout: 45000 });
                const ed = page.locator('[data-lexical-editor="true"], [data-hatch-composer-root] [contenteditable="true"]').first();
                await ed.waitFor({ state: "visible", timeout: 20000 });
                await ed.click();
                await page.keyboard.insertText(item.prompt);
                await page.keyboard.press("Enter");
                await sleep(2500);
              }
              const threadUrl = page.url();
              this.memuseDb.db
                .prepare("UPDATE kameleo_jobs SET thread_url = ?, state = 'submitted', updated_at = ? WHERE id = ?")
                .run(threadUrl, this.memuseDb.now(), item.id);

              // Poll for assistant media output
              const deadline = Date.now() + (item.kind === "video" ? 600_000 : 240_000);
              let gotMedia = [];
              let rateHit = false;
              let exhausted = false;
              while (Date.now() < deadline) {
                const snap = await page.evaluate((k) => {
                  const msgs = Array.from(document.querySelectorAll("[data-message-item]"));
                  const firstU = msgs.findIndex((m) => m.getAttribute("data-message-role") === "user");
                  const after = firstU < 0 ? [] : msgs.slice(firstU + 1).filter((m) => m.getAttribute("data-message-role") === "assistant");
                  const text = after.map((m) => m.innerText || "").join("\n");
                  const sel = k === "video" ? "video, video source" : "img";
                  const urls = [];
                  for (const m of after) {
                    for (const el of m.querySelectorAll(sel)) {
                      const u = el.currentSrc || el.src || "";
                      if (!u) continue;
                      if (k === "anh" && (el.naturalWidth < 256 || el.naturalHeight < 256)) continue;
                      urls.push(u);
                    }
                  }
                  const busy = Boolean(document.querySelector('[data-testid="hatch-composer-stop-button"]'));
                  return { urls: Array.from(new Set(urls)), text, busy };
                }, item.kind);

                if (snap.urls.length && !snap.busy) {
                  gotMedia = snap.urls;
                  break;
                }
                if (!snap.busy && HET_TOKEN_RE.test(snap.text)) {
                  exhausted = true;
                  break;
                }
                if (!snap.busy && NHAC_RE.test(snap.text)) {
                  rateHit = true;
                  break;
                }
                await sleep(2500);
              }

              if (exhausted) {
                this.memuseDb.db
                  .prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = 'HET_TOKEN_3H' WHERE id = ?")
                  .run(Date.now() + COOLDOWN_EXHAUSTED_MS, prof.id);
                item.state = "failed";
                item.error = "HET_TOKEN_3H";
                job.failedCount++;
                break; // Stop using exhausted profile
              }
              if (rateHit) {
                currentGapMs *= 2;
                item.state = "uncertain";
                item.error = "RATE_LIMIT_NHAC";
                job.uncertainCount++;
              } else if (gotMedia.length) {
                for (let mi = 0; mi < gotMedia.length; mi++) {
                  const u = gotMedia[mi];
                  let buf = null;
                  if (u.startsWith("blob:")) {
                    const b64 = await page.evaluate(async (url) => {
                      const r = await fetch(url);
                      const arr = new Uint8Array(await r.arrayBuffer());
                      let s = "";
                      for (let i = 0; i < arr.length; i += 32768) {
                        s += String.fromCharCode(...arr.subarray(i, i + 32768));
                      }
                      return btoa(s);
                    }, u);
                    buf = Buffer.from(b64, "base64");
                  } else {
                    const r = await ctx.request.get(u, { timeout: 60000 });
                    if (r.ok()) buf = await r.body();
                  }
                  if (buf && buf.length) {
                    const ext = item.kind === "video" ? ".mp4" : buf[0] === 0x89 ? ".png" : ".webp";
                    const fname = `${item.id}${mi ? "_" + (mi + 1) : ""}${ext}`;
                    const full = path.join(targetDir, fname);
                    fs.writeFileSync(full, buf);
                    item.files.push(`/output/${batchId}/${fname}`);
                  }
                }
                item.state = "succeeded";
                job.succeededCount++;
              } else {
                item.state = "uncertain";
                item.error = "timeout_reconcile_only";
                job.uncertainCount++;
              }

              this.memuseDb.db
                .prepare("UPDATE kameleo_jobs SET state = ?, files_json = ?, error = ?, updated_at = ? WHERE id = ?")
                .run(item.state, JSON.stringify(item.files), item.error, this.memuseDb.now(), item.id);
              this.memuseDb.db
                .prepare("UPDATE kameleo_profiles SET last_used_at = ? WHERE id = ?")
                .run(Date.now(), prof.id);
            } catch (err) {
              item.state = "uncertain";
              item.error = String(err.message || err).slice(0, 180);
              job.uncertainCount++;
            } finally {
              job.done++;
            }
            if (cursor < compiledItems.length) await sleep(currentGapMs);
          }
        } finally {
          try {
            await browser?.close();
          } catch {}
          await this._stopProfileInternal(kid).catch(() => {});
        }
      };

      await Promise.all(chosenProfiles.map((p) => runOnProfile(p)));
      job.running = false;
      job.finishedAt = this.memuseDb.now();
    })();

    if (wait) await runner;
    return this.getFastBatchStatus();
  }

  getFastBatchStatus() {
    return { ...this.batchJob };
  }

  async startInteractiveLogin({ alias = "", country = "US", proxyMode = "auto", customProxy = "", emailHint = "" } = {}) {
    if (this.interactiveLoginJob?.running) {
      return { ok: true, alreadyRunning: true, job: this.getInteractiveLoginStatus() };
    }
    const cleanAlias =
      String(alias || emailHint?.split("@")[0] || `muse-${Date.now().toString(36)}`)
        .trim()
        .replace(/[^A-Za-z0-9_.-]+/g, "-")
        .slice(0, 32);
    const { profile, tunnel } = await this.ensureKameleoProfile({
      alias: cleanAlias,
      country: country || "US",
      proxyMode,
      customProxy,
      emailHint,
      source: "interactive_login",
    });
    const kid = profile.kameleoProfileId;
    const startRes = await this._startProfileInternal(kid, { headless: false });

    const job = {
      running: true,
      alias: profile.alias,
      profileId: profile.id,
      kameleoProfileId: kid,
      engine: String(kid).startsWith("native:") ? "native-cdp" : "kameleo",
      proxy: profile.proxyKey,
      tunnelUrl: tunnel?.localUrl || null,
      state: "waiting_user_login",
      note: "Đã mở cửa sổ Muse.ai — hãy đăng nhập tài khoản, MeMuse sẽ tự bắt cookie, đánh thức VM và đóng cửa sổ khi xong (tối đa 5 phút).",
      startedAt: this.memuseDb.now(),
      finishedAt: null,
    };
    this.interactiveLoginJob = job;

    (async () => {
      let browser = null;
      try {
        browser = await this._connectPlaywright(startRes.wsEndpoint, kid);
        const ctx = browser.contexts()[0] || (await browser.newContext());
        const page = ctx.pages()[0] || (await ctx.newPage());
        await page.goto("https://muse.ai/?locale=en_US", { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});

        const deadline = Date.now() + 5 * 60_000;
        let authed = false;
        let windowClosed = false;
        while (Date.now() < deadline) {
          await sleep(1500);
          // The user closed the window: end now so they can try again, instead of waiting out the 5 minutes.
          if (job.engine === "native-cdp" && !this.nativeBrowser.isRunning(kid)) {
            windowClosed = true;
            break;
          }
          // A window closed mid-check leaves the check waiting on a dead connection: give it 4 seconds, then look again.
          const chk = await Promise.race([
            this._checkMuseAuthOnPage(page).catch(() => ({ ok: false })),
            sleep(4000).then(() => ({ ok: false })),
          ]);
          if (chk.ok) {
            authed = true;
            break;
          }
        }
        if (windowClosed) {
          job.state = "closed";
          job.note = "Cửa sổ đăng nhập đã đóng trước khi đăng nhập xong. Bấm nút để mở lại.";
          return;
        }
        if (!authed) {
          job.state = "timeout";
          job.note = "Hết 5 phút chờ đăng nhập — cửa sổ vẫn để bạn kiểm tra hoặc bấm thử lại.";
          return;
        }

        // Warm up /thread/new & /api/session so Hatch VM + hatch_gw cookies are minted immediately
        job.note = "Đã phát hiện đăng nhập! Đang đánh thức Muse VM & lưu cookie...";
        await page.goto("https://muse.ai/thread/new", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
        await sleep(3500);
        await page.evaluate(() => fetch("/api/session?vm_state=live", { headers: { "x-app-id": "hatch-web" }, credentials: "include" }).catch(() => null)).catch(() => {});
        const cks = await ctx.cookies(["https://muse.ai", "https://auth.muse.ai", "https://auth.meta.com"]);
        const proxyStr = this._getUpstreamProxyString(profile.proxyKey, profile.sessionTag, profile.country);
        const enc = this.bulkCore?.encodeTeamBundleLine || encodeTeamBundleFallback;
        this.memuseDb.db
          .prepare(
            `UPDATE kameleo_profiles
             SET state = 'ready', muse_ready = 1, cookies_json = ?, team_bundle = ?, notes = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(JSON.stringify(cks), enc({ alias: profile.alias, cookies: cks, proxy: proxyStr }), `Interactive login OK (${job.engine}) · ${cks.length} cookies`, this.memuseDb.now(), profile.id);
        job.state = "ready";
        job.note = `Hoàn tất! Đã lưu ${cks.length} cookie cho ${profile.alias} và đóng cửa sổ tự động.`;
      } catch (err) {
        job.state = "failed";
        job.note = String(err.message || err).slice(0, 200);
      } finally {
        job.running = false;
        job.finishedAt = this.memuseDb.now();
        await browser?.close().catch(() => {});
        if (job.state === "ready") {
          await this._stopProfileInternal(kid).catch(() => {});
        }
      }
    })();

    return { ok: true, job: this.getInteractiveLoginStatus() };
  }

  getInteractiveLoginStatus() {
    return { ...this.interactiveLoginJob };
  }
}
