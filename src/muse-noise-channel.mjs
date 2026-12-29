/**
 * MeMuse Direct Noise Tunnel (`robots.txt` + `wss://hatch.metaaivm.com/v1/noise`).
 *
 * Implements Muse's native encrypted RPC gateway directly inside each account's
 * Kameleo Chromium `https://muse.ai/robots.txt` origin page (zero React/UI DOM bloat,
 * authentic BoringSSL TLS/ALPN + cookie partition + sticky `memuse-session-*` proxy):
 *   - `Noise_XX_25519_AESGCM_SHA256` handshake over WebCrypto (`X25519` + `HKDF-SHA256` + `AES-GCM`)
 *   - Rejects 32-byte server challenges immediately (`step: "challenge"` -> `checkpoint`, never bypassed)
 *   - Protobuf stream multiplexing (`<= 65,489` bytes/frame) to `daemon` service
 *   - `512 KiB` chunked `/fs/write` + `/fs/stat` + `/fs/rename` upload for files `> 2 MiB`
 *   - `400–1200ms` per-account pacing (`R101`), `Intent-Before-Send` + `/chat/history` Never-Resend reconcile
 *   - `authFails >= 2` 2-strike session protection, `anomaly` / `checkpoint` / `quota` signals (`noUiFallback`)
 *   - Sliding-window circuit breaker (`3` tech failures / `10 min` -> `down`, `15 min` probe)
 *   - `30s` media grace window for late `delta.presentation` attachments + streamed `1 MiB` `/fs/raw` pull
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sanitizeSessionTag } from "./proxy-login-pool.mjs";

export const GW_PAGE_URL = "https://muse.ai/robots.txt";
export const GW_ORIGIN = "https://muse.ai";
export const GATEWAY_URL = "wss://hatch.metaaivm.com/v1/noise";
export const APP_ID = "hatch-web";
export const GW_NODE_ID = "memuse";
export const PROTOCOL_NAME = "Noise_XX_25519_AESGCM_SHA256";
export const MAX_FRAME_PAYLOAD = 65_489;
export const INLINE_DOC_MAX_BYTES = 2 * 1024 * 1024;
export const UPLOAD_CHUNK_BYTES = 512 * 1024;
export const UPLOAD_DIR = "workspace/user/files/";
export const BRIDGE_PULL_CHUNK = 1024 * 1024;
export const CHAT_CAPABILITIES = [
  "chat_cancel",
  "delta_stream",
  "custom_reactions",
  "custom_reactions_facebook_thumbs_up_v1",
];

export const PRE_SEND_CONNECT_BUDGET_MS = 180_000;
export const HTTP_ACK_TIMEOUT_MS = 15_000;
export const HTTP_STABLE_READ_GAP_MS = 5_000;
export const HTTP_MEDIA_GRACE_MS = 30_000;
export const HTTP_ASYNC_VIDEO_PROMISE_GRACE_MS = 10 * 60_000;
// Muse ends its reply with "generating it now" and delivers the video minutes later.
export const ASYNC_MEDIA_PROMISE_RE = /^\s*(?:got it\b[^a-z]{0,6})?(?:i(?:'|’)?m\s+)?(?:generating|rendering|creating|animating)\b|\b(?:generating|rendering|creating|producing|working on)\b[\s\S]{0,280}\b(?:send it|when it(?:'|’)?s ready|once it(?:'|’)?s ready|shortly|now)\b|\bi(?:'|’)?ll send it here when it(?:'|’)?s ready\b/i;
export const HTTP_IDLE_CLOSE_MS = 60_000;
export const HTTP_PAGE_UNLOAD_MS = 75_000;
export const HTTP_FAIL_WINDOW_MS = 10 * 60_000;
export const HTTP_FAIL_LIMIT = 3;
export const HTTP_PROBE_EVERY_MS = 15 * 60_000;
export const INCOMPATIBLE_ACCOUNTS = 2;
export const SUBMIT_GAP_MIN_MS = 1_200;
export const SUBMIT_GAP_MAX_MS = 2_800;
export const GW_FETCH_PARALLEL = 2;
export const HTTP_TIMEOUT_MS = {
  chat: 20 * 60_000,
  image: 12 * 60_000,
  video: 25 * 60_000,
};

export const HOME_FILES = [
  "IDENTITY.md",
  "SOUL.md",
  "MEMORY.md",
  "USER.md",
  "AGENTS.md",
  "TOOLS.md",
  "HEARTBEAT.md",
  "PROACTIVE_PREFERENCES.md",
];
const HOME_SET = new Set(HOME_FILES);
const CONFIG_FILES = ["config/skills.yaml", "config/home.yaml"];
const CONFIG_SET = new Set(CONFIG_FILES);
export const PROFILE_PATH_MAX = 512;
export const PROFILE_WRITE_CHUNK = 256 * 1024;
export const KEEP_NAME = ".muse4ai-keep";
export const KEEP_B64 = "bXVzZTRhaQo=";
export const KEEP_SIZE = 8;
export const PFS_LIST_MAX = 5000;
export const PFS_CALL_TIMEOUT_MS = 45_000;
export const PFS_WRITE_TIMEOUT_MS = 120_000;
const PFS_B64_MAX = Math.ceil(PROFILE_WRITE_CHUNK / 3) * 4;
const PFS_B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const PFS_CONTROL_RE = /[\u0000-\u001f\u007f]/;

const FETCH_RETRY_DELAYS_MS = [2_000, 5_000, 15_000];
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const COOLDOWN_QUOTA_MS = 3 * 3600_000;
const COOLDOWN_WEEKLY_QUOTA_MS = 24 * 3600_000;
const WEEKLY_QUOTA_RE = /\b(?:weekly|\d+[\s-]*day)\b|last\s+\d+\s+days/i;
const COOLDOWN_ANOMALY_MS = 6 * 3600_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const te = new TextEncoder();
const td = new TextDecoder();

// ---------------------------------------------------------------------------
// Minimal Protobuf wire helpers (matches Muse gateway framing)
// ---------------------------------------------------------------------------
export function concat(...parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function varint(value) {
  let n = BigInt(value);
  if (n < 0n) n &= (1n << 64n) - 1n;
  const out = [];
  for (;;) {
    const b = Number(n & 0x7fn);
    n >>= 7n;
    if (n) out.push(b | 0x80);
    else {
      out.push(b);
      return Uint8Array.from(out);
    }
  }
}

export const fieldVarint = (f, v) => concat(varint(f << 3), varint(v));
export const fieldBytes = (f, b) => concat(varint((f << 3) | 2), varint(b.length), b);
export const fieldString = (f, s) => fieldBytes(f, te.encode(s));

export class ProtoError extends Error {}

function readVarint(buf, pos) {
  let shift = 0n;
  let val = 0n;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new ProtoError("truncated varint");
    const b = buf[pos++];
    val |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return [val, pos];
    shift += 7n;
  }
  throw new ProtoError("varint too long");
}

export function decodeFields(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    let key;
    [key, pos] = readVarint(buf, pos);
    const f = Number(key >> 3n);
    const wt = Number(key & 7n);
    let v;
    if (wt === 0) {
      let x;
      [x, pos] = readVarint(buf, pos);
      v = Number(x);
    } else if (wt === 2) {
      let ln;
      [ln, pos] = readVarint(buf, pos);
      const len = Number(ln);
      if (pos + len > buf.length) throw new ProtoError("length overrun");
      v = buf.subarray(pos, pos + len);
      pos += len;
    } else if (wt === 5) {
      if (pos + 4 > buf.length) throw new ProtoError("fixed32 overrun");
      v = buf.subarray(pos, pos + 4);
      pos += 4;
    } else if (wt === 1) {
      if (pos + 8 > buf.length) throw new ProtoError("fixed64 overrun");
      v = buf.subarray(pos, pos + 8);
      pos += 8;
    } else {
      throw new ProtoError(`wire type ${wt}`);
    }
    (out[f] ??= []).push(v);
  }
  return out;
}

export const num = (f, k, d = 0) => (typeof f?.[k]?.[0] === "number" ? f[k][0] : d);
export const bytes = (f, k) => (f?.[k]?.[0] instanceof Uint8Array ? f[k][0] : null);
export const str = (f, k) => {
  const b = bytes(f, k);
  return b ? td.decode(b) : "";
};

// ---------------------------------------------------------------------------
// Noise_XX_25519_AESGCM_SHA256 primitives over WebCrypto (Node 22+ & Chromium)
// ---------------------------------------------------------------------------
const EMPTY = new Uint8Array(0);
const ab = (u) => u.slice().buffer;
const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("WebCrypto unavailable");
  return s;
};

export async function sha256(b) {
  return new Uint8Array(await subtle().digest("SHA-256", ab(b)));
}

export async function hmac(key, data) {
  const k = await subtle().importKey("raw", ab(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle().sign("HMAC", k, ab(data)));
}

export async function hkdf(chainingKey, ikm, n = 2) {
  const temp = await hmac(chainingKey, ikm);
  const out = [];
  let prev = EMPTY;
  for (let i = 1; i <= n; i++) {
    prev = await hmac(temp, concat(prev, Uint8Array.of(i)));
    out.push(prev);
  }
  return out;
}

export class CipherState {
  constructor() {
    this.k = null;
    this.n = 0n;
    this.key = null;
  }
  init(k) {
    this.k = k;
    this.n = 0n;
    this.key = null;
  }
  hasKey() {
    return this.k !== null;
  }
  iv() {
    const b = new Uint8Array(12);
    new DataView(b.buffer).setBigUint64(4, this.n, false);
    return b;
  }
  async aes() {
    if (!this.key) {
      this.key = await subtle().importKey("raw", ab(this.k), "AES-GCM", false, ["encrypt", "decrypt"]);
    }
    return this.key;
  }
  async encrypt(ad, plaintext) {
    if (!this.k) return plaintext;
    const c = new Uint8Array(
      await subtle().encrypt({ name: "AES-GCM", iv: ab(this.iv()), additionalData: ab(ad) }, await this.aes(), ab(plaintext))
    );
    this.n++;
    return c;
  }
  async decrypt(ad, ciphertext) {
    if (!this.k) return ciphertext;
    const p = new Uint8Array(
      await subtle().decrypt({ name: "AES-GCM", iv: ab(this.iv()), additionalData: ab(ad) }, await this.aes(), ab(ciphertext))
    );
    this.n++;
    return p;
  }
}

export class SymmetricState {
  constructor() {
    const name = new Uint8Array(32);
    name.set(te.encode(PROTOCOL_NAME));
    this.h = name;
    this.ck = name;
    this.cs = new CipherState();
  }
  async mixHash(data) {
    this.h = await sha256(concat(this.h, data));
  }
  async mixKey(ikm) {
    const [ck, k] = await hkdf(this.ck, ikm, 2);
    this.ck = ck;
    this.cs.init(k.subarray(0, 32));
  }
  async encryptAndHash(pt) {
    const ct = await this.cs.encrypt(this.h, pt);
    await this.mixHash(ct);
    return ct;
  }
  async decryptAndHash(ct) {
    const pt = await this.cs.decrypt(this.h, ct);
    await this.mixHash(ct);
    return pt;
  }
  async split() {
    const [k1, k2] = await hkdf(this.ck, EMPTY, 2);
    const a = new CipherState();
    const b = new CipherState();
    a.init(k1.subarray(0, 32));
    b.init(k2.subarray(0, 32));
    return [a, b];
  }
}

export async function generateKeyPair() {
  const pair = await subtle().generateKey({ name: "X25519" }, true, ["deriveBits"]);
  return { pair, pub: new Uint8Array(await subtle().exportKey("raw", pair.publicKey)) };
}

export async function dh(k, publicRaw) {
  const pub = await subtle().importKey("raw", ab(publicRaw), { name: "X25519" }, false, []);
  return new Uint8Array(await subtle().deriveBits({ name: "X25519", public: pub }, k.pair.privateKey, 256));
}

export class HandshakeError extends Error {
  constructor(message, step) {
    super(message);
    this.step = step;
  }
}

export function isServerChallengePayload(p2) {
  try {
    const f = decodeFields(p2);
    const kind = num(f, 2, 0);
    const c = bytes(f, 3);
    return Boolean(f[1] && (kind === 1 || kind === 2) && c && c.length === 32);
  } catch {
    return false;
  }
}

export async function initiatorHandshake({ exchange, deliver, payload1, isChallenge = isServerChallengePayload }) {
  const ss = new SymmetricState();
  await ss.mixHash(EMPTY);
  const s = await generateKeyPair();
  const e = await generateKeyPair();
  await ss.mixHash(e.pub);
  const msg1 = concat(e.pub, await ss.encryptAndHash(payload1));
  const m2 = await exchange(msg1);
  if (m2.length < 80) throw new HandshakeError("handshake message 2 too short", "message2");
  const re = m2.subarray(0, 32);
  await ss.mixHash(re);
  await ss.mixKey(await dh(e, re));
  let rs;
  let payload2;
  try {
    rs = await ss.decryptAndHash(m2.subarray(32, 80));
    await ss.mixKey(await dh(e, rs));
    payload2 = await ss.decryptAndHash(m2.subarray(80));
  } catch (err) {
    throw new HandshakeError(`handshake decrypt failed: ${String(err).slice(0, 80)}`, "crypto");
  }
  if (isChallenge?.(payload2)) throw new HandshakeError("gateway asked for a challenge", "challenge");
  const out3 = await ss.encryptAndHash(s.pub);
  await ss.mixKey(await dh(s, re));
  const tail = await ss.encryptAndHash(EMPTY);
  deliver(concat(out3, tail));
  const [send, recv] = await ss.split();
  return { send, recv };
}

export async function responderHandshake({ receive, send, payload2 }) {
  const ss = new SymmetricState();
  await ss.mixHash(EMPTY);
  const s = await generateKeyPair();
  const e = await generateKeyPair();
  const m1 = await receive();
  const re = m1.subarray(0, 32);
  await ss.mixHash(re);
  const payload1 = await ss.decryptAndHash(m1.subarray(32));
  await ss.mixHash(e.pub);
  await ss.mixKey(await dh(e, re));
  const encS = await ss.encryptAndHash(s.pub);
  await ss.mixKey(await dh(s, re));
  const encP = await ss.encryptAndHash(payload2);
  send(concat(e.pub, encS, encP));
  const m3 = await receive();
  const rs = await ss.decryptAndHash(m3.subarray(0, 48));
  await ss.mixKey(await dh(e, rs));
  await ss.decryptAndHash(m3.subarray(48));
  const [c1, c2] = await ss.split();
  return { transport: { send: c2, recv: c1 }, payload1 };
}

// ---------------------------------------------------------------------------
// VM state, Signal & Reply classifiers
// ---------------------------------------------------------------------------
export const vmRunning = (state) => typeof state !== "string" || state === "" || /^(running|live|ready)$/i.test(state);
export const vmConnectFirst = (state) => vmRunning(state) || (typeof state === "string" && state.toUpperCase() === "UNKNOWN");
export const vmDisabled = (state) => typeof state === "string" && state.toUpperCase() === "DISABLED";

const ANOMALY_RE =
  /unusual (activity|traffic|behaviou?r)|suspicious|temporarily (blocked|restricted|locked|limited|suspended)|account (has been |is |was )?(restricted|locked|suspended|disabled|banned)|automated (behaviou?r|requests|activity|queries)|we(?:'|’)ve (restricted|limited|blocked)|hoạt động bất thường|bị hạn chế/i;
const CHECKPOINT_RE =
  /checkpoint|muse is disconnected|verify (your|that it(?:'|’)?s you)|confirm (your|it(?:'|’)s) (identity|you)|security check|challenge|xác minh/i;
const LOGIN_RE =
  /log ?in again|sign ?in again|session (has )?expired|not (logged|signed) in|unauthori[sz]ed|authentication required|đăng nhập lại/i;
const QUOTA_RE =
  /rate.?limit|too many requests|usage limit|(?:video|image|daily|hourly|weekly|\d+-day)(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token))*[\s-]+limits?[^.\n]{0,95}(?:reached|hit|exceeded|exhausted|depleted|capped|block(?:ed|ing))|block(?:ed|ing)\s+by\s+(?:the\s+|your\s+)?(?:same\s+)?(?:hourly|daily|weekly|\d+-day|video|image)(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token))*[\s-]+limits?|(?:at|over|past)\s+(?:the|your)\s+(?:hourly|daily|weekly|\d+-day)(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token))*[\s-]+limits?|(?:hit|reached|exhausted)\s+(?:the|your)\s+(?:hourly|daily|weekly|\d+-day|video|image)(?:[\s-]+(?:video|image|generation|usage))*[\s-]+limits?|limit\s+for\s+the\s+last\s+\d+\s+(?:days?|hours?)\s+has\s+been\s+reached|limit\s+for\s+the\s+last\s+\d+\s+(?:days?|hours?)\s+is\s+(?:still\s+)?(?:reached|exhausted|hit)|limit (has been )?reached|out of (credits|quota)|quota exceeded|hết hạn mức/i;

export function classifyGatewaySignal(status, code, message) {
  const text = `${code ?? ""} ${message ?? ""}`;
  if (ANOMALY_RE.test(text)) return "anomaly";
  if (CHECKPOINT_RE.test(text)) return "checkpoint";
  if (status === 429 || QUOTA_RE.test(text)) return "quota";
  if (status === 401 || status === 403 || LOGIN_RE.test(text)) return "needs_login";
  return null;
}

const REPLY_QUOTA_RE = /out of credits|usage limit|limit reached|token limit|(?:video|image|daily|hourly|weekly|\d+-day)(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token))*[\s-]+limits?[^.\n]{0,95}(?:reached|hit|exceeded|exhausted|depleted|capped|block(?:ed|ing))|block(?:ed|ing)\s+by\s+(?:the\s+|your\s+)?(?:same\s+)?(?:hourly|daily|weekly|\d+-day|video|image)(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token))*[\s-]+limits?|(?:at|over|past)\s+(?:the|your)\s+(?:hourly|daily|weekly|\d+-day)(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token))*[\s-]+limits?|(?:hit|reached|exhausted)\s+(?:the|your)\s+(?:hourly|daily|weekly|\d+-day|video|image)(?:[\s-]+(?:video|image|generation|usage))*[\s-]+limits?|limit\s+for\s+the\s+last\s+\d+\s+(?:days?|hours?)\s+has\s+been\s+reached|limit\s+for\s+the\s+last\s+\d+\s+(?:days?|hours?)\s+is\s+(?:still\s+)?(?:reached|exhausted|hit)|\bat\s+the\s+video\s+limit\s+for\s+the\s+last\s+\d+\s+days|(?:hit|reached)\s+(?:its|the|your)\s+limit\s+for\s+the\s+last\s+\d+\s+(?:days?|hours?)|weekly limit (?:reached|hit|exhausted)|you(?:'|’)ve reached your|额度不足|积分不足|达到上限/i;
// Muse words this in many ways ("hit its weekly limit", "when the 7-day video limit resets"). A reply without a
// file that names such a limit means the limit is in force, unless it says the limit is over or only possible.
const REPLY_PERIOD_LIMIT_RE = /\b(?:hourly|daily|weekly|(?:\d+|seven)[\s-]*(?:day|hour))(?:[\s-]+(?:video|image|generation|render(?:ing)?|usage|token|capacity))*[\s-]+limits?\b(?!\s+(?:has\s+|have\s+)?(?:now\s+)?(?:reset\b|cleared|lifted|been\s+(?:reset|lifted|cleared)|may\b|might\b|could\b))/i;
const REPLY_REGION_RE = /(?:isn(?:'|’)?t|not)\s+(?:currently\s+)?available\b[^.\n]{0,60}\b(?:country|region)\b/i;
const REPLY_REFUSAL_RE = /\b(?:safety|integrity) check\b|\bpolic(?:y|ies)\b|guideline|\bviolat|inappropriate|harmful|sexually|explicit content|against (?:(?:the|our|meta(?:'s)?)\s+(?:polic(?:y|ies)|guidelines?|rules?|terms|standards)|meta(?:'s)?\s+polic)|not (?:able|allowed|permitted) to (?:create|generate|make|depict)|can(?:'|’)?t (?:create|generate|make|depict) (?:that|this|images? of|videos? of|content)|违反|不当内容|政策/i;
const REPLY_PROVIDER_ERR_RE = /generation is (?:currently |really |very )?busy|\bfailed twice\b|\bon both attempts\b|\bno playable\b|\bupstream\b|\bINTERNAL\b|bad gateway|gateway time-?out|service (?:is |was )?(?:temporarily |currently )?(?:unavailable|down|overloaded)|\boverloaded\b|temporarily unavailable|internal (?:server )?error|\bserver error\b|technical (?:issue|error|problem|difficult)|unexpected (?:error|issue|problem|glitch)|something went wrong|didn(?:'|’)?t (?:generate|render|finish rendering)|(?:generation|render(?:ing)?) (?:failed|errored|timed out)/i;
const REPLY_MEDIA_REPORT_RE = /\.(?:webp|png|jpe?g|mp4|webm)\b|imagine_media|deliverable|generated\s+.*image|verified\s+generated|artifact/i;

export function classifyMuseReply(text) {
  const t = String(text ?? "");
  if (REPLY_QUOTA_RE.test(t)) return "quota";
  if (REPLY_REGION_RE.test(t)) return "region";
  if (REPLY_PERIOD_LIMIT_RE.test(t)) return "quota";
  if (REPLY_REFUSAL_RE.test(t)) return "refused";
  if (REPLY_PROVIDER_ERR_RE.test(t)) return "provider_error";
  if (REPLY_MEDIA_REPORT_RE.test(t)) return "media_pending";
  return "unknown";
}

/** Why a job failed, in one stable word, so callers need not read Muse's sentences. */
export function failureReason(code, message) {
  const c = String(code || ""), t = String(message || "");
  if (/ERR_(?:PROXY|TUNNEL|SOCKS)|proxy (?:authentication|connection)/i.test(t)) return "PROXY_FAILED";
  const cls = classifyMuseReply(t);
  if (c === "HET_TOKEN_3H" || cls === "quota") return WEEKLY_QUOTA_RE.test(t) ? "QUOTA_WEEKLY" : "QUOTA";
  if (c === "REGION_UNSUPPORTED" || cls === "region") return "REGION_UNAVAILABLE";
  if (c === "CONTENT_REFUSED" || cls === "refused") return "SAFETY_BLOCKED";
  if (/\b(?:is|really|very|currently) busy\b|overloaded/i.test(t)) return "PROVIDER_BUSY";
  if (cls === "provider_error") return "PROVIDER_FAILED";
  if (c === "PROVIDER_ERROR" && ASYNC_MEDIA_PROMISE_RE.test(t)) return "ACK_NO_FILE";
  return !c || c === "PROVIDER_ERROR" ? "PROVIDER_FAILED" : c;
}

export function publicMuseText(text) {
  return String(text ?? "").replace(/\[\[hatch_widget:[^\]\n]+\]\]/g, "").trim();
}

export function readMuseChoices(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const w of raw.slice(0, 20)) {
    if (!w || typeof w !== "object" || w.kind !== "option" || !w.data || !Array.isArray(w.data.options)) continue;
    const opts = w.data.options;
    if (!opts.length || opts.length > 20 || opts.some((x) => typeof x !== "string" || !x.trim() || x.length > 2000)) continue;
    out.push({ options: [...new Set(opts)] });
  }
  return out;
}

export function checkRelProfilePath(raw) {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "Đường dẫn trống" };
  if (raw.length > PROFILE_PATH_MAX) return { ok: false, reason: `Đường dẫn dài quá ${PROFILE_PATH_MAX} ký tự` };
  if (raw.startsWith("/") || raw.includes("\\") || PFS_CONTROL_RE.test(raw)) return { ok: false, reason: "Đường dẫn không hợp lệ" };
  for (const seg of raw.split("/")) if (seg === "" || seg === "." || seg === "..") return { ok: false, reason: "Đường dẫn không hợp lệ" };
  return { ok: true, path: raw };
}

export function profileGroupOf(p) {
  if (!checkRelProfilePath(p).ok) return null;
  if (HOME_SET.has(p)) return "home";
  if (p.startsWith("memory/")) return "memory";
  if (p.startsWith("workspace/custom-skills/")) return "skills";
  if (CONFIG_SET.has(p)) return "config";
  return null;
}

export function checkProfilePath(op, raw) {
  if (op === "list" && raw === ".") return { ok: true, path: "." };
  const c = checkRelProfilePath(raw);
  if (!c.ok) return c;
  const p = c.path;
  const under = (d, root) => d === root || d.startsWith(`${root}/`);
  const listable = p === "." || p === "config" || under(p, "memory") || under(p, "workspace/custom-skills");
  const creatable = p === "workspace" || under(p, "memory") || under(p, "workspace/custom-skills");
  const g = profileGroupOf(p);
  const OUTSIDE = "Đường dẫn nằm ngoài hồ sơ nhân viên";
  switch (op) {
    case "list": return listable ? c : { ok: false, reason: OUTSIDE };
    case "stat": return g !== null || listable || creatable ? c : { ok: false, reason: OUTSIDE };
    case "read": return g !== null ? c : { ok: false, reason: OUTSIDE };
    case "write":
      if (g === "config") return { ok: false, reason: "Tệp thiết lập chỉ được sao lưu, không ghi từ app" };
      return g !== null && g !== "config" ? c : { ok: false, reason: OUTSIDE };
    case "delete":
      if (g === "home") return { ok: false, reason: "Tệp nhà không bao giờ bị xoá" };
      return g === "memory" || g === "skills" ? c : { ok: false, reason: OUTSIDE };
    case "mkdir": return creatable ? c : { ok: false, reason: OUTSIDE };
    default: return { ok: false, reason: OUTSIDE };
  }
}

export function profileRawPath(p) {
  const c = checkProfilePath("read", p);
  if (!c.ok) return null;
  try {
    return `/${c.path.split("/").map(encodeURIComponent).join("/")}`;
  } catch {
    return null;
  }
}

function pfsDirOf(p) {
  const i = p.lastIndexOf("/");
  return i < 0 ? "." : p.slice(0, i);
}

function pfsToMillis(v) {
  let n = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && v.trim()) n = /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : Date.parse(v);
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(n < 1e11 ? n * 1000 : n);
}

function pfsKindOf(v) {
  return v === "file" ? "file" : v === "dir" || v === "directory" || v === "folder" ? "dir" : "other";
}

function pfsSizeOf(v) {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function pfsNormaliseList(data) {
  const d = isObj(data) ? data : {};
  const raw = Array.isArray(d.entries) ? d.entries : Array.isArray(d.result?.entries) ? d.result.entries : null;
  if (!raw) return null;
  if (raw.length > PFS_LIST_MAX) return { entries: [], tooMany: true };
  const entries = [];
  for (const item of raw) {
    const e = isObj(item) ? item : {};
    const name = e.name;
    if (typeof name !== "string" || !name || name.length > 512 || name.includes("/") || name === "." || name === "..") continue;
    const kind = pfsKindOf(e.type ?? e.kind);
    entries.push({ name, kind, size: kind === "file" ? pfsSizeOf(e.size) : null, mtime: pfsToMillis(e.modifiedAt ?? e.modified_ms ?? e.mtime) });
  }
  return { entries, tooMany: false };
}

function pfsNormaliseStat(data) {
  const d = isObj(data) ? data : {};
  const r = d.result && typeof d.result === "object" ? d.result : d;
  if (r.kind === undefined && r.type === undefined) return null;
  const kind = pfsKindOf(r.kind ?? r.type);
  return { kind, size: kind === "file" ? pfsSizeOf(r.size) : null, mtime: pfsToMillis(r.modified_ms ?? r.modifiedAt ?? r.mtime) };
}

function pfsFailure(status, data, lost = false) {
  const d = isObj(data) ? data : {};
  const e = isObj(d.error) ? d.error : {};
  const text = `${typeof e.code === "string" ? e.code : ""} ${typeof e.message === "string" ? e.message : typeof d.error === "string" ? d.error : ""}`.trim();
  const message = (text || (status === null ? "" : `HTTP ${status}`)).slice(0, 200) || null;
  const code = lost ? "lost" : status === null ? "timeout" : status === 404 ? "not_found" : status === 409 ? "exists" : status === 401 || status === 403 ? "denied" : status >= 500 ? "gateway" : "failed";
  return { ok: false, status, code, message };
}

export async function runProfileFs(jsonCall, op, args = {}) {
  const a = isObj(args) ? args : {};
  const refused = (message) => ({ ok: false, status: null, code: "refused", message });
  const done = (status = 200) => ({ ok: true, status, code: "ok", message: null });
  const nope = (code, status, message) => ({ ok: false, status, code, message });
  const accepted = (r) => r.status === 200 && (!isObj(r.data) || r.data.ok !== false);
  const call = async (route, body, ms) => {
    try {
      const r = await jsonCall("POST", `/fs/${route}`, body, ms);
      return { status: r?.status ?? null, data: r?.data ?? null, lost: false };
    } catch (e) {
      return { status: null, data: { error: { message: String(e?.message ?? e) } }, lost: true };
    }
  };
  const stat = async (p) => {
    const r = await call("stat", { path: p }, PFS_CALL_TIMEOUT_MS);
    if (!accepted(r)) return pfsFailure(r.status, r.data, r.lost);
    const st = pfsNormaliseStat(r.data);
    return st ? { ...done(r.status), stat: st } : nope("bad_reply", r.status, "Muse trả lời khác dự kiến");
  };
  const list = async (p) => {
    const r = await call("list", { path: p }, PFS_CALL_TIMEOUT_MS);
    if (!accepted(r)) return pfsFailure(r.status, r.data, r.lost);
    const l = pfsNormaliseList(r.data);
    if (!l) return nope("bad_reply", r.status, "Muse trả lời khác dự kiến");
    if (l.tooMany) return nope("too_many", r.status, "Thư mục có quá nhiều mục");
    return { ...done(r.status), entries: l.entries };
  };
  const drop = async (p) => {
    const r = await call("delete", { path: p, recursive: false }, PFS_CALL_TIMEOUT_MS);
    return accepted(r) ? done(r.status) : pfsFailure(r.status, r.data, r.lost);
  };
  const isDir = async (dir) => {
    if (dir === ".") return done(null);
    const st = await stat(dir);
    if (!st.ok) return st.code === "not_found" ? nope("no_parent", st.status, "Thiếu thư mục cha") : st;
    return st.stat?.kind === "dir" ? st : nope("not_dir", st.status, "Đường dẫn không phải là thư mục");
  };

  switch (op) {
    case "list": {
      const c = checkProfilePath("list", a.path);
      return c.ok ? list(c.path) : refused(c.reason);
    }
    case "stat": {
      const c = checkProfilePath("stat", a.path);
      return c.ok ? stat(c.path) : refused(c.reason);
    }
    case "write": {
      const c = checkProfilePath("write", a.path);
      if (!c.ok) return refused(c.reason);
      const b64 = a.b64;
      if (typeof b64 !== "string" || b64.length > PFS_B64_MAX || b64.length % 4 !== 0 || !PFS_B64_RE.test(b64)) return refused("Dữ liệu ghi không hợp lệ");
      const append = a.append === true;
      const makeParent = a.makeParent === true;
      if (makeParent) {
        const parent = checkProfilePath("mkdir", pfsDirOf(c.path));
        if (append || !parent.ok) return refused("Thao tác không được phép trên hồ sơ");
        const up = await isDir(pfsDirOf(parent.path));
        if (!up.ok) return up;
      }
      const r = await call("write", { path: c.path, data_base64: b64, overwrite: !append, append, create_parent: makeParent }, PFS_WRITE_TIMEOUT_MS);
      if (accepted(r)) return done(r.status);
      return r.status === 404 ? nope("no_parent", 404, pfsFailure(404, r.data).message ?? "HTTP 404") : pfsFailure(r.status, r.data, r.lost);
    }
    case "delete": {
      const c = checkProfilePath("delete", a.path);
      if (!c.ok) return refused(c.reason);
      const st = await stat(c.path);
      if (!st.ok) return st;
      if (st.stat?.kind !== "file") return nope("not_file", st.status, "Đường dẫn không phải là tệp");
      return drop(c.path);
    }
    case "mkdir": {
      const c = checkProfilePath("mkdir", a.path);
      if (!c.ok) return refused(c.reason);
      const keep = checkRelProfilePath(`${c.path}/${KEEP_NAME}`);
      if (!keep.ok) return refused(keep.reason);
      const st = await stat(c.path);
      if (st.ok) return st.stat?.kind === "dir" ? { ...done(st.status), created: false } : nope("not_dir", st.status, "Đường dẫn không phải là thư mục");
      if (st.code !== "not_found") return st;
      const up = await isDir(pfsDirOf(c.path));
      if (!up.ok) return up;
      const w = await call("write", { path: keep.path, data_base64: KEEP_B64, overwrite: true, append: false, create_parent: true }, PFS_WRITE_TIMEOUT_MS);
      return accepted(w) ? { ...done(w.status), created: true } : pfsFailure(w.status, w.data, w.lost);
    }
    case "unkeep": {
      const c = checkProfilePath("mkdir", a.path);
      if (!c.ok) return refused(c.reason);
      const keep = checkRelProfilePath(`${c.path}/${KEEP_NAME}`);
      if (!keep.ok) return refused(keep.reason);
      const st = await stat(keep.path);
      if (!st.ok) return st.code === "not_found" ? done(st.status) : st;
      if (st.stat?.kind !== "file" || st.stat.size !== KEEP_SIZE) return nope("not_file", st.status, "Đường dẫn không phải là tệp");
      return drop(keep.path);
    }
    default:
      return refused("Thao tác không được phép trên hồ sơ");
  }
}

export function buildDirectMuseMessage(kind, prompt, { hasReference = false, referenceIsVideo = false } = {}) {
  const p = String(prompt ?? "").trim();
  if (kind === "chat") return p;
  if (/^(?:\[Execution Rule:|Extend the exact video )/i.test(p)) return p;
  let header = "";
  let body = p;
  const refHdrMatch = p.match(/^(\[Reference Mapping:[^\n]*\])\s*\n([\s\S]*)$/);
  if (refHdrMatch) {
    header = refHdrMatch[1] + "\n";
    body = refHdrMatch[2].trim();
  }
  if (/^(?:Generate |Edit |Animate )/i.test(body)) return p;
  if (kind === "video" && hasReference && referenceIsVideo) {
    return `${header}Edit the attached video according to this request and return the edited MP4 video, not a still image. Use the uploaded video as the source, not a newly imagined scene: ${body}`;
  }
  if (kind === "image" && !hasReference) return `${header}Generate an image: ${body}`;
  if (kind === "image" && hasReference) return `${header}Edit the attached image: ${body}`;
  if (kind === "video" && !hasReference) return `${header}Generate a short video: ${body}`;
  return `${header}Animate the attached image into a short video, using it as the first frame: ${body}`;
}

// ---------------------------------------------------------------------------
// Workspace 512 KiB chunked upload helpers (avoids ~4 MiB wire disconnect)
// ---------------------------------------------------------------------------
export function isUploadPath(p) {
  if (typeof p !== "string" || !p.startsWith(UPLOAD_DIR) || p.length > 300) return false;
  const leaf = p.slice(UPLOAD_DIR.length);
  return /^[A-Za-z0-9._-]{1,200}$/.test(leaf) && leaf !== "." && leaf !== ".." && !leaf.includes("..");
}

export function fsBodyAllowed(op, body) {
  if (op !== "write" && op !== "stat" && op !== "rename" && op !== "delete") return false;
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (op === "rename") return isUploadPath(body.source) && isUploadPath(body.destination);
  return isUploadPath(body.path);
}

export function uploadTarget(filename, seq, rand4, uuid) {
  const s = String(filename || "file");
  const dot = s.lastIndexOf(".");
  const stemRaw = dot > 0 ? s.slice(0, dot) : s;
  const extRaw = dot > 0 ? s.slice(dot) : "";
  const stem = (stemRaw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, "_").slice(0, 120) || "file").replace(/^\.+/, "_");
  const ext = extRaw.replace(/[^a-zA-Z0-9.]/g, "_").replace(/\.{2,}/g, ".").slice(0, 16);
  const tag = String(rand4 || "0000").replace(/[^a-z0-9]/gi, "").slice(0, 8) || "0000";
  const u = String(uuid || crypto.randomUUID()).replace(/[^a-f0-9-]/gi, "");
  return { final: `${UPLOAD_DIR}${stem}_${seq}_${tag}${ext}`, part: `${UPLOAD_DIR}.upload-${u}.part` };
}

export async function uploadToWorkspace({ fs: fsCall, toBase64 = (b) => Buffer.from(b).toString("base64") }, data, target) {
  if (!isUploadPath(target.final) || !isUploadPath(target.part)) {
    throw new Error("Invalid workspace upload target path");
  }
  const total = data.length;
  const pieces = Math.max(1, Math.ceil(total / UPLOAD_CHUNK_BYTES));
  try {
    for (let i = 0; i < pieces; i++) {
      const piece = data.subarray(i * UPLOAD_CHUNK_BYTES, Math.min(total, (i + 1) * UPLOAD_CHUNK_BYTES));
      const r = await fsCall("write", {
        path: target.part,
        data_base64: toBase64(piece),
        overwrite: i === 0,
        append: i !== 0,
        create_parent: i === 0,
      });
      if (!r?.ok) throw new Error(`Upload chunk ${i + 1}/${pieces} failed: ${r?.error || r?.status || "unknown"}`);
    }
    const st = await fsCall("stat", { path: target.part });
    if (!st?.ok || st.kind !== "file" || st.size !== total) {
      throw new Error(`Upload size mismatch (${st?.size ?? "?"}/${total} bytes)`);
    }
    const rn = await fsCall("rename", {
      source: target.part,
      destination: target.final,
      create_parent: true,
      overwrite: true,
    });
    if (!rn?.ok) throw new Error(`Upload rename failed: ${rn?.error || rn?.status || "unknown"}`);
    return target.final;
  } catch (err) {
    await fsCall("delete", { path: target.part, recursive: false }).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// History, Session-List, Event & Reconciliation helpers
// ---------------------------------------------------------------------------
const MEDIA_KEYS = ["images", "videos", "files", "audio"];
const RUNNING_STATUS = new Set(["running", "in_progress", "queued", "pending", "started", "working"]);
export const TERMINAL_STATUS = new Set(["completed", "failed", "cancelled", "canceled", "error"]);
const ATTACHMENT_MARKER_RE = /^\[[a-z][a-z_-]{0,20}:[^\]\n]{1,1000}\]$/;
const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));

export function workspacePath(p) {
  let x = String(p ?? "").split("sandbox://").pop() ?? "";
  const m = /\/(?:media|fs)\/raw\/(.+)$/.exec(x);
  if (m) x = m[1];
  x = x.split("?")[0];
  return x.startsWith("/") ? x : `/${x}`;
}

export function findFiles(v, out = [], seen = new Set(), depth = 0) {
  if (depth > 10 || v === null || v === undefined) return out;
  if (Array.isArray(v)) {
    for (const x of v) findFiles(x, out, seen, depth + 1);
    return out;
  }
  if (!isObj(v)) return out;
  if (typeof v.path === "string" && (v.path.includes("/workspace") || v.path.startsWith("sandbox://") || v.path.includes("/raw/"))) {
    const p = workspacePath(v.path.slice(0, 4000));
    if (!seen.has(p)) {
      seen.add(p);
      out.push({
        path: p,
        mime: typeof (v.mime ?? v.mime_type) === "string" ? String(v.mime ?? v.mime_type).slice(0, 200) : null,
        byteLen: Number.isFinite(v.byte_len ?? v.byteLen ?? v.size) ? Number(v.byte_len ?? v.byteLen ?? v.size) : null,
        name: typeof (v.name ?? v.filename ?? v.file_name) === "string" ? String(v.name ?? v.filename ?? v.file_name).slice(0, 400) : null,
      });
    }
  }
  for (const x of Object.values(v)) {
    if (x && typeof x === "object") findFiles(x, out, seen, depth + 1);
  }
  return out;
}

export function stripAttachmentMarkers(text) {
  const lines = String(text || "").split("\n");
  let i = 0;
  while (i < lines.length - 1 && ATTACHMENT_MARKER_RE.test(lines[i])) i++;
  return i ? lines.slice(i).join("\n") : String(text || "");
}

export function normaliseHistory(data) {
  if (!isObj(data)) return null;
  const result = isObj(data.result) ? data.result : null;
  const events = result && Array.isArray(result.chat_events) ? result.chat_events : null;
  if (!events) return null;
  const turns = [];
  let cur = null;
  let unknownShape = false;
  const commentary = new Map();
  const answered = new Set();
  for (const raw of events) {
    if (!isObj(raw)) continue;
    const name = typeof (raw.event_name ?? raw.event) === "string" ? String(raw.event_name ?? raw.event).slice(0, 100) : "";
    if (name === "message.user") {
      const text = typeof raw.display_text === "string" ? raw.display_text.slice(0, 40_000) : "";
      cur = {
        user: {
          text,
          prompt: stripAttachmentMarkers(text),
          atMs: Number.isFinite(raw.created_at_ms ?? raw.display_text_updated_at_ms)
            ? Number(raw.created_at_ms ?? raw.display_text_updated_at_ms)
            : null,
        },
        assistant: null,
        status: null,
        files: [],
        choices: [],
      };
      turns.push(cur);
      continue;
    }
    if (!cur) continue;
    if (name === "message.assistant") {
      const text = typeof raw.display_text === "string" ? raw.display_text.slice(0, 8 * 1024 * 1024) : "";
      const updated = Number.isFinite(raw.display_text_updated_at_ms) ? Number(raw.display_text_updated_at_ms) : null;
      const ready = raw.display_text_ready === true;
      const payload = isObj(raw.payload) ? raw.payload : {};
      const meta = isObj(payload.metadata) ? payload.metadata : isObj(raw.metadata) ? raw.metadata : {};
      const status = typeof (payload.status ?? raw.status) === "string" ? String(payload.status ?? raw.status).slice(0, 50) : null;
      const newest = Math.max(cur.assistant?.updatedAtMs ?? 0, updated ?? 0) || null;
      const parsedChoices = readMuseChoices(payload.widgets ?? raw.widgets);
      if (parsedChoices.length) cur.choices = parsedChoices;
      if (meta.message_kind === "commentary") {
        const c = commentary.get(cur) ?? "";
        commentary.set(cur, text ? (c ? `${c}\n\n${text}` : text) : c);
        cur.assistant = answered.has(cur)
          ? { ...cur.assistant, updatedAtMs: newest }
          : { text: commentary.get(cur), ready: false, final: false, updatedAtMs: newest };
      } else {
        const prev = answered.has(cur) ? cur.assistant.text : "";
        answered.add(cur);
        cur.assistant = {
          text: text ? (prev ? `${prev}\n\n${text}` : text) : prev,
          ready,
          final: ready && Boolean(status) && TERMINAL_STATUS.has(status),
          updatedAtMs: newest,
        };
      }
    } else if (name === "task.status") {
      const st = (isObj(raw.payload) ? raw.payload.status : raw.status) ?? null;
      if (typeof st === "string" && st) cur.status = st.slice(0, 50);
    } else if (!name && typeof raw.display_text === "string") {
      unknownShape = true;
    }
    findFiles(raw, cur.files, new Set(cur.files.map((f) => f.path)));
  }
  return { turns, userMsgs: turns.length, unknownShape };
}

export function normaliseSessionList(data) {
  if (!isObj(data)) return null;
  const result = isObj(data.result) ? data.result : null;
  const list = result && Array.isArray(result.sessions) ? result.sessions : null;
  if (!list) return null;
  const out = [];
  for (const raw of list.slice(0, 200)) {
    if (!isObj(raw) || typeof raw.session_id !== "string") continue;
    out.push({
      id: raw.session_id.slice(0, 100),
      status: typeof raw.status === "string" ? raw.status.slice(0, 50) : null,
      updatedAtMs: Number.isFinite(raw.updated_at_ms) ? Number(raw.updated_at_ms) : null,
    });
  }
  return out;
}

export function sessionSaysDone(st, t, filesCount) {
  if (!st || !st.status || !TERMINAL_STATUS.has(st.status) || st.updatedAtMs === null) return false;
  if (t.user.atMs !== null && st.updatedAtMs < Math.floor(t.user.atMs / 1000) * 1000) return false;
  if (st.status !== "completed") return true;
  return filesCount > 0 || Boolean(t.assistant?.text);
}

export function turnLooksDone(t) {
  if (t.status && RUNNING_STATUS.has(t.status)) return false;
  if (t.status && TERMINAL_STATUS.has(t.status)) return true;
  return Boolean(t.assistant && t.assistant.ready && t.assistant.final);
}

function samePromptText(a, b) {
  const norm = (s) => String(s ?? "").replace(/\r\n?/g, "\n").trim();
  return norm(a) === norm(b);
}

export function matchTurn(h, prompt, baseline = null) {
  const userSaid = (t) =>
    samePromptText(prompt, t.user.text) ||
    (t.user.prompt !== t.user.text && samePromptText(prompt, t.user.prompt));
  if (baseline === null) {
    const hits = h.turns.filter(userSaid);
    if (hits.length === 1) return { kind: "found", turn: hits[0] };
    if (h.turns.length > 0) return { kind: "ambiguous" };
    return { kind: "missing" };
  }
  if (h.userMsgs <= baseline) return { kind: "missing" };
  const t = h.turns[baseline];
  if (h.userMsgs === baseline + 1 && t && userSaid(t)) return { kind: "found", turn: t };
  return { kind: "ambiguous" };
}

export function wantedMedia(kind, files) {
  const isVid = kind === "video";
  const want = isVid ? "video/" : "image/";
  return (files || []).filter((f) =>
    f.mime ? f.mime.startsWith(want) : isVid ? /\.(mp4|mov|webm)$/i.test(f.path) : /\.(png|jpe?g|webp|gif)$/i.test(f.path)
  );
}

function detectMimeFromPath(filePath) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  if (ext === ".mp4") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".webm") return "video/webm";
  if (ext === ".pdf") return "application/pdf";
  return "application/octet-stream";
}

function normalizePlaywrightCookiesLocal(rawCookies = []) {
  const nowSec = Math.floor(Date.now() / 1000) - 5;
  return rawCookies
    .map((c) => {
      if (!c || !c.name) return null;
      const expRaw = Number(c.expires || c.expirationDate || 0);
      if (Number.isFinite(expRaw) && expRaw > 0 && expRaw < nowSec) return null;
      const name = String(c.name);
      const rawDomain = String(c.domain || ".muse.ai").trim();
      const rawPath = String(c.path || "/");
      const isHostOnly = !rawDomain.startsWith(".") && rawPath === "/" && !/^\d+\.\d+\.\d+\.\d+$/.test(rawDomain);
      const out = name.startsWith("__Host-")
        ? {
            name,
            value: String(c.value ?? ""),
            url: `https://${rawDomain.replace(/^\.+/, "") || "muse.ai"}/`,
            httpOnly: Boolean(c.httpOnly),
            secure: true,
          }
        : isHostOnly
          ? {
              name,
              value: String(c.value ?? ""),
              url: `https://${rawDomain}/`,
              httpOnly: Boolean(c.httpOnly),
              secure: c.secure !== false,
            }
          : {
              name,
              value: String(c.value ?? ""),
              domain: rawDomain,
              path: rawPath,
              httpOnly: Boolean(c.httpOnly),
              secure: c.secure !== false,
            };
      if (Number.isFinite(expRaw) && expRaw > 0) out.expires = expRaw;
      else out.expires = nowSec + (name === "hatch_native_auth_temp" ? 3600 : 30 * 86400);
      if (c.sameSite && ["Strict", "Lax", "None"].includes(c.sameSite)) out.sameSite = c.sameSite;
      return out;
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Self-contained browser page bundle injected into `https://muse.ai/robots.txt`
// ---------------------------------------------------------------------------
export function buildNoisePageScript() {
  return `(() => {
  if (globalThis.__memuseNoise && globalThis.__memuseNoise.version === 2) return true;
  const ORIGIN = ${JSON.stringify(GW_ORIGIN)};
  const GATEWAY_URL = ${JSON.stringify(GATEWAY_URL)};
  const APP_ID = ${JSON.stringify(APP_ID)};
  const PROTOCOL_NAME = ${JSON.stringify(PROTOCOL_NAME)};
  const MAX_FRAME_PAYLOAD = ${MAX_FRAME_PAYLOAD};
  const CHAT_CAPABILITIES = ${JSON.stringify(CHAT_CAPABILITIES)};
  const UPLOAD_DIR = ${JSON.stringify(UPLOAD_DIR)};
  const CHUNK = ${BRIDGE_PULL_CHUNK};
  const MEDIA_KEYS = ${JSON.stringify(MEDIA_KEYS)};
  const TERMINAL = new Set(${JSON.stringify(Array.from(TERMINAL_STATUS))});
  const EMPTY = new Uint8Array(0);
  const te = new TextEncoder();
  const td = new TextDecoder();
  const isObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
  const ab = (u) => u.slice().buffer;
  const b64 = (u8) => {
    let bin = "";
    for (let i = 0; i < u8.length; i += 32768) bin += String.fromCharCode(...u8.subarray(i, i + 32768));
    return btoa(bin);
  };

  function concat(...parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function varint(value) {
    let n = BigInt(value);
    if (n < 0n) n &= (1n << 64n) - 1n;
    const out = [];
    for (;;) {
      const b = Number(n & 0x7fn);
      n >>= 7n;
      if (n) out.push(b | 0x80);
      else { out.push(b); return Uint8Array.from(out); }
    }
  }
  const fieldVarint = (f, v) => concat(varint(f << 3), varint(v));
  const fieldBytes = (f, b) => concat(varint((f << 3) | 2), varint(b.length), b);
  const fieldString = (f, s) => fieldBytes(f, te.encode(s));
  function readVarint(buf, pos) {
    let shift = 0n, val = 0n;
    for (let i = 0; i < 10; i++) {
      if (pos >= buf.length) throw new Error("truncated varint");
      const b = buf[pos++];
      val |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return [val, pos];
      shift += 7n;
    }
    throw new Error("varint too long");
  }
  function decodeFields(buf) {
    const out = {};
    let pos = 0;
    while (pos < buf.length) {
      let key; [key, pos] = readVarint(buf, pos);
      const f = Number(key >> 3n), wt = Number(key & 7n);
      let v;
      if (wt === 0) { let x; [x, pos] = readVarint(buf, pos); v = Number(x); }
      else if (wt === 2) { let ln; [ln, pos] = readVarint(buf, pos); const len = Number(ln); if (pos + len > buf.length) throw new Error("length overrun"); v = buf.subarray(pos, pos + len); pos += len; }
      else if (wt === 5) { if (pos + 4 > buf.length) throw new Error("fixed32 overrun"); v = buf.subarray(pos, pos + 4); pos += 4; }
      else if (wt === 1) { if (pos + 8 > buf.length) throw new Error("fixed64 overrun"); v = buf.subarray(pos, pos + 8); pos += 8; }
      else throw new Error("wire type " + wt);
      (out[f] ??= []).push(v);
    }
    return out;
  }
  const num = (f, k, d = 0) => (typeof f?.[k]?.[0] === "number" ? f[k][0] : d);
  const bytes = (f, k) => (f?.[k]?.[0] instanceof Uint8Array ? f[k][0] : null);
  const str = (f, k) => { const b = bytes(f, k); return b ? td.decode(b) : ""; };

  const subtle = () => crypto.subtle;
  const sha256 = async (b) => new Uint8Array(await subtle().digest("SHA-256", ab(b)));
  const hmac = async (kBytes, d) => {
    const k = await subtle().importKey("raw", ab(kBytes), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await subtle().sign("HMAC", k, ab(d)));
  };
  const hkdf = async (ck, ikm, n = 2) => {
    const tmp = await hmac(ck, ikm);
    const out = [];
    let prev = EMPTY;
    for (let i = 1; i <= n; i++) { prev = await hmac(tmp, concat(prev, Uint8Array.of(i))); out.push(prev); }
    return out;
  };
  class CipherState {
    constructor() { this.k = null; this.n = 0n; this.key = null; }
    init(k) { this.k = k; this.n = 0n; this.key = null; }
    iv() { const b = new Uint8Array(12); new DataView(b.buffer).setBigUint64(4, this.n, false); return b; }
    async aes() { return (this.key ??= await subtle().importKey("raw", ab(this.k), "AES-GCM", false, ["encrypt", "decrypt"])); }
    async encrypt(ad, pt) { if (!this.k) return pt; const c = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: ab(this.iv()), additionalData: ab(ad) }, await this.aes(), ab(pt))); this.n++; return c; }
    async decrypt(ad, ct) { if (!this.k) return ct; const p = new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: ab(this.iv()), additionalData: ab(ad) }, await this.aes(), ab(ct))); this.n++; return p; }
  }
  class SymmetricState {
    constructor() { const nm = new Uint8Array(32); nm.set(te.encode(PROTOCOL_NAME)); this.h = nm; this.ck = nm; this.cs = new CipherState(); }
    async mixHash(d) { this.h = await sha256(concat(this.h, d)); }
    async mixKey(ikm) { const [ck, k] = await hkdf(this.ck, ikm, 2); this.ck = ck; this.cs.init(k.subarray(0, 32)); }
    async encryptAndHash(pt) { const ct = await this.cs.encrypt(this.h, pt); await this.mixHash(ct); return ct; }
    async decryptAndHash(ct) { const pt = await this.cs.decrypt(this.h, ct); await this.mixHash(ct); return pt; }
    async split() { const [k1, k2] = await hkdf(this.ck, EMPTY, 2); const a = new CipherState(), b = new CipherState(); a.init(k1.subarray(0, 32)); b.init(k2.subarray(0, 32)); return [a, b]; }
  }
  const genKP = async () => { const pair = await subtle().generateKey({ name: "X25519" }, true, ["deriveBits"]); return { pair, pub: new Uint8Array(await subtle().exportKey("raw", pair.publicKey)) }; };
  const dh = async (k, pubRaw) => { const pub = await subtle().importKey("raw", ab(pubRaw), { name: "X25519" }, false, []); return new Uint8Array(await subtle().deriveBits({ name: "X25519", public: pub }, k.pair.privateKey, 256)); };
  const isChallenge = (p2) => { try { const f = decodeFields(p2); const kind = num(f, 2, 0); const c = bytes(f, 3); return Boolean(f[1] && (kind === 1 || kind === 2) && c && c.length === 32); } catch { return false; } };
  async function handshake(ws, nextMsg, payload1) {
    const ss = new SymmetricState();
    await ss.mixHash(EMPTY);
    const s = await genKP(), e = await genKP();
    await ss.mixHash(e.pub);
    ws.send(concat(e.pub, await ss.encryptAndHash(payload1)));
    const m2 = await nextMsg(30000);
    if (m2.length < 80) throw Object.assign(new Error("handshake message 2 too short"), { reason: "connect_failed", step: "handshake" });
    const re = m2.subarray(0, 32);
    await ss.mixHash(re);
    await ss.mixKey(await dh(e, re));
    let rs, p2;
    try {
      rs = await ss.decryptAndHash(m2.subarray(32, 80));
      await ss.mixKey(await dh(e, rs));
      p2 = await ss.decryptAndHash(m2.subarray(80));
    } catch (err) {
      throw Object.assign(new Error("handshake decrypt failed: " + String(err).slice(0, 80)), { reason: "connect_failed", step: "handshake" });
    }
    if (isChallenge(p2)) throw Object.assign(new Error("Muse gateway requested security challenge"), { reason: "connect_failed", step: "challenge" });
    const out3 = await ss.encryptAndHash(s.pub);
    await ss.mixKey(await dh(s, re));
    ws.send(concat(out3, await ss.encryptAndHash(EMPTY)));
    const [send, recv] = await ss.split();
    return { send, recv };
  }

  const vmRunning = (st) => typeof st !== "string" || st === "" || /^(running|live|ready)$/i.test(st);
  const vmConnectFirst = (st) => vmRunning(st) || (typeof st === "string" && st.toUpperCase() === "UNKNOWN");
  const vmDisabled = (st) => typeof st === "string" && st.toUpperCase() === "DISABLED";

  const workspacePath = (p) => {
    let x = String(p ?? "").split("sandbox://").pop() ?? "";
    const m = /\\/(?:media|fs)\\/raw\\/(.+)$/.exec(x);
    if (m) x = m[1];
    x = x.split("?")[0];
    return x.startsWith("/") ? x : "/" + x;
  };
  function findFiles(v, out = [], seen = new Set(), depth = 0) {
    if (depth > 10 || v === null || v === undefined) return out;
    if (Array.isArray(v)) { for (const x of v) findFiles(x, out, seen, depth + 1); return out; }
    if (!isObj(v)) return out;
    if (typeof v.path === "string" && (v.path.includes("/workspace") || v.path.startsWith("sandbox://") || v.path.includes("/raw/"))) {
      const p = workspacePath(v.path.slice(0, 4000));
      if (!seen.has(p)) {
        seen.add(p);
        out.push({
          path: p,
          mime: typeof (v.mime ?? v.mime_type) === "string" ? String(v.mime ?? v.mime_type).slice(0, 200) : null,
          byteLen: Number.isFinite(v.byte_len ?? v.byteLen ?? v.size) ? Number(v.byte_len ?? v.byteLen ?? v.size) : null,
          name: typeof (v.name ?? v.filename ?? v.file_name) === "string" ? String(v.name ?? v.filename ?? v.file_name).slice(0, 400) : null,
        });
      }
    }
    for (const x of Object.values(v)) if (x && typeof x === "object") findFiles(x, out, seen, depth + 1);
    return out;
  }
  const normaliseEvent = (e) => {
    const r = e.rec, p = isObj(r.payload) ? r.payload : {};
    const sess = typeof (p.session_id ?? r.session_id) === "string" ? String(p.session_id ?? r.session_id).slice(0, 100) : null;
    const seq = Number.isFinite(r.seq) ? Number(r.seq) : null;
    const ev = typeof (r.event ?? r.type) === "string" ? String(r.event ?? r.type).slice(0, 100) : "";
    const base = { sess, seq, at: e.at };
    if (ev === "task.status") return { ...base, kind: "status", status: typeof p.status === "string" ? p.status.slice(0, 50) : "" };
    if (ev === "message.user") return { ...base, kind: "user" };
    if (ev === "delta.message_done") return { ...base, kind: "done" };
    if (ev === "delta.presentation") {
      const files = [], data = isObj(p.data) ? p.data : {};
      for (const k of MEDIA_KEYS) if (Array.isArray(data[k])) for (const m of data[k]) if (isObj(m)) findFiles(m, files, new Set(files.map((x) => x.path)));
      return { ...base, kind: "files", files };
    }
    if (ev === "error" || r.error) {
      const err = isObj(r.error) ? r.error : isObj(p.error) ? p.error : {};
      return { ...base, kind: "error", error: { code: typeof (err.code ?? err.type) === "string" ? String(err.code ?? err.type).slice(0, 100) : null, message: typeof (err.message ?? err.msg ?? r.error) === "string" ? String(err.message ?? err.msg ?? r.error).slice(0, 300) : null } };
    }
    return { ...base, kind: "other" };
  };
  const normaliseAck = (last) => {
    if (!last) return null;
    const err = last.error;
    return {
      sessionId: typeof last.session_id === "string" ? last.session_id.slice(0, 100) : null,
      isThread: typeof last.is_thread === "boolean" ? last.is_thread : null,
      ok: typeof last.ok === "boolean" ? last.ok : null,
      error: err ? (isObj(err) ? { code: typeof (err.code ?? err.type) === "string" ? String(err.code ?? err.type).slice(0, 100) : null, message: typeof err.message === "string" ? err.message.slice(0, 300) : null } : { code: null, message: String(err).slice(0, 300) }) : null,
    };
  };
  const ATTACHMENT_MARKER_RE = /^\\[[a-z][a-z_-]{0,20}:[^\\]\\n]{1,1000}\\]$/;
  const stripAttachmentMarkers = (text) => {
    const lines = String(text || "").split("\\n");
    let i = 0;
    while (i < lines.length - 1 && ATTACHMENT_MARKER_RE.test(lines[i])) i++;
    return i ? lines.slice(i).join("\\n") : String(text || "");
  };
  const normaliseHistory = (data) => {
    if (!isObj(data) || !isObj(data.result) || !Array.isArray(data.result.chat_events)) return null;
    const turns = [];
    let cur = null, unknownShape = false;
    const commentary = new Map(), answered = new Set();
    for (const raw of data.result.chat_events) {
      if (!isObj(raw)) continue;
      const name = typeof (raw.event_name ?? raw.event) === "string" ? String(raw.event_name ?? raw.event).slice(0, 100) : "";
      if (name === "message.user") {
        const text = typeof raw.display_text === "string" ? raw.display_text.slice(0, 40000) : "";
        cur = { user: { text, prompt: stripAttachmentMarkers(text), atMs: Number.isFinite(raw.created_at_ms ?? raw.display_text_updated_at_ms) ? Number(raw.created_at_ms ?? raw.display_text_updated_at_ms) : null }, assistant: null, status: null, files: [], choices: [] };
        turns.push(cur); continue;
      }
      if (!cur) continue;
      if (name === "message.assistant") {
        const text = typeof raw.display_text === "string" ? raw.display_text.slice(0, 8 * 1024 * 1024) : "";
        const updated = Number.isFinite(raw.display_text_updated_at_ms) ? Number(raw.display_text_updated_at_ms) : null;
        const ready = raw.display_text_ready === true;
        const payload = isObj(raw.payload) ? raw.payload : {};
        const meta = isObj(payload.metadata) ? payload.metadata : isObj(raw.metadata) ? raw.metadata : {};
        const st = typeof (payload.status ?? raw.status) === "string" ? String(payload.status ?? raw.status).slice(0, 50) : null;
        const newest = Math.max(cur.assistant?.updatedAtMs ?? 0, updated ?? 0) || null;
        const rawW = Array.isArray(payload.widgets) ? payload.widgets : (Array.isArray(raw.widgets) ? raw.widgets : []);
        if (rawW.length) {
          const parsedCh = [];
          for (const w of rawW.slice(0, 20)) {
            if (!w || typeof w !== "object" || w.kind !== "option" || !w.data || !Array.isArray(w.data.options)) continue;
            const opts = w.data.options;
            if (!opts.length || opts.length > 20 || opts.some((x) => typeof x !== "string" || !x.trim() || x.length > 2000)) continue;
            parsedCh.push({ options: [...new Set(opts)] });
          }
          if (parsedCh.length) cur.choices = parsedCh;
        }
        if (meta.message_kind === "commentary") {
          const c = commentary.get(cur) ?? "";
          commentary.set(cur, text ? (c ? c + "\\n\\n" + text : text) : c);
          cur.assistant = answered.has(cur) ? { ...cur.assistant, updatedAtMs: newest } : { text: commentary.get(cur), ready: false, final: false, updatedAtMs: newest };
        } else {
          const prev = answered.has(cur) ? cur.assistant.text : "";
          answered.add(cur);
          cur.assistant = { text: text ? (prev ? prev + "\\n\\n" + text : text) : prev, ready, final: ready && Boolean(st) && TERMINAL.has(st), updatedAtMs: newest };
        }
      } else if (name === "task.status") {
        const st = (isObj(raw.payload) ? raw.payload.status : raw.status) ?? null;
        if (typeof st === "string" && st) cur.status = st.slice(0, 50);
      } else if (!name && typeof raw.display_text === "string") unknownShape = true;
      findFiles(raw, cur.files, new Set(cur.files.map((f) => f.path)));
    }
    return { turns, userMsgs: turns.length, unknownShape };
  };
  const normaliseSessionList = (data) => {
    if (!isObj(data) || !isObj(data.result) || !Array.isArray(data.result.sessions)) return null;
    const out = [];
    for (const raw of data.result.sessions.slice(0, 200)) {
      if (!isObj(raw) || typeof raw.session_id !== "string") continue;
      out.push({ id: raw.session_id.slice(0, 100), status: typeof raw.status === "string" ? raw.status.slice(0, 50) : null, updatedAtMs: Number.isFinite(raw.updated_at_ms) ? Number(raw.updated_at_ms) : null });
    }
    return out;
  };
  const isUploadPath = (p) => {
    if (typeof p !== "string" || !p.startsWith(UPLOAD_DIR) || p.length > 300) return false;
    const leaf = p.slice(UPLOAD_DIR.length);
    return /^[A-Za-z0-9._-]{1,200}$/.test(leaf) && leaf !== "." && leaf !== ".." && !leaf.includes("..");
  };
  const fsBodyAllowed = (op, body) => {
    if (!["write", "stat", "rename", "delete"].includes(op) || !isObj(body)) return false;
    return op === "rename" ? (isUploadPath(body.source) && isUploadPath(body.destination)) : isUploadPath(body.path);
  };
  const normaliseFsReply = (status, data) => {
    const d = isObj(data) ? data : {}, res = isObj(d.result) ? d.result : {}, err = isObj(d.error) ? d.error : null;
    const ok = status === 200 && d.ok === true;
    return { status, ok, size: typeof res.size === "number" ? res.size : null, kind: typeof res.kind === "string" ? res.kind.slice(0, 40) : null, error: err ? String((err.code ?? "") + " " + (err.message ?? "")).trim().slice(0, 200) : ok ? null : (status === null ? "timeout" : "HTTP " + status) };
  };

  class HatchClient {
    constructor() {
      this.ws = null; this.tx = null; this.nextStream = 1; this.streams = new Map();
      this.assembling = new Map(); this.recvChain = Promise.resolve(); this.sendChain = Promise.resolve();
      this.events = []; this.base = 0; this.dropped = 0; this.openedAt = null; this.closed = null;
      this.errors = []; this.hsWaiter = null; this.earlyWakeAt = null; this.connecting = null;
    }
    isOpen() { return Boolean(this.ws && this.ws.readyState === 1 && this.tx); }
    apiFetch(u, init) { return fetch(u.startsWith("/") ? ORIGIN + u : u, { ...init, credentials: "include" }); }
    async readSession() {
      const r = await this.apiFetch("/api/session?vm_state=live", { headers: { "x-app-id": APP_ID } }).catch(() => null);
      let info = r?.ok ? (await r.json().catch(() => ({})) || {}) : {};
      const status = r?.status ?? 0;
      if (status === 200 && !info.endpoint_url && !info.endpointUrl) {
        await this.apiFetch("/api/auth/check", { method: "POST", headers: { "content-type": "application/json", "x-app-id": APP_ID }, body: "{}" }).catch(() => null);
        await new Promise((res) => setTimeout(res, 1500));
        const r2 = await this.apiFetch("/api/session?vm_state=live", { headers: { "x-app-id": APP_ID } }).catch(() => null);
        if (r2?.ok) info = (await r2.json().catch(() => ({})) || {});
        return { info, status: r2?.status ?? status };
      }
      return { info, status };
    }
    sendWake(vmId, retry) {
      return this.apiFetch("/api/hatch/vm/wake", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vm_id: vmId, retry_count: retry }) }).catch(() => null);
    }
    async connect() {
      if (this.connecting) return this.connecting;
      const run = (async () => {
        try { return await this.connectOnce(false); }
        catch (err) {
          if (err?.step === "socket" || (err?.step === "handshake" && this.earlyWakeAt !== null)) {
            return await this.connectOnce(true);
          }
          throw err;
        }
      })();
      this.connecting = run;
      try { return await run; } finally { if (this.connecting === run) this.connecting = null; }
    }
    async connectOnce(forceWake) {
      this.close();
      const s = await this.readSession();
      if (s.status === 0) throw Object.assign(new Error("Unreachable via proxy"), { reason: "connect_failed", step: "network", status: 0 });
      if (s.status === 401 || s.status === 403) throw Object.assign(new Error("HTTP " + s.status + " reading /api/session"), { reason: "connect_failed", step: "session", status: s.status });
      let info = s.info;
      if (vmDisabled(info.vm_state)) throw Object.assign(new Error("Muse is disconnected (VM DISABLED)"), { reason: "connect_failed", step: "disabled", status: s.status });
      const endpoint = String(info.endpoint_url ?? info.endpointUrl ?? "");
      if (!endpoint) throw Object.assign(new Error("No endpoint_url in /api/session (status " + s.status + ")"), { reason: "connect_failed", step: "session", status: s.status });
      let vm = String(info.vm_id ?? info.vmId ?? "");
      let host = "";
      try { host = new URL(endpoint).hostname; } catch { throw Object.assign(new Error("Bad endpoint_url"), { reason: "protocol_mismatch", step: "session", status: s.status }); }
      if (!vm && host.endsWith(".metaaivm.com")) vm = host.split(".")[0];
      if (forceWake || !vmConnectFirst(info.vm_state)) {
        const t0 = Date.now();
        let retry = this.earlyWakeAt === null ? 0 : 1, lastWake = this.earlyWakeAt ?? -Infinity, lastTry = -Infinity;
        while (Date.now() - t0 < 90000) {
          if (Date.now() - lastWake >= 10000) { lastWake = Date.now(); await this.sendWake(vm, retry++); }
          await new Promise((r) => setTimeout(r, 2000));
          const s2 = await this.readSession();
          if (s2.status !== 200) continue;
          info = { ...info, ...s2.info };
          if (vmRunning(s2.info.vm_state)) { await this.open(endpoint, vm, 30000); return { vmState: s2.info.vm_state ?? null, woke: true }; }
          if (vmConnectFirst(s2.info.vm_state) && Date.now() - lastTry >= 5000) {
            lastTry = Date.now();
            try { await this.open(endpoint, vm, 15000); return { vmState: s2.info.vm_state ?? null, woke: true }; }
            catch (e2) { this.close(); if (e2?.step !== "socket" && e2?.step !== "handshake") throw e2; }
          }
        }
        throw Object.assign(new Error("Muse VM wake timed out"), { reason: "connect_failed", step: "wake", status: s.status });
      }
      const unsure = Boolean(vm && !vmRunning(info.vm_state));
      if (unsure) { this.earlyWakeAt = Date.now(); void this.sendWake(vm, 0); }
      await this.open(endpoint, vm, unsure ? 15000 : 30000);
      return { vmState: typeof info.vm_state === "string" ? info.vm_state : null, woke: false };
    }
    async open(endpoint, vm, socketMs) {
      const H = { "content-type": "application/json", "x-app-id": APP_ID };
      const tr = await this.apiFetch("/api/hatch/token", { method: "POST", headers: H, body: JSON.stringify({ vmAddress: endpoint, vmName: vm }) }).catch(() => null);
      const tok = tr?.ok ? (await tr.json().catch(() => ({})) || {}) : {};
      if (typeof tok.token !== "string" || !tok.token) throw Object.assign(new Error("Failed /api/hatch/token (HTTP " + (tr?.status ?? 0) + ")"), { reason: "connect_failed", step: "token", status: tr?.status ?? 0 });
      let notary = typeof tok.notary_token === "string" ? tok.notary_token : "";
      try {
        const nr = await this.apiFetch("/api/hatch/noise-notary-token", { method: "POST", headers: H, body: JSON.stringify({ vmName: vm }) });
        if (nr.ok) { const nt = await nr.json(); if (typeof nt.notaryToken === "string" && nt.notaryToken) notary = nt.notaryToken.trim(); }
      } catch {}
      const q = new URLSearchParams({ vm_id: vm, auth_token: tok.token });
      if (notary) q.set("notary_token", notary);
      q.set("app_id", APP_ID);
      q.set("request_id", crypto.randomUUID());
      const ws = new WebSocket(GATEWAY_URL + "?" + q.toString());
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(Object.assign(new Error("WS open timeout"), { reason: "connect_failed", step: "socket" })), socketMs);
        ws.onopen = () => { clearTimeout(t); res(); };
        ws.onerror = () => { clearTimeout(t); rej(Object.assign(new Error("WS open error"), { reason: "connect_failed", step: "socket" })); };
      });
      ws.onclose = (ev) => { this.closed = { at: Date.now(), code: ev?.code ?? null }; this.failAll("stream closed"); };
      ws.onmessage = (ev) => {
        const raw = ev.data instanceof Uint8Array ? ev.data : new Uint8Array(ev.data);
        if (this.hsWaiter) { const w = this.hsWaiter; this.hsWaiter = null; w(raw); return; }
        this.recvChain = this.recvChain.then(() => this.onTransport(raw)).catch((err) => { this.errors.push(String(err).slice(0, 200)); });
      };
      this.tx = await handshake(ws, (ms) => new Promise((res, rej) => {
        const t = setTimeout(() => rej(Object.assign(new Error("handshake timeout"), { reason: "connect_failed", step: "handshake" })), ms);
        this.hsWaiter = (m) => { clearTimeout(t); res(m); };
      }), fieldBytes(1, crypto.getRandomValues(new Uint8Array(32))));
      this.openedAt = Date.now(); this.closed = null;
    }
    close() {
      const ws = this.ws; this.ws = null; this.tx = null; this.hsWaiter = null;
      if (ws) { ws.onmessage = null; ws.onclose = null; try { ws.close(); } catch {} }
      this.failAll("closed");
      this.streams.clear();
      this.assembling.clear();
    }
    failAll(reason) {
      for (const st of this.streams.values()) {
        if (!st.done) { st.done = true; st.reset = st.reset ?? { code: -1, reason }; for (const w of st.waiters.splice(0)) w(); }
      }
    }
    async onTransport(raw) {
      if (!this.tx) return;
      const pt = await this.tx.recv.decrypt(EMPTY, raw);
      const f = decodeFields(pt);
      const cid = String(num(f, 1, 0)), idx = num(f, 2, 0), total = num(f, 3, 1) || 1;
      const payload = bytes(f, 4) ?? EMPTY;
      let whole = payload;
      if (total !== 1) {
        if (total > 100000 || idx >= total) throw new Error("bad chunk");
        const a = this.assembling.get(cid) ?? { parts: new Map(), total };
        a.parts.set(idx, payload.slice());
        this.assembling.set(cid, a);
        if (a.parts.size < total) return;
        this.assembling.delete(cid);
        whole = concat(...Array.from({ length: total }, (_, i) => a.parts.get(i) ?? EMPTY));
      }
      const sr = decodeFields(whole);
      const inner = bytes(sr, 1); if (!inner) throw new Error("missing frame");
      const frame = decodeFields(inner);
      const sid = num(frame, 1, 0), st = this.streams.get(sid); if (!st) return;
      let data = null, end = false;
      const head = bytes(frame, 3), body = bytes(frame, 4), rst = bytes(frame, 5);
      if (head) {
        const r = decodeFields(head);
        st.status = num(r, 1, 0);
        st.headers = (r[2] ?? []).map((h) => { const hf = decodeFields(h); return [str(hf, 1), str(hf, 2)]; });
        data = bytes(r, 3); end = num(r, 4, 0) === 1;
      } else if (body) {
        const b = decodeFields(body); data = bytes(b, 1); end = num(b, 2, 0) === 1;
      } else if (rst) {
        const r = decodeFields(rst);
        st.reset = { code: num(r, 1, 0), reason: str(r, 2).slice(0, 200) };
        st.done = true; for (const w of st.waiters.splice(0)) w(); return;
      }
      if (data && data.length) {
        if (st.kind === "ndjson") {
          st.buf += td.decode(data, { stream: true });
          let i;
          while ((i = st.buf.indexOf("\\n")) >= 0) {
            const line = st.buf.slice(0, i); st.buf = st.buf.slice(i + 1);
            if (line.trim()) this.pushEvent(st, line, false);
          }
        } else {
          st.bytes += data.length;
          if (st.bytes > st.limit) { st.reset = { code: -2, reason: "too large" }; st.done = true; }
          else st.body.push(data);
        }
      }
      if (end || st.done) {
        if (st.kind === "ndjson" && st.buf.trim()) this.pushEvent(st, st.buf, true);
        st.buf = ""; st.done = true;
        for (const w of st.waiters.splice(0)) w();
      }
      if (st.status !== null) for (const w of st.waiters.splice(0)) w();
    }
    pushEvent(st, line, final) {
      let rec; try { const v = JSON.parse(line); rec = isObj(v) ? v : { raw: line.slice(0, 300) }; } catch { rec = { raw: line.slice(0, 300) }; }
      if (final) st.last = rec;
      this.events.push({ stream: st.id, at: Date.now(), rec, ...(final ? { final: true } : {}) });
      if (this.events.length > 20000) { const cut = this.events.length - 20000; this.events.splice(0, cut); this.base += cut; this.dropped += cut; }
    }
    enqueue(plain) {
      const p = this.sendChain.then(async () => {
        if (!this.ws || !this.tx) throw new Error("socket closed");
        const hi = crypto.getRandomValues(new Uint8Array(8));
        let cid = 0n; for (const x of hi) cid = (cid << 8n) | BigInt(x); cid &= (1n << 63n) - 1n;
        const total = Math.max(1, Math.ceil(plain.length / MAX_FRAME_PAYLOAD));
        for (let i = 0; i < total; i++) {
          const part = plain.subarray(i * MAX_FRAME_PAYLOAD, (i + 1) * MAX_FRAME_PAYLOAD);
          const fr = concat(fieldVarint(1, cid), fieldVarint(2, i), fieldVarint(3, total), fieldBytes(4, part));
          this.ws.send(await this.tx.send.encrypt(EMPTY, fr));
        }
      });
      this.sendChain = p.catch(() => {});
      return p;
    }
    async request(method, path, body, kind = "plain", limit = 64 * 1024 * 1024) {
      if (!this.isOpen()) throw new Error("socket closed");
      const id = this.nextStream++;
      const hdrs = [["x-app-id", APP_ID], ["accept-encoding", "identity"]];
      const b = body == null ? EMPTY : te.encode(JSON.stringify(body));
      if (b.length) hdrs.push(["content-type", "application/json"]);
      let app = concat(fieldString(1, method), fieldString(2, path));
      for (const [k, v] of hdrs) app = concat(app, fieldBytes(3, concat(fieldString(1, k), fieldString(2, v))));
      if (b.length) app = concat(app, fieldBytes(4, b));
      app = concat(app, fieldVarint(5, 1));
      this.streams.set(id, { id, kind, status: null, headers: [], body: [], bytes: 0, done: false, reset: null, buf: "", last: null, limit, waiters: [] });
      await this.enqueue(concat(fieldVarint(1, 0), fieldBytes(2, concat(fieldVarint(1, id), fieldBytes(2, app)))));
      return id;
    }
    wait(id, ms, needDone = true) {
      const st = this.streams.get(id); if (!st) return Promise.resolve(null);
      const ready = () => (needDone ? st.done : st.status !== null || st.done);
      if (ready()) return Promise.resolve(st);
      return new Promise((res) => {
        const t = setTimeout(() => res(st), ms);
        const check = () => { if (ready()) { clearTimeout(t); res(st); } else st.waiters.push(check); };
        st.waiters.push(check);
      });
    }
    async json(method, path, body, ms = 30000) {
      const id = await this.request(method, path, body, "plain", 64 * 1024 * 1024);
      const st = await this.wait(id, ms, true);
      this.streams.delete(id);
      if (!st || !st.done) return { status: null, data: null, reset: { code: -3, reason: "timeout" } };
      const txt = td.decode(concat(...st.body));
      let data = null; try { data = txt ? JSON.parse(txt) : null; } catch { data = { raw: txt.slice(0, 300) }; }
      return { status: st.status, data, reset: st.reset };
    }
    async takeFile(id, max, ms) {
      const st = this.streams.get(id);
      if (!st) return { data: EMPTY, done: true, reset: { code: -4, reason: "unknown stream" }, timedOut: false };
      if (!st.body.length && !st.done) {
        await new Promise((res) => {
          const t = setTimeout(res, ms);
          const check = () => { if (st.body.length || st.done) { clearTimeout(t); res(); } else st.waiters.push(check); };
          st.waiters.push(check);
        });
      }
      const out = []; let n = 0;
      while (st.body.length && n < max) {
        const head = st.body[0], room = max - n;
        if (head.length <= room) { out.push(head); n += head.length; st.body.shift(); }
        else { out.push(head.subarray(0, room)); st.body[0] = head.subarray(room); n += room; }
      }
      const done = st.done && !st.body.length;
      return { data: out.length === 1 ? out[0] : concat(...out), done, reset: done ? st.reset : null, timedOut: !n && !st.done };
    }
  }

  const c = new HatchClient();
  const files = new Map();
  let fileSeq = 0, cursor = 0;
  const fail = (err) => ({ ok: false, reason: err?.reason || "connect_failed", step: err?.step || null, status: err?.status ?? null, message: String(err?.message || err).slice(0, 300) });

  globalThis.__memuseNoise = {
    version: 2,
    state: () => ({ installed: true, open: c.isOpen(), openedAt: c.openedAt, closedCode: c.closed?.code ?? null, errors: c.errors.length }),
    json: async (method, path, body, ms = 30000) => {
      if (typeof path !== "string" || !/^\\/(?:api|fs|chat)\\//.test(path)) return { status: null, data: { error: "refused" }, reset: null };
      const r = await c.json(method === "POST" ? "POST" : "GET", path, body ?? null, ms);
      return { status: r.status, data: r.data, reset: r.reset };
    },
    connect: async () => { try { const r = await c.connect(); cursor = 0; return { ok: true, vmState: r.vmState, woke: r.woke }; } catch (e) { return fail(e); } },
    probe: async () => {
      try {
        if (!c.isOpen()) await c.connect();
        const r = await c.json("GET", "/api/session/list?limit=1", null, 30000);
        return { ok: r.status === 200, status: r.status, step: r.status === 200 ? null : "list", message: r.status === 200 ? "" : ("HTTP " + (r.status ?? "timeout")) };
      } catch (e) { return fail(e); }
    },
    subscribe: async (sessionId) => ({ stream: await c.request("POST", "/chat/subscribe", { after_stream_seq: 0, after_chat_event_seq: 0, capabilities: CHAT_CAPABILITIES, session_id: sessionId }, "ndjson") }),
    unsubscribe: (stream) => { c.streams.delete(stream); return true; },
    send: async (sessionId, items, nodeId) => ({ stream: await c.request("POST", "/chat/stream", { items, node_id: nodeId, capabilities: CHAT_CAPABILITIES, session_id: sessionId, timezone: "UTC" }, "ndjson") }),
    ack: (stream) => {
      const st = c.streams.get(stream);
      if (!st) return { done: true, status: null, ack: null, reset: { code: -4, reason: "unknown stream" } };
      const out = { done: st.done, status: st.status, ack: normaliseAck(st.last), reset: st.reset };
      if (st.done) c.streams.delete(stream);
      return out;
    },
    poll: () => {
      const from = Math.max(cursor, c.base);
      const slice = c.events.slice(from - c.base, from - c.base + 2000);
      cursor = from + slice.length;
      const trimN = Math.min(c.events.length, cursor - c.base);
      if (trimN > 0) { c.events.splice(0, trimN); c.base += trimN; }
      return { next: cursor, events: slice.map(normaliseEvent).filter((e) => e.kind !== "other"), open: c.isOpen() };
    },
    history: async (sessionId, limit = 200) => {
      const r = await c.json("GET", "/chat/history?session_id=" + encodeURIComponent(sessionId) + "&limit=" + Math.max(1, Math.min(500, limit | 0)), null, 30000);
      return { status: r.status, history: r.status === 200 ? normaliseHistory(r.data) : null, reset: r.reset };
    },
    sessions: async (limit = 50) => {
      const r = await c.json("GET", "/api/session/list?limit=" + Math.max(1, Math.min(200, limit | 0)), null, 30000);
      return { status: r.status, sessions: r.status === 200 ? normaliseSessionList(r.data) : null, reset: r.reset };
    },
    cancel: async (sessionId) => {
      try { const r = await c.json("POST", "/chat/cancel", { session_id: sessionId }, 15000); return { status: r.status, ok: r.status !== null && r.status >= 200 && r.status < 300 }; }
      catch { return { status: null, ok: false }; }
    },
    fs: async (op, body) => {
      if (!fsBodyAllowed(op, body)) return { status: null, ok: false, size: null, kind: null, error: "refused by page" };
      try { const r = await c.json("POST", "/fs/" + op, body, 120000); return normaliseFsReply(r.status, r.data); }
      catch (e) { return { status: null, ok: false, size: null, kind: null, error: String(e).slice(0, 200) }; }
    },
    fileStart: async (path, maxBytes, ms = 60000) => {
      const id = await c.request("GET", "/fs/raw" + path, null, "plain", maxBytes);
      const st = await c.wait(id, ms, false);
      const h = (k) => st?.headers?.find(([x]) => x.toLowerCase() === k)?.[1] ?? null;
      const lenRaw = h("content-length"), len = Number(lenRaw);
      const status = st?.status ?? null;
      if (status !== 200) { c.streams.delete(id); return { fid: null, status, contentType: h("content-type"), length: null, reset: st?.reset ?? { code: -3, reason: "timeout" } }; }
      const fid = "f" + (++fileSeq);
      files.set(fid, { id, at: Date.now() });
      return { fid, status, contentType: h("content-type"), length: (lenRaw !== null && Number.isSafeInteger(len) && len >= 0) ? len : null, reset: null };
    },
    fileNext: async (fid, ms = 20000) => {
      const f = files.get(fid);
      if (!f) return { b64: "", done: true, reset: { code: -4, reason: "unknown file" }, timedOut: false };
      f.at = Date.now();
      const r = await c.takeFile(f.id, CHUNK, ms);
      return { b64: b64(r.data), done: r.done, reset: r.reset, timedOut: r.timedOut };
    },
    fileDone: (fid) => {
      const f = files.get(fid); if (f) c.streams.delete(f.id); files.delete(fid); return true;
    },
    close: () => { c.close(); files.clear(); return true; },
  };
  return true;
})();`;
}

// ---------------------------------------------------------------------------
// Direct Noise Channel Manager (per-account health, pacing, authFails>=2, reuse)
// ---------------------------------------------------------------------------
export class MuseNoiseChannelManager {
  constructor(kameleoBridge) {
    this.bridge = kameleoBridge;
    this.health = new Map(); // aliasLc -> { state, failTimes, reason, since, nextProbeAt, lastOkAt, authFails }
    this.mismatch = new Map(); // aliasLc -> epochMs
    this.compat = "unknown";
    this.channels = new Map(); // aliasLc -> { rowId, kid, browser, ctx, page, lastUsedAt, idleTimer, unloadTimer }
    this.gate = new Map();
    this.lastSendAt = new Map();
    this.holds = new Map();
    this._dlActive = 0;
    this._dlWaiters = [];
    this.pageScript = buildNoisePageScript();
  }

  _key(alias) {
    return String(alias || "default").toLowerCase();
  }

  _getHealth(alias) {
    const k = this._key(alias);
    let h = this.health.get(k);
    if (!h) {
      h = { state: "unknown", failTimes: [], reason: null, since: null, nextProbeAt: null, lastOkAt: null, authFails: 0 };
      this.health.set(k, h);
    }
    const now = Date.now();
    if (h.state === "degraded") {
      h.failTimes = h.failTimes.filter((t) => now - t < HTTP_FAIL_WINDOW_MS);
      if (!h.failTimes.length) {
        h.state = h.lastOkAt ? "healthy" : "unknown";
        h.reason = null;
      }
    } else if (h.state === "down" && h.nextProbeAt && h.nextProbeAt <= now) {
      h.state = "unknown";
      h.failTimes = [];
    }
    return h;
  }

  usable(alias) {
    if (this.compat === "incompatible") return false;
    const h = this._getHealth(alias);
    return h.state === "unknown" || h.state === "healthy" || h.state === "degraded";
  }

  recordSuccess(alias) {
    const h = this._getHealth(alias);
    h.state = "healthy";
    h.failTimes = [];
    h.reason = null;
    h.since = null;
    h.nextProbeAt = null;
    h.lastOkAt = Date.now();
    h.authFails = 0;
    this.mismatch.delete(this._key(alias));
    if (this.compat === "unknown") this.compat = "ok";
  }

  recordTechFailure(alias, reason = "connect_failed") {
    const h = this._getHealth(alias);
    const now = Date.now();
    if (reason === "protocol_mismatch") {
      this.mismatch.set(this._key(alias), now);
      let recent = 0;
      for (const t of this.mismatch.values()) if (now - t < HTTP_FAIL_WINDOW_MS) recent++;
      if (recent >= INCOMPATIBLE_ACCOUNTS) this.compat = "incompatible";
    }
    h.failTimes = [...h.failTimes.filter((t) => now - t < HTTP_FAIL_WINDOW_MS), now];
    h.reason = reason;
    if (h.failTimes.length >= HTTP_FAIL_LIMIT) {
      h.state = "down";
      h.since = now;
      h.nextProbeAt = now + HTTP_PROBE_EVERY_MS;
    } else if (h.state !== "down") {
      h.state = "degraded";
    }
  }

  recordAuthFailure(row, message = "401/403") {
    const h = this._getHealth(row.alias);
    h.authFails = (h.authFails || 0) + 1;
    if (h.authFails >= 2) {
      this.bridge.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET muse_ready = 0, state = 'manual', notes = ?, updated_at = ? WHERE id = ?")
        .run(`Hết hạn phiên Muse (2x 401/403 liên tiếp): ${String(message).slice(0, 120)}`, this.bridge.memuseDb.now(), row.id);
      return { expired: true, authFails: h.authFails };
    }
    return { expired: false, authFails: h.authFails };
  }

  applySignalSideEffects(row, signal, message = "", kind = "video") {
    const msg = String(message || signal).slice(0, 160);
    if (signal === "anomaly") {
      this.bridge.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = ?, updated_at = ? WHERE id = ?")
        .run(Date.now() + COOLDOWN_ANOMALY_MS, `ANOMALY_PAUSED_6H: ${msg}`, this.bridge.memuseDb.now(), row.id);
      void this.dropChannel(row.alias);
      return Object.assign(new Error(`ANOMALY: ${msg}`), { code: "ANOMALY_REPORTED", noUiFallback: true, notStarted: true });
    }
    if (signal === "checkpoint") {
      this.bridge.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET muse_ready = 0, state = 'needs_human_verification', notes = ?, updated_at = ? WHERE id = ?")
        .run(`CHECKPOINT: ${msg}`, this.bridge.memuseDb.now(), row.id);
      void this.dropChannel(row.alias);
      return Object.assign(new Error(`CHECKPOINT: ${msg}`), { code: "CHECKPOINT", noUiFallback: true, notStarted: true });
    }
    if (signal === "quota" || signal === "region") {
      // No video for a while, chat still allowed. A region refusal is not final: some accounts work again later.
      const cdMs = WEEKLY_QUOTA_RE.test(String(message)) ? COOLDOWN_WEEKLY_QUOTA_MS : COOLDOWN_QUOTA_MS;
      if (kind === "image") this.bridge.restForImages(row.alias, Date.now() + cdMs);
      this.bridge.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = 'HET_TOKEN_3H', updated_at = ? WHERE id = ?")
        .run(Date.now() + cdMs, this.bridge.memuseDb.now(), row.id);
      return Object.assign(new Error(`QUOTA_LIMIT: ${msg}`), { code: "HET_TOKEN_3H", noUiFallback: true, quotaRetryable: true, notStarted: true });
    }
    const authRes = this.recordAuthFailure(row, msg);
    return Object.assign(
      new Error(authRes.expired ? "ACCOUNT_SESSION_EXPIRED" : `AUTH_TRANSIENT_1_OF_2: ${msg}`),
      { code: authRes.expired ? "ACCOUNT_SESSION_EXPIRED" : "AUTH_TRANSIENT", notStarted: true, noUiFallback: true }
    );
  }

  _hold(alias) {
    const k = this._key(alias);
    const prev = this.channels.get(k);
    if (prev) {
      clearTimeout(prev.idleTimer);
      clearTimeout(prev.unloadTimer);
    }
    this.holds.set(k, (this.holds.get(k) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const n = (this.holds.get(k) || 1) - 1;
      if (n > 0) this.holds.set(k, n);
      else {
        this.holds.delete(k);
        this._scheduleIdleClose(k);
      }
    };
  }

  _scheduleIdleClose(k) {
    const ch = this.channels.get(k);
    if (!ch) return;
    clearTimeout(ch.idleTimer);
    clearTimeout(ch.unloadTimer);
    ch.idleTimer = setTimeout(() => {
      if ((this.holds.get(k) || 0) > 0) return;
      ch.page.evaluate(() => globalThis.__memuseNoise?.close()).catch(() => {});
    }, HTTP_IDLE_CLOSE_MS);
    ch.idleTimer.unref?.();
    ch.unloadTimer = setTimeout(() => {
      if ((this.holds.get(k) || 0) > 0) return;
      void this.dropChannel(k);
    }, HTTP_PAGE_UNLOAD_MS);
    ch.unloadTimer.unref?.();
  }

  async paced(alias) {
    const k = this._key(alias);
    const prev = this.gate.get(k) || Promise.resolve();
    let release;
    const mine = new Promise((r) => (release = r));
    this.gate.set(k, prev.then(() => mine));
    let open = true;
    const end = (didSend) => {
      if (!open) return;
      open = false;
      if (didSend) this.lastSendAt.set(k, Date.now());
      release();
    };
    try {
      await prev;
      const last = this.lastSendAt.get(k);
      if (last !== undefined) {
        const gap = Math.round(SUBMIT_GAP_MIN_MS + (SUBMIT_GAP_MAX_MS - SUBMIT_GAP_MIN_MS) * Math.random());
        const wait = last + gap - Date.now();
        if (wait > 0) await sleep(wait);
      }
    } catch (e) {
      end(false);
      throw e;
    }
    return { sent: () => end(true), cancel: () => end(false) };
  }

  async ensureConnected(row, { headless = true } = {}) {
    const k = this._key(row.alias);
    let ch = this.channels.get(k);
    if (ch) {
      try {
        const st = await ch.page.evaluate(() => globalThis.__memuseNoise?.state() || null);
        if (st?.installed && st?.open) {
          ch.lastUsedAt = Date.now();
          return ch;
        }
        if (st?.installed) {
          const origin = await ch.page.evaluate(() => location.origin).catch(() => "");
          if (origin === GW_ORIGIN) {
            let cr = await ch.page.evaluate(() => globalThis.__memuseNoise.connect());
            if (!cr?.ok && /no endpoint_url/i.test(String(cr?.message || ""))) {
              const authChk = await ch.page.evaluate(async () => {
                try {
                  const r = await fetch("/api/auth/check", {
                    method: "POST",
                    headers: { "content-type": "application/json", "x-app-id": "hatch-web" },
                    credentials: "include",
                    body: "{}",
                  });
                  const j = await r.json().catch(() => ({}));
                  return { status: r.status, ok: Boolean(r.ok && j?.ok) };
                } catch {
                  return { status: 0, ok: false };
                }
              }).catch(() => ({ status: 0, ok: false }));
              if (authChk.ok) {
                await ch.page.goto("https://muse.ai/thread/new", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
                await sleep(4_500);
                await ch.page.goto(GW_PAGE_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
                await ch.page.evaluate(this.pageScript);
                cr = await ch.page.evaluate(() => globalThis.__memuseNoise.connect());
                if (!cr?.ok && /no endpoint_url/i.test(String(cr?.message || ""))) {
                  await ch.page.evaluate(async () => {
                    await fetch("/api/hatch/lease-vm", {
                      method: "POST",
                      headers: { "content-type": "application/json", "x-app-id": "hatch-web" },
                      credentials: "include",
                      body: JSON.stringify({ vmType: "standard" }),
                    }).catch(() => null);
                  }).catch(() => {});
                  await sleep(1_500);
                  cr = await ch.page.evaluate(() => globalThis.__memuseNoise.connect());
                }
                if (!cr?.ok && /no endpoint_url/i.test(String(cr?.message || ""))) {
                  const cooldownUntil = Date.now() + 10 * 60_000;
                  this.bridge.memuseDb.db
                    .prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = ?, updated_at = ? WHERE id = ?")
                    .run(cooldownUntil, "VM_RETRY_COOLDOWN_10M: No endpoint_url / lease_rejected", this.bridge.memuseDb.now(), row.id);
                  void this.dropChannel(row.alias);
                  throw Object.assign(new Error("ACCOUNT_VM_UNAVAILABLE"), { code: "ACCOUNT_VM_UNAVAILABLE", notStarted: true, quotaRetryable: true, noUiFallback: true });
                }
              } else if (authChk.status === 401 || authChk.status === 403 || authChk.status === 200) {
                throw this.applySignalSideEffects(row, "needs_login", cr.message || `HTTP ${authChk.status}`);
              }
            }
            if (cr?.ok) {
              this.recordSuccess(row.alias);
              ch.lastUsedAt = Date.now();
              return ch;
            }
            const sig = classifyGatewaySignal(cr?.status ?? null, cr?.step ?? null, cr?.message ?? "");
            if (sig) throw this.applySignalSideEffects(row, sig, cr?.message);
            throw Object.assign(new Error(cr?.message || "Direct reconnect failed"), { reason: cr?.reason || "connect_failed", notStarted: true });
          }
        }
      } catch (e) {
        if (e?.noUiFallback || e?.code === "AUTH_TRANSIENT" || e?.code === "ACCOUNT_SESSION_EXPIRED") throw e;
        await this.dropChannel(k);
      }
    }

    // Strict No-DIRECT guard: ensure pinned sticky session tunnel exists before opening Kameleo (SOCKS5 binds natively)
    const sessionTag = row.session_tag || sanitizeSessionTag(row.alias);
    const pxRow = row.proxy_key && row.proxy_key !== "vpn:direct"
      ? this.bridge.memuseDb.db.prepare("SELECT scheme FROM country_proxies WHERE key = ?").get(row.proxy_key)
      : null;
    if (row.proxy_key && row.proxy_key !== "vpn:direct" && pxRow?.scheme !== "socks5") {
      const tunnel = await this.bridge.proxyPool.ensureLocalTunnel(row.proxy_key, {
        sessionTag,
        countrySuffix: row.country || "",
      });
      if (!tunnel?.localPort) {
        throw Object.assign(new Error("Proxy tunnel missing — refusing DIRECT egress"), { code: "PROXY_FAILED", notStarted: true, noUiFallback: true });
      }
      await this._alignProfileProxy(row.kameleo_profile_id, tunnel.localPort);
    }

    const startRes = await this.bridge._startProfileInternal(row.kameleo_profile_id, { headless });
    row.kameleo_profile_id = startRes.kameleoProfileId || row.kameleo_profile_id; // a lost Kameleo profile is re-created under a new id
    const browser = await this.bridge._connectPlaywright(startRes.wsEndpoint, row.kameleo_profile_id);
    try {
      const ctx = browser.contexts()[0] || (await browser.newContext());
      const page = ctx.pages()[0] || (await ctx.newPage());
      if (row.cookies_json) {
        try {
          const parsed = JSON.parse(row.cookies_json);
          if (Array.isArray(parsed) && parsed.length) {
            await ctx.addCookies(normalizePlaywrightCookiesLocal(parsed));
          }
        } catch {}
      }
      await page.goto(GW_PAGE_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
      const origin = await page.evaluate(() => location.origin).catch(() => "");
      if (origin !== GW_ORIGIN) {
        throw Object.assign(new Error(`Origin mismatch on robots.txt (${origin || "chrome-error"})`), { reason: "connect_failed", notStarted: true });
      }
      await page.evaluate(this.pageScript);
      let cr = await page.evaluate(() => globalThis.__memuseNoise.connect());
      if (!cr?.ok && /no endpoint_url/i.test(String(cr?.message || ""))) {
        // Distinguish soft-logged-out account vs brand-new account whose Hatch VM hasn't booted yet
        const authChk = await page.evaluate(async () => {
          try {
            const r = await fetch("/api/auth/check", {
              method: "POST",
              headers: { "content-type": "application/json", "x-app-id": "hatch-web" },
              credentials: "include",
              body: "{}",
            });
            const j = await r.json().catch(() => ({}));
            return { status: r.status, ok: Boolean(r.ok && j?.ok) };
          } catch {
            return { status: 0, ok: false };
          }
        }).catch(() => ({ status: 0, ok: false }));

        if (authChk.ok) {
          await page.goto("https://muse.ai/thread/new", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
          await sleep(4_500);
          await page.goto(GW_PAGE_URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
          await page.evaluate(this.pageScript);
          cr = await page.evaluate(() => globalThis.__memuseNoise.connect());
          if (!cr?.ok && /no endpoint_url/i.test(String(cr?.message || ""))) {
            await page.evaluate(async () => {
              await fetch("/api/hatch/lease-vm", {
                method: "POST",
                headers: { "content-type": "application/json", "x-app-id": "hatch-web" },
                credentials: "include",
                body: JSON.stringify({ vmType: "standard" }),
              }).catch(() => null);
            }).catch(() => {});
            await sleep(1_500);
            cr = await page.evaluate(() => globalThis.__memuseNoise.connect());
          }
          if (!cr?.ok && /no endpoint_url/i.test(String(cr?.message || ""))) {
            const cooldownUntil = Date.now() + 10 * 60_000;
            this.bridge.memuseDb.db
              .prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = ?, updated_at = ? WHERE id = ?")
              .run(cooldownUntil, "VM_RETRY_COOLDOWN_10M: No endpoint_url / lease_rejected", this.bridge.memuseDb.now(), row.id);
            throw Object.assign(new Error("ACCOUNT_VM_UNAVAILABLE"), { code: "ACCOUNT_VM_UNAVAILABLE", notStarted: true, quotaRetryable: true, noUiFallback: true });
          }
        } else if (authChk.status === 401 || authChk.status === 403 || authChk.status === 200) {
          throw this.applySignalSideEffects(row, "needs_login", cr.message || `HTTP ${authChk.status}`);
        }
      }
      if (!cr?.ok) {
        const sig = classifyGatewaySignal(cr?.status ?? null, cr?.step ?? null, cr?.message ?? "");
        if (sig) throw this.applySignalSideEffects(row, sig, cr?.message);
        const reason = cr?.reason === "protocol_mismatch" ? "protocol_mismatch" : "connect_failed";
        this.recordTechFailure(row.alias, reason);
        throw Object.assign(new Error(cr?.message || `Direct Noise connect failed (${cr?.step || "?"})`), { reason, step: cr?.step, status: cr?.status, notStarted: true });
      }
      ch = { rowId: row.id, alias: row.alias, kid: row.kameleo_profile_id, browser, ctx, page, lastUsedAt: Date.now(), idleTimer: null, unloadTimer: null };
      this.channels.set(k, ch);
      this.recordSuccess(row.alias);
      await this._refreshCookies(ch, row, sessionTag).catch(() => {});
      return ch;
    } catch (err) {
      await browser.close().catch(() => {});
      await this.bridge._stopProfileInternal(row.kameleo_profile_id).catch(() => {});
      if (err && typeof err === "object" && !err.noUiFallback && err.notStarted === undefined) {
        err.notStarted = true;
        this.recordTechFailure(row.alias, err.reason || "connect_failed");
      }
      throw err;
    }
  }

  // A browser left open by an earlier MeMuse process still points at that process's tunnel port,
  // which is gone. Close it so it starts again with the current port.
  async _alignProfileProxy(kid, localPort) {
    const url = `/profiles/${encodeURIComponent(kid)}`;
    const rem = await this.bridge._kFetch(url).catch(() => ({ ok: false }));
    if (!rem.ok) return;
    if (rem.data?.status?.lifetimeState === "running") {
      const px = rem.data?.proxy?.extra;
      if (px?.host === "127.0.0.1" && Number(px.port) === Number(localPort)) return;
      await this.bridge._kFetch(`${url}/stop`, { method: "POST", timeoutMs: 15000 }).catch(() => {});
    }
    await this.bridge._kFetch(url, {
      method: "PUT",
      body: { proxy: { value: "http", extra: { host: "127.0.0.1", port: localPort } } },
      timeoutMs: 6000,
    }).catch(() => {});
  }

  async cancelTurn(alias, sessionId) {
    if (!sessionId) return { ok: false, status: null };
    const ch = this.channels.get(this._key(alias));
    if (!ch?.page) return { ok: false, status: null };
    try {
      return await ch.page.evaluate((sid) => globalThis.__memuseNoise?.cancel(sid) || { ok: false, status: null }, sessionId);
    } catch {
      return { ok: false, status: null };
    }
  }

  async pfs(row, op, args = {}) {
    const release = this._hold(row.alias);
    try {
      const ch = await this.ensureConnected(row, { headless: true });
      return await runProfileFs(
        (method, p, body, ms) => ch.page.evaluate(([m, pt, b, t]) => globalThis.__memuseNoise.json(m, pt, b, t), [method, p, body, ms]),
        op,
        args
      );
    } finally {
      release();
    }
  }

  async pfsReadRaw(row, relPath, maxBytes = 4 * 1024 * 1024) {
    const rawPath = profileRawPath(relPath);
    if (!rawPath) return { ok: false, code: "refused", message: "Đường dẫn nằm ngoài hồ sơ nhân viên", buffer: null };
    const release = this._hold(row.alias);
    try {
      const ch = await this.ensureConnected(row, { headless: true });
      const start = await ch.page.evaluate(
        ([p, maxB]) => globalThis.__memuseNoise.fileStart(p, maxB, 60000),
        [rawPath, maxBytes]
      );
      if (!start?.fid) return { ok: false, code: start?.status === 404 ? "not_found" : "failed", status: start?.status ?? null, buffer: null };
      const parts = [];
      let total = 0;
      try {
        const deadline = Date.now() + 90_000;
        for (;;) {
          if (Date.now() > deadline) return { ok: false, code: "timeout", buffer: null };
          const r = await ch.page.evaluate((fid) => globalThis.__memuseNoise.fileNext(fid, 20000), start.fid);
          if (r?.b64) {
            const buf = Buffer.from(r.b64, "base64");
            total += buf.length;
            parts.push(buf);
          }
          if (r?.reset) return { ok: false, code: "lost", message: r.reset.reason, buffer: null };
          if (r?.done) break;
        }
      } finally {
        await ch.page.evaluate((fid) => globalThis.__memuseNoise.fileDone(fid), start.fid).catch(() => {});
      }
      return { ok: true, code: "ok", status: 200, contentType: start.contentType || null, buffer: Buffer.concat(parts, total) };
    } finally {
      release();
    }
  }

  async _refreshCookies(ch, row, sessionTag, bumpUsage = false) {
    const rawCks = await ch.ctx.cookies(["https://muse.ai", "https://auth.muse.ai", "https://auth.meta.com", "https://meta.com", "https://accountscenter.meta.com"]);
    if (!rawCks.length) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const cks = rawCks.map((c) => {
      if (c && (!c.expires || c.expires <= 0)) {
        return { ...c, expires: nowSec + (c.name === "hatch_native_auth_temp" ? 3600 : 30 * 86400) };
      }
      return c;
    });
    const proxyStr = this.bridge._getUpstreamProxyString(row.proxy_key, sessionTag, row.country);
    const enc = this.bridge.bulkCore?.encodeTeamBundleLine || ((o) => JSON.stringify(o));
    if (bumpUsage) {
      this.bridge.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET cookies_json = ?, team_bundle = ?, today_count = today_count + 1, last_used_at = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(cks), enc({ alias: row.alias, cookies: cks, proxy: proxyStr }), Date.now(), this.bridge.memuseDb.now(), row.id);
    } else {
      this.bridge.memuseDb.db
        .prepare("UPDATE kameleo_profiles SET cookies_json = ?, team_bundle = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(cks), enc({ alias: row.alias, cookies: cks, proxy: proxyStr }), this.bridge.memuseDb.now(), row.id);
    }
  }

  async dropChannel(alias) {
    const k = this._key(alias);
    const ch = this.channels.get(k);
    if (!ch) return;
    this.channels.delete(k);
    clearTimeout(ch.idleTimer);
    clearTimeout(ch.unloadTimer);
    await ch.page.evaluate(() => globalThis.__memuseNoise?.close()).catch(() => {});
    await ch.browser.close().catch(() => {});
    await this.bridge._stopProfileInternal(ch.kid).catch(() => {});
  }

  async closeAll() {
    const keys = Array.from(this.channels.keys());
    await Promise.all(keys.map((k) => this.dropChannel(k).catch(() => {})));
  }

  async closeIdleOnly() {
    const keys = Array.from(this.channels.keys()).filter((k) => (this.holds.get(k) || 0) === 0);
    await Promise.all(keys.map((k) => this.dropChannel(k).catch(() => {})));
  }

  isBusyProfileId(kameleoProfileId) {
    for (const [k, ch] of this.channels.entries()) {
      if (ch.kid === kameleoProfileId && (this.holds.get(k) || 0) > 0) return true;
    }
    return false;
  }

  getBridgeStatus() {
    const accounts = [];
    for (const [k, h] of this.health.entries()) {
      accounts.push({
        alias: k,
        state: h.state,
        reason: h.reason,
        failCount: h.failTimes.length,
        authFails: h.authFails || 0,
        lastOkAt: h.lastOkAt,
        nextProbeAt: h.state === "down" ? h.nextProbeAt : null,
        channelOpen: this.channels.has(k),
      });
    }
    return {
      compat: this.compat,
      activeChannels: this.channels.size,
      trackedAccounts: accounts.length,
      accounts,
    };
  }

  async probeAccounts({ limit = 3, account = "" } = {}) {
    const ready = this.bridge.listReadyProfiles();
    const targets = account
      ? ready.filter((p) => p.alias.toLowerCase() === account.toLowerCase() || p.email?.toLowerCase() === account.toLowerCase())
      : ready.slice(0, Math.max(1, Math.min(10, Number(limit) || 3)));
    const results = [];
    for (const p of targets) {
      const row = this.bridge.memuseDb.db.prepare("SELECT * FROM kameleo_profiles WHERE id = ?").get(p.id);
      if (!row) continue;
      const t0 = Date.now();
      const release = this._hold(row.alias);
      try {
        const ch = await this.ensureConnected(row, { headless: true });
        const pr = await ch.page.evaluate(() => globalThis.__memuseNoise.probe());
        if (pr?.ok) this.recordSuccess(row.alias);
        results.push({
          alias: row.alias,
          email: row.email,
          country: row.country,
          proxyPort: p.proxyPort,
          exitIpMasked: p.exitIpMasked,
          ok: Boolean(pr?.ok),
          status: pr?.status ?? null,
          step: pr?.step ?? null,
          message: pr?.message || "",
          ms: Date.now() - t0,
        });
      } catch (err) {
        results.push({
          alias: row.alias,
          email: row.email,
          country: row.country,
          proxyPort: p.proxyPort,
          exitIpMasked: p.exitIpMasked,
          ok: false,
          status: err?.status ?? null,
          step: err?.step ?? err?.code ?? null,
          message: String(err.message || err).slice(0, 200),
          ms: Date.now() - t0,
        });
      } finally {
        release();
      }
    }
    return { ok: results.some((r) => r.ok), bridge: this.getBridgeStatus(), results };
  }

  async _fetchFileWithRetry(ch, row, f) {
    if (this._dlActive >= GW_FETCH_PARALLEL) {
      await new Promise((resolve) => this._dlWaiters.push(resolve));
    }
    this._dlActive += 1;
    try {
      let lastErr = null;
      for (let attempt = 0; attempt <= FETCH_RETRY_DELAYS_MS.length; attempt++) {
        try {
          const start = await ch.page.evaluate(
            ([p, maxB]) => globalThis.__memuseNoise.fileStart(p, maxB, 60000),
            [f.path, MAX_DOWNLOAD_BYTES]
          );
          if (!start?.fid) throw new Error(`fileStart HTTP ${start?.status ?? "timeout"}`);
          const parts = [];
          let total = 0;
          const dlDeadline = Date.now() + 5 * 60_000;
          try {
            for (;;) {
              if (Date.now() > dlDeadline) throw new Error("file download timeout");
              const r = await ch.page.evaluate((fid) => globalThis.__memuseNoise.fileNext(fid, 20000), start.fid);
              if (r?.b64) {
                const buf = Buffer.from(r.b64, "base64");
                total += buf.length;
                parts.push(buf);
              }
              if (r?.reset) throw new Error(`stream reset: ${r.reset.reason}`);
              if (r?.done) break;
            }
          } finally {
            await ch.page.evaluate((fid) => globalThis.__memuseNoise.fileDone(fid), start.fid).catch(() => {});
          }
          const whole = Buffer.concat(parts, total);
          if (!whole.length) throw new Error("empty downloaded file");
          if (f.byteLen !== null && whole.length !== f.byteLen) {
            throw new Error(`incomplete file (${whole.length}/${f.byteLen} bytes)`);
          }
          return { buffer: whole, contentType: start.contentType || f.mime || "" };
        } catch (err) {
          lastErr = err;
          if (attempt < FETCH_RETRY_DELAYS_MS.length) {
            await sleep(FETCH_RETRY_DELAYS_MS[attempt]);
            try {
              ch = await this.ensureConnected(row, { headless: true });
            } catch {}
          }
        }
      }
      throw lastErr || new Error("download failed");
    } finally {
      this._dlActive = Math.max(0, this._dlActive - 1);
      const next = this._dlWaiters.shift();
      if (next) next();
    }
  }

  async runJob({ jobId, kind = "video", prompt, row, referenceFiles = [], conversationId = null, resumeOnly = false, existingSessionId = null, headless = true, precompressImageFn = null, onProgress = null, isCancelled = null }) {
    const release = this._hold(row.alias);
    const sessionTag = row.session_tag || sanitizeSessionTag(row.alias);
    let activeCh = null;
    let subStreamId = null;
    try {
      let ch;
      let timer;
      try {
        ch = await Promise.race([
          this.ensureConnected(row, { headless }),
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(Object.assign(new Error("Direct Noise connect budget exceeded"), { reason: "connect_failed", notStarted: true })), PRE_SEND_CONNECT_BUDGET_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      activeCh = ch;

      let sessionId = existingSessionId || crypto.randomUUID();
      let baseline = null;
      let sentText = String(prompt || "").trim();

      if (resumeOnly && existingSessionId) {
        const subRes = await ch.page.evaluate((sid) => globalThis.__memuseNoise.subscribe(sid), sessionId).catch(() => null);
        subStreamId = subRes?.stream ?? null;
      } else {
        // Build SendItems (images <= 2 MiB inline, larger docs/videos chunked 512 KiB via /fs/*)
        const items = [];
        let refIsVideo = false;
        for (let i = 0; i < (referenceFiles || []).length; i++) {
          const fp = referenceFiles[i];
          let rawBuf = fs.readFileSync(fp);
          let mime = detectMimeFromPath(fp);
          const sha12 = crypto.createHash("sha256").update(rawBuf).digest("hex").slice(0, 12);
          const ext = path.extname(fp) || (mime.startsWith("video/") ? ".mp4" : ".jpg");
          const filename = `ref-${sha12}${ext}`;
          if (mime.startsWith("video/")) refIsVideo = true;

          if (mime.startsWith("image/")) {
            if (rawBuf.length > INLINE_DOC_MAX_BYTES && typeof precompressImageFn === "function") {
              const shrunk = precompressImageFn(rawBuf, mime);
              if (shrunk?.buffer) {
                rawBuf = shrunk.buffer;
                mime = shrunk.mime || mime;
              }
            }
            if (rawBuf.length <= INLINE_DOC_MAX_BYTES) {
              items.push({ type: "image", mime_type: mime, data_base64: rawBuf.toString("base64"), filename });
              continue;
            }
          }
          if (rawBuf.length <= INLINE_DOC_MAX_BYTES) {
            items.push({ type: "file", mime_type: mime, data_base64: rawBuf.toString("base64"), filename });
          } else {
            const target = uploadTarget(filename, i, crypto.randomBytes(2).toString("hex"), crypto.randomUUID());
            const uploadedPath = await uploadToWorkspace(
              {
                fs: (op, body) => ch.page.evaluate(([o, b]) => globalThis.__memuseNoise.fs(o, b), [op, body]),
              },
              rawBuf,
              target
            );
            items.push({ type: "file_ref", mime_type: mime, path: uploadedPath, filename });
          }
        }

        sentText = buildDirectMuseMessage(kind, prompt, {
          hasReference: referenceFiles.length > 0,
          referenceIsVideo: refIsVideo,
        });
        items.push({ type: "text", text: sentText });

        // Conversation session & baseline for Never-Resend reconciliation
        sessionId = crypto.randomUUID();
        if (conversationId && /^[0-9a-f-]{32,40}$/i.test(String(conversationId))) {
          const hCheck = await ch.page.evaluate((sid) => globalThis.__memuseNoise.history(sid, 200), conversationId).catch(() => null);
          if (hCheck?.status === 200 && hCheck?.history) {
            sessionId = conversationId;
            baseline = hCheck.history.userMsgs;
          }
        }

        // R101 Pacing Gate + Intent-Before-Send
        const turnLock = await this.paced(row.alias);
        // Cancelled while signing in or uploading: nothing was sent yet, so do not spend a turn.
        if (isCancelled?.()) {
          turnLock.sent();
          return { status: "cancelled", execPath: "http-noise", text: "", files: [], choices: [] };
        }
        if (onProgress) {
          onProgress({
            status: "running",
            threadUrl: `https://muse.ai/thread/${sessionId}`,
            conversationId: sessionId,
            execPath: "http-noise",
          });
        }
        turnLock.sent();

        const subRes = await ch.page.evaluate((sid) => globalThis.__memuseNoise.subscribe(sid), sessionId).catch(() => null);
        subStreamId = subRes?.stream ?? null;

        // Cold-wake daemon startup retry (2.5s / 4.5s / 7s)
        const DAEMON_BOOT_RE = /daemon startup|until daemon|starting up|booting/i;
        const bootDelays = [2_500, 4_500, 7_000];
        let ack = null;
        for (let sendTry = 0; sendTry <= bootDelays.length; sendTry++) {
          if (sendTry > 0) await sleep(bootDelays[sendTry - 1]);
          let streamId = null;
          try {
            const sendRes = await ch.page.evaluate(
              ([sid, its, nid]) => globalThis.__memuseNoise.send(sid, its, nid),
              [sessionId, items, GW_NODE_ID]
            );
            streamId = sendRes?.stream ?? null;
          } catch {}

          ack = null;
          if (streamId !== null) {
            const ackEnd = Date.now() + HTTP_ACK_TIMEOUT_MS;
            while (Date.now() < ackEnd) {
              const a = await ch.page.evaluate((id) => globalThis.__memuseNoise.ack(id), streamId).catch(() => null);
              if (a?.done) {
                ack = a;
                break;
              }
              await sleep(150);
            }
          }

          const ackErrMsg = String(ack?.ack?.error?.message || "");
          if (ack && DAEMON_BOOT_RE.test(ackErrMsg)) {
            if (sendTry < bootDelays.length) continue;
            throw Object.assign(new Error(`PRE_SUBMIT_TRANSIENT: ${ackErrMsg}`), {
              code: "PRE_SUBMIT_TRANSIENT",
              notStarted: true,
              noUiFallback: true,
            });
          }
          break;
        }

        if (ack && ack.status === 200 && ack.ack?.ok !== false && !ack.ack?.error) {
          if (ack.ack?.sessionId) sessionId = ack.ack.sessionId;
          this.recordSuccess(row.alias);
        } else if (ack && (ack.ack?.error || (ack.status !== null && ack.status !== 200))) {
          const msg = ack.ack?.error?.message || `Muse refused send (HTTP ${ack.status})`;
          const sig = classifyGatewaySignal(ack.status, ack.ack?.error?.code ?? null, msg);
          if (sig) throw this.applySignalSideEffects(row, sig, msg);
          return { status: "failed", errorCode: "PROVIDER_ERROR", execPath: "http-noise", text: publicMuseText(msg), threadUrl: `https://muse.ai/thread/${sessionId}`, conversationId: sessionId, files: [], choices: [] };
        } else {
          // Never-Resend Reconcile: check /chat/history up to 3 times over 30s
          let reconciled = false;
          for (let rIdx = 0; rIdx < 3; rIdx++) {
            if (rIdx > 0) await sleep(10_000);
            try {
              ch = await this.ensureConnected(row, { headless });
              const hr = await ch.page.evaluate((sid) => globalThis.__memuseNoise.history(sid, 200), sessionId);
              if (hr?.status === 200 && hr?.history) {
                const v = matchTurn(hr.history, sentText, baseline);
                if (v.kind === "found") {
                  reconciled = true;
                  this.recordSuccess(row.alias);
                  break;
                }
                if (v.kind === "ambiguous") {
                  return { status: "needs_review", execPath: "http-noise", text: "Ambiguous turn state during reconcile", threadUrl: `https://muse.ai/thread/${sessionId}`, conversationId: sessionId, files: [], choices: [] };
                }
              }
            } catch {}
          }
          if (!reconciled) {
            this.recordTechFailure(row.alias, "no_ack");
            throw Object.assign(new Error("NOT_ACCEPTED"), { code: "NOT_ACCEPTED", notStarted: true });
          }
        }
      }

      // Follow completion via poll() + history() + sessions() + 2-read stability + 30s media grace window
      const normKind = kind === "image" || kind === "anh" ? "image" : kind === "chat" ? "chat" : "video";
      const deadline = Date.now() + (HTTP_TIMEOUT_MS[normKind] || HTTP_TIMEOUT_MS.video);
      const stableGap = HTTP_STABLE_READ_GAP_MS;
      const eventFiles = [];
      let completedEvent = false;
      let lastHistAt = 0;
      let lastDone = null;
      let sessionDoneSince = null;
      let mediaWaitSince = null;
      let sawRunning = false;
      let finalTurn = null;
      let mergedFiles = [];

      while (Date.now() < deadline) {
        await sleep(1_200);
        // A cancelled job must free its slot at once instead of waiting for the full time limit.
        if (isCancelled?.()) {
          return { status: "cancelled", execPath: "http-noise", text: "", threadUrl: `https://muse.ai/thread/${sessionId}`, conversationId: sessionId, files: [], choices: [] };
        }
        try {
          const pr = await ch.page.evaluate(() => globalThis.__memuseNoise.poll());
          if (!pr?.open) {
            ch = await this.ensureConnected(row, { headless });
            await ch.page.evaluate((sid) => globalThis.__memuseNoise.subscribe(sid), sessionId).catch(() => {});
          }
          for (const ev of pr?.events || []) {
            if (ev.sess && ev.sess !== sessionId) continue;
            // ONLY terminal task.status finishes a turn; delta.message_done fires after prelude commentary!
            if (ev.kind === "status" && TERMINAL_STATUS.has(ev.status || "")) {
              completedEvent = true;
            } else if (ev.kind === "files" && Array.isArray(ev.files)) {
              for (const f of ev.files) if (!eventFiles.some((x) => x.path === f.path)) eventFiles.push(f);
            }
          }
        } catch {
          try {
            ch = await this.ensureConnected(row, { headless });
          } catch {}
        }

        const shouldReadHist = completedEvent || mediaWaitSince !== null || lastDone !== null || sessionDoneSince !== null || Date.now() - lastHistAt >= 6_000;
        if (!shouldReadHist) continue;
        lastHistAt = Date.now();

        const hr = await ch.page.evaluate((sid) => globalThis.__memuseNoise.history(sid, 200), sessionId).catch(() => null);
        if (hr?.status !== 200 || !hr?.history) continue;

        let matched = resumeOnly
          ? (hr.history.turns.length ? { kind: "found", turn: hr.history.turns[hr.history.turns.length - 1] } : { kind: "missing" })
          : matchTurn(hr.history, sentText, baseline);
        if (matched.kind !== "found" && baseline === null && hr.history.turns.length === 1) {
          matched = { kind: "found", turn: hr.history.turns[0] };
        }
        if (matched.kind !== "found") continue;

        const turn = matched.turn;
        finalTurn = turn;
        mergedFiles = [...turn.files];
        for (const f of eventFiles) if (!mergedFiles.some((x) => x.path === f.path)) mergedFiles.push(f);

        const looksDone = turnLooksDone(turn);
        let sessDone = false;
        if (!looksDone && (mergedFiles.length > 0 || Boolean(turn.assistant?.text))) {
          const sr = await ch.page.evaluate(() => globalThis.__memuseNoise.sessions(50)).catch(() => null);
          const hit = sr?.sessions?.find((x) => x.id === sessionId) || null;
          sessDone = sessionSaysDone(hit, turn, mergedFiles.length);
        }

        let sessDoneStable = false;
        if (sessDone) {
          const sig = `${mergedFiles.length}|${turn.assistant?.updatedAtMs ?? 0}|${(turn.assistant?.text || "").length}`;
          if (sessionDoneSince && sessionDoneSince.sig === sig) {
            if (Date.now() - sessionDoneSince.at >= HTTP_STABLE_READ_GAP_MS) sessDoneStable = true;
          } else {
            sessionDoneSince = { sig, at: Date.now() };
          }
        } else {
          sessionDoneSince = null;
        }

        if (looksDone || sessDoneStable) {
          const upd = turn.assistant?.updatedAtMs ?? null;
          const isStable =
            completedEvent ||
            sessDoneStable ||
            (Boolean(turn.status) && TERMINAL_STATUS.has(turn.status)) ||
            (lastDone && lastDone.updated === upd && Date.now() - lastDone.at >= stableGap);
          if (isStable) {
            const needMedia = normKind !== "chat" && turn.status !== "failed" && wantedMedia(normKind, mergedFiles).length === 0;
            if (!needMedia) break;
            mediaWaitSince ??= Date.now();
            const curTxt = turn.assistant?.text || "";
            const clsNow = classifyMuseReply(curTxt);
            const graceBudgetMs =
              normKind === "video" && clsNow !== "quota" && clsNow !== "region" && clsNow !== "refused" && clsNow !== "provider_error" && ASYNC_MEDIA_PROMISE_RE.test(curTxt)
                ? HTTP_ASYNC_VIDEO_PROMISE_GRACE_MS
                : HTTP_MEDIA_GRACE_MS;
            if (Date.now() - mediaWaitSince >= graceBudgetMs) {
              // Muse retries a failed video by itself, which can take over 20 minutes. While it still
              // reports the conversation as running, keep waiting (up to the overall time limit).
              const sr = normKind === "video" ? await ch.page.evaluate(() => globalThis.__memuseNoise.sessions(50)).catch(() => null) : null;
              const st = sr?.sessions?.find((x) => x.id === sessionId)?.status;
              if (st && RUNNING_STATUS.has(st)) {
                sawRunning = true;
              } else if (sawRunning) {
                // It just finished: read the conversation again before deciding.
                sawRunning = false;
                mediaWaitSince = Date.now();
              } else break;
            }
          }
          if (!lastDone || lastDone.updated !== upd) lastDone = { at: Date.now(), updated: upd };
        } else {
          lastDone = null;
        }
      }

      const rawAssistantText = finalTurn?.assistant?.text || "";
      const assistantText = publicMuseText(rawAssistantText);
      const choices = Array.isArray(finalTurn?.choices) ? finalTurn.choices : [];
      const threadUrl = `https://muse.ai/thread/${sessionId}`;
      await this._refreshCookies(ch, row, sessionTag, true).catch(() => {});

      if (normKind === "chat") {
        if (!assistantText && !choices.length) {
          return { status: "failed", errorCode: "EMPTY_RESPONSE", execPath: "http-noise", text: "", threadUrl, conversationId: sessionId, files: [], choices: [] };
        }
        return { status: "succeeded", execPath: "http-noise", text: assistantText, threadUrl, conversationId: sessionId, files: [], choices, jobId };
      }

      const wanted = wantedMedia(normKind, mergedFiles);
      if (!wanted.length) {
        const cls = classifyMuseReply(assistantText);
        if (cls === "quota") {
          this.applySignalSideEffects(row, "quota", assistantText, normKind);
          return { status: "failed", errorCode: "HET_TOKEN_3H", execPath: "http-noise", text: assistantText, threadUrl, conversationId: sessionId, files: [], choices };
        }
        if (cls === "region") {
          this.applySignalSideEffects(row, "region", assistantText, normKind);
          return { status: "failed", errorCode: "REGION_UNSUPPORTED", execPath: "http-noise", text: assistantText, threadUrl, conversationId: sessionId, files: [], choices };
        }
        if (cls === "refused") {
          return { status: "failed", errorCode: "CONTENT_REFUSED", execPath: "http-noise", text: assistantText, threadUrl, conversationId: sessionId, files: [], choices };
        }
        return { status: "failed", errorCode: "PROVIDER_ERROR", execPath: "http-noise", text: assistantText || `Không thấy output ${normKind} qua Direct Noise (${threadUrl})`, threadUrl, conversationId: sessionId, files: [], choices };
      }

      const downloaded = [];
      for (const f of wanted) {
        const got = await this._fetchFileWithRetry(ch, row, f);
        const buf = got.buffer;
        const ext =
          normKind === "video"
            ? (buf.subarray(4, 8).toString("ascii") === "ftyp" ? ".mp4" : ".webm")
            : buf[0] === 0x89
              ? ".png"
              : buf[0] === 0xff && buf[1] === 0xd8
                ? ".jpg"
                : ".webp";
        const mime = ext === ".mp4" ? "video/mp4" : ext === ".webm" ? "video/webm" : ext === ".png" ? "image/png" : ext === ".jpg" ? "image/jpeg" : "image/webp";
        downloaded.push({ buffer: buf, ext, mime, sourceUrl: f.path, workspacePath: f.path });
      }

      return { status: "succeeded", execPath: "http-noise", text: assistantText, threadUrl, conversationId: sessionId, files: downloaded, choices, jobId };
    } finally {
      if (subStreamId !== null && activeCh?.page) {
        await activeCh.page.evaluate((id) => globalThis.__memuseNoise?.unsubscribe(id), subStreamId).catch(() => {});
      }
      release();
    }
  }
}
