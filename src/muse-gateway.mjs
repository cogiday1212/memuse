/**
 * MeMuse Unified OpenAI / Anthropic / Responses / Video / MCP Gateway.
 *
 * Integrates & upgrades:
 * - `czg86389-hub/muse2api` (v1.6.19 & v1.6.20):
 *     * OpenAI `/v1/chat/completions` (sync + SSE stream), `/v1/responses`, Anthropic `/v1/messages`
 *     * OpenAI `/v1/images/generations`, `/v1/images/edits`, `/v1/videos`, `/v1/models`
 *     * 7 MiB FFmpeg pre-compression budget for multi-reference images (prevents Muse 8 MiB rejection)
 *     * `[图1]` / `@Image1` attachment role legend without forcing frame-0 I2V + Direct-Output prompt guard
 *     * Quota exhaustion (`video_daily_budget_exhausted` / 7-day limit) instant failover + LRU fairness
 * - `Muse4AI` (`http://127.0.0.1:47821`) zero-Chrome-bloat bridge + Employee routing (`employee:<handle>`)
 * - `yincongcyincong/MuseBot` model-layer failover to backup OpenAI/Gemini/DeepSeek provider
 */
import { accountForKey } from "./request-guard.mjs";
import childProcess from "node:child_process";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rankMusePoolQuant } from "./quant-risk.mjs";
import { compileXuongShotPrompt } from "./xuong-phim-lane.mjs";
import { MEMUSE_VERSION } from "./version.mjs";
import { failureReason } from "./muse-noise-channel.mjs";

const SAFE_INLINE_REF_BUDGET_BYTES = 7 * 1024 * 1024; // 7 MiB safety margin under Muse 8 MiB limit

export function museSandboxLocator(workspacePath) {
  const p = String(workspacePath ?? "");
  if (!/^\/workspace\/[^\u0000-\u001f?#\\%]+\.mp4$/i.test(p)) return null;
  if (p.slice(1).split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  return `sandbox:/${p}`;
}

export function buildMuseExtendMessage(sourceLocator, mode = "auto", directive = null) {
  const description = mode === "directive" ? String(directive ?? "").trim() : "";
  return `Extend the exact video ${JSON.stringify(sourceLocator)} above by about 10 seconds. Use your available workspace tools (ffmpeg if available) to extract its actual last frame. Use that frame as the first frame of the continuation. Preserve the subject, scene, camera angle, motion and audio; no scene cut. Keep the entire original video unchanged, concatenate the continuation in your workspace and return one cumulative MP4, not only the new segment.${description ? ` Next scene instruction: ${description}` : ""}`;
}

/**
 * Pure-Node binary header parser for MP4 (duration_ms, width, height), PNG, JPEG, and WebP.
 * Never throws; returns `{ width, height, duration_ms }` with nulls for unavailable fields.
 */
export function probeMediaBuffer(buf, mime = "") {
  const result = { width: null, height: null, duration_ms: null };
  if (!Buffer.isBuffer(buf) || buf.length < 12) return result;
  const lowMime = String(mime || "").toLowerCase();
  try {
    // --- PNG (`\x89PNG\r\n\x1a\n` + IHDR) ---
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      result.width = buf.readUInt32BE(16);
      result.height = buf.readUInt32BE(20);
      return result;
    }

    // --- WebP (`RIFF....WEBP`) ---
    if (buf.length >= 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X" && buf.length >= 30) {
        result.width = 1 + buf.readUIntLE(24, 3);
        result.height = 1 + buf.readUIntLE(27, 3);
        return result;
      }
      if (chunk === "VP8 " && buf.length >= 30) {
        result.width = buf.readUInt16LE(26) & 0x3fff;
        result.height = buf.readUInt16LE(28) & 0x3fff;
        return result;
      }
      if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
        const b = buf.readUInt32LE(21);
        result.width = (b & 0x3fff) + 1;
        result.height = ((b >> 14) & 0x3fff) + 1;
        return result;
      }
    }

    // --- JPEG (`\xFF\xD8` + SOF0/SOF1/SOF2) ---
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) {
          off += 1;
          continue;
        }
        while (off < buf.length && buf[off] === 0xff) off += 1;
        if (off >= buf.length) break;
        const marker = buf[off++];
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker >= 0xd0 && marker <= 0xd8) continue;
        if (off + 2 > buf.length) break;
        const segLen = buf.readUInt16BE(off);
        if (segLen < 2 || off + segLen > buf.length) break;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          if (off + 7 <= buf.length) {
            result.height = buf.readUInt16BE(off + 3);
            result.width = buf.readUInt16BE(off + 5);
          }
          break;
        }
        off += segLen;
      }
      return result;
    }

    // --- MP4 / ISOBMFF (`moov` -> `mvhd` + `trak` -> `tkhd`) ---
    const isMp4Hint =
      lowMime.includes("mp4") ||
      lowMime.includes("video") ||
      buf.toString("ascii", 4, 8) === "ftyp" ||
      buf.toString("ascii", 4, 8) === "moov" ||
      buf.toString("ascii", 4, 8) === "mdat";
    if (isMp4Hint) {
      const readBoxHeader = (pos, end) => {
        if (pos + 8 > end) return null;
        let size = buf.readUInt32BE(pos);
        const type = buf.toString("ascii", pos + 4, pos + 8);
        let hdrLen = 8;
        if (size === 1) {
          if (pos + 16 > end) return null;
          const big = buf.readBigUInt64BE(pos + 8);
          if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
          size = Number(big);
          hdrLen = 16;
        } else if (size === 0) {
          size = end - pos;
        }
        if (size < hdrLen || pos + size > end) return null;
        return { type, start: pos + hdrLen, end: pos + size, next: pos + size };
      };

      const scanMoov = (moovStart, moovEnd) => {
        let pos = moovStart;
        while (pos < moovEnd) {
          const box = readBoxHeader(pos, moovEnd);
          if (!box) break;
          if (box.type === "mvhd" && box.end - box.start >= 20) {
            const ver = buf[box.start];
            if (ver === 0 && box.end - box.start >= 20) {
              const timescale = buf.readUInt32BE(box.start + 12);
              const duration = buf.readUInt32BE(box.start + 16);
              if (timescale > 0 && duration > 0) {
                result.duration_ms = Math.round((duration / timescale) * 1000);
              }
            } else if (ver === 1 && box.end - box.start >= 32) {
              const timescale = buf.readUInt32BE(box.start + 20);
              const duration = Number(buf.readBigUInt64BE(box.start + 24));
              if (timescale > 0 && duration > 0) {
                result.duration_ms = Math.round((duration / timescale) * 1000);
              }
            }
          } else if (box.type === "trak" && (result.width === null || result.height === null)) {
            let tpos = box.start;
            while (tpos < box.end) {
              const tbox = readBoxHeader(tpos, box.end);
              if (!tbox) break;
              if (tbox.type === "tkhd") {
                const ver = buf[tbox.start];
                const wOff = ver === 1 ? tbox.start + 88 : tbox.start + 76;
                const hOff = ver === 1 ? tbox.start + 92 : tbox.start + 80;
                if (hOff + 4 <= tbox.end) {
                  const w = buf.readUInt32BE(wOff) >>> 16;
                  const h = buf.readUInt32BE(hOff) >>> 16;
                  if (w > 0 && h > 0) {
                    result.width = w;
                    result.height = h;
                    break;
                  }
                }
              }
              tpos = tbox.next;
            }
          }
          pos = box.next;
        }
      };

      let pos = 0;
      while (pos < buf.length) {
        const box = readBoxHeader(pos, buf.length);
        if (!box) break;
        if (box.type === "moov") {
          scanMoov(box.start, box.end);
          break;
        }
        pos = box.next;
      }
    }
  } catch {}
  return result;
}

export function locateFfmpeg() {
  const candidates = [
    process.env.MEMUSE_FFMPEG,
    path.resolve("bin", "ffmpeg.exe"),
    path.resolve("bin", "ffmpeg"),
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
    "ffmpeg",
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === "ffmpeg") {
      try {
        const r = childProcess.spawnSync("ffmpeg", ["-version"], { windowsHide: true, timeout: 2000 });
        if (r.status === 0) return "ffmpeg";
      } catch {}
    } else if (fs.existsSync(c)) {
      return c;
    }
  }
  return null;
}

/**
 * Whether MeMuse may hand work to the Muse4AI app on this PC when it has no ready account of its own.
 * Off unless the owner turns it on in Settings (or sets MEMUSE_MUSE4AI_FALLBACK=1): those jobs spend Muse4AI's accounts.
 */
export function muse4aiFallbackEnabled(memuseDb) {
  const env = process.env.MEMUSE_MUSE4AI_FALLBACK;
  if (env === "1" || env === "0") return env === "1";
  return memuseDb.getSetting("muse4aiFallback", false) === true;
}

const NO_ACCOUNT_MESSAGE = "Chưa có tài khoản Muse sẵn sàng trong MeMuse. Mở trang Tài khoản để đăng nhập tài khoản của bạn.";

/**
 * Auto-discovers local Muse4AI base URL & bearer token from env, MeMuse settings,
 * local Claude/Codex MCP configs, or Muse4AI OAuth token file on the same PC.
 * Keys kept by other apps are only looked up while the fallback is on. Never logs or exposes the raw key.
 */
export function discoverMuse4AIConfig(memuseDb) {
  const saved = memuseDb.getSetting("muse4ai", {}) || {};
  const baseUrl = (
    process.env.MEMUSE_MUSE4AI_URL ||
    saved.baseUrl ||
    "http://127.0.0.1:47821"
  ).replace(/\/+$/, "");

  let apiKey = process.env.MEMUSE_MUSE4AI_KEY || saved.apiKey || "";
  const lookElsewhere = muse4aiFallbackEnabled(memuseDb);

  if (!apiKey && lookElsewhere) {
    // Check local ~/.claude.json for muse4ai MCP Authorization header
    try {
      const claudeJson = path.join(os.homedir(), ".claude.json");
      if (fs.existsSync(claudeJson)) {
        const raw = fs.readFileSync(claudeJson, "utf8");
        const m = raw.match(/Bearer\s+(msk_[A-Za-z0-9_-]+)/i) || raw.match(/"(msk_[A-Za-z0-9_-]+)"/);
        if (m) apiKey = m[1];
      }
    } catch {}
  }

  if (!apiKey && lookElsewhere) {
    // Check local ~/.codex/config.toml
    try {
      const codexToml = path.join(os.homedir(), ".codex", "config.toml");
      if (fs.existsSync(codexToml)) {
        const raw = fs.readFileSync(codexToml, "utf8");
        const m = raw.match(/Bearer\s+(msk_[A-Za-z0-9_-]+)/i) || raw.match(/(msk_[A-Za-z0-9_-]+)/);
        if (m) apiKey = m[1];
      }
    } catch {}
  }

  if (!apiKey && lookElsewhere) {
    // Fallback to standard local Muse4AI OAuth access token if present
    try {
      const oauthFile = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Muse4AI", "oauth-token.json");
      if (fs.existsSync(oauthFile)) {
        const d = JSON.parse(fs.readFileSync(oauthFile, "utf8"));
        if (d.access_token) apiKey = d.access_token;
      }
    } catch {}
  }

  return {
    baseUrl,
    apiKey,
    hasKey: Boolean(apiKey),
    keyPreview: apiKey ? `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}` : null,
  };
}

/**
 * Implements `muse2api` v1.6.20 prompt hardening:
 * 1. Detects `[图1]` / `@Image1` / `@Img1` tags: attaches explicit reference role legend
 *    without forcing frame-0 start so mid-scene product entrances don't conflict with shot-0.
 * 2. Adds Direct-Output Execution Guardrail for image/video tasks so Muse generates directly
 *    instead of pausing to ask editorial confirmation questions.
 */
export function preparePromptWithDirectGuard(prompt, { kind = "chat", referenceCount = 0, directOutput = true } = {}) {
  let out = String(prompt || "").trim();
  const hasExplicitImageTags = /(\[图\d+\]|\[Ảnh\s*\d+\]|@Image\d+|@Img\d+)/i.test(out);

  if (referenceCount > 0 && hasExplicitImageTags) {
    const legend = Array.from({ length: referenceCount }, (_, i) => `@Image${i + 1} = attached reference #${i + 1}`).join("; ");
    out = `[Reference Mapping: ${legend}. Follow explicit @Image markers for scene timing; do NOT force @Image1 onto frame 0s unless requested.]\n${out}`;
  }

  if (directOutput && (kind === "image" || kind === "video")) {
    out += "\n\n[Execution Rule: Produce the requested media output directly in this turn. Do not pause to ask editorial confirmation questions before generating.]";
  }
  return out;
}

/**
 * Implements `muse2api` v1.6.19 7 MiB FFmpeg pre-compression budget across multiple reference images.
 */
/** Checks the first bytes: PNG, JPEG, GIF, BMP, WebP, TIFF, WebM/MKV, MP4/MOV/HEIC/AVIF. */
function looksLikeMedia(buf) {
  const hex = buf.subarray(0, 4).toString("hex");
  return /^(?:89504e47|ffd8ff|47494638|424d|49492a00|4d4d002a|1a45dfa3)/.test(hex) ||
    buf.toString("latin1", 8, 12) === "WEBP" || buf.toString("latin1", 4, 8) === "ftyp";
}

const withReason = (err) => ({ ...err, reason: failureReason(err?.code, err?.message) });

export function precompressReferenceImageBuffer(buf, mime = "image/png", perImageMaxBytes = SAFE_INLINE_REF_BUDGET_BYTES) {
  if (!Buffer.isBuffer(buf)) throw new Error("Invalid reference buffer");
  if (buf.length <= perImageMaxBytes && mime !== "image/webp") {
    return { buffer: buf, mime, compressed: false };
  }
  const ffmpeg = locateFfmpeg();
  if (!ffmpeg) {
    if (buf.length > 8 * 1024 * 1024) {
      const err = new Error("Attachment exceeds Muse 8 MiB inline budget and FFmpeg was not found");
      err.code = "MuseAttachmentRejectedError";
      throw err;
    }
    return { buffer: buf, mime, compressed: false };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "memuse-ref-"));
  const inFile = path.join(tmpDir, "in.img");
  const outFile = path.join(tmpDir, "out.jpg");
  try {
    fs.writeFileSync(inFile, buf);
    const r = childProcess.spawnSync(
      ffmpeg,
      [
        "-y",
        "-i",
        inFile,
        "-vf",
        "scale='min(2048,iw)':'min(2048,ih)':force_original_aspect_ratio=decrease",
        "-q:v",
        "3",
        outFile,
      ],
      { windowsHide: true, timeout: 15000 }
    );
    if (r.status === 0 && fs.existsSync(outFile)) {
      const outBuf = fs.readFileSync(outFile);
      return { buffer: outBuf, mime: "image/jpeg", compressed: true, originalBytes: buf.length, compressedBytes: outBuf.length };
    }
    return { buffer: buf, mime, compressed: false };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

const DEFAULT_SAFETY_LIMITS = {
  maxGlobalConcurrent: 5,
  maxPerAccountConcurrent: 1,
  dispatchStaggerMinMs: 1800,
  dispatchStaggerMaxMs: 3400,
  perAccountRestMinMs: 45000,
  perAccountRestMaxMs: 75000,
  perAccountHourlyMediaCap: 6,
  hourlyRestDurationMs: 25 * 60_000,
  maxQueueDepth: 60,
};

function randBetween(minMs, maxMs) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  if (hi <= lo) return lo;
  return Math.floor(lo + Math.random() * (hi - lo + 1));
}

// A caller keeps its share this long after its last job, so a short pause between two clips does not lose it.
const CALLER_ACTIVE_MS = 10 * 60_000;

export class MuseGateway {
  constructor(memuseDb, ragEngine, outputDir = path.resolve("output")) {
    this.memuseDb = memuseDb;
    this.rag = ragEngine;
    this.outputDir = outputDir;
    this.kameleo = null;
    this.telemetry = {}; // alias -> { successes, failures, lastError }
    this.jobWaiters = new Map();
    // Account Safety Governor runtime state
    this._activeRunning = 0;
    this._inFlightAccounts = new Set();
    this._accountRestUntil = new Map();
    this._accountMediaHistory = new Map();
    this._waitQueue = [];
    this.callerStore = new AsyncLocalStorage(); // who sent the current request
    this.ownerStore = new AsyncLocalStorage(); // the key id of the current request; empty for the person at this PC
    this._ownersByAddress = new Map(); // address -> key ids seen from it
    this._callers = new Map(); // caller -> { running, seenAt, startedAt }
    this._staggerChain = Promise.resolve();
    this._initNativeTables();
  }

  getSafetyLimits() {
    const saved = this.memuseDb.getSetting("safety_limits", {}) || {};
    const envMax = Number(process.env.MEMUSE_MAX_CONCURRENT);
    const maxGlobalRaw = saved.maxGlobalConcurrent ?? (Number.isFinite(envMax) && envMax > 0 ? envMax : DEFAULT_SAFETY_LIMITS.maxGlobalConcurrent);
    const maxGlobalConcurrent = Math.max(1, Math.min(12, Math.floor(Number(maxGlobalRaw) || DEFAULT_SAFETY_LIMITS.maxGlobalConcurrent)));
    const maxPerAccountConcurrent = 1; // hard invariant: never run overlapping turns on 1 account
    const dispatchStaggerMinMs = Math.max(0, Math.min(30_000, Number(saved.dispatchStaggerMinMs ?? DEFAULT_SAFETY_LIMITS.dispatchStaggerMinMs)));
    const dispatchStaggerMaxMs = Math.max(dispatchStaggerMinMs, Math.min(60_000, Number(saved.dispatchStaggerMaxMs ?? DEFAULT_SAFETY_LIMITS.dispatchStaggerMaxMs)));
    const perAccountRestMinMs = Math.max(0, Math.min(600_000, Number(saved.perAccountRestMinMs ?? DEFAULT_SAFETY_LIMITS.perAccountRestMinMs)));
    const perAccountRestMaxMs = Math.max(perAccountRestMinMs, Math.min(900_000, Number(saved.perAccountRestMaxMs ?? DEFAULT_SAFETY_LIMITS.perAccountRestMaxMs)));
    const perAccountHourlyMediaCap = Math.max(1, Math.min(60, Math.floor(Number(saved.perAccountHourlyMediaCap ?? DEFAULT_SAFETY_LIMITS.perAccountHourlyMediaCap))));
    const hourlyRestDurationMs = Math.max(60_000, Math.min(3 * 3600_000, Number(saved.hourlyRestDurationMs ?? DEFAULT_SAFETY_LIMITS.hourlyRestDurationMs)));
    const maxQueueDepth = Math.max(5, Math.min(500, Math.floor(Number(saved.maxQueueDepth ?? DEFAULT_SAFETY_LIMITS.maxQueueDepth))));
    return {
      maxGlobalConcurrent,
      maxPerAccountConcurrent,
      dispatchStaggerMinMs,
      dispatchStaggerMaxMs,
      perAccountRestMinMs,
      perAccountRestMaxMs,
      perAccountHourlyMediaCap,
      hourlyRestDurationMs,
      maxQueueDepth,
    };
  }

  updateSafetyLimits(patch = {}) {
    const cur = this.getSafetyLimits();
    const merged = { ...cur };
    if (patch.maxGlobalConcurrent !== undefined) merged.maxGlobalConcurrent = Math.max(1, Math.min(12, Math.floor(Number(patch.maxGlobalConcurrent) || cur.maxGlobalConcurrent)));
    if (patch.dispatchStaggerMinMs !== undefined) merged.dispatchStaggerMinMs = Math.max(0, Math.min(30_000, Number(patch.dispatchStaggerMinMs) || 0));
    if (patch.dispatchStaggerMaxMs !== undefined) merged.dispatchStaggerMaxMs = Math.max(merged.dispatchStaggerMinMs, Math.min(60_000, Number(patch.dispatchStaggerMaxMs) || 0));
    if (patch.perAccountRestMinMs !== undefined) merged.perAccountRestMinMs = Math.max(0, Math.min(600_000, Number(patch.perAccountRestMinMs) || 0));
    if (patch.perAccountRestMaxMs !== undefined) merged.perAccountRestMaxMs = Math.max(merged.perAccountRestMinMs, Math.min(900_000, Number(patch.perAccountRestMaxMs) || 0));
    if (patch.perAccountHourlyMediaCap !== undefined) merged.perAccountHourlyMediaCap = Math.max(1, Math.min(60, Math.floor(Number(patch.perAccountHourlyMediaCap) || cur.perAccountHourlyMediaCap)));
    if (patch.hourlyRestDurationMs !== undefined) merged.hourlyRestDurationMs = Math.max(60_000, Math.min(3 * 3600_000, Number(patch.hourlyRestDurationMs) || cur.hourlyRestDurationMs));
    if (patch.maxQueueDepth !== undefined) merged.maxQueueDepth = Math.max(5, Math.min(500, Math.floor(Number(patch.maxQueueDepth) || cur.maxQueueDepth)));
    merged.maxPerAccountConcurrent = 1;
    this.memuseDb.setSetting("safety_limits", merged);
    this._pumpWaitQueue();
    return this.getSafetyGovernorStatus();
  }

  _isAccountResting(aliasLc, totalReadyCount, nowMs = Date.now()) {
    if (totalReadyCount <= 1) return { resting: false, reason: "", untilMs: 0 };
    const limits = this.getSafetyLimits();
    const rawHist = this._accountMediaHistory.get(aliasLc);
    if (rawHist && rawHist.length) {
      const cutoff = nowMs - 3600_000;
      const pruned = rawHist.filter((t) => t > cutoff);
      this._accountMediaHistory.set(aliasLc, pruned);
      if (pruned.length >= limits.perAccountHourlyMediaCap) {
        const untilMs = Math.max(this._accountRestUntil.get(aliasLc) || 0, nowMs + Math.min(limits.hourlyRestDurationMs, Math.max(60_000, pruned[0] + 3600_000 - nowMs)));
        this._accountRestUntil.set(aliasLc, untilMs);
        return { resting: true, reason: "hourly_soft_cap_rest", untilMs };
      }
    }
    const ru = this._accountRestUntil.get(aliasLc) || 0;
    if (ru > nowMs) return { resting: true, reason: "post_job_rest", untilMs: ru };
    return { resting: false, reason: "", untilMs: 0 };
  }

  _callerSummary(limits) {
    const { each } = this._callerShare(limits);
    return [...this._callers].map(([name, c]) => ({
      name,
      running: c.running,
      waiting: this._waitQueue.filter((w) => w.caller === name).length,
      share: Math.min(each, limits.maxGlobalConcurrent),
    }));
  }

  /** How many accounts can take a video now, how many wait for their quota, and when the next one is due. */
  _videoCapacity(ready = this.kameleo ? this.kameleo.listReadyProfiles() : []) {
    const nowMs = Date.now();
    const cooling = (this.kameleo ? this.kameleo.listProfiles() : []).filter((p) => p.museReady && Number(p.cooldownUntil || 0) >= nowMs).map((p) => Number(p.cooldownUntil));
    return {
      video_accounts_ready: ready.length,
      video_accounts_cooling: cooling.length,
      video_next_ready_at: ready.length || !cooling.length ? null : new Date(cooling.reduce((a, b) => Math.min(a, b))).toISOString(),
    };
  }

  getSafetyGovernorStatus() {
    const limits = this.getSafetyLimits();
    const nowMs = Date.now();
    const ready = this.kameleo ? this.kameleo.listReadyProfiles() : [];
    let restingCount = 0;
    let hourlyCappedCount = 0;
    for (const a of ready) {
      const r = this._isAccountResting(String(a.alias || "").toLowerCase(), ready.length, nowMs);
      if (r.resting) {
        restingCount += 1;
        if (r.reason === "hourly_soft_cap_rest") hourlyCappedCount += 1;
      }
    }
    return {
      ok: true,
      max_global_concurrent: limits.maxGlobalConcurrent,
      max_per_account_concurrent: limits.maxPerAccountConcurrent,
      draining: Boolean(this.draining),
      active_running: this._activeRunning,
      available_slots: Math.max(0, limits.maxGlobalConcurrent - this._activeRunning - this._waitQueue.length),
      waiting_queue_depth: this._waitQueue.length,
      callers: this._callerSummary(limits),
      max_queue_depth: limits.maxQueueDepth,
      in_flight_accounts: Array.from(this._inFlightAccounts),
      resting_accounts: restingCount,
      ...this._videoCapacity(ready),
      hourly_soft_capped_accounts: hourlyCappedCount,
      limits,
    };
  }

  _caller(name) {
    if (!this._callers.has(name)) this._callers.set(name, { running: 0, seenAt: 0, startedAt: 0 });
    return this._callers.get(name);
  }

  /**
   * How many jobs each caller may run at once. The limit is split evenly between the callers using MeMuse now:
   * with a job running or waiting, or active in the last CALLER_ACTIVE_MS. A caller alone gets everything.
   */
  _callerShare(limits) {
    const now = Date.now();
    const waiting = new Set(this._waitQueue.map((w) => w.caller));
    for (const [name, c] of this._callers) {
      if (!c.running && !waiting.has(name) && now - c.seenAt > CALLER_ACTIVE_MS) this._callers.delete(name);
    }
    const active = Math.max(1, this._callers.size);
    return { active, each: Math.max(1, Math.ceil(limits.maxGlobalConcurrent / active)) };
  }

  /** Next job to start: one already sent to Muse first, then the caller with the fewest running, then the longest idle. */
  _nextWaiting(skip, share) {
    let best = null;
    for (const w of this._waitQueue) {
      if (skip.has(w)) continue;
      if (w.resume) return w;
      const c = this._caller(w.caller);
      if (c.running >= share.each) continue;
      const b = best && this._caller(best.caller);
      if (!best || c.running < b.running || (c.running === b.running && c.startedAt < b.startedAt)) best = w;
    }
    return best;
  }

  _pumpWaitQueue() {
    const limits = this.getSafetyLimits();
    for (const w of [...this._waitQueue]) {
      if (!w.checkCancelled?.()) continue;
      this._waitQueue.splice(this._waitQueue.indexOf(w), 1);
      w.resolve({ cancelled: true });
    }
    const skip = new Set();
    for (;;) {
      const entry = this._nextWaiting(skip, this._callerShare(limits));
      if (!entry) break;
      skip.add(entry);
      const leaveQueue = () => this._waitQueue.splice(this._waitQueue.indexOf(entry), 1);
      // Draining before a restart: running jobs finish, queued ones start again after it.
      if (this.draining || this._activeRunning >= limits.maxGlobalConcurrent) break;

      const ready = this.kameleo ? this.kameleo.listReadyProfiles({ kind: entry.kind }) : [];
      if (!ready.length) {
        // Every account is out of video quota for a while: say so now instead of holding the job for hours.
        const error = entry.kind === "video" && !entry.resume ? this._noReadyAccountError("auto") : null;
        if (error?.retryAfterSec > 600) {
          leaveQueue();
          entry.resolve({ cancelled: false, unavailable: true, alias: entry.preferredAlias, error });
        }
        continue;
      }

      let chosen = null;
      const pref = entry.preferredAlias;
      if (entry.lockAccount && pref && pref !== "auto") {
        const prefLc = pref.toLowerCase();
        if (!this._inFlightAccounts.has(prefLc)) {
          chosen = ready.find((p) => p.alias.toLowerCase() === prefLc || p.email?.toLowerCase() === prefLc) || null;
          if (!chosen) {
            leaveQueue();
            entry.resolve({ cancelled: false, unavailable: true, alias: pref });
            continue;
          }
        }
      } else {
        if (pref && pref !== "auto") {
          const prefLc = pref.toLowerCase();
          if (!this._inFlightAccounts.has(prefLc)) {
            const exact = ready.find((p) => p.alias.toLowerCase() === prefLc || p.email?.toLowerCase() === prefLc) || null;
            if (exact && !this._isAccountResting(exact.alias.toLowerCase(), ready.length).resting) {
              chosen = exact;
            }
          }
        }
        if (!chosen) {
          chosen = this._pickLocalReadyAccount("auto", { peekOnly: true, kind: entry.kind });
        }
      }

      if (!chosen) continue;

      leaveQueue();
      const callerState = this._caller(entry.caller);
      callerState.running += 1;
      callerState.startedAt = Date.now();
      const leasedAlias = chosen.alias;
      const leasedLc = leasedAlias.toLowerCase();
      this._activeRunning += 1;
      this._inFlightAccounts.add(leasedLc);
      try {
        if (chosen.id) {
          this.memuseDb.db.prepare("UPDATE kameleo_profiles SET last_used_at = ? WHERE id = ?").run(Date.now(), chosen.id);
        }
      } catch {}

      const hadConcurrentPeers = this._activeRunning > 1;
      const staggerDelayMs = hadConcurrentPeers ? randBetween(limits.dispatchStaggerMinMs, limits.dispatchStaggerMaxMs) : 0;
      const startGate =
        staggerDelayMs > 0
          ? (this._staggerChain = this._staggerChain.catch(() => {}).then(() => new Promise((r) => setTimeout(r, staggerDelayMs))))
          : Promise.resolve();

      let currentAliasLc = leasedLc;
      let released = false;
      const swapAccount = (nextAlias) => {
        if (!nextAlias) return;
        const nextLc = String(nextAlias).toLowerCase();
        if (nextLc === currentAliasLc) return;
        this._inFlightAccounts.delete(currentAliasLc);
        currentAliasLc = nextLc;
        this._inFlightAccounts.add(currentAliasLc);
      };
      const release = (completedOk = false) => {
        if (released) return;
        released = true;
        callerState.running = Math.max(0, callerState.running - 1);
        callerState.seenAt = Date.now();
        this._inFlightAccounts.delete(currentAliasLc);
        this._activeRunning = Math.max(0, this._activeRunning - 1);
        const curLimits = this.getSafetyLimits();
        const readyNow = this.kameleo ? this.kameleo.listReadyProfiles({ kind: entry.kind }).length : 0;
        const nowDone = Date.now();
        if (completedOk && (entry.kind === "video" || entry.kind === "image")) {
          const hist = this._accountMediaHistory.get(currentAliasLc) || [];
          const pruned = hist.filter((t) => t > nowDone - 3600_000);
          pruned.push(nowDone);
          this._accountMediaHistory.set(currentAliasLc, pruned);
        }
        if (readyNow > 1) {
          const restMs = randBetween(curLimits.perAccountRestMinMs, curLimits.perAccountRestMaxMs);
          if (restMs > 0) {
            this._accountRestUntil.set(currentAliasLc, Math.max(this._accountRestUntil.get(currentAliasLc) || 0, nowDone + restMs));
            const wake = setTimeout(() => this._pumpWaitQueue(), restMs + 50);
            wake.unref?.();
          }
        }
        this._pumpWaitQueue();
      };

      entry.resolve({ cancelled: false, alias: leasedAlias, proxyKey: chosen.proxyKey || "", startGate, swapAccount, release });
    }
  }

  _acquireGovernorLease({ jobId, kind = "video", preferredAlias = "auto", lockAccount = false, checkCancelled = null, caller = "", resume = false }) {
    return new Promise((resolve) => {
      const from = caller || this.callerStore.getStore() || "Máy này";
      this._caller(from).seenAt = Date.now();
      this._waitQueue.push({ jobId, kind, preferredAlias, lockAccount, checkCancelled, caller: from, resume, resolve });
      this._pumpWaitQueue();
    });
  }

  setKameleoBridge(kameleoBridge, outputDir = null) {
    this.kameleo = kameleoBridge;
    if (outputDir) this.outputDir = outputDir;
  }

  _initNativeTables() {
    this.memuseDb.db.exec(`
      CREATE TABLE IF NOT EXISTS muse_references (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS muse_jobs (
        id TEXT PRIMARY KEY,
        request_id TEXT,
        kind TEXT NOT NULL,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        account TEXT,
        conversation_id TEXT,
        thread_url TEXT,
        reference_ids_json TEXT NOT NULL DEFAULT '[]',
        result_text TEXT,
        outputs_json TEXT NOT NULL DEFAULT '[]',
        error_json TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_muse_jobs_req ON muse_jobs(request_id);
      CREATE INDEX IF NOT EXISTS idx_muse_jobs_status ON muse_jobs(status);
      CREATE INDEX IF NOT EXISTS idx_muse_jobs_created ON muse_jobs(created_at, id);

      CREATE TABLE IF NOT EXISTS muse_assets (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        file_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS muse_extend_chains (
        id TEXT PRIMARY KEY,
        request_id TEXT,
        base_asset_id TEXT NOT NULL,
        account TEXT,
        conversation_id TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        stop_reason TEXT,
        target_seconds INTEGER NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        latest_output_json TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_muse_ext_req ON muse_extend_chains(request_id);
    `);

    for (const colSql of [
      "ALTER TABLE muse_jobs ADD COLUMN started_at TEXT;",
      "ALTER TABLE muse_jobs ADD COLUMN choices_json TEXT;",
      "ALTER TABLE muse_jobs ADD COLUMN caller TEXT;",
      "ALTER TABLE muse_jobs ADD COLUMN owner TEXT;",
      "ALTER TABLE muse_extend_chains ADD COLUMN owner TEXT;",
      "ALTER TABLE muse_references ADD COLUMN owner TEXT;",
      "ALTER TABLE muse_assets ADD COLUMN sha256 TEXT;",
      "ALTER TABLE muse_assets ADD COLUMN source_locator TEXT;",
      "ALTER TABLE muse_assets ADD COLUMN trashed_at TEXT;",
    ]) {
      try {
        this.memuseDb.db.exec(colSql);
      } catch {}
    }
    // Jobs made before owners were recorded: take the key from "key name · address" when only one key has that name.
    try {
      this.memuseDb.db.exec(`UPDATE muse_jobs SET owner = (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(t.id) END FROM link_tokens t
        WHERE substr(muse_jobs.caller, 1, length(t.name) + 3) = t.name || ' · ') WHERE owner IS NULL AND caller LIKE '% · %'`);
    } catch {}
  }

  /** Each key reaches only its own jobs, files and extend chains. No key (the person at this PC, internal work) reaches all. */
  _mine(row) {
    const owner = this.ownerStore.getStore();
    return Boolean(row) && (!owner || row.owner === owner);
  }

  _assetOwner(asset) {
    const db = this.memuseDb.db;
    return (db.prepare("SELECT owner FROM muse_jobs WHERE id = ?").get(asset.job_id) || db.prepare("SELECT owner FROM muse_extend_chains WHERE id = ?").get(asset.job_id))?.owner || null;
  }

  _myAsset(assetId) {
    const asset = this.memuseDb.db.prepare("SELECT * FROM muse_assets WHERE id = ?").get(assetId) || null;
    return asset && this._mine({ owner: this._assetOwner(asset) }) ? asset : null;
  }

  /** For files reached by path: a video or image of another key counts as not found. */
  mayReadFile(filePath) {
    const id = String(filePath || "").match(/mass_[0-9a-f]{12}/i)?.[0];
    if (!this.ownerStore.getStore()) return true;
    return id ? Boolean(this._myAsset(id)) : !/\.m3u8$/i.test(String(filePath)); // a playlist names everybody's files
  }

  /** Download links work without a key, but not for an address that uses a key of its own and asks for another key's file. */
  mayDownloadWithoutKey(asset, address) {
    const seen = this._ownersByAddress.get(address);
    return !seen || seen.has(this._assetOwner(asset));
  }

  _notifyJobWaiters(jobId) {
    const set = this.jobWaiters.get(jobId);
    if (!set) return;
    for (const resolve of set) {
      try {
        resolve();
      } catch {}
    }
    this.jobWaiters.delete(jobId);
  }

  _formatNativeJob(row) {
    if (!row) return null;
    const isTerminal = ["succeeded", "failed", "cancelled", "needs_review"].includes(row.status);
    const createdMs = Date.parse(row.created_at || "");
    const startedMs = row.started_at ? Date.parse(row.started_at) : NaN;
    const updatedMs = Date.parse(row.updated_at || "");
    const queuedMs = Number.isFinite(createdMs) && Number.isFinite(startedMs) ? Math.max(0, startedMs - createdMs) : null;
    const generationMs = isTerminal && Number.isFinite(startedMs) && Number.isFinite(updatedMs) ? Math.max(0, updatedMs - startedMs) : null;
    const choices = row.choices_json ? (() => { try { const v = JSON.parse(row.choices_json); return Array.isArray(v) ? v : []; } catch { return []; } })() : [];
    const result = (row.result_text || choices.length)
      ? { text: row.result_text || "", ...(choices.length ? { choices } : {}) }
      : null;
    return {
      id: row.id,
      request_id: row.request_id || null,
      kind: row.kind,
      status: row.status,
      account: row.account || null,
      conversation_id: row.conversation_id || null,
      thread_url: row.thread_url || null,
      result,
      outputs: JSON.parse(row.outputs_json || "[]"),
      error: row.error_json ? withReason(JSON.parse(row.error_json)) : null,
      version: Number(row.version || 1),
      created_at: row.created_at,
      started_at: row.started_at || null,
      updated_at: row.updated_at,
      completed_at: isTerminal ? row.updated_at : null,
      queued_ms: queuedMs,
      generation_ms: generationMs,
    };
  }

  _formatExtendChain(row) {
    if (!row) return null;
    return {
      id: row.id,
      request_id: row.request_id || null,
      base_asset_id: row.base_asset_id,
      account: row.account || null,
      conversation_id: row.conversation_id || null,
      status: row.status,
      stop_reason: row.stop_reason || null,
      target_seconds: Number(row.target_seconds || 15),
      steps: JSON.parse(row.steps_json || "[]"),
      latest_output: row.latest_output_json ? JSON.parse(row.latest_output_json) : null,
      version: Number(row.version || 1),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  listAccounts() {
    const local = this.kameleo ? this.kameleo.listProfiles() : [];
    const snap = this.readExternalAccountsSnapshot ? null : this.memuseDb.readMuse4AISnapshot();
    const nowMs = Date.now();
    const activeByAcct = new Map();
    try {
      const jobCounts = this.memuseDb.db
        .prepare(
          "SELECT LOWER(account) AS acct, COUNT(*) AS cnt FROM muse_jobs WHERE status IN ('queued', 'running') AND account IS NOT NULL GROUP BY LOWER(account)"
        )
        .all();
      for (const r of jobCounts) {
        if (r.acct) activeByAcct.set(r.acct, (activeByAcct.get(r.acct) || 0) + Number(r.cnt || 0));
      }
      const extCounts = this.memuseDb.db
        .prepare(
          "SELECT LOWER(account) AS acct, COUNT(*) AS cnt FROM muse_extend_chains WHERE status = 'running' AND account IS NOT NULL GROUP BY LOWER(account)"
        )
        .all();
      for (const r of extCounts) {
        if (r.acct) activeByAcct.set(r.acct, (activeByAcct.get(r.acct) || 0) + Number(r.cnt || 0));
      }
    } catch {}

    const limits = this.getSafetyLimits();
    const openSlots = Math.max(0, limits.maxGlobalConcurrent - this._activeRunning - this._waitQueue.length);
    const readyCountForRest = local.filter((a) => {
      const isCool = Boolean(a.cooldownUntil && Number(a.cooldownUntil) > nowMs);
      const nUsable = this.kameleo?.noiseManager ? this.kameleo.noiseManager.usable(a.alias) !== false : true;
      return Boolean(a.museReady && !isCool && nUsable);
    }).length;

    const noteRank = (p) => {
      const n = String(p?.notes || "");
      if (/^HET_TOKEN_3H\b/i.test(n)) return 2;
      if (/^VM_RETRY_COOLDOWN_10M\b/i.test(n)) return 1;
      return 0;
    };

    const freeRestedCandidates = local
      .filter((a) => {
        const aliasLc = String(a.alias || "").toLowerCase();
        const isCool = Boolean(a.cooldownUntil && Number(a.cooldownUntil) > nowMs);
        const nUsable = this.kameleo?.noiseManager ? this.kameleo.noiseManager.usable(a.alias) !== false : true;
        if (!a.museReady || isCool || !nUsable) return false;
        if (this._inFlightAccounts.has(aliasLc) || (activeByAcct.get(aliasLc) || 0) > 0) return false;
        return !this._isAccountResting(aliasLc, readyCountForRest, nowMs).resting;
      })
      .sort(
        (a, b) =>
          noteRank(a) - noteRank(b) ||
          (a.failCount || 0) - (b.failCount || 0) ||
          Number(a.lastUsedAt || 0) - Number(b.lastUsedAt || 0) ||
          (a.todayCount || 0) - (b.todayCount || 0)
      );
    const activeWindowSet = new Set(freeRestedCandidates.slice(0, openSlots).map((a) => String(a.alias || "").toLowerCase()));

    const mapped = local.map((a) => {
      const aliasLc = String(a.alias || "").toLowerCase();
      const runningHttp = activeByAcct.get(aliasLc) || 0;
      const isInFlight = this._inFlightAccounts.has(aliasLc);
      const isCooling = Boolean(a.cooldownUntil && Number(a.cooldownUntil) > nowMs);
      const noiseUsable = this.kameleo?.noiseManager ? this.kameleo.noiseManager.usable(a.alias) !== false : true;
      const isReady = Boolean(a.museReady && !isCooling && noiseUsable);
      const restInfo = isReady ? this._isAccountResting(aliasLc, readyCountForRest, nowMs) : { resting: false, reason: "" };
      const group = !a.museReady
        ? "needs_login"
        : isCooling
          ? "cooldown"
          : !noiseUsable
            ? "offline"
            : isInFlight || runningHttp > 0
              ? "busy"
              : "ready";
      const weeklyHit = isCooling && /HET_TOKEN_3H|7\s*day|weekly|quota/i.test(String(a.notes || ""));
      const resetIso = isCooling ? new Date(Number(a.cooldownUntil)).toISOString() : null;
      let execution;
      if (!isReady) {
        execution = {
          http_state: isCooling ? "degraded" : "down",
          running_http: runningHttp,
          actual_running_http: runningHttp,
          running_ui: 0,
          reason: isCooling ? "cooldown" : !noiseUsable ? "noise_down" : "needs_login",
        };
      } else if (isInFlight || runningHttp > 0) {
        execution = {
          http_state: "ok",
          running_http: Math.max(2, runningHttp),
          actual_running_http: Math.max(1, runningHttp),
          running_ui: 0,
          reason: "in_flight_locked",
        };
      } else if (restInfo.resting) {
        execution = {
          http_state: "degraded",
          running_http: 0,
          actual_running_http: 0,
          running_ui: 0,
          reason: restInfo.reason,
        };
      } else if (!activeWindowSet.has(aliasLc)) {
        execution = {
          http_state: "ok",
          running_http: 2,
          actual_running_http: 0,
          running_ui: 0,
          reason: "safety_governor_standby",
        };
      } else {
        execution = {
          http_state: "ok",
          running_http: 0,
          actual_running_http: 0,
          running_ui: 0,
          reason: "",
        };
      }
      return {
        id: a.id,
        alias: a.alias,
        email: a.email || "",
        country: a.country || "US",
        proxy_key: a.proxyKey,
        session_tag: a.sessionTag,
        proxy_session_user: a.sessionProxyUser || null,
        state: a.state,
        group,
        ready: isReady,
        execution,
        quota: {
          weekly_used_percent: weeklyHit ? 100 : 0,
          weekly_resets_at: resetIso,
          weekly_resets_label: resetIso || "active",
          additional_remaining_label: "4B NW",
        },
        proxy_port: a.proxyPort || null,
        exit_ip_masked: a.exitIpMasked || null,
        today_count: Number(a.todayCount || 0),
        cooldown_until: a.cooldownUntil || null,
        has_cookies: Boolean(a.hasCookies),
        has_team_bundle: Boolean(a.hasTeamBundle),
        source: a.source || "kameleo",
        notes: a.notes || "",
        updated_at: a.updatedAt,
      };
    });

    const usableList = mapped.filter((m) => m.group === "ready" || m.group === "busy");
    const busyCount = mapped.filter((m) => m.group === "busy").length;
    const uniqueProxyPorts = new Set(usableList.map((a) => a.proxy_key).filter(Boolean)).size;
    const uniqueSessionUsers = new Set(usableList.map((a) => a.proxy_session_user).filter(Boolean)).size;
    const uniqueExitIps = new Set(usableList.map((a) => a.exit_ip_masked).filter(Boolean)).size;
    return {
      ok: true,
      engine: "memuse-native",
      total: mapped.length,
      ready: usableList.length,
      busy: busyCount,
      unique_proxy_ports: uniqueProxyPorts,
      unique_session_users: uniqueSessionUsers,
      unique_exit_ips: uniqueExitIps,
      accounts: mapped,
      external_muse4ai_ready: snap?.summary?.readyAccounts ?? 0,
    };
  }

  async getNativeStatus() {
    const accInfo = this.listAccounts();
    const unfinished = this.memuseDb.db
      .prepare("SELECT * FROM muse_jobs WHERE status IN ('queued', 'running') ORDER BY created_at DESC")
      .all()
      .filter((r) => this._mine(r))
      .slice(0, 30)
      .map((r) => this._formatNativeJob(r));
    const extHealth = await this.checkMuse4AIHealth();
    const proxySum = this.kameleo?.proxyPool?.getSummary ? this.kameleo.proxyPool.getSummary() : { totalPorts: 0, healthyPorts: 0 };
    const govStatus = this.getSafetyGovernorStatus();
    return {
      ok: true,
      service: "memuse",
      version: MEMUSE_VERSION,
      engine: accInfo.ready > 0 ? "memuse-native" : extHealth.online ? "muse4ai-bridge" : "memuse-native",
      proxy_gateway: {
        mode: proxySum.totalPorts > 0 ? "multi-proxy (<=3/port or sticky session)" : "direct / system VPN",
        total_ports: proxySum.totalPorts,
        healthy_ports: proxySum.healthyPorts,
      },
      capabilities: {
        "muse.image": true,
        "muse.image.edit": true,
        "muse.video": true,
        "muse.video.extend": true,
        "muse.chat": true,
        video_from_text: true,
        video_from_image: true,
        image_from_text: true,
        image_edit: true,
      },
      accounts: {
        total: accInfo.total,
        ready: accInfo.ready,
        busy: accInfo.busy,
        max_concurrent: govStatus.max_global_concurrent,
        available_slots: govStatus.available_slots,
        external_muse4ai_ready: accInfo.external_muse4ai_ready,
        items: this.ownerStore.getStore() ? accInfo.accounts.map(accountForKey) : accInfo.accounts,
      },
      safety_governor: govStatus,
      unfinished_jobs: unfinished,
      direct_noise_bridge: this.kameleo ? this.kameleo.getDirectBridgeStatus() : null,
      muse4ai: extHealth,
    };
  }

  saveReference({ buffer = null, base64 = null, mime = "image/jpeg", filename = "ref.jpg" } = {}) {
    let rawBuf = buffer;
    let detectedMime = mime || "image/jpeg";
    if (!rawBuf && base64) {
      let clean = String(base64).trim();
      const m = clean.match(/^data:([^;]+);base64,(.+)$/i);
      if (m) {
        detectedMime = m[1];
        clean = m[2];
      }
      rawBuf = Buffer.from(clean, "base64");
    }
    if (!Buffer.isBuffer(rawBuf) || !rawBuf.length) {
      throw new Error("Reference buffer empty or invalid");
    }
    if (/^(?:image|video)\//i.test(detectedMime) && !looksLikeMedia(rawBuf)) {
      throw Object.assign(new Error("Reference is not a readable image or video file"), { statusCode: 400, code: "INVALID_REFERENCE" });
    }

    let finalBuf = rawBuf;
    let finalMime = detectedMime;
    let precompressed = false;
    if (!/^video\//i.test(detectedMime)) {
      const pre = precompressReferenceImageBuffer(rawBuf, detectedMime);
      finalBuf = pre.buffer;
      finalMime = pre.mime;
      precompressed = pre.compressed;
    }

    const refId = "ref_" + crypto.randomBytes(6).toString("hex");
    const ext = finalMime.includes("mp4")
      ? ".mp4"
      : finalMime.includes("png")
        ? ".png"
        : finalMime.includes("webp")
          ? ".webp"
          : ".jpg";
    const refsDir = path.join(this.outputDir, "refs");
    fs.mkdirSync(refsDir, { recursive: true });
    const filePath = path.join(refsDir, `${refId}${ext}`);
    fs.writeFileSync(filePath, finalBuf);

    this.memuseDb.db
      .prepare(
        `INSERT INTO muse_references (id, filename, mime, bytes, file_path, created_at, owner)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(refId, String(filename || `ref${ext}`), finalMime, finalBuf.length, filePath, this.memuseDb.now(), this.ownerStore.getStore() || null);

    return {
      reference_id: refId,
      mime: finalMime,
      bytes: finalBuf.length,
      precompressed,
    };
  }

  _resolveReferenceFilePaths(refIds = []) {
    const out = [];
    for (const rid of refIds || []) {
      const refRow = this.memuseDb.db.prepare("SELECT file_path, owner FROM muse_references WHERE id = ?").get(rid);
      if (refRow && (!refRow.owner || this._mine(refRow)) && fs.existsSync(refRow.file_path)) {
        out.push(refRow.file_path);
        continue;
      }
      const assetRow = this._myAsset(rid);
      if (assetRow && fs.existsSync(assetRow.file_path)) {
        out.push(assetRow.file_path);
      }
    }
    return out;
  }

  /** Accounts that are only cooling down must not be reported as "please sign in". */
  _noReadyAccountError(preferred = "auto") {
    const now = Date.now();
    const wanted = String(preferred || "auto").toLowerCase();
    const named = wanted !== "auto";
    const all = this.kameleo ? this.kameleo.listProfiles() : [];
    const pool = named ? all.filter((p) => p.alias?.toLowerCase() === wanted || p.email?.toLowerCase() === wanted) : all;
    const until = pool
      .filter((p) => p.museReady && Number(p.cooldownUntil) > now)
      .map((p) => Number(p.cooldownUntil))
      .sort((a, b) => a - b)[0];
    if (!until) return new Error(NO_ACCOUNT_MESSAGE);
    const minutes = Math.max(1, Math.ceil((until - now) / 60000));
    const err = new Error(
      named
        ? `Tài khoản này đang nghỉ, dùng lại được sau khoảng ${minutes} phút. Chọn Tự động để dùng tài khoản khác.`
        : `Mọi tài khoản đang nghỉ, dùng lại được sau khoảng ${minutes} phút.`
    );
    err.code = "ACCOUNT_COOLDOWN";
    err.statusCode = 429;
    err.retryAfterSec = Math.ceil((until - now) / 1000);
    return err;
  }

  _pickLocalReadyAccount(preferred = "auto", { excludeAliases = new Set(), avoidProxyKeys = new Set(), peekOnly = false, ignoreInFlight = false, kind = "" } = {}) {
    if (!this.kameleo) return null;
    const ready = this.kameleo.listReadyProfiles({ kind });
    if (!ready.length) return null;
    if (preferred && preferred !== "auto") {
      const exact = ready.find(
        (p) => p.alias.toLowerCase() === String(preferred).toLowerCase() || p.email?.toLowerCase() === String(preferred).toLowerCase()
      );
      if (!exact) return null;
      if (!peekOnly && !ignoreInFlight && this._inFlightAccounts.has(exact.alias.toLowerCase())) return null;
      return exact;
    }
    const available = ready.filter((p) => {
      const lc = p.alias.toLowerCase();
      if (excludeAliases.has(lc)) return false;
      if (!ignoreInFlight && this._inFlightAccounts.has(lc)) return false;
      return true;
    });
    if (!available.length) return null;
    const nowMs = Date.now();
    const inFlightIps = new Set();
    if (!ignoreInFlight && this._inFlightAccounts.size > 0) {
      for (const p of ready) {
        if (p.exitIpMasked && this._inFlightAccounts.has(p.alias.toLowerCase())) {
          inFlightIps.add(p.exitIpMasked);
        }
      }
    }
    const nonCooling = available.filter((p) => !p.cooldownUntil || Number(p.cooldownUntil) < nowMs);
    const coolTierBase = nonCooling.length ? nonCooling : available;
    const rested = coolTierBase.filter((p) => !this._isAccountResting(p.alias.toLowerCase(), ready.length, nowMs).resting);
    const basePool = rested.length ? rested : coolTierBase;
    const distinctIpPool = inFlightIps.size > 0 ? basePool.filter((p) => !p.exitIpMasked || !inFlightIps.has(p.exitIpMasked)) : basePool;
    const ipGuardedBase = distinctIpPool.length ? distinctIpPool : basePool;
    const clean = ipGuardedBase.filter(
      (p) => !avoidProxyKeys.has(p.proxyKey) && (this.kameleo.noiseManager?.usable(p.alias) !== false)
    );
    const pool = clean.length ? clean : ipGuardedBase.filter((p) => !avoidProxyKeys.has(p.proxyKey));
    const finalPool = pool.length ? pool : ipGuardedBase;
    const noteRank = (p) => {
      if (kind === "chat") return 0;
      const n = String(p?.notes || "");
      if (/^HET_TOKEN_3H\b/i.test(n)) return 2;
      if (/^VM_RETRY_COOLDOWN_10M\b/i.test(n)) return 1;
      return 0;
    };
    // Two or more failures in a row: use the other accounts first.
    const failStreak = (p) => ((n) => (n >= 2 ? n : 0))(this.telemetry[p.alias]?.streak || 0);
    const sorted = [...finalPool].sort(
      (a, b) =>
        noteRank(a) - noteRank(b) ||
        failStreak(a) - failStreak(b) ||
        (a.failCount || 0) - (b.failCount || 0) ||
        (!rested.length ? (this._accountRestUntil.get(a.alias.toLowerCase()) || 0) - (this._accountRestUntil.get(b.alias.toLowerCase()) || 0) : 0) ||
        (Number(a.lastUsedAt || 0) - Number(b.lastUsedAt || 0)) ||
        (a.todayCount || 0) - (b.todayCount || 0)
    );
    const chosen = sorted[0];
    if (!peekOnly && chosen?.id) {
      try {
        this.memuseDb.db
          .prepare("UPDATE kameleo_profiles SET last_used_at = ? WHERE id = ?")
          .run(Date.now(), chosen.id);
      } catch {}
    }
    return chosen;
  }

  async _waitLocalMuseJobUntilDone(jobId, maxWaitSec = 180) {
    const deadline = Date.now() + Math.max(5, Number(maxWaitSec) || 180) * 1000;
    let last = null;
    while (Date.now() < deadline) {
      const remSec = Math.max(2, Math.min(45, Math.ceil((deadline - Date.now()) / 1000)));
      last = await this.waitOrGetMuseJob(jobId, remSec);
      if (!last || ["succeeded", "failed", "cancelled", "needs_review"].includes(last.status)) {
        return last;
      }
    }
    return last || (await this.waitOrGetMuseJob(jobId, 0));
  }

  getAssetInfo(assetId) {
    return this._myAsset(assetId);
  }

  listMuseJobs({ status = "", limit = 40, cursor = "" } = {}) {
    return this.listMuseJobsPage({ status, limit, cursor }).jobs;
  }

  listMuseJobsPage({ status = "", limit = 40, cursor = "" } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 40));
    const where = [];
    const params = [];
    const owner = this.ownerStore.getStore();
    if (owner) {
      where.push("owner = ?");
      params.push(owner);
    }
    if (status) {
      where.push("status = ?");
      params.push(status);
    }
    if (cursor) {
      const [cTime, cId] = String(cursor).split("|");
      if (cTime && cId) {
        where.push("(created_at < ? OR (created_at = ? AND id < ?))");
        params.push(cTime, cTime, cId);
      } else {
        where.push("created_at < ?");
        params.push(cursor);
      }
    }
    const sql = `SELECT * FROM muse_jobs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    params.push(cap + 1);
    const rows = this.memuseDb.db.prepare(sql).all(...params);
    const hasMore = rows.length > cap;
    const slice = hasMore ? rows.slice(0, cap) : rows;
    const last = slice[slice.length - 1];
    return {
      jobs: slice.map((r) => this._formatNativeJob(r)),
      next_cursor: hasMore && last ? `${last.created_at}|${last.id}` : null,
    };
  }

  getConversation(conversationId) {
    const cid = String(conversationId || "").trim();
    if (!cid) return null;
    const jobs = this.memuseDb.db
      .prepare("SELECT * FROM muse_jobs WHERE conversation_id = ? ORDER BY created_at ASC")
      .all(cid)
      .filter((r) => this._mine(r))
      .map((r) => this._formatNativeJob(r));
    const chains = this.memuseDb.db
      .prepare("SELECT * FROM muse_extend_chains WHERE conversation_id = ? ORDER BY created_at ASC")
      .all(cid)
      .filter((r) => this._mine(r))
      .map((r) => this._formatExtendChain(r));
    if (!jobs.length && !chains.length) return null;
    const account = jobs.find((j) => j.account)?.account || chains.find((c) => c.account)?.account || null;
    let latestVideo = null;
    for (const j of jobs) {
      for (const o of j.outputs || []) {
        if (o.kind === "video" && o.available !== false) latestVideo = o;
      }
    }
    for (const c of chains) {
      if (c.latest_output && c.latest_output.available !== false) latestVideo = c.latest_output;
    }
    return {
      ok: true,
      conversation_id: cid,
      account,
      job_count: jobs.length,
      chain_count: chains.length,
      latest_video: latestVideo,
      jobs,
      extend_chains: chains,
    };
  }

  async waitOrGetMuseJob(jobId, waitSec = 0, afterVersion = undefined) {
    const getRow = () => this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(jobId);
    let row = getRow();
    if (!this._mine(row)) return null;

    const maxWaitMs = Math.max(0, Math.min(60, Number(waitSec) || 0)) * 1000;
    const deadline = Date.now() + maxWaitMs;

    while (
      maxWaitMs > 0 &&
      Date.now() < deadline &&
      !["succeeded", "failed", "cancelled", "needs_review"].includes(row.status) &&
      (afterVersion === undefined || Number(row.version) <= Number(afterVersion))
    ) {
      const remMs = Math.max(200, Math.min(2500, deadline - Date.now()));
      await new Promise((resolve) => {
        if (!this.jobWaiters.has(jobId)) this.jobWaiters.set(jobId, new Set());
        const set = this.jobWaiters.get(jobId);
        let timer = null;
        const done = () => {
          clearTimeout(timer);
          set.delete(done);
          resolve();
        };
        set.add(done);
        timer = setTimeout(done, remMs);
      });
      row = getRow();
      if (!row) return null;
    }
    return this._formatNativeJob(row);
  }

  cancelMuseJob(jobId) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(jobId);
    if (!this._mine(row)) throw Object.assign(new Error(`Job not found: ${jobId}`), { statusCode: 404 });
    if (["queued", "running"].includes(row.status)) {
      this.memuseDb.db
        .prepare("UPDATE muse_jobs SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ?")
        .run(this.memuseDb.now(), jobId);
      if (row.status === "running" && row.account && row.conversation_id && this.kameleo?.noiseManager?.cancelTurn) {
        void this.kameleo.noiseManager.cancelTurn(row.account, row.conversation_id).catch(() => {});
      }
      this._pumpWaitQueue();
      this._notifyJobWaiters(jobId);
    }
    return this._formatNativeJob(this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(jobId));
  }

  /** Reads the Muse conversation of a failed job again, for a file that came late. Sends nothing to Muse. */
  recheckMuseJob(jobId) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(jobId);
    const refuse = (message, statusCode, code) => Object.assign(new Error(message), { statusCode, code });
    if (!this._mine(row)) throw refuse(`Job not found: ${jobId}`, 404, "JOB_NOT_FOUND");
    if (["queued", "running"].includes(row.status)) return this._formatNativeJob(row);
    if (!["failed", "needs_review"].includes(row.status) || !row.conversation_id || !row.account) {
      throw refuse("Only a failed job that reached Muse can be checked again", 409, "NOTHING_TO_RECHECK");
    }
    if (!this._pickLocalReadyAccount(row.account, { peekOnly: true, ignoreInFlight: true, kind: row.kind })) {
      throw refuse(`Account ${row.account} is resting or signed out; try again later`, 409, "ACCOUNT_NO_LONGER_READY");
    }
    this.memuseDb.db
      .prepare("UPDATE muse_jobs SET status = 'running', error_json = NULL, version = version + 1, updated_at = ? WHERE id = ?")
      .run(this.memuseDb.now(), jobId);
    this._runNativeJobAsync({
      jobId,
      kind: row.kind,
      prompt: row.prompt,
      accountAlias: row.account,
      allowFailover: false,
      execMode: "http",
      refIds: [],
      conversationId: row.conversation_id,
      resumeOnly: true,
      existingConversationId: row.conversation_id,
      headless: true,
    });
    return this._formatNativeJob(this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(jobId));
  }

  cancelExtendChain(chainId) {
    const row = this.memuseDb.db.prepare("SELECT * FROM muse_extend_chains WHERE id = ?").get(chainId);
    if (!this._mine(row)) throw new Error(`Extend chain not found: ${chainId}`);
    if (row.status === "running") {
      this.memuseDb.db
        .prepare("UPDATE muse_extend_chains SET status = 'cancelled', stop_reason = 'cancelled_by_user', version = version + 1, updated_at = ? WHERE id = ?")
        .run(this.memuseDb.now(), chainId);
      this._notifyJobWaiters(chainId);
    }
    return this._formatExtendChain(this.memuseDb.db.prepare("SELECT * FROM muse_extend_chains WHERE id = ?").get(chainId));
  }

  deleteAssetOutput(assetId) {
    const asset = this._myAsset(assetId);
    if (!asset) {
      const err = new Error(`Asset not found: ${assetId}`);
      err.statusCode = 404;
      throw err;
    }
    if (asset.trashed_at) {
      return { ok: true, asset_id: asset.id, job_id: asset.job_id, trashed: true, already_trashed: true };
    }
    const job = this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(asset.job_id);
    if (job && ["queued", "running"].includes(job.status)) {
      const err = new Error(`Job ${job.id} is still unfinished; cannot delete output`);
      err.statusCode = 409;
      throw err;
    }
    const runningChains = this.memuseDb.db
      .prepare("SELECT id, base_asset_id, steps_json, latest_output_json FROM muse_extend_chains WHERE status = 'running'")
      .all();
    for (const ch of runningChains) {
      if (ch.base_asset_id === assetId || String(ch.steps_json || "").includes(assetId) || String(ch.latest_output_json || "").includes(assetId)) {
        const err = new Error(`Extend chain ${ch.id} is still using asset ${assetId}`);
        err.statusCode = 409;
        throw err;
      }
    }
    const ts = this.memuseDb.now();
    if (asset.file_path && fs.existsSync(asset.file_path)) {
      const trashDir = path.join(this.outputDir, "trash");
      fs.mkdirSync(trashDir, { recursive: true });
      const dest = path.join(trashDir, `${asset.id}_${path.basename(asset.file_path)}`);
      try {
        fs.renameSync(asset.file_path, dest);
      } catch {
        fs.copyFileSync(asset.file_path, dest);
        fs.unlinkSync(asset.file_path);
      }
    }
    this.memuseDb.db.prepare("UPDATE muse_assets SET trashed_at = ? WHERE id = ?").run(ts, asset.id);
    if (job) {
      const outs = JSON.parse(job.outputs_json || "[]").map((o) =>
        o.asset_id === asset.id ? { ...o, available: false, trashed_at: ts } : o
      );
      this.memuseDb.db
        .prepare("UPDATE muse_jobs SET outputs_json = ?, version = version + 1, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(outs), ts, job.id);
      this._notifyJobWaiters(job.id);
    }
    return { ok: true, asset_id: asset.id, job_id: asset.job_id, trashed: true, already_trashed: false };
  }

  resumeInFlightJobsOnBoot() {
    if (!this.kameleo) return { resumed: 0, queuedStarted: 0, markedReview: 0, chainsStopped: 0 };
    const rows = this.memuseDb.db
      .prepare("SELECT * FROM muse_jobs WHERE status IN ('queued', 'running') ORDER BY created_at ASC")
      .all();
    let resumed = 0;
    let queuedStarted = 0;
    let markedReview = 0;
    for (const r of rows) {
      const refIds = JSON.parse(r.reference_ids_json || "[]");
      if (r.status === "queued" && !r.conversation_id) {
        queuedStarted += 1;
        this._runNativeJobAsync({
          jobId: r.id,
          kind: r.kind,
          prompt: r.prompt,
          accountAlias: r.account || this._pickLocalReadyAccount("auto")?.alias || "",
          caller: r.caller || "",
          allowFailover: true,
          execMode: "auto",
          refIds,
          conversationId: null,
          headless: true,
        });
      } else if (r.status === "running" && r.conversation_id && r.account) {
        resumed += 1;
        this._runNativeJobAsync({
          jobId: r.id,
          kind: r.kind,
          prompt: r.prompt,
          accountAlias: r.account,
          caller: r.caller || "",
          allowFailover: false,
          execMode: "http",
          refIds,
          conversationId: r.conversation_id,
          resumeOnly: true,
          existingConversationId: r.conversation_id,
          headless: true,
        });
      } else {
        markedReview += 1;
        this.memuseDb.db
          .prepare("UPDATE muse_jobs SET status = 'needs_review', error_json = ?, version = version + 1, updated_at = ? WHERE id = ?")
          .run(
            JSON.stringify({ code: "BOOT_INTERRUPTED", message: "Server restarted before conversation_id was recorded; manual check required (never resent)." }),
            this.memuseDb.now(),
            r.id
          );
      }
    }
    const chainRes = this.memuseDb.db
      .prepare("UPDATE muse_extend_chains SET status = 'stopped', stop_reason = 'boot_interrupted', version = version + 1, updated_at = ? WHERE status = 'running'")
      .run(this.memuseDb.now());
    const summary = { resumed, queuedStarted, markedReview, chainsStopped: Number(chainRes.changes || 0) };
    this.memuseDb.log("boot", "jobs.reconcile", JSON.stringify(summary));
    return summary;
  }

  async createExtendChainByConversation(conversationId, body = {}, opts = {}) {
    const conv = this.getConversation(conversationId);
    if (!conv?.latest_video?.asset_id) {
      throw new Error(`No extendable video asset found for conversation ${conversationId}`);
    }
    return this.createExtendChain(conv.latest_video.asset_id, body, opts);
  }

  async waitOrGetExtendChain(chainId, waitSec = 0) {
    const getRow = () => this.memuseDb.db.prepare("SELECT * FROM muse_extend_chains WHERE id = ?").get(chainId);
    let row = getRow();
    if (!this._mine(row)) return null;

    const maxWaitMs = Math.max(0, Math.min(60, Number(waitSec) || 0)) * 1000;
    const deadline = Date.now() + maxWaitMs;
    while (
      maxWaitMs > 0 &&
      Date.now() < deadline &&
      row.status === "running"
    ) {
      const remMs = Math.max(200, Math.min(2500, deadline - Date.now()));
      await new Promise((resolve) => {
        if (!this.jobWaiters.has(chainId)) this.jobWaiters.set(chainId, new Set());
        const set = this.jobWaiters.get(chainId);
        let timer = null;
        const done = () => {
          clearTimeout(timer);
          set.delete(done);
          resolve();
        };
        set.add(done);
        timer = setTimeout(done, remMs);
      });
      row = getRow();
      if (!row) return null;
    }
    return this._formatExtendChain(row);
  }

  async createExtendChain(assetId, body = {}, { headerIdempotencyKey = "" } = {}) {
    const reqId = String(body.request_id || body.idempotency_key || headerIdempotencyKey || "").trim();
    if (reqId) {
      const existing = this.memuseDb.db
        .prepare("SELECT * FROM muse_extend_chains WHERE request_id = ?")
        .all(reqId)
        .find((r) => this._mine(r));
      if (existing) {
        return { ok: true, deduped: true, chain: this._formatExtendChain(existing) };
      }
    }

    const asset = this._myAsset(assetId);
    if (!asset) throw new Error(`Asset not found: ${assetId}`);
    if (asset.trashed_at) throw new Error(`Asset is in trash: ${assetId}`);
    if (!fs.existsSync(asset.file_path)) throw new Error(`Asset file missing: ${assetId}`);
    const parentJob = this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(asset.job_id);
    const baseBuf = fs.readFileSync(asset.file_path);
    const baseMeta = probeMediaBuffer(baseBuf, asset.mime);
    const baseDurMs = Number(baseMeta.duration_ms || 0);
    const baseSha256 = asset.sha256 || crypto.createHash("sha256").update(baseBuf).digest("hex");
    const targetSeconds = Math.max(10, Math.min(60, Number(body.target_seconds) || 15));
    const maxSteps = Math.min(
      6,
      Math.max(1, Number(body.times) || Math.ceil(Math.max(5, targetSeconds - baseDurMs / 1000) / 10))
    );
    const mode = body.mode === "directive" || (body.directive && !body.mode) ? "directive" : "auto";
    const directive = String(body.directive || "").trim();
    const baseOutput = {
      asset_id: asset.id,
      kind: "video",
      mime: asset.mime,
      bytes: asset.bytes,
      sha256: baseSha256,
      source_locator: asset.source_locator || null,
      width: baseMeta.width,
      height: baseMeta.height,
      duration_ms: baseMeta.duration_ms,
      conversation_id: parentJob?.conversation_id || null,
      download_url: `/v1/assets/${asset.id}/content`,
      local_path: asset.file_path,
    };

    const chosenAlias = parentJob?.account || this._pickLocalReadyAccount("auto")?.alias || null;
    if (!chosenAlias || !this.kameleo) {
      throw new Error("No ready MeMuse account available to extend video");
    }

    const chainId = "mext_" + crypto.randomBytes(6).toString("hex");
    const ts = this.memuseDb.now();
    this.memuseDb.db
      .prepare(
        `INSERT INTO muse_extend_chains
         (id, request_id, base_asset_id, account, conversation_id, status, stop_reason, target_seconds, steps_json, latest_output_json, version, created_at, updated_at, owner)
         VALUES (?, ?, ?, ?, ?, 'running', NULL, ?, '[]', ?, 1, ?, ?, ?)`
      )
      .run(
        chainId,
        reqId || null,
        asset.id,
        chosenAlias,
        parentJob?.conversation_id || null,
        targetSeconds,
        JSON.stringify(baseOutput),
        ts,
        ts,
        this.ownerStore.getStore() || null
      );

    this._runExtendChainAsync({
      chainId,
      baseOutput,
      accountAlias: chosenAlias,
      conversationId: parentJob?.conversation_id || null,
      targetSeconds,
      maxSteps,
      mode,
      directive,
    });

    const row = this.memuseDb.db.prepare("SELECT * FROM muse_extend_chains WHERE id = ?").get(chainId);
    return { ok: true, chain: this._formatExtendChain(row) };
  }

  _runExtendChainAsync({ chainId, baseOutput, accountAlias, conversationId, targetSeconds, maxSteps, mode = "auto", directive }) {
    (async () => {
      const steps = [];
      let latestOutput = baseOutput;
      let curConvId = conversationId || null;
      let curAlias = accountAlias;
      let bestDurMs = Number(baseOutput.duration_ms || 0);
      let finalStatus = "completed";
      let stopReason = null;

      const isCancelled = () => {
        const cur = this.memuseDb.db.prepare("SELECT status FROM muse_extend_chains WHERE id = ?").get(chainId);
        return !cur || cur.status === "cancelled";
      };

      try {
        for (let step = 1; step <= maxSteps; step++) {
          if (isCancelled()) return;
          if (bestDurMs >= (targetSeconds - 1) * 1000) {
            finalStatus = "completed";
            stopReason = "target_reached";
            break;
          }
          const srcLocator = latestOutput.source_locator || null;
          const promptText = srcLocator && curConvId
            ? buildMuseExtendMessage(srcLocator, mode, directive)
            : preparePromptWithDirectGuard(
                `Extend the attached video seamlessly to ${targetSeconds} seconds.${directive ? " " + directive : ""}`,
                { kind: "video", referenceCount: 1, directOutput: true }
              );
          let execRes;
          let stepLease = null;
          try {
            stepLease = await this._acquireGovernorLease({
              jobId: `${chainId}-s${step}`,
              kind: "video",
              preferredAlias: curAlias,
              lockAccount: Boolean(curConvId),
              checkCancelled: isCancelled,
            });
            if (!stepLease || stepLease.cancelled) return;
            if (stepLease.unavailable) {
              finalStatus = "stopped";
              stopReason = "ACCOUNT_NO_LONGER_READY";
              steps.push({ step, status: "stopped", reason: stopReason });
              break;
            }
            await stepLease.startGate;
            curAlias = stepLease.alias;
            execRes = await this.kameleo.executeNativeMuseJob({
              jobId: `${chainId}-s${step}`,
              kind: "video",
              prompt: promptText,
              accountAlias: curAlias,
              referenceFiles: srcLocator && curConvId ? [] : [latestOutput.local_path],
              conversationId: srcLocator && curConvId ? curConvId : null,
              headless: true,
              execMode: "auto",
              isCancelled,
              precompressImageFn: (buf, mime) => precompressReferenceImageBuffer(buf, mime, 1.8 * 1024 * 1024),
            });
          } catch (stepErr) {
            const alt = this._pickLocalReadyAccount("auto", { excludeAliases: new Set([curAlias.toLowerCase()]) });
            if (!alt || step > 1) throw stepErr;
            curAlias = alt.alias;
            curConvId = null;
            stepLease?.swapAccount(curAlias);
            execRes = await this.kameleo.executeNativeMuseJob({
              jobId: `${chainId}-s${step}-fb`,
              kind: "video",
              prompt: preparePromptWithDirectGuard(
                `Extend the attached video seamlessly to ${targetSeconds} seconds.${directive ? " " + directive : ""}`,
                { kind: "video", referenceCount: 1, directOutput: true }
              ),
              accountAlias: curAlias,
              referenceFiles: [latestOutput.local_path],
              conversationId: null,
              headless: true,
              execMode: "auto",
              isCancelled,
              precompressImageFn: (buf, mime) => precompressReferenceImageBuffer(buf, mime, 1.8 * 1024 * 1024),
            });
          } finally {
            stepLease?.release(execRes?.status === "succeeded");
          }

          if (isCancelled()) return;
          if (execRes?.conversationId) curConvId = execRes.conversationId;
          const prevLocator = latestOutput.source_locator || null;
          const prevSha = latestOutput.sha256 || null;
          const videoFiles = (execRes?.files || []).filter((f) => {
            if (!(String(f.mime || "").startsWith("video/") || f.ext === ".mp4")) return false;
            const loc = museSandboxLocator(f.workspacePath || f.sourceUrl || "");
            if (prevLocator && loc && loc === prevLocator) return false;
            const sha = crypto.createHash("sha256").update(f.buffer).digest("hex");
            if (prevSha && sha === prevSha) return false;
            return true;
          });
          if (execRes?.status !== "succeeded" || !videoFiles.length) {
            finalStatus = "stopped";
            stopReason = execRes?.errorCode || "no_new_video_returned";
            steps.push({ step, status: "stopped", reason: stopReason });
            break;
          }

          const vf = videoFiles[videoFiles.length - 1];
          const meta = probeMediaBuffer(vf.buffer, vf.mime);
          const vfSha = crypto.createHash("sha256").update(vf.buffer).digest("hex");
          const vfLocator = museSandboxLocator(vf.workspacePath || vf.sourceUrl || "");
          const assetsDir = path.join(this.outputDir, "assets");
          fs.mkdirSync(assetsDir, { recursive: true });
          const newAssetId = "mass_" + crypto.randomBytes(6).toString("hex");
          const filePath = path.join(assetsDir, `${newAssetId}${vf.ext}`);
          fs.writeFileSync(filePath, vf.buffer);
          this.memuseDb.db
            .prepare(
              `INSERT INTO muse_assets (id, job_id, kind, mime, bytes, file_path, sha256, source_locator, created_at)
               VALUES (?, ?, 'video', ?, ?, ?, ?, ?, ?)`
            )
            .run(newAssetId, chainId, vf.mime, vf.buffer.length, filePath, vfSha, vfLocator, this.memuseDb.now());

          const outObj = {
            asset_id: newAssetId,
            kind: "video",
            mime: vf.mime,
            bytes: vf.buffer.length,
            sha256: vfSha,
            source_locator: vfLocator,
            width: meta.width,
            height: meta.height,
            duration_ms: meta.duration_ms,
            conversation_id: curConvId,
            download_url: `/v1/assets/${newAssetId}/content`,
            local_path: filePath,
          };
          const newDurMs = Number(meta.duration_ms || 0);
          steps.push({ step, status: "succeeded", asset_id: newAssetId, duration_ms: meta.duration_ms, bytes: vf.buffer.length });

          if (bestDurMs > 0 && newDurMs > 0 && newDurMs - bestDurMs < 1_000) {
            finalStatus = "stopped";
            stopReason = "no_duration_gain";
            break;
          }
          latestOutput = outObj;
          bestDurMs = Math.max(bestDurMs, newDurMs);

          this.memuseDb.db
            .prepare(
              `UPDATE muse_extend_chains
               SET account = ?, conversation_id = COALESCE(?, conversation_id), steps_json = ?, latest_output_json = ?, version = version + 1, updated_at = ?
               WHERE id = ? AND status != 'cancelled'`
            )
            .run(curAlias, curConvId, JSON.stringify(steps), JSON.stringify(latestOutput), this.memuseDb.now(), chainId);
          this._notifyJobWaiters(chainId);

          if (bestDurMs >= (targetSeconds - 1) * 1000) {
            finalStatus = "completed";
            stopReason = "target_reached";
            break;
          }
        }
      } catch (err) {
        finalStatus = "stopped";
        stopReason = String(err.code || err.message || err).slice(0, 180);
      }

      if (isCancelled()) return;
      this.memuseDb.db
        .prepare(
          `UPDATE muse_extend_chains
           SET status = ?, stop_reason = ?, account = ?, conversation_id = COALESCE(?, conversation_id), steps_json = ?, latest_output_json = ?, version = version + 1, updated_at = ?
           WHERE id = ? AND status != 'cancelled'`
        )
        .run(finalStatus, stopReason, curAlias, curConvId, JSON.stringify(steps), JSON.stringify(latestOutput), this.memuseDb.now(), chainId);
      this._notifyJobWaiters(chainId);
    })();
  }

  async createMuseJob(body = {}, { headerIdempotencyKey = "" } = {}) {
    const reqId = String(body.request_id || body.idempotency_key || headerIdempotencyKey || "").trim();
    if (reqId) {
      const existing = this.memuseDb.db
        // repeat > 1 stores the id as "id#1" … "id#4"
        .prepare("SELECT * FROM muse_jobs WHERE request_id IN (?, ?, ?, ?, ?) ORDER BY created_at ASC, request_id ASC")
        .all(reqId, `${reqId}#1`, `${reqId}#2`, `${reqId}#3`, `${reqId}#4`)
        .filter((r) => this._mine(r));
      if (existing.length) {
        return {
          ok: true,
          deduped: true,
          engine: "memuse-native",
          jobs: existing.map((r) => this._formatNativeJob(r)),
        };
      }
    }

    if (body.kind != null && !["image", "video", "chat", "anh"].includes(body.kind)) {
      throw Object.assign(new Error(`Unknown kind "${String(body.kind).slice(0, 40)}". Use video, image or chat.`), { statusCode: 400, code: "INVALID_KIND" });
    }
    if (body.conversation_id && this.ownerStore.getStore()) {
      const used = this.memuseDb.db.prepare("SELECT owner FROM muse_jobs WHERE conversation_id = ?").all(String(body.conversation_id));
      if (used.length && !used.some((r) => this._mine(r))) {
        throw Object.assign(new Error("Conversation not found"), { statusCode: 404, code: "CONVERSATION_NOT_FOUND" });
      }
    }
    const kind = body.kind === "anh" ? "image" : body.kind || "video";
    const repeat = Math.max(1, Math.min(4, Number(body.repeat) || 1));
    let preferredAccount = body.account || "auto";
    if (/^kp_\w+$/.test(preferredAccount)) {
      const byId = this.kameleo?.listProfiles().find((p) => p.id === preferredAccount);
      if (!byId) throw Object.assign(new Error(`No account with id ${preferredAccount}`), { statusCode: 400, code: "ACCOUNT_NOT_FOUND" });
      preferredAccount = byId.alias;
    }
    // account_strict: wait for the named account and never move the job to another one.
    const strictAccount = body.account_strict === true && preferredAccount !== "auto";

    // Handle inline/saved references upfront into local muse_references
    const refIds = [];
    if (Array.isArray(body.reference_ids)) refIds.push(...body.reference_ids);
    if (body.reference_id) refIds.push(body.reference_id);
    if (body.reference_asset_id) refIds.push(body.reference_asset_id);
    if (body.reference_image_base64) {
      const savedRef = this.saveReference({ base64: body.reference_image_base64, filename: "inline_ref.jpg" });
      refIds.push(savedRef.reference_id);
    }
    if (Array.isArray(body.references)) {
      for (let i = 0; i < body.references.length; i++) {
        const savedRef = this.saveReference({ base64: body.references[i], filename: `ref_${i + 1}.jpg` });
        refIds.push(savedRef.reference_id);
      }
    }
    if (Array.isArray(body.attachments)) {
      for (let i = 0; i < body.attachments.length; i++) {
        const a = body.attachments[i];
        if (typeof a === "string" && a.startsWith("ref_")) refIds.push(a);
        else if (a && typeof a === "object" && a.base64) {
          const savedRef = this.saveReference({ base64: a.base64, filename: a.filename || `att_${i + 1}.bin` });
          refIds.push(savedRef.reference_id);
        }
      }
    }

    const rawPrompt = String(body.prompt || "").trim();
    if (!rawPrompt) throw new Error("prompt is required");

    let finalPrompt = rawPrompt;
    if (body.r10) {
      finalPrompt = compileXuongShotPrompt({
        shotId: reqId || "S01",
        kind: kind === "image" ? "anh" : "video",
        promptKf: rawPrompt,
        promptClip: rawPrompt,
        r10: true,
      }).prompt;
    } else if (kind === "image" || kind === "video") {
      finalPrompt = preparePromptWithDirectGuard(rawPrompt, {
        kind,
        referenceCount: refIds.length,
        directOutput: Boolean(body.direct_output),
      });
    }

    const localAcc = this._pickLocalReadyAccount(preferredAccount, { peekOnly: true, ignoreInFlight: true, kind });
    if (!localAcc) {
      // Hand over to Muse4AI only if the owner turned that on (checkMuse4AIHealth reports offline otherwise)
      const extHealth = await this.checkMuse4AIHealth();
      if (extHealth.online && extHealth.hasKey) {
        const extPayload = {
          kind,
          prompt: finalPrompt.slice(0, kind === "chat" ? 32000 : 4000),
          account: preferredAccount,
          ...(body.conversation_id ? { conversation_id: body.conversation_id } : {}),
          ...(refIds.length === 1 ? { reference_id: refIds[0] } : refIds.length > 1 ? { reference_ids: refIds } : {}),
        };
        const sub = await this._museFetch("/v1/jobs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(reqId ? { "Idempotency-Key": reqId } : {}),
          },
          body: JSON.stringify(extPayload),
        });
        if (!sub.ok) throw new Error(sub.data?.detail || `Muse4AI error (${sub.status})`);
        return { ok: true, engine: "muse4ai-bridge", ...sub.data };
      }
      throw this._noReadyAccountError(preferredAccount);
    }

    const missingRefs = refIds.filter((id) => !this._resolveReferenceFilePaths([id]).length);
    if (missingRefs.length) {
      throw Object.assign(new Error(`Reference not found: ${missingRefs.join(", ").slice(0, 200)}. Upload it again with POST /v1/references.`), { statusCode: 400, code: "REFERENCE_NOT_FOUND" });
    }
    const maxPrompt = kind === "chat" ? 32000 : 4000;
    const truncated = finalPrompt.length > maxPrompt;

    const safetyLimits = this.getSafetyLimits();
    if (!body.conversation_id && preferredAccount && preferredAccount !== "auto") {
      const targetLc = String(localAcc.alias || preferredAccount).toLowerCase();
      const targetBusy =
        this._inFlightAccounts.has(targetLc) ||
        this._waitQueue.some((w) => String(w.preferredAlias || "").toLowerCase() === targetLc);
      if (targetBusy && this._activeRunning + this._waitQueue.length >= safetyLimits.maxGlobalConcurrent) {
        throw Object.assign(
          new Error(`Account ${localAcc.alias} is already generating — 1 job/account safety cap`),
          { statusCode: 429, retryAfterSec: 10, code: "ACCOUNT_ALREADY_GENERATING" }
        );
      }
    }
    // The queue is split the same way, so one caller cannot fill it for everybody.
    const me = this.callerStore.getStore() || "Máy này";
    this._caller(me).seenAt = Date.now();
    const mine = this._waitQueue.filter((w) => w.caller === me).length;
    const myDepth = Math.ceil(safetyLimits.maxQueueDepth / this._callerShare(safetyLimits).active);
    if (this._waitQueue.length + repeat > safetyLimits.maxQueueDepth || mine + repeat > myDepth) {
      throw Object.assign(new Error("Safety Governor queue full — back off and retry"), {
        statusCode: 429,
        retryAfterSec: 12,
        code: "SAFETY_QUEUE_FULL",
      });
    }

    const createdJobs = [];
    for (let i = 0; i < repeat; i++) {
      const accPick = i === 0 ? localAcc : (this._pickLocalReadyAccount(preferredAccount, { peekOnly: true, ignoreInFlight: true, kind }) || localAcc);
      const jobId = "mjob_" + crypto.randomBytes(6).toString("hex");
      const ts = this.memuseDb.now();
      this.memuseDb.db
        .prepare(
          `INSERT INTO muse_jobs
           (id, request_id, kind, prompt, status, account, conversation_id, reference_ids_json, version, created_at, updated_at, caller, owner)
           VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, 1, ?, ?, ?, ?)`
        )
        .run(
          jobId,
          reqId ? (repeat > 1 ? `${reqId}#${i + 1}` : reqId) : null,
          kind,
          finalPrompt.slice(0, kind === "chat" ? 32000 : 4000),
          accPick.alias,
          body.conversation_id || null,
          JSON.stringify(refIds),
          ts,
          ts,
          this.callerStore.getStore() || null,
          this.ownerStore.getStore() || null
        );
      createdJobs.push(this._formatNativeJob(this.memuseDb.db.prepare("SELECT * FROM muse_jobs WHERE id = ?").get(jobId)));

      // Fire async native worker cleanly on MeMuse's Kameleo account (Direct Noise first + pre-send/quota failover)
      this._runNativeJobAsync({
        jobId,
        kind,
        prompt: finalPrompt.slice(0, kind === "chat" ? 32000 : 4000),
        accountAlias: accPick.alias,
        initialProxyKey: accPick.proxyKey || "",
        allowFailover: !body.conversation_id && !strictAccount,
        strictAccount,
        execMode: body.exec_mode || "auto",
        refIds,
        conversationId: body.conversation_id || null,
        headless: body.headless !== false,
      });
    }

    return {
      ok: true,
      engine: "memuse-native",
      jobs: createdJobs,
      ...(truncated ? { prompt_truncated: true, warnings: [`Prompt has ${finalPrompt.length} characters; Muse takes ${maxPrompt}, the rest was cut.`] } : {}),
    };
  }

  _runNativeJobAsync({ jobId, kind, prompt, accountAlias, initialProxyKey = "", allowFailover = false, execMode = "auto", refIds, conversationId, caller = "", strictAccount = false, resumeOnly = false, existingConversationId = null, headless }) {
    (async () => {
      const checkCancelled = () => {
        const cur = this.memuseDb.db.prepare("SELECT status FROM muse_jobs WHERE id = ?").get(jobId);
        return !cur || cur.status === "cancelled";
      };
      if (checkCancelled()) return;

      const lease = await this._acquireGovernorLease({
        jobId,
        kind,
        preferredAlias: accountAlias || "auto",
        lockAccount: Boolean(resumeOnly || conversationId || strictAccount),
        checkCancelled,
        caller,
        resume: resumeOnly,
      });
      if (lease.cancelled || checkCancelled()) {
        lease.release?.(false);
        return;
      }
      if (lease.unavailable) {
        this.memuseDb.db
          .prepare("UPDATE muse_jobs SET status = 'failed', error_json = ?, version = version + 1, updated_at = ? WHERE id = ? AND status != 'cancelled'")
          .run(JSON.stringify(lease.error ? { code: lease.error.code, message: lease.error.message } : { code: "ACCOUNT_NO_LONGER_READY", message: `Account ${lease.alias} is no longer ready` }), this.memuseDb.now(), jobId);
        this._notifyJobWaiters(jobId);
        return;
      }

      let curAlias = lease.alias;
      let curProxyKey = lease.proxyKey || initialProxyKey;
      let completedOk = false;

      try {
        await lease.startGate;
        if (checkCancelled()) return;

        const startTs = this.memuseDb.now();
        this.memuseDb.db
          .prepare("UPDATE muse_jobs SET status = 'running', account = ?, started_at = COALESCE(started_at, ?), version = version + 1, updated_at = ? WHERE id = ? AND status IN ('queued', 'running')")
          .run(curAlias, startTs, startTs, jobId);
        this._notifyJobWaiters(jobId);

        const excludeAliases = new Set();
        const avoidProxyKeys = new Set();
        const maxAttempts = allowFailover && !resumeOnly ? 6 : 1;

        const refPaths = resumeOnly ? [] : this._resolveReferenceFilePaths(refIds);
        let execRes = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (checkCancelled()) return;
          if (attempt > 1) {
            excludeAliases.add(curAlias.toLowerCase());
            if (curProxyKey) avoidProxyKeys.add(curProxyKey);
            const alt = this._pickLocalReadyAccount("auto", { excludeAliases, avoidProxyKeys, kind });
            if (!alt) break;
            curAlias = alt.alias;
            curProxyKey = alt.proxyKey || "";
            lease.swapAccount(curAlias);
            this.memuseDb.db
              .prepare("UPDATE muse_jobs SET account = ?, version = version + 1, updated_at = ? WHERE id = ?")
              .run(curAlias, this.memuseDb.now(), jobId);
            this._notifyJobWaiters(jobId);
          }
          try {
            execRes = await this.kameleo.executeNativeMuseJob({
              jobId,
              kind,
              prompt,
              accountAlias: curAlias,
              referenceFiles: refPaths,
              conversationId,
              resumeOnly,
              existingSessionId: existingConversationId,
              headless,
              execMode,
              isCancelled: checkCancelled,
              precompressImageFn: (buf, mime) => precompressReferenceImageBuffer(buf, mime, 1.8 * 1024 * 1024),
              onProgress: ({ threadUrl, conversationId: cid }) => {
                this.memuseDb.db
                  .prepare("UPDATE muse_jobs SET thread_url = ?, conversation_id = COALESCE(?, conversation_id), version = version + 1, updated_at = ? WHERE id = ?")
                  .run(threadUrl || null, cid || null, this.memuseDb.now(), jobId);
                this._notifyJobWaiters(jobId);
              },
            });
            lastErr = null;
            if (execRes?.status === "failed" && ["HET_TOKEN_3H", "REGION_UNSUPPORTED"].includes(execRes?.errorCode) && allowFailover && !resumeOnly && attempt < maxAttempts) {
              this._recordTelemetry(curAlias, false, execRes.errorCode);
              continue;
            }
            break;
          } catch (attemptErr) {
            lastErr = attemptErr;
            this._recordTelemetry(curAlias, false, attemptErr.code || "EXEC_ERROR");
            const canFailover = allowFailover && !resumeOnly && attempt < maxAttempts && (attemptErr?.notStarted === true || attemptErr?.quotaRetryable === true);
            if (!canFailover) throw attemptErr;
          }
        }
        if (lastErr && !execRes) throw lastErr;

        if (checkCancelled()) return;

        const assetsDir = path.join(this.outputDir, "assets");
        fs.mkdirSync(assetsDir, { recursive: true });
        const outputs = [];
        for (const f of execRes.files || []) {
          const meta = probeMediaBuffer(f.buffer, f.mime);
          const assetId = "mass_" + crypto.randomBytes(6).toString("hex");
          const sha256 = crypto.createHash("sha256").update(f.buffer).digest("hex");
          const sourceLocator = museSandboxLocator(f.workspacePath || f.sourceUrl || "");
          const filePath = path.join(assetsDir, `${assetId}${f.ext}`);
          fs.writeFileSync(filePath, f.buffer);
          this.memuseDb.db
            .prepare(
              `INSERT INTO muse_assets (id, job_id, kind, mime, bytes, file_path, sha256, source_locator, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(assetId, jobId, kind === "image" ? "image" : "video", f.mime, f.buffer.length, filePath, sha256, sourceLocator, this.memuseDb.now());
          outputs.push({
            asset_id: assetId,
            kind: kind === "image" ? "image" : "video",
            mime: f.mime,
            bytes: f.buffer.length,
            sha256,
            source_locator: sourceLocator,
            width: meta.width,
            height: meta.height,
            duration_ms: meta.duration_ms,
            conversation_id: execRes.conversationId || null,
            download_url: `/v1/assets/${assetId}/content`,
            local_path: filePath,
            available: true,
          });
        }

        const choices = Array.isArray(execRes.choices) ? execRes.choices : [];
        const errObj = execRes.status === "failed" ? { code: execRes.errorCode || "PROVIDER_ERROR", message: execRes.text || "Failed" } : null;
        this.memuseDb.db
          .prepare(
            `UPDATE muse_jobs
             SET status = ?, thread_url = COALESCE(?, thread_url), conversation_id = COALESCE(?, conversation_id),
                 result_text = ?, choices_json = ?, outputs_json = ?, error_json = ?, version = version + 1, updated_at = ?
             WHERE id = ? AND status != 'cancelled'`
          )
          .run(
            execRes.status,
            execRes.threadUrl || null,
            execRes.conversationId || null,
            execRes.text || null,
            choices.length ? JSON.stringify(choices) : null,
            JSON.stringify(outputs),
            errObj ? JSON.stringify(errObj) : null,
            this.memuseDb.now(),
            jobId
          );
        completedOk = execRes.status === "succeeded";
        if (completedOk && kind !== "chat") {
          try {
            this.memuseDb.db
              .prepare(
                "UPDATE kameleo_profiles SET notes = 'ready_verified', fail_count = 0 WHERE LOWER(alias) = LOWER(?) AND (notes LIKE 'HET_TOKEN_3H%' OR notes LIKE 'VM_RETRY_COOLDOWN_10M%')"
              )
              .run(curAlias);
          } catch {}
        }
        this._recordTelemetry(curAlias, completedOk, execRes.errorCode || null);
      } catch (err) {
        this._recordTelemetry(curAlias, false, err.code || "EXEC_ERROR");
        this.memuseDb.db
          .prepare(
            `UPDATE muse_jobs SET status = 'failed', error_json = ?, version = version + 1, updated_at = ? WHERE id = ? AND status != 'cancelled'`
          )
          .run(JSON.stringify({ code: err.code || "PROVIDER_ERROR", message: String(err.message || err) }), this.memuseDb.now(), jobId);
      } finally {
        lease.release(completedOk);
        this._notifyJobWaiters(jobId);
      }
    })();
  }

  _recordTelemetry(accountAlias, ok, errCode = null) {
    if (!accountAlias || accountAlias === "auto") return;
    const cur = this.telemetry[accountAlias] || { successes: 0, failures: 0, lastError: null };
    if (ok) {
      cur.successes += 1;
      cur.streak = 0;
    } else {
      cur.failures += 1;
      // A refused prompt says nothing about the account.
      if (errCode !== "CONTENT_REFUSED") cur.streak = (cur.streak || 0) + 1;
      cur.lastError = errCode;
    }
    this.telemetry[accountAlias] = cur;
  }

  async checkMuse4AIHealth() {
    if (!muse4aiFallbackEnabled(this.memuseDb)) return { online: false, disabled: true, hasKey: false, keyPreview: null };
    const cfg = discoverMuse4AIConfig(this.memuseDb);
    try {
      const res = await fetch(`${cfg.baseUrl}/v1/health`, {
        signal: AbortSignal.timeout(2500),
      });
      const data = await res.json();
      return { online: res.ok && Boolean(data?.ok), baseUrl: cfg.baseUrl, hasKey: cfg.hasKey, keyPreview: cfg.keyPreview, instance: data?.instance || null };
    } catch (err) {
      return { online: false, baseUrl: cfg.baseUrl, hasKey: cfg.hasKey, keyPreview: cfg.keyPreview, error: String(err.message || err) };
    }
  }

  async _museFetch(pathname, { method = "GET", headers = {}, body = undefined, timeoutMs = 65000 } = {}) {
    const cfg = discoverMuse4AIConfig(this.memuseDb);
    const h = { ...headers };
    if (cfg.apiKey && !h.Authorization) {
      h.Authorization = `Bearer ${cfg.apiKey}`;
    }
    const res = await fetch(`${cfg.baseUrl}${pathname}`, {
      method,
      headers: h,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { ok: res.ok, status: res.status, data: json };
  }

  listModels() {
    const snap = this.memuseDb.readMuse4AISnapshot();
    const nowSec = Math.floor(Date.now() / 1000);
    const models = [
      { id: "muse", object: "model", created: nowSec, owned_by: "memuse", capabilities: ["chat", "rag", "failover"] },
      { id: "memuse-chat", object: "model", created: nowSec, owned_by: "memuse", capabilities: ["chat", "rag", "failover"] },
      { id: "memuse-image-2", object: "model", created: nowSec, owned_by: "memuse", capabilities: ["image", "edit", "7mib-precompress"] },
      { id: "memuse-video-2", object: "model", created: nowSec, owned_by: "memuse", capabilities: ["video", "i2v", "extend-60s"] },
      { id: "memuse-avatar", object: "model", created: nowSec, owned_by: "memuse", capabilities: ["pose-align", "lipsync", "magic-moment"] },
      { id: "memuse-music-5track", object: "model", created: nowSec, owned_by: "memuse", capabilities: ["midi", "musicxml", "wav-synth", "ducking"] },
    ];
    for (const emp of snap.employees || []) {
      models.push({
        id: `employee:${emp.handle || emp.id}`,
        object: "model",
        created: nowSec,
        owned_by: "muse4ai-employee",
        description: emp.description || emp.name,
      });
    }
    return { object: "list", data: models };
  }

  pickOptimalAccount(preferred = "auto") {
    if (preferred && preferred !== "auto") return preferred;
    const snap = this.memuseDb.readMuse4AISnapshot();
    if (!snap.available || !snap.accounts.length) return "auto";
    const quant = rankMusePoolQuant(snap, this.telemetry);
    return quant.recommendedAccount || "auto";
  }

  async uploadReferenceBase64(b64OrDataUrl, filename = "ref.jpg") {
    let mime = "image/jpeg";
    let cleanB64 = String(b64OrDataUrl || "").trim();
    const m = cleanB64.match(/^data:([^;]+);base64,(.+)$/i);
    if (m) {
      mime = m[1];
      cleanB64 = m[2];
    }
    const rawBuf = Buffer.from(cleanB64, "base64");
    const pre = precompressReferenceImageBuffer(rawBuf, mime);
    const up = await this._museFetch("/v1/references", {
      method: "POST",
      headers: {
        "Content-Type": pre.mime,
        "X-File-Name": encodeURIComponent(filename),
      },
      body: pre.buffer,
      timeoutMs: 30000,
    });
    if (!up.ok) {
      throw new Error(up.data?.detail || up.data?.title || `Upload failed (${up.status})`);
    }
    return { ...up.data, precompressed: pre.compressed };
  }

  async waitMuseJob(jobId, maxWaitSec = 180) {
    const deadline = Date.now() + maxWaitSec * 1000;
    let afterVersion = undefined;
    while (Date.now() < deadline) {
      const rem = Math.max(2, Math.min(45, Math.floor((deadline - Date.now()) / 1000)));
      const qs = new URLSearchParams({ wait: String(rem) });
      if (afterVersion !== undefined) qs.set("after_version", String(afterVersion));
      const res = await this._museFetch(`/v1/jobs/${encodeURIComponent(jobId)}?${qs}`);
      if (!res.ok) throw new Error(res.data?.detail || `Job poll failed (${res.status})`);
      const job = res.data;
      afterVersion = job.version;
      if (["succeeded", "failed", "cancelled", "needs_review"].includes(job.status)) {
        return job;
      }
    }
    const last = await this._museFetch(`/v1/jobs/${encodeURIComponent(jobId)}`);
    return last.data;
  }

  /**
   * Unified Chat Execution supporting:
   * - Muse4AI Employee (`model: "employee:<handle>"`)
   * - Muse4AI Generic Chat (`POST /v1/jobs` `kind: "chat"`)
   * - Backup OpenAI-compatible provider failover (`MuseBot` resilience)
   * - Local CSLS RAG + Memory enrichment
   */
  async runChat({ messages = [], model = "memuse-chat", useRag = false, conversationId = null, account = "auto" }) {
    const msgList = Array.isArray(messages) ? messages : [];
    const extractText = (c) =>
      typeof c === "string"
        ? c
        : Array.isArray(c)
          ? c.map((p) => p?.text || "").join("\n")
          : String(c || "");
    const userMsgs = msgList.filter((m) => m.role === "user");
    const lastUser = userMsgs[userMsgs.length - 1];
    const rawPrompt = extractText(lastUser?.content || "Hello");
    const isMuseUuid = /^[0-9a-f-]{32,40}$/i.test(String(conversationId || ""));

    let contextPrefix = "";
    if (useRag && this.rag.docs.length > 0) {
      const hits = this.rag.search(rawPrompt, { topK: 3 });
      const strong = hits.results.filter((r) => r.cslsScore > 0.12);
      if (strong.length) {
        contextPrefix +=
          "[MeMuse CSLS Knowledge Context]\n" +
          strong.map((r) => `- ${r.title}: ${r.snippet}`).join("\n") +
          "\n\n";
      }
    }

    let finalPrompt = contextPrefix + rawPrompt;
    if (!isMuseUuid && msgList.length > 1) {
      const sysText = msgList.filter((m) => m.role === "system").map((m) => extractText(m.content)).filter(Boolean).join("\n");
      const lastUserIdx = msgList.lastIndexOf(lastUser);
      const prior = msgList.slice(0, Math.max(0, lastUserIdx)).filter((m) => m.role === "user" || m.role === "assistant").slice(-6);
      const parts = [];
      if (sysText) parts.push(`[System Instructions]\n${sysText}`);
      if (prior.length) {
        parts.push("[Conversation History]\n" + prior.map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${extractText(m.content)}`).join("\n"));
      }
      if (parts.length) {
        finalPrompt = `${parts.join("\n\n")}\n\n${contextPrefix}User: ${rawPrompt}`;
      }
    }
    const savedConv = this.memuseDb.appendMessage(conversationId, "user", rawPrompt, "gateway", { model });

    // Path 1: Employee task routing (`employee:<handle>`)
    if (String(model).startsWith("employee:")) {
      const employee = String(model).slice("employee:".length);
      const reqId = "mm_emp_" + crypto.randomUUID();
      const created = await this._museFetch("/v1/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": reqId },
        body: JSON.stringify({ employee, prompt: finalPrompt, request_id: reqId }),
      });
      if (created.ok && created.data?.task?.id) {
        const code = created.data.task.id;
        const waited = await this._museFetch(`/v1/tasks/${encodeURIComponent(code)}/wait?wait=50`, {
          timeoutMs: 60000,
        });
        const text =
          waited.data?.task?.result?.text ||
          `Task ${code} queued on employee @${employee} (status: ${waited.data?.task?.status || "running"}).`;
        this.memuseDb.appendMessage(savedConv.conversation_id, "assistant", text, "gateway", { task_id: code });
        return { text, model, conversation_id: savedConv.conversation_id, choices_meta: waited.data?.task?.result?.choices || [] };
      }
    }

    // Path 1b: Built-in Native MeMuse Saved Accounts (keeps `account` = "auto" so 33-account failover stays enabled!)
    const hasNativePool = Boolean(this._pickLocalReadyAccount(account, { peekOnly: true, ignoreInFlight: true, kind: "chat" }));
    if (hasNativePool) {
      const sub = await this.createMuseJob({
        kind: "chat",
        prompt: finalPrompt,
        account,
        conversation_id: isMuseUuid ? conversationId : null,
        direct_output: false,
      });
      const firstJob = sub.jobs?.[0];
      if (firstJob?.id) {
        const finished = await this._waitLocalMuseJobUntilDone(firstJob.id, 150);
        if (finished?.status === "succeeded") {
          const answer = finished.result?.text || "(Muse completed)";
          this.memuseDb.appendMessage(savedConv.conversation_id, "assistant", answer, "gateway", {
            muse_job_id: finished.id,
            muse_conversation_id: finished.conversation_id,
          });
          return {
            text: answer,
            model,
            account: finished.account,
            conversation_id: savedConv.conversation_id,
            muse_conversation_id: finished.conversation_id,
            outputs: finished.outputs || [],
          };
        }
        // Check backup LLM before throwing; do NOT silently spill to external Muse4AI when native 33-account pool is active
        const backupOnErr = this.memuseDb.getSetting("backupLlm", null);
        if (!(backupOnErr?.baseUrl && backupOnErr?.apiKey)) {
          throw new Error(finished?.error?.message || `MeMuse native chat job ${firstJob.id} ended with status=${finished?.status || "timeout"}`);
        }
      }
    }

    // Path 2: Live Muse4AI Chat Bridge with Quant Account Selection & Quota Failover
    const health = await this.checkMuse4AIHealth();
    if (health.online && health.hasKey) {
      const chosenAccount = this.pickOptimalAccount(account);
      const reqId = "mm_chat_" + crypto.randomUUID();
      const sub = await this._museFetch("/v1/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": reqId },
        body: JSON.stringify({
          kind: "chat",
          prompt: finalPrompt,
          account: chosenAccount,
        }),
      });
      const job = sub.data?.jobs?.[0];
      if (sub.ok && job?.id) {
        const finished = await this.waitMuseJob(job.id, 95);
        if (finished?.status === "succeeded") {
          this._recordTelemetry(finished.account || chosenAccount, true);
          const answer = finished.result?.text || "(Muse completed with attachments)";
          this.memuseDb.appendMessage(savedConv.conversation_id, "assistant", answer, "gateway", {
            muse_job_id: finished.id,
            muse_conversation_id: finished.conversation_id,
          });
          return {
            text: answer,
            model,
            account: finished.account || chosenAccount,
            conversation_id: savedConv.conversation_id,
            muse_conversation_id: finished.conversation_id,
            outputs: finished.outputs || [],
            choices_meta: finished.result?.choices || [],
          };
        }
        const errCode = finished?.error?.code || "MUSE_JOB_FAILED";
        this._recordTelemetry(finished?.account || chosenAccount, false, errCode);
      }
    }

    // Path 3: Backup Provider Failover (`MuseBot` model resilience)
    const backup = this.memuseDb.getSetting("backupLlm", null);
    if (backup?.baseUrl && backup?.apiKey) {
      const r = await fetch(`${backup.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${backup.apiKey}`,
        },
        body: JSON.stringify({
          model: backup.model || "gpt-4o-mini",
          messages: [{ role: "user", content: finalPrompt }],
        }),
        signal: AbortSignal.timeout(45000),
      });
      if (r.ok) {
        const d = await r.json();
        const txt = d.choices?.[0]?.message?.content || "";
        this.memuseDb.appendMessage(savedConv.conversation_id, "assistant", txt, "gateway", { provider: "backup" });
        return { text: txt, model: backup.model || model, provider: "backup-failover", conversation_id: savedConv.conversation_id };
      }
    }

    // Path 4: Local Offline Studio Intelligence Fallback (never 500s!)
    const snap = this.memuseDb.readMuse4AISnapshot();
    const ragSummary = contextPrefix
      ? `\n\nMatched local CSLS knowledge:\n${contextPrefix}`
      : "";
    const fallbackText =
      health.disabled ? `[MeMuse] ${NO_ACCOUNT_MESSAGE}` + ragSummary :
      `[MeMuse Local Engine] Muse4AI bridge status: ${health.online ? "ONLINE" : "OFFLINE"} ` +
      `(API key configured: ${health.hasKey ? "YES" : "NO — add msk_... in MeMuse › Settings to dispatch live Muse turns"}). ` +
      `Live pool telemetry: ${snap.summary?.readyAccounts ?? 0} ready accounts across ${snap.summary?.healthyProxies ?? 0} healthy proxies (max 3/proxy).` +
      ragSummary;
    this.memuseDb.appendMessage(savedConv.conversation_id, "assistant", fallbackText, "gateway", { provider: "local" });
    return { text: fallbackText, model, provider: "memuse-local", conversation_id: savedConv.conversation_id };
  }

  /**
   * Media Generation (Image / Video) preferring MeMuse Native Saved Accounts first,
   * then failing over to external Muse4AI bridge if no native account is ready.
   */
  async generateMedia({
    kind = "image",
    prompt,
    referencesBase64 = [],
    referenceIds = [],
    account = "auto",
    wait = true,
    waitSeconds = 0,
    directOutput = true,
    r10 = false,
    requestId = "",
  }) {
    const hasNativePool = Boolean(this._pickLocalReadyAccount(account, { peekOnly: true, ignoreInFlight: true, kind }));
    if (hasNativePool) {
      const sub = await this.createMuseJob({
        kind,
        prompt,
        reference_ids: referenceIds,
        references: referencesBase64,
        account,
        direct_output: directOutput,
        r10,
        request_id: requestId,
      });
      const job = sub.jobs?.[0];
      if ((!wait && !waitSeconds) || !job?.id) return { queued: true, engine: "memuse-native", job };
      const maxWait = Number(waitSeconds) > 0 ? Number(waitSeconds) : (kind === "video" ? 600 : 240);
      const finalJob = await this._waitLocalMuseJobUntilDone(job.id, maxWait);
      return { queued: !["succeeded", "failed", "cancelled", "needs_review"].includes(finalJob?.status), engine: "memuse-native", job: finalJob };
    }

    if (!muse4aiFallbackEnabled(this.memuseDb)) throw new Error(NO_ACCOUNT_MESSAGE);

    const uploadedIds = [...referenceIds];
    if (Array.isArray(referencesBase64) && referencesBase64.length > 0) {
      const perImageBudget = Math.floor(SAFE_INLINE_REF_BUDGET_BYTES / referencesBase64.length);
      for (let i = 0; i < referencesBase64.length; i++) {
        let mime = "image/jpeg";
        let b64 = String(referencesBase64[i] || "");
        const m = b64.match(/^data:([^;]+);base64,(.+)$/i);
        if (m) {
          mime = m[1];
          b64 = m[2];
        }
        const pre = precompressReferenceImageBuffer(Buffer.from(b64, "base64"), mime, perImageBudget);
        const up = await this._museFetch("/v1/references", {
          method: "POST",
          headers: {
            "Content-Type": pre.mime,
            "X-File-Name": `ref_${i + 1}.jpg`,
          },
          body: pre.buffer,
        });
        if (!up.ok) throw new Error(up.data?.detail || `Reference #${i + 1} rejected`);
        uploadedIds.push(up.data.reference_id);
      }
    }

    const guardedPrompt = preparePromptWithDirectGuard(prompt, {
      kind,
      referenceCount: uploadedIds.length,
      directOutput,
    });
    const chosenAccount = this.pickOptimalAccount(account);
    const reqId = `mm_${kind}_` + crypto.randomUUID();

    const payload = {
      kind,
      prompt: guardedPrompt.slice(0, 4000),
      account: chosenAccount,
    };
    if (uploadedIds.length === 1) payload.reference_id = uploadedIds[0];
    else if (uploadedIds.length > 1) payload.reference_ids = uploadedIds;

    const sub = await this._museFetch("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": reqId },
      body: JSON.stringify(payload),
    });
    if (!sub.ok) {
      this._recordTelemetry(chosenAccount, false, sub.data?.code);
      throw new Error(sub.data?.detail || `Muse4AI ${kind} submission failed (${sub.status})`);
    }
    const job = sub.data?.jobs?.[0];
    if (!wait || !job?.id) return { queued: true, job };

    const finalJob = await this.waitMuseJob(job.id, kind === "video" ? 300 : 120);
    const ok = finalJob?.status === "succeeded";
    this._recordTelemetry(finalJob?.account || chosenAccount, ok, finalJob?.error?.code);
    return { queued: false, job: finalJob };
  }
}
