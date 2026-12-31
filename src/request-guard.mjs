/**
 * HTTP request guard: blocks foreign websites / DNS rebinding, and maps API-key scopes to routes.
 *
 * Extra trusted values (comma separated):
 *   MEMUSE_ALLOWED_ORIGINS=http://192.168.1.50:3000
 *   MEMUSE_ALLOWED_HOSTS=memuse.lan
 */
import net from "node:net";
import os from "node:os";

const splitEnv = (value) =>
  String(value || "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);

function parseHostname(hostHeader) {
  try {
    return new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return "";
  }
}

/** Returns `{ allowed, reason, corsOrigin }`. `corsOrigin` is set only for explicitly trusted origins. */
export function checkRequestSource(headers, pathname, env = process.env) {
  const host = String(headers.host || "").toLowerCase();
  const hostname = parseHostname(host);
  const machine = os.hostname().toLowerCase();
  // DNS rebinding needs a domain name, so IP literals and this machine's own names are safe.
  const hostOk =
    net.isIP(hostname) !== 0 ||
    ["localhost", machine, `${machine}.local`, ...splitEnv(env.MEMUSE_ALLOWED_HOSTS)].includes(hostname);
  if (!hostOk) return { allowed: false, reason: "untrusted_host" };

  const origin = String(headers.origin || "").toLowerCase();
  if (origin) {
    if (origin === `http://${host}` || origin === `https://${host}`) return { allowed: true };
    if (splitEnv(env.MEMUSE_ALLOWED_ORIGINS).includes(origin)) return { allowed: true, corsOrigin: headers.origin };
    return { allowed: false, reason: "untrusted_origin" };
  }

  // Browsers omit Origin on plain cross-site GETs (<img>, links) but still send Sec-Fetch-Site.
  const isMediaFile = /^\/v1\/assets\/[^/]+\/content$/.test(pathname) || pathname.startsWith("/output/");
  const isProtected = /^\/(?:v1|api|mcp|metrics)(?:\/|$)/.test(pathname);
  if (headers["sec-fetch-site"] === "cross-site" && isProtected && !isMediaFile) {
    return { allowed: false, reason: "cross_site_request" };
  }
  return { allowed: true };
}

const LOOPBACK = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const FORWARD_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "cf-connecting-ip", "true-client-ip"];

/**
 * True only for a program on this PC talking to MeMuse directly. A tunnel or reverse proxy on this PC also connects
 * from 127.0.0.1, but it carries somebody else's request, so it gets no more trust than a LAN caller.
 */
export function isLocalRequest(req) {
  return LOOPBACK.includes(req.socket?.remoteAddress || "") && !FORWARD_HEADERS.some((h) => req.headers[h] !== undefined);
}

const ACCOUNT_FIELDS_FOR_KEYS = ["id", "alias", "country", "state", "group", "ready", "execution", "quota", "today_count", "cooldown_until", "updated_at"];

/** What an ordinary key may know about an account: enough to choose one, nothing about its mailbox, proxy or session. */
export function accountForKey(account) {
  return Object.fromEntries(ACCOUNT_FIELDS_FOR_KEYS.filter((k) => k in account).map((k) => [k, account[k]]));
}

/** MCP tools that reach the owner's accounts, proxies, memories or desktop. Same rule as the routes below. */
export const ADMIN_MCP_TOOLS = new Set([
  "memuse_status",
  "memuse_memory_forget",
  "memuse_login_country_browser",
  "memuse_kameleo_status",
  "memuse_kameleo_autologin",
  "memuse_kameleo_fast_video_batch",
]);

const ADMIN_ROUTES = [
  /^\/api\/link\/tokens(?:\/|$)/,
  /^\/api\/settings$/,
  // Accounts and proxies, reading included: emails, proxy addresses and sign-in state are the owner's.
  /^\/api\/accounts(?:\/|$)/,
  /^\/api\/kameleo(?:\/|$)/,
  /^\/api\/proxies171(?:\/|$)/,
  /^\/api\/overview$/,
  /^\/api\/quant\/pool$/,
  /^\/api\/agent-setup\/access$/,
  /^\/api\/agent-setup\/install-claude-skill$/,
  /^\/api\/approval\//,
  /^\/api\/app\//,
  /^\/api\/logs$/,
  /^\/api\/error-report$/,
  /^\/api\/smvmail\//,
  /^\/api\/channels\/notify$/,
];

// Reading these is fine for any key; changing them is the owner's job.
const ADMIN_WRITES = [
  /^\/api\/winops\//,
  /^\/api\/memory\/forget$/,
  /^\/api\/safety-limits$/,
  /^\/v1\/accounts(?:\/|$)/,
];

/** Returns null when the key's scopes allow the route, otherwise the reason. */
export function denyReasonForScopes(scopes, method, pathname) {
  if (scopes.includes("admin") || scopes.includes("*")) return null;
  const isRead = method === "GET" || method === "HEAD";
  const isAdminRoute =
    ADMIN_ROUTES.some((re) => re.test(pathname)) ||
    (!isRead && ADMIN_WRITES.some((re) => re.test(pathname)));
  if (isAdminRoute) return "Admin scope required";
  if (!isRead && !["generate", "chat", "mcp"].some((s) => scopes.includes(s))) {
    return "Write scope (generate/chat/mcp) required";
  }
  return null;
}
