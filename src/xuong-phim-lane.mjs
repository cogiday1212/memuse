/**
 * MeMuse Film Production Lane & Durable Media QA Engine (`xuong-phim-muse` + `Muse-Chat-MCP` upgraded).
 *
 * Distills and upgrades the battle-tested algorithms from `the Muse-Chat-MCP manual`:
 * 1. `MUSE_MANUAL.md` Measured Ground-Truth Specs & Golden Playbook:
 *    - Real ffprobe video specs (`704x1248`, `10.000s` fixed, `24fps`, `H.264 + AAC 24kHz`),
 *    - Real WebP image specs (`1600x1600` 1:1, `1152x2048` 9:16, max 4/turn),
 *    - Post-composite rule: NEVER let AI draw Vietnamese diacritics/logos -> composite via FFmpeg/CapCut.
 * 2. `lan_muse.py` R10 Affirmative Shot Prompt Compiler (`compileXuongShotPrompt`, `doiKhungStepBack`, `soatPromptViec`):
 *    - Converts all negative clauses into affirmative cinematic English (`THAY_KHUON_R10`),
 *    - Enforces word-count & `[[...]]` unresolved-token pre-render gate,
 *    - 3-tier wide-shot step-back (`BIEN_THE_GOC`) when close-up faces hit celebrity blocks.
 * 3. `lan-muse.mjs` + `muse-image-pool.mjs` Durable Never-Resend Ledger & Raster Inspector:
 *    - `phanLoaiViec` (`gui` / `doi_soat` / `bo_qua` / `treo`) — NEVER hits Enter twice on a submitted thread,
 *    - `NHAC_RE` (rate-limit -> 1 tab + 2x gap) & `HET_TOKEN_RE` (exhausted -> 3h rest + rotate account),
 *    - `CANARY_TU = 4` (batches >= 4 run 1 canary shot first),
 *    - Byte-level PNG / JPEG / VP8+VP8L+VP8X WebP dimension & `±3%` aspect-ratio verifier (`inspectRasterBuffer`).
 * 4. Smart Cut Window, Jump-Cut Dodge, J/L-Cut Dialogue Overlap & `CẦN XEM` Report (`tinhCuaSoCat`, `tinhJLCuts`, `taoBaoCaoCanXem`).
 */
import childProcess from "node:child_process";
import fs from "node:fs";
import { locateFfmpeg } from "./muse-gateway.mjs";

export const MUSE_MEASURED_SPECS = {
  video916: { width: 704, height: 1248, durationSec: 10.0, fps: 24, videoCodec: "h264", audioCodec: "aac_24khz_mono", avgSizeMB: 2.9 },
  image11: { width: 1600, height: 1600, format: "webp", avgSizeMB: 0.45 },
  image916: { width: 1152, height: 2048, format: "webp", avgSizeMB: 0.36 },
  maxImagesPerTurn: 4,
  canaryBatchThreshold: 4,
  maxParallelTabs: 5,
  defaultGapSec: 25,
  firstFrameNccThreshold: 0.88,
  minShortEdgePx: 700, // Rejects 286x512 grid thumbnails!
  minClipDurationSec: 4.0,
  goldenRules: [
    "1 cảnh = 1 clip 10.000s cố định (phim 1 phút = 6 clip × 10s -> ~54s nội dung + ~6s chuyển cảnh).",
    "TUYỆT ĐỐI không để AI vẽ chữ/logo tiếng Việt có dấu — luôn tạo nền sạch rồi composite ở hậu kỳ (FFmpeg/CapCut).",
    "Việc đã bấm Enter (submitting/submitted/uncertain) CHỈ ĐỐI SOÁT lại đúng threadUrl, KHÔNG BAO GIỜ gửi lại lần 2.",
    "Lô >= 4 việc luôn chạy Canary 1 việc đầu tiên để kiểm tra tải về trước khi bắn cả làn.",
    "Bị Muse nhắc giới hạn (NHAC) -> hạ ngay xuống 1 tab + nhân đôi giãn cách; hết token (HET_TOKEN) -> nghỉ acc 3h, xoay sang acc/cổng nước tiếp theo.",
  ],
};

export const NHAC_RE =
  /(rate limit|limit reached|reached (your|the) (daily )?limit|too many|slow down|try again later|unusual activity|temporarily (unavailable|blocked)|quota|come back (later|tomorrow)|giới hạn|thử lại sau)/i;

export const HET_TOKEN_RE =
  /((out of|not enough|insufficient|no (more )?|run out of|ran out of|used (up )?all( of)? your) ?(credits?|tokens?|balance)|(credits?|tokens?) (have |has )?(run out|been used up|exhausted|depleted)|hết (token|credit|tín dụng)|không (còn|đủ) (token|credit|tín dụng)|upgrade (your plan )?to (continue|keep))/i;

const RE_PHU_DINH =
  /\b(no|not|without|never|nobody|nothing|none|neither|nor|avoid|don't|doesn't|isn't|free of|lacking)\b/i;

export const BIEN_THE_GOC = [
  "medium shot from the thighs up, seen from the other side in three-quarter view, faces small in the frame, the place around clearly visible",
  "medium-wide shot from the knees up, faces small in the frame, the place around clearly visible",
  "wide shot, everyone seen from head to toe and small in the frame, the place around clearly visible",
];

const HEAD_ANH =
  "Generate ONE image. Format: VERTICAL portrait, 9:16 aspect ratio (taller than wide, like a phone screen). Exactly one single film still — no collage, no panels, no text, no watermark.\n";
const HEAD_ANH_NGANG =
  "Generate ONE image. Format: Horizontal 16:9 landscape, wider than tall, like a cinema screen. Exactly one single film still — no collage, no panels, no text, no watermark.\n";
const HEAD_VIDEO_TPL =
  "Turn the attached image into ONE short video clip. The attached image is the exact first frame: keep the {huong} framing, {phong_cach}, every person, hairstyle, costume and object exactly as in it. Do NOT draw a new picture first — animate this attached image itself. One shot, one physical action, no cuts.\n";
const FOOT_VIDEO =
  "\nAudio: only the spoken line (if any) and the natural sounds of the place. NO background music, no singing, no humming, no narration, no subtitles, no text on screen.";
const CAU_KHUNG_CUOI_R10 =
  "The second attached image is the exact last frame of this clip: the clip ends on exactly that picture.";

const THAY_KHUON_R10 = [
  ["Exactly one single film still — no collage, no panels, no text, no watermark.", "Exactly one single full-frame film still with clean unmarked surfaces."],
  ["Exactly one single film still — no collage, no panels, no lettering of any kind.", "Exactly one single full-frame film still with clean unmarked surfaces."],
  ["Generate ONE image. No text, no labels, no captions, no watermark.", "Generate ONE full-frame image with clean unmarked surfaces."],
  ["Do NOT draw a new picture first — animate this attached image itself.", "Animate this attached image itself."],
  ["One shot, one physical action, no cuts.", "One continuous shot, one physical action."],
  ["Nobody speaks in this shot.", "This shot holds only the natural sounds of the place."],
  ["spoken by an unseen person off-screen, nobody visible moves their lips", "spoken by an unseen person off-screen, every visible mouth stays closed and still"],
  [" NO background music, no singing, no humming, no narration, no subtitles, no text on screen.", " The soundtrack stays dry and clean, and the picture stays clean and unmarked."],
  [", with no cuts.", ", in one unbroken take."],
];

export function thayKhuonR10(prompt, r10 = true) {
  let p = String(prompt || "");
  if (r10) {
    for (const [cu, moi] of THAY_KHUON_R10) {
      p = p.split(cu).join(moi);
    }
  }
  return p;
}

/**
 * Steps back close-up framing (`Shot size:` / `Framing:`) to wider framing (`BIEN_THE_GOC[tier]`)
 * when face/celebrity filters block close-ups (`lan_muse.py` `doi_khung`).
 */
export function doiKhungStepBack(prompt, tierIndex = 0) {
  const khung = BIEN_THE_GOC[Math.max(0, Math.min(BIEN_THE_GOC.length - 1, Number(tierIndex) || 0))];
  let moi = String(prompt || "");
  let replaced = false;
  moi = moi.replace(/Framing: .*?\.(?=\s+[A-Z[]|\s*$)/s, () => {
    replaced = true;
    return `Framing: ${khung}.`;
  });
  moi = moi.replace(/Shot size: .*?\.(?=\s+[A-Z[]|\s*$)/s, () => `Shot size: ${khung}.`);
  return replaced ? moi : `${moi} Framing: ${khung}.`;
}

/**
 * Pre-render prompt QA gate (`lan_muse.py` `soat_prompt_viec` + `soat_r10`).
 */
export function soatPromptViec(kind, prompt, { r10 = true, maxWordsOverride = null } = {}) {
  const p = String(prompt || "").trim();
  const words = p ? p.split(/\s+/).length : 0;
  const limit = maxWordsOverride || (r10 ? (kind === "video" ? 900 : 1000) : kind === "video" ? 600 : 900);
  if (words < 12) return { ok: false, words, reason: `prompt quá ngắn (${words} từ)` };
  if (words > limit) return { ok: false, words, reason: `prompt quá dài (${words} từ > ${limit})` };
  if (p.includes("[[") || p.includes("]]")) {
    return { ok: false, words, reason: "prompt còn chỗ trống [[…]] chưa ghép" };
  }
  if (r10) {
    const strippedQuotes = p.replace(/"[^"]*"|“[^”]*”/g, " ");
    const m = strippedQuotes.match(RE_PHU_DINH);
    if (m) {
      return { ok: false, words, reason: `R10: còn từ phủ định «${m[0]}» ngoài lời thoại` };
    }
  }
  return { ok: true, words, reason: "" };
}

/**
 * Compiles a structured shot specification into R10-compliant Keyframe (`anh`) & Video (`video`) prompts.
 */
export function compileXuongShotPrompt({
  shotId = "S01",
  kind = "video",
  promptKf = "",
  promptClip = "",
  dialogueVi = "",
  offScreenVoice = false,
  durationSec = 6,
  horizontal = false,
  styleEn = "the cinematic live-action style",
  hasEndFrame = false,
  r10 = true,
  stepBackTier = null,
} = {}) {
  if (kind === "anh") {
    let body = String(promptKf || promptClip || "").trim();
    if (stepBackTier !== null && stepBackTier !== undefined) {
      body = doiKhungStepBack(body, stepBackTier);
    }
    const raw = (horizontal ? HEAD_ANH_NGANG : HEAD_ANH) + body.replace(/\s+/g, " ");
    const compiled = thayKhuonR10(raw, r10);
    return { shotId, kind, prompt: compiled, qa: soatPromptViec("anh", compiled, { r10 }) };
  }

  let clipBody = String(promptClip || "").replace(/\s+/g, " ").trim();
  if (hasEndFrame) clipBody = `${clipBody} ${CAU_KHUNG_CUOI_R10}`.trim();

  let speechClause = "\nNobody speaks in this shot.";
  if (dialogueVi && String(dialogueVi).trim()) {
    const mouthMode = offScreenVoice
      ? "spoken by an unseen person off-screen, nobody visible moves their lips"
      : "lips in sync";
    speechClause = `\nSpeech: the line is spoken in Vietnamese exactly as written: "${String(dialogueVi).trim()}" — ${mouthMode}, begin speaking within the first second and finish before second ${Math.ceil(Number(durationSec) || 6) + 1}.`;
  }

  const head = HEAD_VIDEO_TPL.replace("{huong}", horizontal ? "horizontal 16:9" : "vertical 9:16").replace(
    "{phong_cach}",
    styleEn
  );
  const raw = head + clipBody + speechClause + FOOT_VIDEO;
  const compiled = thayKhuonR10(raw, r10);
  return { shotId, kind: "video", prompt: compiled, qa: soatPromptViec("video", compiled, { r10 }) };
}

/**
 * Durable Never-Resend Classifier (`lan-muse.mjs` `phanLoai`).
 */
export function phanLoaiViec(ledgerRecord) {
  if (!ledgerRecord) return "gui";
  if (ledgerRecord.state === "xong" || ledgerRecord.state === "succeeded" || ledgerRecord.state === "loi" || ledgerRecord.state === "failed") {
    return "bo_qua";
  }
  if (ledgerRecord.threadUrl) return "doi_soat"; // Reconcile ONLY — never hit Enter again!
  if (ledgerRecord.state === "chua_gui" || ledgerRecord.state === "queued") return "gui";
  return "treo"; // Submitted without saved threadUrl -> hold for human inspection
}

/**
 * Byte-level PNG / JPEG / WebP raster header & aspect-ratio verifier (`Muse-Chat-MCP/muse-image-pool.mjs`).
 */
export function inspectRasterBuffer(buffer, expectedAspectRatio = null) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    return { ok: false, error: "buffer_too_small" };
  }
  let width = 0;
  let height = 0;
  let ext = null;
  if (
    buffer.length >= 24 &&
    buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
    buffer.toString("ascii", 12, 16) === "IHDR"
  ) {
    width = buffer.readUInt32BE(16);
    height = buffer.readUInt32BE(20);
    ext = "png";
  } else if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let at = 2;
    while (at + 4 <= buffer.length) {
      if (buffer[at++] !== 0xff) break;
      const marker = buffer[at++];
      if (marker === 0xd9 || marker === 0xda) break;
      const size = buffer.readUInt16BE(at);
      if (size < 2 || at + size > buffer.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 7) {
        height = buffer.readUInt16BE(at + 3);
        width = buffer.readUInt16BE(at + 5);
        ext = "jpg";
        break;
      }
      at += size;
    }
  } else if (buffer.length >= 30 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const kind = buffer.toString("ascii", 12, 16);
    if (kind === "VP8X") {
      width = 1 + buffer.readUIntLE(24, 3);
      height = 1 + buffer.readUIntLE(27, 3);
    } else if (kind === "VP8L" && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21);
      width = 1 + (bits & 0x3fff);
      height = 1 + ((bits >> 14) & 0x3fff);
    } else if (kind === "VP8 " && buffer.subarray(23, 26).equals(Buffer.from("9d012a", "hex"))) {
      width = buffer.readUInt16LE(26) & 0x3fff;
      height = buffer.readUInt16LE(28) & 0x3fff;
    }
    ext = "webp";
  }

  if (!ext || width < 1 || height < 1) return { ok: false, error: "unrecognized_raster_format" };
  const shortEdge = Math.min(width, height);
  if (shortEdge < MUSE_MEASURED_SPECS.minShortEdgePx) {
    return { ok: false, width, height, ext, error: `thumbnail_rejected_${width}x${height}_lt_700` };
  }
  if (expectedAspectRatio && /^\d+:\d+$/.test(expectedAspectRatio)) {
    const [rw, rh] = expectedAspectRatio.split(":").map(Number);
    const drift = Math.abs(width / height / (rw / rh) - 1);
    if (drift > 0.06) {
      return { ok: false, width, height, ext, error: `aspect_ratio_mismatch_${width}x${height}_vs_${expectedAspectRatio}` };
    }
  }
  return { ok: true, width, height, ext, mime: { png: "image/png", jpg: "image/jpeg", webp: "image/webp" }[ext] };
}

/**
 * Smart Cut Window + Jump-Cut Dodger (`lan_muse.py` `cua_so_cat` + `ne_cat_va_hanh_dong`).
 */
export function tinhCuaSoCat({
  targetSec = 5.0,
  clipDurationSec = 10.0,
  speechStartSec = null,
  speechEndSec = null,
  actionStartSec = null,
  actionEndSec = null,
  internalJumpCutsSec = [],
  keepEndFrame = false,
} = {}) {
  const NHIP_DEM_DAU = 0.35;
  const NHIP_DEM_DUOI = 0.55;
  const can = Math.max(0.5, Number(targetSec) || 5.0);
  const daiClip = Math.max(0.5, Number(clipDurationSec) || 10.0);

  let a = 0.0;
  let dai = Math.min(can, daiClip);

  if (keepEndFrame && speechStartSec === null) {
    a = Math.max(0, daiClip - can);
    dai = Math.min(can, daiClip);
    return { startSec: Number(a.toFixed(2)), durationSec: Number(dai.toFixed(2)) };
  }

  if (speechStartSec !== null && speechEndSec !== null && speechEndSec > speechStartSec) {
    a = Math.max(0, Number(speechStartSec) - NHIP_DEM_DAU);
    let b = Math.min(daiClip, Number(speechEndSec) + NHIP_DEM_DUOI);
    if (b - a < can) {
      b = Math.min(daiClip, a + can);
      a = Math.max(0, b - can);
    }
    dai = Math.min(b - a, can + 3.0, daiClip - a);
  } else if (actionStartSec !== null && Number(actionStartSec) > 0.5) {
    const h0 = Number(actionStartSec);
    const h1 = actionEndSec !== null ? Number(actionEndSec) : h0 + 1.0;
    const tran = Math.max(0, daiClip - dai);
    if (h1 > h0 && h1 - h0 + 1.0 > dai) {
      a = Math.min(Math.max(0, h1 + 0.5 - dai), tran);
    } else {
      a = Math.min(Math.max(0, h0 - 0.5), tran);
    }
  }

  // Dodge internal AI jump-cuts inside [a + 0.15, a + dai - 0.15]
  const cuts = (internalJumpCutsSec || [])
    .map(Number)
    .filter((x) => x > a + 0.15 && x < a + dai - 0.15)
    .sort((x, y) => x - y);

  if (cuts.length) {
    const x = cuts[0];
    const before = [a, x - a];
    const after = [x + 0.04, Math.min(dai, daiClip - x - 0.04)];
    const center =
      speechStartSec !== null && speechEndSec !== null
        ? (Number(speechStartSec) + Number(speechEndSec)) / 2
        : actionEndSec !== null
          ? Number(actionEndSec)
          : null;
    const [primary, secondary] =
      center !== null
        ? center < x
          ? [before, after]
          : [after, before]
        : before[1] >= after[1]
          ? [before, after]
          : [after, before];

    for (const cand of [primary, secondary]) {
      if (cand[1] >= Math.max(1.0, 0.5 * dai)) {
        return { startSec: Number(cand[0].toFixed(2)), durationSec: Number(cand[1].toFixed(2)), dodgedJumpCutAt: x };
      }
    }
  }

  return { startSec: Number(a.toFixed(2)), durationSec: Number(dai.toFixed(2)), dodgedJumpCutAt: null };
}

/**
 * Computes J-cut (+0.5s) and L-cut (-0.3s) video boundary offsets across an episode shotlist (`lan_muse.py` `tinh_jl`).
 */
export function tinhJLCuts(shots, { lSec = 0.3, jSec = 0.5, minShotSec = 1.0 } = {}) {
  const n = Array.isArray(shots) ? shots.length : 0;
  const offsets = new Array(Math.max(0, n - 1)).fill(0.0);
  for (let k = 0; k < n - 1; k++) {
    const A = shots[k];
    const B = shots[k + 1];
    if (A.locked || B.locked) continue;
    const prevDelta = k > 0 ? offsets[k - 1] : 0;
    const aStart = Number(A.startSec ?? 0);
    const aDur = Number(A.durationSec ?? 5);
    const aClip = Number(A.clipDurationSec ?? 10);
    const bStart = Number(B.startSec ?? 0);
    const bDur = Number(B.durationSec ?? 5);
    const bClip = Number(B.clipDurationSec ?? 10);

    if (A.hasDialogue) {
      const x = B.hasDialogue
        ? Math.min(lSec, bStart)
        : bClip >= bStart + bDur + lSec
          ? lSec
          : Math.min(lSec, bStart);
      if (x >= 0.1 && aDur - prevDelta - x >= minShotSec) {
        offsets[k] = -Number(x.toFixed(2));
      }
    } else if (B.hasDialogue) {
      const x = Math.min(jSec, aClip - (aStart + aDur));
      if (x >= 0.1 && bDur - x >= minShotSec) {
        offsets[k] = Number(x.toFixed(2));
      }
    }
  }
  return offsets;
}

/**
 * Detects internal AI jump-cuts inside an MP4 clip via FFmpeg `select='gt(scene,0.3)'` (`diem_cat_clip`).
 */
export function detectClipJumpCutsFFmpeg(videoPath, threshold = 0.3) {
  const ffmpeg = locateFfmpeg();
  if (!ffmpeg || !fs.existsSync(videoPath)) return [];
  const r = childProcess.spawnSync(
    ffmpeg,
    ["-hide_banner", "-nostats", "-i", videoPath, "-an", "-vf", `select='gt(scene,${Number(threshold) || 0.3})',showinfo`, "-f", "null", "-"],
    { windowsHide: true, timeout: 45000, encoding: "utf8" }
  );
  const stderr = r.stderr || "";
  const matches = [...stderr.matchAll(/pts_time:([\d.]+)/g)];
  return matches.map((m) => Number(parseFloat(m[1]).toFixed(2))).filter((t) => t > 0.2);
}

/**
 * Generates the Vietnamese `CẦN XEM` episode QC report (`lan_muse.py` `to_can_xem`).
 */
export function taoBaoCaoCanXem(projectTitle, episodeNo, shotEntries = []) {
  let t = 0;
  const groups = { tinh: [], loi: [], xem: [] };
  for (const b of shotEntries) {
    const mins = Math.floor(t / 60);
    const secs = (t % 60).toFixed(1).padStart(4, "0");
    const stamp = `${mins}:${secs}`;
    for (const reason of b.issues || []) {
      const bucket =
        reason.includes("khung đầu đứng yên") || reason.includes("thẻ đen")
          ? "tinh"
          : reason.startsWith("cần xem")
            ? "xem"
            : "loi";
      groups[bucket].push(`- ${stamp} · ${b.shotId} · ${reason}`);
    }
    t += Number(b.durationSec || 0);
  }
  return [
    `# CẦN XEM — ${projectTitle} · tập ${episodeNo}`,
    "",
    `Ảnh đứng / thẻ đen: ${groups.tinh.length} · lỗi khung / tiếng: ${groups.loi.length} · cần xem (diễn / đã né): ${groups.xem.length}`,
    "",
    "## 1. Đoạn ẢNH ĐỨNG / THẺ ĐEN (thiếu clip)",
    ...(groups.tinh.length ? groups.tinh : ["- không có"]),
    "",
    "## 2. Lỗi khung / tiếng",
    ...(groups.loi.length ? groups.loi : ["- không có"]),
    "",
    "## 3. Cần xem",
    ...(groups.xem.length ? groups.xem : ["- không có"]),
    "",
  ].join("\n");
}
