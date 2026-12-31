/**
 * MeMuse — Unified All-in-One Server (Zero npm dependencies, Node >= 22.13)
 * Default address: http://127.0.0.1:47899
 *
 * Exposes:
 * - Material-3 Dark Glass Web Studio (`GET /`)
 * - OpenAI / Anthropic / Codex / Video Gateway (`/v1/models`, `/v1/chat/completions`, `/v1/messages`, `/v1/responses`, `/v1/images/*`, `/v1/videos`)
 * - Streamable HTTP MCP Server (`POST /mcp`)
 * - Prometheus Metrics (`GET /metrics`)
 * - Full Studio REST API (`/api/*`)
 */
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MeMuseDB } from "./src/db.mjs";
import { CSLSRagEngine } from "./src/csls-rag.mjs";
import { analyzeQuantSeries, computeRiskParityWeights, rankMusePoolQuant } from "./src/quant-risk.mjs";
import { MuseGateway, locateFfmpeg, muse4aiFallbackEnabled, preparePromptWithDirectGuard } from "./src/muse-gateway.mjs";
import { MuseEmployeeService } from "./src/muse-employees.mjs";
import { MusicStudio } from "./src/music-studio.mjs";
import {
  alignPoseSequenceToReference,
  buildAvatarAndMagicMomentPlan,
  computeMuseTalkLipSyncBox,
  muxAvatarDubbing,
  verifyDeliverableArtifact,
} from "./src/avatar-studio.mjs";
import { LinkDispatcher, verifyPathInsideRoots } from "./src/link-dispatch.mjs";
import { ADMIN_MCP_TOOLS, accountForKey, checkRequestSource, denyReasonForScopes, isLocalRequest } from "./src/request-guard.mjs";
import { REPO_MATRIX_17 } from "./src/repo-matrix.mjs";
import { CountryProxyLoginPool } from "./src/proxy-login-pool.mjs";
import { KameleoBridge } from "./src/kameleo-bridge.mjs";
import { MEMUSE_VERSION } from "./src/version.mjs";
import { buildErrorReport } from "./src/error-report.mjs";
import { Autostart } from "./src/autostart.mjs";
import { AppUpdater } from "./src/updater.mjs";
import { readSmvInboxMessagesViaApi } from "./src/smvmail.mjs";
import {
  MUSE_MEASURED_SPECS,
  compileXuongShotPrompt,
  inspectRasterBuffer,
  phanLoaiViec,
  taoBaoCaoCanXem,
  tinhCuaSoCat,
  tinhJLCuts,
} from "./src/xuong-phim-lane.mjs";

const __filename = fileURLToPath(import.meta.url);
const ROOT_DIR = path.dirname(__filename);

export { MEMUSE_VERSION };

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mid": "audio/midi",
  ".musicxml": "application/vnd.recordare.musicxml+xml; charset=utf-8",
  ".m3u8": "application/vnd.apple.mpegurl; charset=utf-8",
};

/** Short fingerprint of a data folder path. The launcher computes the same value from the folder it would use. */
export function homeIdOf(dataDir) {
  return crypto.createHash("sha256").update(path.resolve(dataDir).toLowerCase()).digest("hex").slice(0, 16);
}

export function createMeMuseApp({
  dataDir = process.env.MEMUSE_DATA_DIR || path.join(ROOT_DIR, "data"),
  outputDir = process.env.MEMUSE_OUTPUT_DIR || path.join(ROOT_DIR, "output"),
  publicDir = path.join(ROOT_DIR, "public"),
} = {}) {
  const db = new MeMuseDB(dataDir);
  const rag = new CSLSRagEngine(db);
  const gateway = new MuseGateway(db, rag, outputDir);
  const music = new MusicStudio(outputDir, db);
  music.mayRead = (file) => gateway.mayReadFile(file);
  const link = new LinkDispatcher(db, gateway, ROOT_DIR);
  const proxyPool = new CountryProxyLoginPool(db, dataDir);
  const kameleo = new KameleoBridge(db, proxyPool, outputDir);
  gateway.setKameleoBridge(kameleo, outputDir);
  const employees = new MuseEmployeeService(db, gateway, kameleo);
  const updater = new AppUpdater({ currentVersion: MEMUSE_VERSION, log: (event, detail) => db.log("app", event, detail) });
  // Names this data folder, so a newer MeMuse.exe can only ask the copy that owns the same data to step aside.
  const homeId = homeIdOf(dataDir);
  const hooks = { onShutdownRequest: null, autostart: null };

  // Seed 20-engine architectural blueprints + MUSE_MANUAL measured specs into CSLS Multilingual RAG
  if (rag.docs.length < REPO_MATRIX_17.length + 1) {
    for (const r of REPO_MATRIX_17) {
      rag.indexDocument({
        id: `repo_${r.id}`,
        collection: "20-repos",
        title: `${r.repo} (${r.domain})`,
        content: `Repo: ${r.repo}\nDomain: ${r.domain}\nStrengths: ${r.pros}\nWeaknesses fixed: ${r.cons}\nMeMuse Upgrade: ${r.memuseUpgrade}`,
        meta: { stars: r.stars, domain: r.domain },
      });
    }
    const manualPath = path.join(ROOT_DIR, "drivers", "muse-chat-mcp", "manual", "MUSE_MANUAL.md");
    if (fs.existsSync(manualPath)) {
      rag.indexDocument({
        id: "muse_manual_measured",
        collection: "manual",
        title: "Muse Manual Measured Specs & UGC Playbook (704x1248 · 10.000s · R10)",
        content: fs.readFileSync(manualPath, "utf8").slice(0, 8000),
        meta: { source: "MUSE_MANUAL.md" },
      });
    }
  }

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  }

  function readRawBody(req, maxBytes = 25 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on("data", (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          // Drop the rest but keep the socket, so the caller gets the 413 answer.
          chunks.length = 0;
          reject(Object.assign(new Error("Payload Too Large"), { statusCode: 413, code: "PAYLOAD_TOO_LARGE" }));
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  function readBody(req, maxBytes = 25 * 1024 * 1024) {
    return readRawBody(req, maxBytes).then((buf) => {
      const raw = buf.toString("utf8");
      if (!raw) return {};
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw Object.assign(new Error("Request body is not valid JSON"), { statusCode: 400, code: "INVALID_JSON" });
      }
      if (parsed === null || typeof parsed !== "object") {
        throw Object.assign(new Error("Request body must be a JSON object"), { statusCode: 400, code: "INVALID_JSON" });
      }
      return parsed;
    });
  }

  /** An ordinary key may only name files in the output folder that are its own. */
  function requireOwnFiles(...files) {
    if (!gateway.ownerStore.getStore()) return;
    for (const f of files) {
      if (!f) continue;
      const check = verifyPathInsideRoots(f, [outputDir]);
      if (!check.allowed || !gateway.mayReadFile(check.resolved)) {
        throw Object.assign(new Error("This key may only use its own files in the MeMuse output folder"), { statusCode: 403, code: "file_not_allowed" });
      }
    }
  }

  /** Our pages run only our own scripts. Anything else that a browser could run as a page is opened without scripts. */
  function contentPolicy(filePath, mime) {
    if (path.resolve(filePath).toLowerCase().startsWith(path.resolve(publicDir).toLowerCase() + path.sep)) {
      if (!mime.startsWith("text/html")) return null;
      const inline = [...fs.readFileSync(filePath, "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
        (m) => ` 'sha256-${crypto.createHash("sha256").update(m[1].replace(/\r\n/g, "\n")).digest("base64")}'`
      );
      return `default-src 'self'; script-src 'self'${inline.join("")}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`;
    }
    return /^(?:video|audio)\/|^image\/(?!svg)/.test(mime) ? null : "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  }

  function streamFileWithRange(req, res, filePath) {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return sendJson(res, 404, { error: "File not found" });
    }
    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_MAP[ext] || "application/octet-stream";
    const policy = contentPolicy(filePath, mime);
    if (policy) res.setHeader("Content-Security-Policy", policy);
    const range = req.headers.range;

    if (range) {
      const m = range.match(/^bytes=(\d*)-(\d*)$/);
      if (m && (m[1] || m[2])) {
        // "bytes=-10" means the last 10 bytes; an end past the file is cut to the last byte.
        const start = m[1] ? parseInt(m[1], 10) : Math.max(0, stat.size - parseInt(m[2], 10));
        const end = m[1] && m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
        if (start >= stat.size || start > end) {
          res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
          return res.end();
        }
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Content-Type": mime,
        });
        return fs.createReadStream(filePath, { start, end }).pipe(res);
      }
    }

    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": stat.size,
      "Accept-Ranges": "bytes",
      // Trang và script của giao diện đổi theo từng phiên bản: trình duyệt phải hỏi lại, không dùng bản đã lưu.
      ...([".html", ".js", ".css"].includes(ext) ? { "Cache-Control": "no-cache" } : {}),
    });
    fs.createReadStream(filePath).pipe(res);
  }

  // --- Built-in MCP Server Tools (`POST /mcp`) ---
  const MCP_TOOLS = [
    {
      name: "memuse_status",
      description: "Live status of MeMuse, Muse4AI bridge, <=3/proxy account pool, Quant top accounts, and ffmpeg.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "memuse_chat",
      description: "Send a prompt through MeMuse Gateway (CSLS RAG + Muse4AI / Employee / Failover).",
      inputSchema: {
        type: "object",
        required: ["prompt"],
        properties: {
          prompt: { type: "string" },
          model: { type: "string", default: "memuse-chat" },
          useRag: { type: "boolean", default: true },
        },
      },
    },
    {
      name: "memuse_compose_music",
      description: "Compose a 5-track polyphonic arrangement (Drums, Bass, Guitar, Piano, Strings) and render WAV + MIDI + MusicXML.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", default: "MeMuse Cue" },
          style: { type: "string", enum: ["cinematic", "lofi", "cyberpunk", "pop", "ambient"], default: "cinematic" },
          bars: { type: "integer", default: 4 },
          bpm: { type: "integer" },
        },
      },
    },
    {
      name: "memuse_avatar_plan",
      description: "Build a Virtual Human & Magic-Moment video plan + MuseTalk 256x256 lip-sync crop + CapCut timeline spec.",
      inputSchema: {
        type: "object",
        required: ["script"],
        properties: {
          title: { type: "string" },
          script: { type: "string" },
          characterPrompt: { type: "string" },
          aspectRatio: { type: "string", enum: ["9:16", "16:9"], default: "9:16" },
          targetDurationSec: { type: "number", default: 30 },
        },
      },
    },
    {
      name: "memuse_csls_search",
      description: "Multilingual (VI/EN/ZH/JA) hub-free CSLS semantic search across indexed docs, skills, and repos.",
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string" }, topK: { type: "integer", default: 5 } },
      },
    },
    {
      name: "memuse_quant_analyze",
      description: "Run QuantMuse risk analysis (Sharpe, Sortino, VaR 95/99%, CVaR, Max Drawdown, Half-Kelly sizing).",
      inputSchema: {
        type: "object",
        properties: {
          returns: { type: "array", items: { type: "number" } },
          prices: { type: "array", items: { type: "number" } },
        },
      },
    },
    {
      name: "memuse_memory_forget",
      description: "Cascading purge of a keyword across memories, chat messages, summaries, RAG docs, and cron tasks.",
      inputSchema: {
        type: "object",
        required: ["keyword"],
        properties: { keyword: { type: "string" } },
      },
    },
    {
      name: "memuse_verify_artifact",
      description: "Deliverable QA Gate: validates binary magic headers (WAV/MIDI/MP4/PNG/MusicXML) & scans for leftover placeholders.",
      inputSchema: {
        type: "object",
        properties: { filePath: { type: "string" }, content: { type: "string" } },
      },
    },
    {
      name: "memuse_login_country_browser",
      description: "Open an isolated Chrome profile (optionally routed through one of the proxies you imported, <=3 acc/proxy, zero auth popup) to log into Muse.",
      inputSchema: {
        type: "object",
        properties: {
          alias: { type: "string", description: "Account alias, e.g. acc-us-01" },
          country: { type: "string", description: "Optional 2-letter ISO country code: US, FR, SG, GB, JP, DE, VN, HK..." },
          emailHint: { type: "string" },
        },
      },
    },
    {
      name: "memuse_compile_xuong_shot",
      description: "Compile a keyframe (anh) or video clip prompt using Xuong-Phim-Muse R10 affirmative rules + pre-render QA gate.",
      inputSchema: {
        type: "object",
        properties: {
          shotId: { type: "string", default: "S01" },
          kind: { type: "string", enum: ["anh", "video"], default: "video" },
          promptKf: { type: "string" },
          promptClip: { type: "string" },
          dialogueVi: { type: "string" },
          horizontal: { type: "boolean", default: false },
          r10: { type: "boolean", default: true },
        },
      },
    },
    {
      name: "memuse_kameleo_status",
      description: "Check Kameleo Headless CLI v5.5.0 status, Chroma 159 kernel availability, MeMuse profiles vs untouched external sessions.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "memuse_kameleo_autologin",
      description: "Run headless multi-account auto-login inside Kameleo Chroma 159 profiles routed through the 171 multi-country proxy pool (<=3 acc/port).",
      inputSchema: {
        type: "object",
        required: ["text"],
        properties: {
          text: { type: "string", description: "Account list (Cookie/Team Pack/Hotmail OAuth2/Mail.com/Email|Pass|2FA)" },
          country: { type: "string", default: "" },
          concurrency: { type: "integer", default: 3 },
          headless: { type: "boolean", default: true },
        },
      },
    },
    {
      name: "memuse_kameleo_fast_video_batch",
      description: "Generate multiple video/image shots in parallel across ready headless Kameleo profiles with R10 affirmative compilation & durable never-resend ledger.",
      inputSchema: {
        type: "object",
        required: ["shots"],
        properties: {
          shots: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                kind: { type: "string", enum: ["video", "anh"], default: "video" },
                prompt: { type: "string" },
                dialogueVi: { type: "string" },
              },
            },
          },
          maxProfiles: { type: "integer", default: 4 },
          headless: { type: "boolean", default: true },
        },
      },
    },
    {
      name: "muse_status",
      description: "Muse4AI-compatible status of saved MeMuse accounts, capabilities (image/video/chat), and active jobs.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "muse_generate",
      description: "Queue image or video generation directly on MeMuse's saved Muse accounts (Muse4AI-compatible).",
      inputSchema: {
        type: "object",
        required: ["prompt"],
        properties: {
          kind: { type: "string", enum: ["image", "video"], default: "video" },
          prompt: { type: "string" },
          request_id: { type: "string" },
          repeat: { type: "integer", default: 1 },
          account: { type: "string", default: "auto" },
          reference_id: { type: "string" },
          reference_ids: { type: "array", items: { type: "string" } },
          reference_asset_id: { type: "string" },
          reference_image_base64: { type: "string" },
          r10: { type: "boolean", default: false },
          direct_output: { type: "boolean", default: false },
          wait_seconds: { type: "integer", default: 0 },
        },
      },
    },
    {
      name: "muse_get_job",
      description: "Get status & download URLs for a native MeMuse job (long-polls up to wait_seconds).",
      inputSchema: {
        type: "object",
        required: ["job_id"],
        properties: {
          job_id: { type: "string" },
          wait_seconds: { type: "integer", default: 0 },
        },
      },
    },
    {
      name: "muse_list_jobs",
      description: "List recent native MeMuse video/image/chat jobs with optional cursor pagination.",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string" },
          limit: { type: "integer", default: 20 },
          cursor: { type: "string" },
        },
      },
    },
    {
      name: "muse_chat",
      description: "Send a chat turn directly to a saved MeMuse Muse account and return its verbatim reply.",
      inputSchema: {
        type: "object",
        required: ["prompt"],
        properties: {
          prompt: { type: "string" },
          conversation_id: { type: "string" },
          account: { type: "string", default: "auto" },
          request_id: { type: "string" },
          wait_seconds: { type: "integer", default: 45 },
        },
      },
    },
    {
      name: "muse_cancel_job",
      description: "Cancel an active or queued native MeMuse job.",
      inputSchema: {
        type: "object",
        required: ["job_id"],
        properties: { job_id: { type: "string" } },
      },
    },
    {
      name: "muse_extend_video",
      description: "Extend a Muse video by asset_id or conversation_id (cumulative MP4 chain, up to 6 steps / 60s).",
      inputSchema: {
        type: "object",
        properties: {
          asset_id: { type: "string" },
          conversation_id: { type: "string" },
          mode: { type: "string", enum: ["auto", "directive"], default: "auto" },
          directive: { type: "string" },
          times: { type: "integer", default: 1 },
          target_seconds: { type: "integer", default: 15 },
          request_id: { type: "string" },
          wait_seconds: { type: "integer", default: 0 },
        },
      },
    },
    {
      name: "muse_get_extend",
      description: "Get status & latest output of a video extend chain.",
      inputSchema: {
        type: "object",
        required: ["chain_id"],
        properties: { chain_id: { type: "string" }, wait_seconds: { type: "integer", default: 0 } },
      },
    },
    {
      name: "muse_delete_output",
      description: "Move a finished output asset to trash (output/trash) and mark it unavailable.",
      inputSchema: {
        type: "object",
        required: ["asset_id"],
        properties: { asset_id: { type: "string" } },
      },
    },
    {
      name: "employee_list",
      description: "List persistent Muse employees.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "employee_get",
      description: "Get one employee by handle, id, or exact name.",
      inputSchema: { type: "object", required: ["employee"], properties: { employee: { type: "string" } } },
    },
    {
      name: "employee_create",
      description: "Create a persistent Muse employee.",
      inputSchema: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          handle: { type: "string" },
          description: { type: "string" },
          account: { type: "string" },
          swap_mode: { type: "string", enum: ["merge", "clean"] },
          auto_swap: { type: "boolean" },
        },
      },
    },
    {
      name: "employee_update",
      description: "Update an employee's details.",
      inputSchema: {
        type: "object",
        required: ["employee"],
        properties: {
          employee: { type: "string" },
          name: { type: "string" },
          handle: { type: "string" },
          description: { type: "string" },
          swap_mode: { type: "string", enum: ["merge", "clean"] },
          auto_swap: { type: "boolean" },
        },
      },
    },
    {
      name: "employee_delete",
      description: "Delete an employee (requires confirm_name matching exact name).",
      inputSchema: { type: "object", required: ["employee", "confirm_name"], properties: { employee: { type: "string" }, confirm_name: { type: "string" } } },
    },
    {
      name: "employee_sync",
      description: "Sync an employee's ProfileFS files from its attached Muse account.",
      inputSchema: { type: "object", required: ["employee"], properties: { employee: { type: "string" } } },
    },
    {
      name: "employee_files",
      description: "List synced ProfileFS files for an employee.",
      inputSchema: { type: "object", required: ["employee"], properties: { employee: { type: "string" } } },
    },
    {
      name: "employee_file_read",
      description: "Read one ProfileFS file from an employee.",
      inputSchema: { type: "object", required: ["employee", "path"], properties: { employee: { type: "string" }, path: { type: "string" } } },
    },
    {
      name: "employee_file_write",
      description: "Write one ProfileFS file for an employee (local + remote when attached).",
      inputSchema: { type: "object", required: ["employee", "path"], properties: { employee: { type: "string" }, path: { type: "string" }, text: { type: "string" }, base64: { type: "string" } } },
    },
    {
      name: "employee_set_account",
      description: "Attach, change, or detach an employee's Muse account.",
      inputSchema: { type: "object", required: ["employee", "account"], properties: { employee: { type: "string" }, account: { type: ["string", "null"] }, mode: { type: "string", enum: ["merge", "clean"] } } },
    },
    {
      name: "task_create",
      description: "Assign a task (V-0001...) to a Muse employee; supports autonomous 6-turn choice continuation.",
      inputSchema: {
        type: "object",
        required: ["employee", "prompt"],
        properties: {
          employee: { type: "string" },
          prompt: { type: "string" },
          title: { type: "string" },
          autonomous: { type: "boolean", default: false },
          request_id: { type: "string" },
          wait_seconds: { type: "integer", default: 0 },
        },
      },
    },
    {
      name: "task_get",
      description: "Get a task by V-code.",
      inputSchema: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
    },
    {
      name: "task_wait",
      description: "Wait up to timeout_seconds for a task to finish.",
      inputSchema: { type: "object", required: ["task"], properties: { task: { type: "string" }, timeout_seconds: { type: "integer", default: 50 } } },
    },
    {
      name: "task_list",
      description: "List employee tasks with optional employee/status filters.",
      inputSchema: { type: "object", properties: { employee: { type: "string" }, status: { type: "string" }, before: { type: "string" }, limit: { type: "integer", default: 30 } } },
    },
    {
      name: "task_reply",
      description: "Send a follow-up turn to a completed task.",
      inputSchema: { type: "object", required: ["task", "message"], properties: { task: { type: "string" }, message: { type: "string" }, wait_seconds: { type: "integer", default: 0 } } },
    },
    {
      name: "task_cancel",
      description: "Cancel a running/queued task.",
      inputSchema: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
    },
    {
      name: "task_rerun",
      description: "Rerun the last user message of a failed or cancelled task.",
      inputSchema: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
    },
  ];

  const MCP_RESOURCES = [
    {
      uri: "memuse://guide/skill.md",
      name: "MeMuse Integration Guide",
      description: "Complete guide to MeMuse REST, OpenAI, Video Extend, Employees, and Direct Noise Tunnel.",
      mimeType: "text/markdown",
    },
  ];

  function buildOpenApiSpec() {
    return {
      openapi: "3.1.0",
      info: { title: "MeMuse Gateway & Studio API", version: MEMUSE_VERSION },
      servers: [{ url: "/" }],
      paths: {
        "/healthz": { get: { summary: "Health check" } },
        "/v1/openapi.json": { get: { summary: "OpenAPI 3.1 schema (public)" } },
        "/v1/status": { get: { summary: "Pool, Noise bridge, and capabilities status" } },
        "/v1/accounts": { get: { summary: "List accounts" }, post: { summary: "Save accounts" } },
        "/v1/references": { post: { summary: "Upload reference media" } },
        "/v1/jobs": { get: { summary: "List jobs (cursor pagination)" }, post: { summary: "Create job" } },
        "/v1/jobs/{id}": { get: { summary: "Get or long-poll job" } },
        "/v1/jobs/{id}/cancel": { post: { summary: "Cancel job" } },
        "/v1/jobs/{id}/recheck": { post: { summary: "Read the Muse conversation of a failed job again and collect a late video or image. Sends nothing to Muse" } },
        "/v1/videos": { post: { summary: "Queue video generation" } },
        "/v1/videos/{id}": { get: { summary: "Get video job (muse2api alias)" } },
        "/v1/images/generations": { post: { summary: "Generate image" } },
        "/v1/images/tasks": { post: { summary: "Queue async image task (muse2api alias)" } },
        "/v1/images/tasks/{id}": { get: { summary: "Get async image task" } },
        "/v1/assets/{id}/content": { get: { summary: "Stream asset bytes" } },
        "/v1/assets/{id}": { delete: { summary: "Move output asset to trash" } },
        "/v1/assets/{id}/extend": { post: { summary: "Extend video by asset_id" } },
        "/v1/conversations/{id}": { get: { summary: "Get conversation jobs and latest video" } },
        "/v1/conversations/{id}/extend": { post: { summary: "Extend latest video in conversation" } },
        "/v1/extend-chains/{id}": { get: { summary: "Get or long-poll extend chain" } },
        "/v1/extend-chains/{id}/cancel": { post: { summary: "Cancel extend chain" } },
        "/v1/employees": { get: { summary: "List employees" }, post: { summary: "Create employee" } },
        "/v1/employees/{ref}": { get: { summary: "Get employee" }, patch: { summary: "Update employee" }, delete: { summary: "Delete employee" } },
        "/v1/employees/{ref}/sync": { post: { summary: "Sync ProfileFS files from Muse" } },
        "/v1/employees/{ref}/files": { get: { summary: "List ProfileFS files" } },
        "/v1/employees/{ref}/files/content": { get: { summary: "Read ProfileFS file" }, put: { summary: "Write ProfileFS file" } },
        "/v1/employees/{ref}/account": { post: { summary: "Attach/change/detach employee account" } },
        "/v1/tasks": { get: { summary: "List employee tasks" }, post: { summary: "Create employee task (V-0001)" } },
        "/v1/tasks/{code}": { get: { summary: "Get employee task" } },
        "/v1/tasks/{code}/wait": { get: { summary: "Wait for employee task" } },
        "/v1/tasks/{code}/reply": { post: { summary: "Reply to completed task" } },
        "/v1/tasks/{code}/cancel": { post: { summary: "Cancel task" } },
        "/v1/tasks/{code}/rerun": { post: { summary: "Rerun failed/cancelled task" } },
        "/mcp": { post: { summary: "Streamable HTTP MCP endpoint (batch, resources, ping, tools)" } },
      },
    };
  }

  async function handleMcpCall(body) {
    const { id, method, params = {} } = body || {};
    if (method === "notifications/initialized" || (id === undefined && String(method || "").startsWith("notifications/"))) {
      return null;
    }
    const respId = id ?? null;
    if (method === "ping") {
      return { jsonrpc: "2.0", id: respId, result: {} };
    }
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id: respId,
        result: {
          protocolVersion: params.protocolVersion || "2025-11-25",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "memuse", version: MEMUSE_VERSION },
        },
      };
    }
    if (method === "resources/list") {
      return { jsonrpc: "2.0", id: respId, result: { resources: MCP_RESOURCES } };
    }
    if (method === "resources/read") {
      if (params.uri === "memuse://guide/skill.md") {
        const skillPath = path.join(ROOT_DIR, "skill", "memuse", "SKILL.md");
        const text = fs.existsSync(skillPath) ? fs.readFileSync(skillPath, "utf8") : "# MeMuse Guide\nSee GET /v1/openapi.json.";
        return {
          jsonrpc: "2.0",
          id: respId,
          result: { contents: [{ uri: params.uri, mimeType: "text/markdown", text }] },
        };
      }
      return { jsonrpc: "2.0", id: respId, error: { code: -32002, message: `Resource not found: ${params.uri}` } };
    }
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id: respId, result: { tools: gateway.ownerStore.getStore() ? MCP_TOOLS.filter((t) => !ADMIN_MCP_TOOLS.has(t.name)) : MCP_TOOLS } };
    }
    if (method === "tools/call") {
      const name = params.name;
      const args = params.arguments || {};
      const byKey = Boolean(gateway.ownerStore.getStore()); // an ordinary key, not the owner
      if (byKey && ADMIN_MCP_TOOLS.has(name)) {
        return { jsonrpc: "2.0", id: respId, error: { code: -32001, message: "Admin scope required" } };
      }
      if (byKey && name === "memuse_verify_artifact") requireOwnFiles(args.filePath);
      let out = null;
      if (name === "memuse_status") {
        const health = await gateway.checkMuse4AIHealth();
        const snap = db.readMuse4AISnapshot();
        out = { health, pool: snap.summary || null, quant: rankMusePoolQuant(snap, gateway.telemetry), ffmpeg: locateFfmpeg() };
      } else if (name === "memuse_chat") {
        out = await gateway.runChat({ messages: [{ role: "user", content: args.prompt }], model: args.model, useRag: args.useRag });
      } else if (name === "memuse_compose_music") {
        link.metrics.musicRendersTotal += 1;
        const res = music.renderFullBundle(args);
        out = { ...res, arrangement: undefined };
      } else if (name === "memuse_avatar_plan") {
        out = buildAvatarAndMagicMomentPlan(args);
      } else if (name === "memuse_csls_search") {
        out = rag.search(args.query, { topK: args.topK || 5 });
      } else if (name === "memuse_quant_analyze") {
        out = analyzeQuantSeries(args);
      } else if (name === "memuse_memory_forget") {
        out = db.cascadingForget(args.keyword);
      } else if (name === "memuse_verify_artifact") {
        out = verifyDeliverableArtifact(args);
      } else if (name === "memuse_login_country_browser") {
        out = await proxyPool.launchLoginBrowser(args);
      } else if (name === "memuse_compile_xuong_shot") {
        out = compileXuongShotPrompt(args);
      } else if (name === "memuse_kameleo_status") {
        out = await kameleo.getStatus();
      } else if (name === "memuse_kameleo_autologin") {
        out = await kameleo.autoLoginBatch(args);
      } else if (name === "memuse_kameleo_fast_video_batch") {
        out = await kameleo.runParallelMediaBatch(args);
      } else if (name === "muse_status") {
        out = await gateway.getNativeStatus();
      } else if (name === "muse_generate") {
        const sub = await gateway.createMuseJob({
          kind: args.kind || "video",
          prompt: args.prompt,
          request_id: args.request_id,
          repeat: args.repeat || 1,
          account: args.account || "auto",
          reference_id: args.reference_id,
          reference_ids: args.reference_ids,
          reference_asset_id: args.reference_asset_id,
          reference_image_base64: args.reference_image_base64,
          r10: Boolean(args.r10),
          direct_output: Boolean(args.direct_output),
        });
        if (Number(args.wait_seconds) > 0 && sub.jobs?.[0]?.id) {
          const waited = await gateway.waitOrGetMuseJob(sub.jobs[0].id, Math.min(50, Number(args.wait_seconds)));
          out = { ...sub, jobs: [waited, ...sub.jobs.slice(1)] };
        } else {
          out = sub;
        }
      } else if (name === "muse_get_job") {
        out = await gateway.waitOrGetMuseJob(args.job_id, Number(args.wait_seconds) || 0);
      } else if (name === "muse_list_jobs") {
        out = gateway.listMuseJobsPage({ status: args.status || "", limit: args.limit || 20, cursor: args.cursor || "" });
      } else if (name === "muse_chat") {
        const sub = await gateway.createMuseJob({
          kind: "chat",
          prompt: args.prompt,
          conversation_id: args.conversation_id,
          account: args.account || "auto",
          request_id: args.request_id,
        });
        out = sub.jobs?.[0]?.id
          ? await gateway.waitOrGetMuseJob(sub.jobs[0].id, Math.min(50, Number(args.wait_seconds) || 45))
          : sub;
      } else if (name === "muse_cancel_job") {
        out = gateway.cancelMuseJob(args.job_id);
      } else if (name === "muse_extend_video") {
        const res = args.conversation_id
          ? await gateway.createExtendChainByConversation(args.conversation_id, args)
          : await gateway.createExtendChain(args.asset_id, args);
        if (Number(args.wait_seconds) > 0 && res.chain?.id) {
          out = { ...res, chain: await gateway.waitOrGetExtendChain(res.chain.id, Math.min(50, Number(args.wait_seconds))) };
        } else {
          out = res;
        }
      } else if (name === "muse_get_extend") {
        out = await gateway.waitOrGetExtendChain(args.chain_id, Number(args.wait_seconds) || 0);
      } else if (name === "muse_delete_output") {
        out = gateway.deleteAssetOutput(args.asset_id);
      } else if (name === "employee_list") {
        out = employees.listEmployees();
      } else if (name === "employee_get") {
        out = employees.getEmployee(args.employee);
      } else if (name === "employee_create") {
        out = employees.createEmployee(args);
      } else if (name === "employee_update") {
        out = employees.updateEmployee(args.employee, args);
      } else if (name === "employee_delete") {
        out = employees.deleteEmployee(args.employee, args);
      } else if (name === "employee_sync") {
        out = await employees.syncEmployeeFiles(args.employee);
      } else if (name === "employee_files") {
        out = employees.listEmployeeFiles(args.employee);
      } else if (name === "employee_file_read") {
        out = employees.readEmployeeFile(args.employee, args.path);
      } else if (name === "employee_file_write") {
        out = await employees.writeEmployeeFile(args.employee, args.path, args);
      } else if (name === "employee_set_account") {
        out = employees.setAccount(args.employee, args.account, args.mode);
      } else if (name === "task_create") {
        const res = await employees.createTask(args);
        if (Number(args.wait_seconds) > 0 && res.task?.code) {
          out = await employees.waitTask(res.task.code, Math.min(120, Number(args.wait_seconds)));
        } else {
          out = res;
        }
      } else if (name === "task_get") {
        out = employees.getTask(args.task);
      } else if (name === "task_wait") {
        out = await employees.waitTask(args.task, args.timeout_seconds || 50);
      } else if (name === "task_list") {
        out = employees.listTasks(args);
      } else if (name === "task_reply") {
        const res = employees.replyTask(args.task, args.message);
        if (Number(args.wait_seconds) > 0 && res.task?.code) {
          out = await employees.waitTask(res.task.code, Math.min(120, Number(args.wait_seconds)));
        } else {
          out = res;
        }
      } else if (name === "task_cancel") {
        out = employees.cancelTask(args.task);
      } else if (name === "task_rerun") {
        out = employees.rerunTask(args.task);
      } else {
        return { jsonrpc: "2.0", id: respId, error: { code: -32601, message: `Unknown tool: ${name}` } };
      }
      return {
        jsonrpc: "2.0",
        id: respId,
        result: { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] },
      };
    }
    return { jsonrpc: "2.0", id: respId, error: { code: -32601, message: `Unsupported method: ${method}` } };
  }

  const server = http.createServer(async (req, res) => {
    // HEAD is answered like GET; Node leaves the body out by itself.
    if (req.method === "HEAD") req.method = "GET";
    link.metrics.httpRequestsTotal += 1;
    // Outside the try below, so a malformed address must not throw: that would stop the whole server.
    let urlObj;
    try {
      urlObj = new URL(String(req.url || "/").startsWith("/") ? `http://127.0.0.1${req.url}` : req.url, "http://127.0.0.1");
    } catch {
      return sendJson(res, 400, { ok: false, error: "Malformed address" });
    }
    const pathname = urlObj.pathname;

    const source = checkRequestSource(req.headers, pathname);
    if (!source.allowed) {
      return sendJson(res, 403, { ok: false, error: `Request blocked: ${source.reason}`, code: source.reason });
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    if (source.corsOrigin) {
      res.setHeader("Access-Control-Allow-Origin", source.corsOrigin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Api-Key, Idempotency-Key");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }

    try {
      // --- Health & Metrics ---
      if (req.method === "GET" && (pathname === "/healthz" || pathname === "/v1/health")) {
        // This page needs no key, so callers from outside learn only that MeMuse is running.
        if (!isLocalRequest(req)) return sendJson(res, 200, { ok: true, service: "memuse", version: MEMUSE_VERSION });
        return sendJson(res, 200, { ok: true, service: "memuse", version: MEMUSE_VERSION, reposIntegrated: REPO_MATRIX_17.length, countryPortsTotal: proxyPool.getSummary().totalPorts, readyAccounts: kameleo.listReadyProfiles().length });
      }

      if (req.method === "GET" && pathname === "/v1/openapi.json") {
        return sendJson(res, 200, buildOpenApiSpec());
      }

      // --- API Key Auth Guard (`mmk_*` via `Authorization: Bearer` or `x-api-key`) ---
      const rawAuth = String(req.headers.authorization || "").trim();
      const rawXKey = String(req.headers["x-api-key"] || "").trim();
      const candidateKey = rawXKey || rawAuth;
      const hasMmk = /^(?:Bearer\s+)?mmk_/i.test(candidateKey);
      const remoteAddr = req.socket?.remoteAddress || "";
      const isLoopback = isLocalRequest(req);
      const apiAccessMode = String(db.getSetting("apiAccessMode", "private_network"));
      if (apiAccessMode === "localhost_only" && !isLoopback) {
        return sendJson(res, 403, {
          ok: false,
          error: { code: "localhost_only", message: "API is restricted to This computer only (127.0.0.1)" },
        });
      }
      const isStaticLocal =
        req.method === "GET" &&
        (pathname === "/" ||
          pathname === "/v1/openapi.json" ||
          (isLoopback && pathname.startsWith("/output/")) ||
          /^\/v1\/assets\/[^/]+\/content$/.test(pathname) ||
          !/^\/(?:v1|api|mcp|metrics|output)(?:\/|$)/.test(pathname));
      const requireKey = hasMmk || (!isLoopback && !isStaticLocal) || (Boolean(db.getSetting("requireApiKey", false)) && !isStaticLocal);
      // Approvals belong to the person at this PC: never over LAN, never with an agent key.
      // A newer MeMuse.exe opened by the person at this PC asks the running copy to step aside. No key can do that.
      if (req.method === "POST" && pathname === "/api/app/shutdown") {
        if (!isLoopback || hasMmk) return sendJson(res, 403, { ok: false, error: "Only the MeMuse launcher on this PC may ask for a shutdown" });
        const body = await readBody(req);
        if (body.home !== homeId) return sendJson(res, 409, { ok: false, error: "That MeMuse uses a different data folder" });
        if (!hooks.onShutdownRequest) return sendJson(res, 501, { ok: false, error: "This copy cannot shut itself down" });
        sendJson(res, 200, { ok: true, version: MEMUSE_VERSION });
        setTimeout(() => hooks.onShutdownRequest(), 150);
        return;
      }

      const isApprovalDecision = ["/api/approval/decide", "/api/approval/timed-grant", "/api/approval/pin"].includes(pathname);
      if (isApprovalDecision && (!isLoopback || hasMmk)) {
        link.metrics.approvalsBlockedTotal += 1;
        return sendJson(res, 403, { ok: false, error: "Zero-Trust Violation: approvals are only accepted on this PC, without an agent key" });
      }
      let keyScopes = null;
      let keyRoots = [];
      let owner = null; // each key reaches only its own jobs and files
      // Simultaneous jobs are split evenly between callers: one per key and address.
      let caller = isLoopback ? "Máy này" : remoteAddr.replace(/^::ffff:/, "");
      if (requireKey && !isApprovalDecision) {
        const principal = link.authenticateAgentToken(candidateKey);
        if (!principal) {
          return sendJson(res, 401, {
            ok: false,
            error: { code: "invalid_api_key", message: "Invalid or revoked MeMuse API key (mmk_...)" },
          });
        }
        keyScopes = principal.scopes || [];
        keyRoots = principal.allowedRoots || [];
        // Older workspace keys carry no folder: they get the output folder, like new ones.
        if (!keyRoots.length && keyScopes.includes("workspace")) keyRoots = [outputDir];
        caller = `${principal.name || principal.id || "key"} · ${caller}`;
        if (!keyScopes.includes("admin") && !keyScopes.includes("*")) owner = principal.id;
        const denied = denyReasonForScopes(keyScopes, req.method, pathname);
        if (denied) {
          return sendJson(res, 403, { ok: false, error: { code: "insufficient_scope", message: denied } });
        }
      }
      gateway.callerStore.enterWith(caller);
      gateway.ownerStore.enterWith(owner);
      if (owner && !isLoopback) {
        if (!gateway._ownersByAddress.has(remoteAddr)) gateway._ownersByAddress.set(remoteAddr, new Set());
        gateway._ownersByAddress.get(remoteAddr).add(owner);
      }

      // Tasks can carry commands and their output: only keys made for that work may list or run them.
      if (owner && /^\/api\/link\/tasks(?:\/run)?$/.test(pathname) && (req.method === "GET" || pathname.endsWith("/run")) && !keyScopes.includes("workspace")) {
        return sendJson(res, 403, { ok: false, error: { code: "insufficient_scope", message: "Workspace scope required" } });
      }

      // --- Updates: check GitHub for a newer release; on this PC, download it and restart into it ---
      if (req.method === "GET" && pathname === "/api/app/update") {
        await updater.check({ force: urlObj.searchParams.get("refresh") === "1" });
        return sendJson(res, 200, updater.status());
      }

      if (req.method === "POST" && pathname === "/api/app/update") {
        if (!isLoopback) return sendJson(res, 403, { ok: false, error: "Loopback 127.0.0.1 only" });
        updater.install().catch(() => {}); // the outcome is read from GET /api/app/update
        return sendJson(res, 202, updater.status());
      }

      // --- Start with Windows (MeMuse.exe only) ---
      if (pathname === "/api/app/autostart" && ["GET", "POST"].includes(req.method)) {
        if (!isLoopback) return sendJson(res, 403, { ok: false, error: "Loopback 127.0.0.1 only" });
        if (req.method === "POST") {
          const body = await readBody(req);
          if (typeof body.enabled !== "boolean") return sendJson(res, 400, { ok: false, error: "enabled must be true or false" });
          if (!hooks.autostart?.supported) return sendJson(res, 501, { ok: false, error: "Chỉ bản MeMuse.exe mới tự mở cùng Windows được." });
          hooks.autostart.set(body.enabled);
        }
        return sendJson(res, 200, { ok: true, supported: Boolean(hooks.autostart?.supported), enabled: Boolean(hooks.autostart?.isEnabled()), background: process.env.MEMUSE_SUPERVISED === "1" });
      }

      if (req.method === "GET" && pathname === "/metrics") {
        const prom = link.renderPrometheusMetrics(rag.docs.length);
        res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
        return res.end(prom);
      }

      // --- Muse4AI-Compatible Native Endpoints (`/v1/status`, `/v1/accounts`, `/v1/references`, `/v1/jobs`, `/v1/assets`) ---
      if (req.method === "GET" && pathname === "/v1/status") {
        return sendJson(res, 200, await gateway.getNativeStatus());
      }

      if (req.method === "GET" && pathname === "/v1/accounts") {
        const list = gateway.listAccounts();
        return sendJson(res, 200, owner ? { ...list, accounts: list.accounts.map(accountForKey) } : list);
      }

      if (req.method === "POST" && pathname === "/v1/accounts") {
        const body = await readBody(req);
        return sendJson(res, 200, await kameleo.saveAccountsDirect(body));
      }

      const accDelMatch = pathname.match(/^\/v1\/accounts\/([^/]+)$/);
      if (req.method === "DELETE" && accDelMatch) {
        return sendJson(res, 200, await kameleo.deleteSavedAccount(decodeURIComponent(accDelMatch[1])));
      }

      if (req.method === "POST" && pathname === "/v1/references") {
        const ctype = String(req.headers["content-type"] || "").toLowerCase();
        if (ctype.includes("application/json")) {
          const body = await readBody(req);
          return sendJson(res, 201, gateway.saveReference({
            base64: body.base64 || body.data,
            mime: body.mime || "image/jpeg",
            filename: body.filename || "ref.jpg",
          }));
        }
        const buf = await readRawBody(req);
        const rawName = String(req.headers["x-file-name"] || "ref.bin");
        let filename = rawName;
        try { filename = decodeURIComponent(rawName); } catch {}
        return sendJson(res, 201, gateway.saveReference({
          buffer: buf,
          mime: ctype || "application/octet-stream",
          filename,
        }));
      }

      if (req.method === "POST" && pathname === "/v1/jobs") {
        link.metrics.mediaJobsTotal += 1;
        const body = await readBody(req);
        const sub = await gateway.createMuseJob(body, {
          headerIdempotencyKey: req.headers["idempotency-key"] || "",
        });
        const waitSec = Number(body.wait_seconds ?? (body.wait ? 45 : 0)) || 0;
        if (waitSec > 0 && sub.jobs?.[0]?.id) {
          const waited = await gateway.waitOrGetMuseJob(sub.jobs[0].id, waitSec);
          return sendJson(res, 200, { ...sub, jobs: [waited, ...sub.jobs.slice(1)] });
        }
        return sendJson(res, sub.deduped ? 200 : 202, sub);
      }

      if (req.method === "GET" && pathname === "/v1/jobs") {
        const page = gateway.listMuseJobsPage({
          status: urlObj.searchParams.get("status") || "",
          limit: Number(urlObj.searchParams.get("limit")) || 40,
          cursor: urlObj.searchParams.get("cursor") || "",
        });
        return sendJson(res, 200, { ok: true, ...page });
      }

      const jobWaitMatch = pathname.match(/^\/v1\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobWaitMatch) {
        const id = decodeURIComponent(jobWaitMatch[1]);
        const waitSec = Number(urlObj.searchParams.get("wait") || urlObj.searchParams.get("wait_seconds") || 0);
        const afterVer = urlObj.searchParams.has("after_version") ? Number(urlObj.searchParams.get("after_version")) : undefined;
        const job = await gateway.waitOrGetMuseJob(id, waitSec, afterVer);
        if (!job) return sendJson(res, 404, { error: "Job not found" });
        return sendJson(res, 200, job);
      }

      const jobCancelMatch = pathname.match(/^\/v1\/jobs\/([^/]+)\/cancel$/);
      if (req.method === "POST" && jobCancelMatch) {
        return sendJson(res, 200, gateway.cancelMuseJob(decodeURIComponent(jobCancelMatch[1])));
      }

      const jobRecheckMatch = pathname.match(/^\/v1\/jobs\/([^/]+)\/recheck$/);
      if (req.method === "POST" && jobRecheckMatch) {
        return sendJson(res, 202, gateway.recheckMuseJob(decodeURIComponent(jobRecheckMatch[1])));
      }

      const assetMatch = pathname.match(/^\/v1\/assets\/([^/]+)\/content$/);
      if (req.method === "GET" && assetMatch) {
        const asset = gateway.getAssetInfo(decodeURIComponent(assetMatch[1]));
        if (!asset || (!requireKey && !isLoopback && !gateway.mayDownloadWithoutKey(asset, remoteAddr))) return sendJson(res, 404, { error: "Asset not found" });
        const check = verifyPathInsideRoots(asset.file_path, [outputDir]);
        if (!check.allowed) return sendJson(res, 403, { error: check.reason });
        return streamFileWithRange(req, res, check.resolved);
      }

      const assetExtendMatch = pathname.match(/^\/v1\/assets\/([^/]+)\/extend$/);
      if (req.method === "POST" && assetExtendMatch) {
        const body = await readBody(req);
        const extRes = await gateway.createExtendChain(decodeURIComponent(assetExtendMatch[1]), body, {
          headerIdempotencyKey: req.headers["idempotency-key"] || "",
        });
        return sendJson(res, extRes.deduped ? 200 : 202, extRes);
      }

      const assetDelMatch = pathname.match(/^\/v1\/assets\/([^/]+)$/);
      if (req.method === "DELETE" && assetDelMatch) {
        try {
          return sendJson(res, 200, gateway.deleteAssetOutput(decodeURIComponent(assetDelMatch[1])));
        } catch (err) {
          return sendJson(res, err.statusCode || 400, { ok: false, error: String(err.message || err) });
        }
      }

      const convMatch = pathname.match(/^\/v1\/conversations\/([^/]+)$/);
      if (req.method === "GET" && convMatch) {
        const conv = gateway.getConversation(decodeURIComponent(convMatch[1]));
        if (!conv) return sendJson(res, 404, { error: "Conversation not found" });
        return sendJson(res, 200, conv);
      }

      const convExtMatch = pathname.match(/^\/v1\/conversations\/([^/]+)\/extend$/);
      if (req.method === "POST" && convExtMatch) {
        const body = await readBody(req);
        const extRes = await gateway.createExtendChainByConversation(decodeURIComponent(convExtMatch[1]), body, {
          headerIdempotencyKey: req.headers["idempotency-key"] || "",
        });
        return sendJson(res, extRes.deduped ? 200 : 202, extRes);
      }

      const extendChainMatch = pathname.match(/^\/v1\/extend-chains\/([^/]+)$/);
      if (req.method === "GET" && extendChainMatch) {
        const id = decodeURIComponent(extendChainMatch[1]);
        const waitSec = Number(urlObj.searchParams.get("wait") || urlObj.searchParams.get("wait_seconds") || 0);
        const chain = await gateway.waitOrGetExtendChain(id, waitSec);
        if (!chain) return sendJson(res, 404, { error: "Extend chain not found" });
        return sendJson(res, 200, chain);
      }

      const extendCancelMatch = pathname.match(/^\/v1\/extend-chains\/([^/]+)\/cancel$/);
      if (req.method === "POST" && extendCancelMatch) {
        return sendJson(res, 200, gateway.cancelExtendChain(decodeURIComponent(extendCancelMatch[1])));
      }

      // --- muse2api Compatibility Aliases (`/v1/videos/:id`, `/v1/images/tasks`) ---
      const videoGetMatch = pathname.match(/^\/v1\/videos\/([^/]+)$/);
      if (req.method === "GET" && videoGetMatch) {
        const id = decodeURIComponent(videoGetMatch[1]);
        const waitSec = Number(urlObj.searchParams.get("wait") || urlObj.searchParams.get("wait_seconds") || 0);
        const job = await gateway.waitOrGetMuseJob(id, waitSec);
        if (!job) return sendJson(res, 404, { error: "Video job not found" });
        return sendJson(res, 200, job);
      }

      if (req.method === "POST" && pathname === "/v1/images/tasks") {
        link.metrics.mediaJobsTotal += 1;
        const body = await readBody(req);
        const sub = await gateway.createMuseJob({ ...body, kind: "image" }, {
          headerIdempotencyKey: req.headers["idempotency-key"] || "",
        });
        return sendJson(res, sub.deduped ? 200 : 202, { ok: true, task: sub.jobs?.[0] || null, ...sub });
      }

      const imgTaskGetMatch = pathname.match(/^\/v1\/images\/tasks\/([^/]+)$/);
      if (req.method === "GET" && imgTaskGetMatch) {
        const id = decodeURIComponent(imgTaskGetMatch[1]);
        const waitSec = Number(urlObj.searchParams.get("wait") || urlObj.searchParams.get("wait_seconds") || 0);
        const job = await gateway.waitOrGetMuseJob(id, waitSec);
        if (!job) return sendJson(res, 404, { error: "Image task not found" });
        return sendJson(res, 200, { ok: true, task: job, ...job });
      }

      // --- Native Employees & Tasks (`/v1/employees*`, `/v1/tasks*`) ---
      if (req.method === "GET" && pathname === "/v1/employees") {
        return sendJson(res, 200, employees.listEmployees());
      }
      if (req.method === "POST" && pathname === "/v1/employees") {
        return sendJson(res, 201, employees.createEmployee(await readBody(req)));
      }
      const empSyncMatch = pathname.match(/^\/v1\/employees\/([^/]+)\/sync$/);
      if (req.method === "POST" && empSyncMatch) {
        return sendJson(res, 200, await employees.syncEmployeeFiles(decodeURIComponent(empSyncMatch[1])));
      }
      const empFilesMatch = pathname.match(/^\/v1\/employees\/([^/]+)\/files$/);
      if (req.method === "GET" && empFilesMatch) {
        return sendJson(res, 200, employees.listEmployeeFiles(decodeURIComponent(empFilesMatch[1])));
      }
      const empFileContentMatch = pathname.match(/^\/v1\/employees\/([^/]+)\/files\/content$/);
      if (empFileContentMatch && req.method === "GET") {
        const rel = urlObj.searchParams.get("path") || "";
        const fileRes = employees.readEmployeeFile(decodeURIComponent(empFileContentMatch[1]), rel);
        if (!fileRes) return sendJson(res, 404, { error: "File not found" });
        return sendJson(res, 200, fileRes);
      }
      if (empFileContentMatch && (req.method === "PUT" || req.method === "POST")) {
        const body = await readBody(req);
        return sendJson(res, 200, await employees.writeEmployeeFile(decodeURIComponent(empFileContentMatch[1]), body.path || "", body));
      }
      const empAccMatch = pathname.match(/^\/v1\/employees\/([^/]+)\/account$/);
      if (req.method === "POST" && empAccMatch) {
        const body = await readBody(req);
        return sendJson(res, 200, employees.setAccount(decodeURIComponent(empAccMatch[1]), body.account, body.mode));
      }
      const empOneMatch = pathname.match(/^\/v1\/employees\/([^/]+)$/);
      if (empOneMatch && req.method === "GET") {
        const one = employees.getEmployee(decodeURIComponent(empOneMatch[1]));
        if (!one) return sendJson(res, 404, { error: "Employee not found" });
        return sendJson(res, 200, one);
      }
      if (empOneMatch && req.method === "PATCH") {
        return sendJson(res, 200, employees.updateEmployee(decodeURIComponent(empOneMatch[1]), await readBody(req)));
      }
      if (empOneMatch && req.method === "DELETE") {
        return sendJson(res, 200, employees.deleteEmployee(decodeURIComponent(empOneMatch[1]), await readBody(req)));
      }

      if (req.method === "GET" && pathname === "/v1/tasks") {
        return sendJson(res, 200, employees.listTasks({
          employee: urlObj.searchParams.get("employee") || "",
          status: urlObj.searchParams.get("status") || "",
          before: urlObj.searchParams.get("before") || "",
          limit: Number(urlObj.searchParams.get("limit")) || 30,
        }));
      }
      if (req.method === "POST" && pathname === "/v1/tasks") {
        const body = await readBody(req);
        const resTask = await employees.createTask(body, { headerIdempotencyKey: req.headers["idempotency-key"] || "" });
        return sendJson(res, resTask.deduped ? 200 : 202, resTask);
      }
      const taskWaitMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/wait$/);
      if (req.method === "GET" && taskWaitMatch) {
        const w = await employees.waitTask(decodeURIComponent(taskWaitMatch[1]), Number(urlObj.searchParams.get("wait") || urlObj.searchParams.get("timeout_seconds") || 50));
        if (!w) return sendJson(res, 404, { error: "Task not found" });
        return sendJson(res, 200, w);
      }
      const taskReplyMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/reply$/);
      if (req.method === "POST" && taskReplyMatch) {
        const body = await readBody(req);
        return sendJson(res, 200, employees.replyTask(decodeURIComponent(taskReplyMatch[1]), body.message || ""));
      }
      const taskCancelMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/cancel$/);
      if (req.method === "POST" && taskCancelMatch) {
        return sendJson(res, 200, employees.cancelTask(decodeURIComponent(taskCancelMatch[1])));
      }
      const taskRerunMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/rerun$/);
      if (req.method === "POST" && taskRerunMatch) {
        return sendJson(res, 200, employees.rerunTask(decodeURIComponent(taskRerunMatch[1])));
      }
      const taskGetMatch = pathname.match(/^\/v1\/tasks\/([^/]+)$/);
      if (req.method === "GET" && taskGetMatch) {
        const t = employees.getTask(decodeURIComponent(taskGetMatch[1]));
        if (!t) return sendJson(res, 404, { error: "Task not found" });
        return sendJson(res, 200, t);
      }

      // --- Streamable HTTP MCP Endpoint (supports batch arrays & notifications) ---
      if (req.method === "POST" && pathname === "/mcp") {
        const body = await readBody(req);
        if (Array.isArray(body)) {
          const replies = [];
          for (const item of body) {
            const r = await handleMcpCall(item);
            if (r !== null) replies.push(r);
          }
          if (!replies.length) {
            res.writeHead(202);
            return res.end();
          }
          return sendJson(res, 200, replies);
        }
        const rpcRes = await handleMcpCall(body);
        if (rpcRes === null) {
          res.writeHead(202);
          return res.end();
        }
        return sendJson(res, 200, rpcRes);
      }

      // --- OpenAI / Anthropic / Codex / Video Gateway (`/v1/*`) ---
      if (req.method === "GET" && pathname === "/v1/models") {
        return sendJson(res, 200, gateway.listModels());
      }

      if (req.method === "POST" && pathname === "/v1/chat/completions") {
        link.metrics.chatCompletionsTotal += 1;
        const body = await readBody(req);
        const result = await gateway.runChat({
          messages: body.messages || [],
          model: body.model || "memuse-chat",
          useRag: Boolean(body.use_rag),
          conversationId: body.conversation_id || body.muse_conversation_id || null,
          account: body.account || "auto",
        });

        const chatId = "chatcmpl-" + crypto.randomBytes(8).toString("hex");
        const created = Math.floor(Date.now() / 1000);

        if (body.stream) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          // Stream chunks smoothly
          const text = result.text || "";
          const chunkSize = 48;
          for (let i = 0; i < text.length; i += chunkSize) {
            const piece = text.slice(i, i + chunkSize);
            const frame = {
              id: chatId,
              object: "chat.completion.chunk",
              created,
              model: result.model,
              choices: [{ index: 0, delta: i === 0 ? { role: "assistant", content: piece } : { content: piece }, finish_reason: null }],
            };
            res.write(`data: ${JSON.stringify(frame)}\n\n`);
          }
          const doneFrame = {
            id: chatId,
            object: "chat.completion.chunk",
            created,
            model: result.model,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          };
          res.write(`data: ${JSON.stringify(doneFrame)}\n\n`);
          res.write("data: [DONE]\n\n");
          return res.end();
        }

        return sendJson(res, 200, {
          id: chatId,
          object: "chat.completion",
          created,
          model: result.model,
          conversation_id: result.conversation_id,
          muse_conversation_id: result.muse_conversation_id || null,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: result.text },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: (result.text || "").length, total_tokens: (result.text || "").length },
        });
      }

      // Anthropic `/v1/messages` compatibility
      if (req.method === "POST" && pathname === "/v1/messages") {
        link.metrics.chatCompletionsTotal += 1;
        const body = await readBody(req);
        const sysMsgs = body.system ? [{ role: "system", content: String(body.system) }] : [];
        const result = await gateway.runChat({
          messages: [...sysMsgs, ...(body.messages || [])],
          model: body.model || "memuse-chat",
          useRag: Boolean(body.use_rag),
          conversationId: body.conversation_id || body.muse_conversation_id || null,
          account: body.account || "auto",
        });
        return sendJson(res, 200, {
          id: "msg_" + crypto.randomBytes(8).toString("hex"),
          type: "message",
          role: "assistant",
          model: result.model,
          content: [{ type: "text", text: result.text }],
          stop_reason: "end_turn",
          usage: { input_tokens: 0, output_tokens: (result.text || "").length },
        });
      }

      // OpenAI `/v1/responses` compatibility (Codex CLI)
      if (req.method === "POST" && pathname === "/v1/responses") {
        link.metrics.chatCompletionsTotal += 1;
        const body = await readBody(req);
        const input = body.input;
        const msgs = Array.isArray(input)
          ? input
          : [{ role: "user", content: String(input || "") }];
        const result = await gateway.runChat({
          messages: msgs,
          model: body.model || "memuse-chat",
          useRag: Boolean(body.use_rag),
          conversationId: body.conversation_id || body.muse_conversation_id || null,
          account: body.account || "auto",
        });
        return sendJson(res, 200, {
          id: "resp_" + crypto.randomBytes(8).toString("hex"),
          object: "response",
          created_at: Math.floor(Date.now() / 1000),
          status: "completed",
          model: result.model,
          output_text: result.text,
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: result.text }],
            },
          ],
        });
      }

      // OpenAI `/v1/images/generations` & `/v1/images/edits`
      if (req.method === "POST" && (pathname === "/v1/images/generations" || pathname === "/v1/images/edits")) {
        link.metrics.mediaJobsTotal += 1;
        const body = await readBody(req);
        const gen = await gateway.generateMedia({
          kind: "image",
          prompt: body.prompt,
          referencesBase64: body.references || (body.image ? [body.image] : []),
          account: body.account || "auto",
          wait: body.wait !== false,
          directOutput: body.direct_output !== false,
        });
        const urls = (gen.job?.outputs || []).map((o) => ({
          url: o.download_url,
          asset_id: o.asset_id,
          width: o.width,
          height: o.height,
        }));
        return sendJson(res, 200, {
          created: Math.floor(Date.now() / 1000),
          job_id: gen.job?.id,
          status: gen.job?.status,
          data: urls,
        });
      }

      // `/v1/videos` & `/v1/videos/generations`
      if (req.method === "POST" && (pathname === "/v1/videos" || pathname === "/v1/videos/generations")) {
        link.metrics.mediaJobsTotal += 1;
        const body = await readBody(req);
        const gen = await gateway.generateMedia({
          kind: "video",
          prompt: body.prompt,
          referencesBase64: body.references || (body.image ? [body.image] : []),
          referenceIds: body.reference_ids || (body.reference_id ? [body.reference_id] : []),
          account: body.account || "auto",
          wait: Boolean(body.wait),
          waitSeconds: Number(body.wait_seconds) || 0,
          directOutput: body.direct_output !== false,
          r10: Boolean(body.r10),
          requestId: body.request_id || req.headers["idempotency-key"] || "",
        });
        return sendJson(res, gen.queued ? 202 : 200, gen);
      }

      // --- MeMuse Studio API (`/api/*`) ---
      if (req.method === "GET" && pathname === "/api/overview") {
        const health = await gateway.checkMuse4AIHealth();
        const snap = db.readMuse4AISnapshot();
        const quant = rankMusePoolQuant(snap, gateway.telemetry);
        const kameleoStatus = await kameleo.getStatus();
        return sendJson(res, 200, {
          version: MEMUSE_VERSION,
          reposIntegrated: REPO_MATRIX_17.length,
          muse4ai: health,
          muse4aiFallback: muse4aiFallbackEnabled(db),
          kameleo: kameleoStatus,
          ffmpeg: locateFfmpeg(),
          pool: snap.summary || null,
          countryPool171: proxyPool.getSummary(),
          proxies: (snap.proxies || []).slice(0, 60),
          employees: snap.employees || [],
          quantPool: quant,
          ragDocsCount: rag.docs.length,
          memoriesCount: db.listMemories().length,
          goalsCount: db.listGoals().length,
          timedGrantActive: link.isTimedGrantActive(),
          metrics: link.metrics,
          persona: db.getSetting("persona"),
        });
      }

      // --- Dedicated API & Agent Setup Page (`/api-agent`, Muse4AI Settings › API & Agent style) ---
      if (req.method === "GET" && pathname === "/api-agent") {
        return streamFileWithRange(req, res, path.join(publicDir, "api-agent.html"));
      }

      if (req.method === "GET" && pathname === "/api/agent-setup/info") {
        const port = Number(server.address()?.port || process.env.MEMUSE_PORT || 47899);
        // Only offer addresses this server really answers on: none beyond 127.0.0.1 unless it was started for the LAN.
        const boundHost = String(server.address()?.address || "127.0.0.1");
        const lanOpen = !["127.0.0.1", "::1"].includes(boundHost);
        const lanAddresses = [];
        if (lanOpen && !["0.0.0.0", "::"].includes(boundHost)) {
          lanAddresses.push(`http://${boundHost}:${port}`);
        } else if (lanOpen) {
          for (const nets of Object.values(os.networkInterfaces())) {
            for (const net of nets || []) {
              if (net.family === "IPv4" && !net.internal) {
                lanAddresses.push(`http://${net.address}:${port}`);
              }
            }
          }
        }
        const skillPath = path.join(ROOT_DIR, "skill", "memuse", "SKILL.md");
        const claudeSkillPath = path.join(os.homedir(), ".claude", "skills", "memuse", "SKILL.md");
        const accInfo = gateway.listAccounts();
        const gov = gateway.getSafetyGovernorStatus();
        return sendJson(res, 200, {
          ok: true,
          running: true,
          port,
          localUrl: `http://127.0.0.1:${port}`,
          lanAddresses,
          lanOpen,
          accessMode: String(db.getSetting("apiAccessMode", "private_network")),
          requireApiKey: Boolean(db.getSetting("requireApiKey", false)),
          firewallCommand: `New-NetFirewallRule -DisplayName "MeMuse ${port} API" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow -Profile Private`,
          endpoints: {
            status: "/v1/status",
            jobs: "/v1/jobs",
            references: "/v1/references",
            videos: "/v1/videos",
            images: "/v1/images/generations",
            chat: "/v1/chat/completions",
            messages: "/v1/messages",
            responses: "/v1/responses",
            employees: "/v1/employees",
            tasks: "/v1/tasks",
            mcp: "/mcp",
            openapi: "/v1/openapi.json",
            metrics: "/metrics",
          },
          mcpToolsCount: MCP_TOOLS.length,
          skill: {
            available: fs.existsSync(skillPath),
            claudeInstalled: fs.existsSync(claudeSkillPath),
            claudeDisplayPath: "~/.claude/skills/memuse/SKILL.md",
          },
          pool: {
            ready: accInfo.ready,
            total: accInfo.total,
            busy: accInfo.busy,
            maxConcurrent: gov.max_global_concurrent,
            activeRunning: gov.active_running,
            availableSlots: gov.available_slots,
          },
          tokens: link.listTokens(),
        });
      }

      if (req.method === "POST" && pathname === "/api/agent-setup/access") {
        const body = await readBody(req);
        let nextMode = String(db.getSetting("apiAccessMode", "private_network"));
        if (body.accessMode !== undefined) {
          const cand = String(body.accessMode || "").trim();
          if (!["localhost_only", "private_network"].includes(cand)) {
            return sendJson(res, 400, { ok: false, error: `Invalid accessMode: ${cand}` });
          }
          nextMode = cand;
          db.setSetting("apiAccessMode", nextMode);
        }
        let nextRequireKey = Boolean(db.getSetting("requireApiKey", false));
        if (body.requireApiKey !== undefined) {
          nextRequireKey = Boolean(body.requireApiKey);
          db.setSetting("requireApiKey", nextRequireKey);
        }
        return sendJson(res, 200, { ok: true, accessMode: nextMode, requireApiKey: nextRequireKey });
      }

      if (req.method === "GET" && pathname === "/api/agent-setup/skill") {
        const skillPath = path.join(ROOT_DIR, "skill", "memuse", "SKILL.md");
        const content = fs.existsSync(skillPath)
          ? fs.readFileSync(skillPath, "utf8")
          : "# MeMuse Skill\n\nUse MCP endpoint `/mcp` or REST endpoints `/v1/status`, `/v1/jobs`, `/v1/references`, `/v1/employees`, `/v1/tasks`.\n";
        const agentInstructions = [
          "You can generate videos, images, and chat replies using MeMuse.",
          "- MCP endpoint: <BASE_URL>/mcp (Streamable HTTP, pass your API key in Authorization: Bearer header).",
          "- REST endpoints:",
          "  - GET  /v1/status — check live account pool & safety governor slots.",
          "  - POST /v1/references — upload a reference image (raw bytes + Content-Type + X-File-Name) -> reference_id.",
          "  - POST /v1/jobs — submit { kind: 'video'|'image'|'chat', prompt, reference_id?, account: 'auto', request_id? }.",
          "  - GET  /v1/jobs/:id?wait=30 — long-poll job status and output download URLs.",
          "  - POST /v1/chat/completions, /v1/messages, /v1/responses — OpenAI/Anthropic/Codex compatible.",
          "  - GET/POST /v1/employees and /v1/tasks — manage persistent Muse employees & tasks.",
          "- Note: This instruction block never contains an API key. Add your own key in your agent settings.",
        ].join("\n");
        if (urlObj.searchParams.get("download") === "1") {
          const buf = Buffer.from(content, "utf8");
          res.writeHead(200, {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": 'attachment; filename="SKILL.md"',
            "Content-Length": buf.length,
          });
          return res.end(buf);
        }
        return sendJson(res, 200, { ok: true, filename: "SKILL.md", content, agentInstructions });
      }

      if (req.method === "POST" && pathname === "/api/agent-setup/install-claude-skill") {
        if (!isLoopback) {
          return sendJson(res, 403, { ok: false, error: "Loopback 127.0.0.1 only" });
        }
        const skillPath = path.join(ROOT_DIR, "skill", "memuse", "SKILL.md");
        if (!fs.existsSync(skillPath)) {
          return sendJson(res, 404, { ok: false, error: "SKILL.md not found in project" });
        }
        const destDir = path.join(os.homedir(), ".claude", "skills", "memuse");
        fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(skillPath, path.join(destDir, "SKILL.md"));
        return sendJson(res, 200, { ok: true, installed: true, displayPath: "~/.claude/skills/memuse/SKILL.md" });
      }

      if (req.method === "POST" && pathname === "/api/agent-setup/test") {
        const t0 = Date.now();
        const body = await readBody(req);
        const apiKey = String(body.apiKey || "").trim();
        const principal = apiKey ? link.authenticateAgentToken(apiKey) : null;
        const acc = gateway.listAccounts();
        const gov = gateway.getSafetyGovernorStatus();
        return sendJson(res, 200, {
          ok: true,
          latencyMs: Date.now() - t0,
          keyChecked: Boolean(apiKey),
          keyValid: apiKey ? Boolean(principal) : null,
          keyName: principal?.name || null,
          keyScopes: principal?.scopes || null,
          readyAccounts: acc.ready,
          totalAccounts: acc.total,
          activeRunning: gov.active_running,
          maxConcurrent: gov.max_global_concurrent,
          mcpToolsCount: MCP_TOOLS.length,
        });
      }

      // --- Dedicated Account Manager GUI (`/accounts`) & APIs ---
      if (req.method === "GET" && pathname === "/accounts") {
        return streamFileWithRange(req, res, path.join(publicDir, "accounts.html"));
      }

      if (req.method === "GET" && pathname === "/api/accounts/manage") {
        const accSnap = gateway.listAccounts();
        const gwById = new Map((accSnap.accounts || []).map((a) => [a.id, a]));
        const rawRows = db.db
          .prepare(
            "SELECT id, alias, email, country, source, state, muse_ready, proxy_key, session_tag, exit_ip_masked, today_count, fail_count, cooldown_until, last_used_at, notes, created_at, updated_at, cookies_json, (team_bundle IS NOT NULL AND length(team_bundle) > 0) AS has_team_bundle FROM kameleo_profiles ORDER BY muse_ready DESC, updated_at DESC"
          )
          .all();

        const nowMs = Date.now();
        const activeIpCounts = new Map();
        const allIpCounts = new Map();
        const countries = {};
        const sources = {};
        let readyFlagTotal = 0;
        let activeUsableNow = 0;
        let busyNow = 0;
        let cooldownNow = 0;
        let manualNow = 0;

        const items = rawRows.map((r) => {
          const gw = gwById.get(r.id) || {};
          let cookieCount = 0;
          let hasOneTap = false;
          let hasHatchSess = false;
          let hasVml = false;
          if (r.cookies_json) {
            try {
              const parsed = JSON.parse(r.cookies_json);
              if (Array.isArray(parsed)) {
                cookieCount = parsed.length;
                for (const c of parsed) {
                  const n = String(c?.name || "");
                  if (n === "__Host-hatch_one_tap") hasOneTap = true;
                  else if (n === "hatch_sess") hasHatchSess = true;
                  else if (n === "hatch_vml") hasVml = true;
                }
              }
            } catch {}
          }
          const isFlagReady = Number(r.muse_ready) === 1;
          if (isFlagReady) readyFlagTotal += 1;
          const isCooling = Boolean(r.cooldown_until && Number(r.cooldown_until) > nowMs);
          const group = gw.group || (!isFlagReady ? "needs_login" : isCooling ? "cooldown" : "ready");
          if (group === "ready" || group === "busy") {
            activeUsableNow += 1;
            if (group === "busy") busyNow += 1;
            if (r.exit_ip_masked) activeIpCounts.set(r.exit_ip_masked, (activeIpCounts.get(r.exit_ip_masked) || 0) + 1);
          } else if (group === "cooldown") {
            cooldownNow += 1;
          } else {
            manualNow += 1;
          }
          if (r.exit_ip_masked) allIpCounts.set(r.exit_ip_masked, (allIpCounts.get(r.exit_ip_masked) || 0) + 1);

          const cCode = String(r.country || "US").toUpperCase();
          countries[cCode] = (countries[cCode] || 0) + 1;
          const src = String(r.source || "browser");
          if (!sources[src]) sources[src] = { total: 0, ready: 0, manual: 0, cooldown: 0 };
          sources[src].total += 1;
          if (group === "ready" || group === "busy") sources[src].ready += 1;
          else if (group === "cooldown") sources[src].cooldown += 1;
          else sources[src].manual += 1;

          return {
            id: r.id,
            alias: r.alias,
            email: r.email || "",
            country: cCode,
            source: src,
            state: r.state || (isFlagReady ? "ready" : "manual"),
            group,
            muse_ready: isFlagReady,
            ready: Boolean(gw.ready),
            execution: gw.execution || { http_state: isFlagReady ? "ok" : "down", running_http: 0, actual_running_http: 0, running_ui: 0, reason: "" },
            proxy_key: r.proxy_key || null,
            proxy_port: gw.proxy_port || null,
            session_tag: r.session_tag || null,
            proxy_session_user: gw.proxy_session_user || null,
            exit_ip_masked: r.exit_ip_masked || null,
            today_count: Number(r.today_count || 0),
            fail_count: Number(r.fail_count || 0),
            cooldown_until: r.cooldown_until ? Number(r.cooldown_until) : null,
            last_used_at: r.last_used_at || null,
            notes: r.notes || "",
            created_at: r.created_at,
            updated_at: r.updated_at,
            cookie_count: cookieCount,
            has_cookies: cookieCount > 0,
            has_one_tap: hasOneTap,
            has_hatch_sess: hasHatchSess,
            has_vml: hasVml,
            has_team_bundle: Boolean(r.has_team_bundle),
          };
        });

        const dupActiveIps = [];
        for (const [ip, count] of activeIpCounts.entries()) {
          if (count > 1) dupActiveIps.push({ ip, count });
        }
        const dupAllIps = [];
        for (const [ip, count] of allIpCounts.entries()) {
          if (count > 1) dupAllIps.push({ ip, count });
        }

        const sinceIso = new Date(nowMs - 24 * 3600_000).toISOString();
        const recentJobs = { total: 0, succeeded: 0, failed: 0, running: 0, queued: 0, cancelled: 0, video: 0, image: 0, chat: 0 };
        try {
          const jRows = db.db
            .prepare("SELECT status, kind, COUNT(*) AS cnt FROM muse_jobs WHERE created_at >= ? GROUP BY status, kind")
            .all(sinceIso);
          for (const jr of jRows) {
            const cnt = Number(jr.cnt || 0);
            recentJobs.total += cnt;
            if (recentJobs[jr.status] !== undefined) recentJobs[jr.status] += cnt;
            if (recentJobs[jr.kind] !== undefined) recentJobs[jr.kind] += cnt;
          }
        } catch {}

        const kamSt = await kameleo.getStatus().catch(() => ({}));
        return sendJson(res, 200, {
          ok: true,
          generated_at: new Date(nowMs).toISOString(),
          ip_hygiene: {
            total_profiles: rawRows.length,
            ready_flag_total: readyFlagTotal,
            active_usable_now: activeUsableNow,
            busy_now: busyNow,
            cooldown_now: cooldownNow,
            manual_now: manualNow,
            unique_active_ips: activeIpCounts.size,
            duplicate_active_ips: dupActiveIps,
            duplicate_all_ips: dupAllIps,
            countries,
          },
          sources_summary: sources,
          recent_jobs_24h: recentJobs,
          safety_governor: gateway.getSafetyGovernorStatus(),
          kameleo: {
            engine_online: Boolean(kamSt.online),
            memuse_running: Number(kamSt.memuseRunningCount ?? 0),
            external_running: Number(kamSt.externalRunningCount ?? 0),
            active_engine: kamSt.activeEngine || "native",
          },
          items,
        });
      }

      if (req.method === "POST" && pathname === "/api/accounts/bulk-action") {
        const body = await readBody(req);
        const action = String(body.action || "").trim().toLowerCase();
        const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map((x) => String(x || "").trim()).filter(Boolean))] : [];
        if (!["enable", "disable", "clear_cooldown", "export_bundles", "delete"].includes(action)) {
          return sendJson(res, 400, { ok: false, error: `Unsupported bulk action: ${action}` });
        }
        if (action === "export_bundles") {
          if (!isLoopback) {
            return sendJson(res, 403, { ok: false, error: "Loopback 127.0.0.1 only" });
          }
          let rows;
          if (ids.length === 0) {
            rows = db.db
              .prepare("SELECT alias, country, team_bundle FROM kameleo_profiles WHERE muse_ready = 1 AND team_bundle IS NOT NULL ORDER BY updated_at DESC")
              .all();
          } else {
            const ph = ids.map(() => "?").join(",");
            rows = db.db
              .prepare(`SELECT alias, country, team_bundle FROM kameleo_profiles WHERE (id IN (${ph}) OR alias IN (${ph})) AND team_bundle IS NOT NULL ORDER BY updated_at DESC`)
              .all(...ids, ...ids);
          }
          return sendJson(res, 200, {
            ok: true,
            action,
            count: rows.length,
            text: rows.map((r) => r.team_bundle).join("\n"),
          });
        }
        if (ids.length === 0) {
          return sendJson(res, 400, { ok: false, error: "Missing target ids" });
        }
        const nowIso = db.now();
        let affected = 0;
        const errors = [];
        if (action === "enable") {
          const stmt = db.db.prepare("UPDATE kameleo_profiles SET muse_ready = 1, state = 'ready', cooldown_until = NULL, fail_count = 0, updated_at = ? WHERE id = ? OR LOWER(alias) = LOWER(?)");
          for (const id of ids) affected += stmt.run(nowIso, id, id).changes;
          gateway._pumpWaitQueue();
        } else if (action === "disable") {
          const stmt = db.db.prepare("UPDATE kameleo_profiles SET muse_ready = 0, state = 'manual', updated_at = ? WHERE id = ? OR LOWER(alias) = LOWER(?)");
          for (const id of ids) affected += stmt.run(nowIso, id, id).changes;
        } else if (action === "clear_cooldown") {
          const stmt = db.db.prepare("UPDATE kameleo_profiles SET cooldown_until = NULL, fail_count = 0, updated_at = ? WHERE id = ? OR LOWER(alias) = LOWER(?)");
          for (const id of ids) affected += stmt.run(nowIso, id, id).changes;
          gateway._pumpWaitQueue();
        } else if (action === "delete") {
          for (const id of ids) {
            try {
              await kameleo.deleteSavedAccount(id);
              affected += 1;
            } catch (err) {
              errors.push({ id, error: String(err.message || err) });
            }
          }
        }
        return sendJson(res, 200, { ok: errors.length === 0, action, requested: ids.length, affected, errors });
      }

      // --- Kameleo Headless CLI Bridge (`/api/kameleo/*`, strictly `tags: ["memuse"]` coexistence) ---
      if (req.method === "GET" && pathname === "/api/kameleo/status") {
        return sendJson(res, 200, {
          ...(await kameleo.getStatus()),
          runtimeMode: db.getSetting("runtimeMode", "auto"),
          browserPath: db.getSetting("browserPath", ""),
        });
      }

      if (req.method === "POST" && pathname === "/api/kameleo/ensure-engine") {
        return sendJson(res, 200, await kameleo.ensureEngineOnline());
      }

      if (req.method === "GET" && pathname === "/api/kameleo/profiles") {
        return sendJson(res, 200, { items: kameleo.listProfiles() });
      }

      if (req.method === "POST" && pathname === "/api/kameleo/autologin") {
        const body = await readBody(req);
        return sendJson(res, 200, await kameleo.autoLoginBatch(body));
      }

      if (req.method === "GET" && pathname === "/api/kameleo/autologin") {
        return sendJson(res, 200, kameleo.getAutoLoginStatus());
      }

      // --- Import page: preview what a pasted list would do, and report the accounts that did not get in ---
      if (req.method === "POST" && pathname === "/api/accounts/import-preview") {
        const body = await readBody(req);
        return sendJson(res, 200, kameleo.previewImport(body));
      }

      if (req.method === "GET" && pathname === "/api/accounts/import-report") {
        // The text form carries the pasted lines (passwords included): this PC only.
        if (!isLoopback) return sendJson(res, 403, { error: "Loopback 127.0.0.1 only" });
        if (urlObj.searchParams.get("format") !== "txt") return sendJson(res, 200, kameleo.getImportReport());
        const rep = kameleo.getImportReport({ withLines: true });
        const out = [
          `# MeMuse: tài khoản chưa nhập được (${rep.finishedAt || rep.startedAt || ""})`,
          `# Xong ${rep.ready}/${rep.total} · Lỗi ${rep.failed.length} · Cần xử lý tay ${rep.needsAttention.length}`,
          "# Dán lại nguyên file này vào ô nhập để thử lại: các dòng bắt đầu bằng # được bỏ qua.",
        ];
        for (const [title, list] of [["LỖI", rep.failed], ["CẦN XỬ LÝ TAY", rep.needsAttention]]) {
          for (const p of list) {
            out.push("", `# [${title}] ${p.name}: ${String(p.reason).replace(/\s+/g, " ")}`, p.raw || `# (không còn giữ dòng gốc của ${p.name})`);
          }
        }
        const text = out.join("\r\n") + "\r\n";
        res.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": 'attachment; filename="memuse-tai-khoan-loi.txt"',
          "Content-Length": Buffer.byteLength(text),
          "Cache-Control": "no-store",
        });
        return res.end(text);
      }

      if (req.method === "POST" && pathname === "/api/kameleo/open") {
        const body = await readBody(req);
        return sendJson(res, 200, await kameleo.openOrCloseProfile(body));
      }

      if (req.method === "POST" && pathname === "/api/kameleo/stop-idle") {
        return sendJson(res, 200, await kameleo.stopMeMuseProfilesOnly());
      }

      if (req.method === "POST" && pathname === "/api/kameleo/rebalance-unique-gates") {
        return sendJson(res, 200, await kameleo.rebalanceUniqueGates());
      }

      if (req.method === "GET" && pathname === "/api/kameleo/direct-status") {
        return sendJson(res, 200, kameleo.getDirectBridgeStatus());
      }

      if (req.method === "POST" && pathname === "/api/kameleo/direct-probe") {
        const body = await readBody(req);
        return sendJson(res, 200, await kameleo.probeDirectChannels(body));
      }

      if (req.method === "GET" && pathname === "/api/kameleo/export-team-pack") {
        if (!isLoopback) {
          return sendJson(res, 403, { error: "Loopback 127.0.0.1 only" });
        }
        return sendJson(res, 200, kameleo.exportTeamBundles());
      }

      if (req.method === "POST" && pathname === "/api/kameleo/fast-batch") {
        const body = await readBody(req);
        return sendJson(res, 200, await kameleo.runParallelMediaBatch(body));
      }

      if (req.method === "GET" && pathname === "/api/kameleo/fast-batch") {
        return sendJson(res, 200, kameleo.getFastBatchStatus());
      }

      // --- Sign in to an account you already own in a visible browser window (no Kameleo needed) ---
      if (req.method === "POST" && pathname === "/api/accounts/interactive-login") {
        const body = await readBody(req);
        return sendJson(res, 200, await kameleo.startInteractiveLogin(body));
      }

      if (req.method === "GET" && pathname === "/api/accounts/interactive-login") {
        return sendJson(res, 200, kameleo.getInteractiveLoginStatus());
      }

      if (req.method === "POST" && pathname === "/api/smvmail/inbox") {
        const body = await readBody(req);
        if (!body.email) return sendJson(res, 400, { error: "Missing email" });
        return sendJson(res, 200, await readSmvInboxMessagesViaApi(body.email));
      }

      if (req.method === "GET" && pathname === "/api/smvmail/inbox") {
        const email = urlObj.searchParams.get("email") || "";
        if (!email) return sendJson(res, 400, { error: "Missing email query param" });
        return sendJson(res, 200, await readSmvInboxMessagesViaApi(email));
      }

      // --- 171 Multi-Country Proxy Pool & Zero-Popup Chrome Login (`/api/proxies171/*`) ---
      if (req.method === "GET" && pathname === "/api/proxies171/summary") {
        return sendJson(res, 200, proxyPool.getSummary());
      }

      if (req.method === "GET" && pathname === "/api/proxies171/ports") {
        return sendJson(res, 200, {
          items: proxyPool.listPorts({
            country: urlObj.searchParams.get("country") || "",
            onlyHealthy: urlObj.searchParams.get("onlyHealthy") === "1",
          }),
        });
      }

      if (req.method === "POST" && pathname === "/api/proxies171/import") {
        const body = await readBody(req);
        return sendJson(res, 200, proxyPool.importProxyText(body.text || ""));
      }

      if (req.method === "POST" && pathname === "/api/proxies171/probe") {
        const body = await readBody(req);
        return sendJson(res, 200, await proxyPool.probeAllPorts({ onlyFailedOrUntested: Boolean(body.onlyFailedOrUntested) }));
      }

      if (req.method === "GET" && pathname === "/api/proxies171/profiles") {
        return sendJson(res, 200, { items: proxyPool.listProfiles() });
      }

      if (req.method === "POST" && pathname === "/api/proxies171/profiles") {
        const body = await readBody(req);
        return sendJson(res, 200, proxyPool.createOrGetProfile(body));
      }

      if (req.method === "POST" && pathname === "/api/proxies171/login") {
        const body = await readBody(req);
        return sendJson(res, 200, await proxyPool.launchLoginBrowser(body));
      }

      if (req.method === "POST" && pathname === "/api/proxies171/rebind") {
        const body = await readBody(req);
        return sendJson(res, 200, proxyPool.rebindProfileProxy(body));
      }

      if (req.method === "POST" && pathname === "/api/proxies171/tunnel") {
        const body = await readBody(req);
        const picked = proxyPool.pickOptimalPort({ country: body.country || "", proxyKey: body.proxyKey || "" });
        const t = await proxyPool.ensureLocalTunnel(picked.key);
        return sendJson(res, 200, { ok: true, localUrl: t.localUrl, proxyKey: picked.key, country: picked.country, port: picked.port });
      }

      if (req.method === "GET" && pathname === "/api/proxies171/export-local") {
        if (!isLoopback) {
          return sendJson(res, 403, { error: "Loopback 127.0.0.1 only" });
        }
        const onlyHealthy = urlObj.searchParams.get("onlyHealthy") === "1";
        const country = urlObj.searchParams.get("country") || "";
        const text = proxyPool.exportRawLinesForLocalMuse4AI({ onlyHealthy, country });
        return sendJson(res, 200, { ok: true, count: text ? text.split("\n").length : 0, text });
      }

      // --- Xuong-Phim-Muse R10 Shot Compiler, Never-Resend Classifier & J/L-Cut Assembly (`/api/xuong/*`) ---
      if (req.method === "GET" && pathname === "/api/xuong/specs") {
        return sendJson(res, 200, MUSE_MEASURED_SPECS);
      }

      if (req.method === "POST" && pathname === "/api/xuong/compile-shot") {
        const body = await readBody(req);
        return sendJson(res, 200, compileXuongShotPrompt(body));
      }

      if (req.method === "POST" && pathname === "/api/xuong/cut-plan") {
        const body = await readBody(req);
        const window = tinhCuaSoCat(body);
        const jlOffsets = Array.isArray(body.shots) ? tinhJLCuts(body.shots) : [];
        const report = Array.isArray(body.reportShots)
          ? taoBaoCaoCanXem(body.projectTitle || "Dự Án Muse", body.episodeNo || 1, body.reportShots)
          : null;
        return sendJson(res, 200, { window, jlOffsets, ledgerAction: phanLoaiViec(body.ledgerRecord || null), report });
      }

      if (req.method === "POST" && pathname === "/api/xuong/inspect-raster") {
        const body = await readBody(req);
        const buf = Buffer.from(String(body.base64 || ""), "base64");
        return sendJson(res, 200, inspectRasterBuffer(buf, body.aspectRatio || null));
      }

      if (req.method === "GET" && pathname === "/api/repos") {
        return sendJson(res, 200, { count: REPO_MATRIX_17.length, repos: REPO_MATRIX_17 });
      }

      if (req.method === "POST" && pathname === "/api/gateway/preview-prompt") {
        const body = await readBody(req);
        return sendJson(res, 200, {
          prepared: preparePromptWithDirectGuard(body.prompt, {
            kind: body.kind || "video",
            referenceCount: Number(body.referenceCount) || 0,
            directOutput: body.directOutput !== false,
          }),
        });
      }

      // Music & Media Library
      if (req.method === "POST" && pathname === "/api/music/compose") {
        link.metrics.musicRendersTotal += 1;
        const body = await readBody(req);
        return sendJson(res, 200, music.renderFullBundle(body));
      }

      if (req.method === "POST" && pathname === "/api/music/duck") {
        const body = await readBody(req);
        requireOwnFiles(body.voicePath, body.bgmPath);
        return sendJson(res, 200, music.duckBgmUnderVoiceover(body));
      }

      if (req.method === "GET" && pathname === "/api/media/library") {
        return sendJson(res, 200, music.scanMediaLibrary());
      }

      if (req.method === "POST" && pathname === "/api/media/m3u8") {
        return sendJson(res, 200, music.exportM3U8());
      }

      if (req.method === "GET" && pathname === "/api/media/stream") {
        const target = urlObj.searchParams.get("path") || "";
        const snap = db.readMuse4AISnapshot();
        const allowed = [outputDir, snap.settings?.libraryDir || path.join(os.homedir(), "Muse4AI")].filter(Boolean);
        const check = verifyPathInsideRoots(target, allowed);
        if (!check.allowed) return sendJson(res, 403, { error: check.reason });
        if (!gateway.mayReadFile(check.resolved)) return sendJson(res, 404, { error: "Not Found" });
        return streamFileWithRange(req, res, check.resolved);
      }

      // Avatar Studio & Deliverable QA
      if (req.method === "POST" && pathname === "/api/avatar/plan") {
        const body = await readBody(req);
        return sendJson(res, 200, buildAvatarAndMagicMomentPlan(body));
      }

      if (req.method === "POST" && pathname === "/api/avatar/pose-align") {
        const body = await readBody(req);
        return sendJson(res, 200, alignPoseSequenceToReference(body.refKeypoints, body.drivingSequence));
      }

      if (req.method === "POST" && pathname === "/api/avatar/lipsync-box") {
        const body = await readBody(req);
        return sendJson(res, 200, computeMuseTalkLipSyncBox(body));
      }

      if (req.method === "POST" && pathname === "/api/avatar/mux") {
        const body = await readBody(req);
        requireOwnFiles(body.videoPath, body.audioPath);
        return sendJson(res, 200, muxAvatarDubbing({ ...body, outputDir }));
      }

      if (req.method === "POST" && pathname === "/api/qa/verify") {
        const body = await readBody(req);
        requireOwnFiles(body.filePath);
        return sendJson(res, 200, verifyDeliverableArtifact(body));
      }

      // CSLS Multilingual RAG, Memories & Goals
      if (req.method === "POST" && pathname === "/api/rag/index") {
        const body = await readBody(req);
        return sendJson(res, 200, rag.indexDocument(body));
      }

      if (req.method === "POST" && pathname === "/api/rag/search") {
        const body = await readBody(req);
        return sendJson(res, 200, rag.search(body.query || "", { collection: body.collection || null, topK: body.topK || 6 }));
      }

      if (req.method === "GET" && pathname === "/api/memory") {
        return sendJson(res, 200, { items: db.listMemories(urlObj.searchParams.get("q") || "") });
      }

      if (req.method === "POST" && pathname === "/api/memory") {
        const body = await readBody(req);
        return sendJson(res, 200, db.addMemory(body));
      }

      if (req.method === "POST" && pathname === "/api/memory/forget") {
        const body = await readBody(req);
        return sendJson(res, 200, db.cascadingForget(body.keyword));
      }

      if (req.method === "GET" && pathname === "/api/goals") {
        return sendJson(res, 200, { items: db.listGoals() });
      }

      if (req.method === "POST" && pathname === "/api/goals") {
        const body = await readBody(req);
        return sendJson(res, 200, db.upsertGoal(body));
      }

      // Quant Risk & Factors
      if (req.method === "POST" && pathname === "/api/quant/analyze") {
        const body = await readBody(req);
        const resQuant = analyzeQuantSeries(body);
        const riskParity = body.multiAsset ? computeRiskParityWeights(body.multiAsset) : null;
        return sendJson(res, 200, { ...resQuant, riskParity });
      }

      if (req.method === "GET" && pathname === "/api/quant/pool") {
        const snap = db.readMuse4AISnapshot();
        return sendJson(res, 200, rankMusePoolQuant(snap, gateway.telemetry));
      }

      // Zero-Trust Agent Link, Out-of-Band Approval, Wide-Research & WinOps
      if (req.method === "GET" && pathname === "/api/link/tokens") {
        return sendJson(res, 200, { items: link.listTokens() });
      }

      if (req.method === "POST" && pathname === "/api/link/tokens") {
        const body = await readBody(req);
        // A workspace key with no folder named may only touch MeMuse's own output folder.
        if ((body.scopes || []).includes("workspace") && !(body.allowedRoots || []).length) body.allowedRoots = [outputDir];
        return sendJson(res, 200, link.issueScopedToken(body));
      }

      if (req.method === "POST" && pathname === "/api/link/tokens/revoke") {
        const body = await readBody(req);
        return sendJson(res, 200, link.revokeToken(body.id));
      }

      if (req.method === "GET" && pathname === "/api/link/tasks") {
        return sendJson(res, 200, { items: link.listTasks() });
      }

      if (req.method === "POST" && pathname === "/api/link/tasks") {
        const body = await readBody(req);
        if (body.command && keyScopes && !["workspace", "admin", "*"].some((s) => keyScopes.includes(s))) {
          return sendJson(res, 403, { ok: false, error: { code: "insufficient_scope", message: "Workspace scope required to submit commands" } });
        }
        if (owner) {
          // A key works only in the folders it was given.
          if (body.command && !body.workspaceDir) body.workspaceDir = keyRoots[0];
          const dir = body.workspaceDir ? verifyPathInsideRoots(body.workspaceDir, keyRoots) : null;
          if (dir && !dir.allowed) return sendJson(res, 403, { ok: false, error: { code: "folder_not_allowed", message: "This key may not work in that folder" } });
          if (dir) body.workspaceDir = dir.resolved;
        }
        return sendJson(res, 200, link.createAgentTask(body));
      }

      if (req.method === "POST" && pathname === "/api/link/tasks/run") {
        const body = await readBody(req);
        return sendJson(res, 200, await link.executeTask(body.id));
      }

      if (req.method === "POST" && pathname === "/api/approval/decide") {
        const body = await readBody(req);
        return sendJson(res, 200, link.decideApproval({ taskId: body.taskId, decision: body.decision, pin: body.pin }));
      }

      if (req.method === "GET" && pathname === "/api/approval/status") {
        return sendJson(res, 200, { pinConfigured: link.isApprovalPinConfigured(), timedGrantActive: link.isTimedGrantActive() });
      }

      if (req.method === "POST" && pathname === "/api/approval/pin") {
        const body = await readBody(req);
        return sendJson(res, 200, link.setApprovalPin(body.pin, body.currentPin));
      }

      if (req.method === "POST" && pathname === "/api/approval/timed-grant") {
        const body = await readBody(req);
        return sendJson(res, 200, link.enableTimedGrant(body.minutes, body.pin));
      }

      if (req.method === "POST" && pathname === "/api/approval/emergency-lock") {
        return sendJson(res, 200, link.emergencyLockL1());
      }

      if (req.method === "POST" && pathname === "/api/research/wide") {
        const body = await readBody(req);
        return sendJson(res, 200, await link.runWideResearch(body));
      }

      if (req.method === "POST" && pathname === "/api/channels/notify") {
        const body = await readBody(req);
        return sendJson(res, 200, await link.sendChannelNotification(body));
      }

      if (req.method === "GET" && pathname === "/api/winops/status") {
        return sendJson(res, 200, await link.runWinOps("status"));
      }

      if (req.method === "POST" && pathname === "/api/winops/trim-ram") {
        return sendJson(res, 200, await link.runWinOps("trim-ram"));
      }

      if (req.method === "GET" && pathname === "/api/safety-limits") {
        return sendJson(res, 200, gateway.getSafetyGovernorStatus());
      }

      if (req.method === "POST" && pathname === "/api/safety-limits") {
        const body = await readBody(req);
        if (typeof body.drain === "boolean") {
          // Before a restart: let running jobs finish and keep new ones queued. Not saved, so a restart ends it.
          gateway.draining = body.drain;
          gateway._pumpWaitQueue();
          return sendJson(res, 200, gateway.getSafetyGovernorStatus());
        }
        return sendJson(res, 200, gateway.updateSafetyLimits(body));
      }

      if (req.method === "POST" && pathname === "/api/settings") {
        const body = await readBody(req);
        if ("approvalPin" in body) {
          return sendJson(res, 400, { ok: false, error: "Use POST /api/approval/pin to set or change the PIN" });
        }
        if ("muse4aiFallback" in body && typeof body.muse4aiFallback !== "boolean") {
          return sendJson(res, 400, { ok: false, error: "muse4aiFallback must be true or false" });
        }
        if ("requireApiKey" in body && typeof body.requireApiKey !== "boolean") {
          return sendJson(res, 400, { ok: false, error: "requireApiKey must be true or false" });
        }
        if ("runtimeMode" in body && !["auto", "native", "kameleo"].includes(body.runtimeMode)) {
          return sendJson(res, 400, { ok: false, error: "runtimeMode must be auto, native or kameleo" });
        }
        if (body.browserPath && !(typeof body.browserPath === "string" && fs.existsSync(body.browserPath) && fs.statSync(body.browserPath).isFile())) {
          return sendJson(res, 400, { ok: false, error: "Không tìm thấy trình duyệt ở đường dẫn này." });
        }
        for (const [k, v] of Object.entries(body)) {
          if (["persona", "muse4ai", "muse4aiFallback", "backupLlm", "channels", "requireApiKey", "runtimeMode", "browserPath", "kameleo"].includes(k)) {
            db.setSetting(k, v);
          }
        }
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "GET" && pathname === "/api/logs") {
        return sendJson(res, 200, { items: db.getLogs(100) });
      }

      if (req.method === "GET" && pathname === "/api/error-report") {
        if (!isLoopback) return sendJson(res, 403, { error: "Loopback 127.0.0.1 only" });
        const text = buildErrorReport({
          db: db.db,
          version: MEMUSE_VERSION,
          status: await kameleo.getStatus().catch(() => ({})),
          governor: gateway.getSafetyGovernorStatus(),
          accounts: gateway.listAccounts().accounts || [],
          importReport: kameleo.getImportReport(),
        });
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
        return res.end(text);
      }

      // --- Static Output & Public Studio Files ---
      if (req.method === "GET" && pathname.startsWith("/output/")) {
        const rel = decodeURIComponent(pathname.slice("/output/".length));
        const check = verifyPathInsideRoots(path.join(outputDir, rel), [outputDir]);
        if (!check.allowed) return sendJson(res, 403, { error: check.reason });
        if (!gateway.mayReadFile(check.resolved)) return sendJson(res, 404, { error: "Not Found" });
        return streamFileWithRange(req, res, check.resolved);
      }

      if (req.method === "GET") {
        const cleanRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const check = verifyPathInsideRoots(path.join(publicDir, cleanRel), [publicDir]);
        if (check.allowed && fs.existsSync(check.resolved) && fs.statSync(check.resolved).isFile()) {
          return streamFileWithRange(req, res, check.resolved);
        }
      }

      return sendJson(res, 404, { error: "Not Found", path: pathname });
    } catch (err) {
      db.log("http", "request.error", `${pathname}: ${err.message || err}`, "error");
      const status = Number(err.statusCode) || (/Zero-Trust|PIN|outside_allowed/i.test(String(err.message)) ? 403 : 400);
      if (err.retryAfterSec) res.setHeader("Retry-After", String(err.retryAfterSec));
      return sendJson(res, status, { ok: false, error: String(err.message || err), ...(err.code ? { code: err.code } : {}) });
    }
  });

  server.on("close", () => {
    proxyPool.closeAllTunnels();
  });

  return { server, db, rag, gateway, music, link, proxyPool, kameleo, employees, updater, hooks, homeId };
}

/**
 * Starts the server and prints the connection banner. Used by `node server.mjs` and by the Windows launcher.
 * The default host is this computer only. To share on the LAN run `node server.mjs --lan` or set MEMUSE_HOST=0.0.0.0;
 * other PCs then need an mmk_* key.
 */
export function startMeMuseServer({
  port = Number(process.env.MEMUSE_PORT || 47899),
  host = process.env.MEMUSE_HOST || "127.0.0.1",
  ...appOptions
} = {}) {
  const app = createMeMuseApp(appOptions);
  app.hooks.onShutdownRequest = async () => {
    await stopMeMuseServer(app);
    process.exit(0);
  };
  // Set by MeMuse.exe: with them the app can replace its own file and start the new one with the same options.
  if (process.env.MEMUSE_EXE_PATH) {
    let exeArgs = [];
    try {
      exeArgs = JSON.parse(process.env.MEMUSE_EXE_ARGS || "[]");
    } catch {
      // no options
    }
    app.hooks.autostart = new Autostart({ exePath: process.env.MEMUSE_EXE_PATH, home: process.env.MEMUSE_HOME_DIR || process.cwd(), args: exeArgs });
    app.updater.exePath = process.env.MEMUSE_EXE_PATH;
    app.updater.relaunch = (exe) => {
      if (process.env.MEMUSE_SUPERVISED === "1") {
        // Running without a window: the new copy does too, under its own supervisor.
        const env = { ...process.env };
        delete env.MEMUSE_SUPERVISED;
        childProcess.spawn(exe, [...exeArgs, "--background"], { detached: true, stdio: "ignore", windowsHide: true, env }).unref();
        return;
      }
      // In a console window of its own: a plain detached spawn would leave it running with nothing to see or close.
      const quote = (s) => `"${String(s).replace(/"/g, "")}"`;
      const line = `start "MeMuse" /D ${quote(path.dirname(exe))} ${quote(exe)} ${exeArgs.map((a) => (/[\s&^%]/.test(a) ? quote(a) : a)).join(" ")}`.trim();
      childProcess.spawn("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }).unref();
    };
  }
  return new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(port, host, async () => {
      const lanIps = [];
      for (const nets of Object.values(os.networkInterfaces())) {
        for (const net of nets || []) {
          if (net.family === "IPv4" && !net.internal) lanIps.push(net.address);
        }
      }
      const bootRec = app.gateway.resumeInFlightJobsOnBoot();
      const eng = await app.kameleo.getStatus().catch(() => ({ activeEngine: "none", nativeBrowser: {} }));
      const runtime =
        eng.activeEngine === "kameleo"
          ? "Kameleo"
          : eng.nativeBrowser?.found
            ? `${eng.nativeBrowser.kind || "Chrome/Edge"} on this PC`
            : "no browser found (install Google Chrome or Microsoft Edge)";
      console.log(`[MeMuse v${MEMUSE_VERSION}] Studio & OpenAI/MCP Gateway listening on http://${host}:${port}`);
      console.log(`  - Browser runtime         : ${runtime}`);
      console.log(`  - Boot Reconcile          : resumed=${bootRec.resumed} queued=${bootRec.queuedStarted} review=${bootRec.markedReview} chainsStopped=${bootRec.chainsStopped}`);
      console.log(`  - Local Base URL          : http://127.0.0.1:${port}`);
      if (host === "0.0.0.0") {
        for (const ip of lanIps) {
          console.log(`  - LAN Base URL            : http://${ip}:${port} (requires mmk_* API key)`);
        }
      }
      console.log(`  - OpenAI / Codex Base URL : http://127.0.0.1:${port}/v1`);
      console.log(`  - Streamable MCP Endpoint : http://127.0.0.1:${port}/mcp`);
      console.log(`  - Prometheus Metrics      : http://127.0.0.1:${port}/metrics`);
      resolve({ app, host, port });
    });
  });
}

/** Closes the browser windows MeMuse opened (they would otherwise outlive it on Windows), then the server. */
export async function stopMeMuseServer(app, timeoutMs = 4000) {
  const closeBrowsers = app.kameleo.nativeBrowser.stopIdleProfiles(new Set()).catch(() => {});
  await Promise.race([closeBrowsers, new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  app.server.closeAllConnections?.();
  app.server.close();
}

/** Ctrl+C, closing the console window, or a service stop: shut down cleanly once. */
export function stopOnExitSignals(app) {
  let stopping = false;
  // One failed background task must not take every running job down with it.
  process.on("unhandledRejection", (err) => {
    try { app.db.log("app", "unhandled_rejection", String(err?.stack || err).slice(0, 800), "error"); } catch {}
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await stopMeMuseServer(app);
      process.exit(0);
    });
  }
}

// Run standalone when invoked directly
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  startMeMuseServer(process.argv.includes("--lan") ? { host: "0.0.0.0" } : {})
    .then(({ app }) => stopOnExitSignals(app))
    .catch((err) => {
      console.error(`[MeMuse] Could not start: ${err.message || err}`);
      process.exitCode = 1;
    });
}
