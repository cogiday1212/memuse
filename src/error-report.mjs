/**
 * The error report a user can read, then send to whoever helps them. Nothing here sends anything.
 *
 * Muse's own replies often repeat the prompt, so for those only the reason code is written. Technical messages
 * are written after `redact` has removed everything that identifies the user, their accounts or their proxies.
 */
import os from "node:os";
import { failureReason } from "./muse-noise-channel.mjs";

const DAY_MS = 24 * 3600_000;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** @param {string[]} secrets values known to this copy: account names, e-mails, passwords, proxy hosts and logins. */
export function makeRedactor(secrets = []) {
  const known = [...new Set(secrets.map((s) => String(s ?? "").trim()).filter((s) => s.length >= 4))].sort((a, b) => b.length - a.length);
  // Split up, because a few hundred accounts would make one enormous expression.
  const knownRes = [];
  for (let i = 0; i < known.length; i += 200) knownRes.push(new RegExp(known.slice(i, i + 200).map(escapeRe).join("|"), "gi"));
  return (value, max = 200) => {
    let s = String(value ?? "").replace(/\x1b?\[\d+m/g, "").replace(/\s+/g, " ").trim();
    for (const re of knownRes) s = s.replace(re, "<ẩn>");
    return s
      .replace(/[“"'‘`][^“”"'‘’`]{1,400}[”"'’`]/g, "<…>") // quoted text can be a prompt, a name or a file
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]*@[^\s/]*/gi, "<proxy>")
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "<email>")
      .replace(/(https?:\/\/[^\s/?#]+)[^\s]*/gi, "$1/…")
      .replace(/\b(?!127\.|muse\.ai\b)[\w-]+(?:\.[\w-]+)+:\d{2,5}\b/gi, "<máy chủ>")
      .replace(/(?:[0-9a-f]{1,4}:){4,}[0-9a-f:]*/gi, "<ip>")
      .replace(/(?<![A-Za-z])[A-Za-z]:[\\/](?:[^\\/:*?"<>|]+[\\/])*/g, "<thư mục>\\")
      .replace(/\\\\[^\s]+/g, "<thư mục>")
      .replace(/\b(?!127\.0\.0\.1\b)\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>")
      .replace(/\b(?=\w*\d)[a-z]{2,8}_\w{6,}/g, "<id>")
      .replace(/\b(?=[\w-]*\d)[\w-]{20,}\b/g, "<id>")
      .replace(/\b(?:Bearer|Basic)\s+\S+/gi, "<key>")
      .slice(0, max);
  };
}

function knownSecrets(db) {
  const out = [os.hostname(), os.userInfo().username];
  const read = (sql) => {
    try {
      for (const row of db.prepare(sql).all()) out.push(...Object.values(row));
    } catch {}
  };
  read("SELECT alias, email, password, exit_ip_masked FROM kameleo_profiles");
  read("SELECT host, username, password FROM country_proxies");
  return out;
}

const countBy = (list, key) => {
  const n = new Map();
  for (const x of list) n.set(key(x), (n.get(key(x)) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]);
};

/** @returns {string} plain text, at most a few hundred lines */
export function buildErrorReport({ db, version, status = {}, governor = {}, accounts = [], importReport = null, days = 7, now = Date.now() }) {
  const redact = makeRedactor(knownSecrets(db));
  const since = new Date(now - days * DAY_MS).toISOString();
  const line = (...parts) => parts.filter((p) => p !== "" && p != null).join(" · ");
  const time = (iso) => String(iso || "").slice(0, 16).replace("T", " ");

  const jobs = db
    .prepare("SELECT kind, status, error_json, result_text, created_at, started_at, updated_at FROM muse_jobs WHERE created_at >= ? ORDER BY created_at DESC")
    .all(since);
  const failed = jobs
    .filter((j) => ["failed", "needs_review"].includes(j.status))
    .map((j) => {
      let err = {};
      try { err = JSON.parse(j.error_json || "{}") || {}; } catch {}
      const seconds = Math.max(0, Math.round((Date.parse(j.updated_at) - Date.parse(j.started_at || j.created_at)) / 1000));
      // result_text is only set when Muse itself answered.
      return { ...j, code: redact(err.code || "", 40), reason: redact(failureReason(err.code, err.message), 40), seconds, detail: j.result_text ? "" : redact(err.message) };
    });
  const events = db
    .prepare("SELECT ts, event, detail FROM audit_logs WHERE level IN ('error', 'warn') AND ts >= ? ORDER BY id DESC LIMIT 500")
    .all(since)
    .map((e) => ({ ts: e.ts, text: line(redact(e.event, 60), redact(e.detail)) }));

  const out = [
    "BÁO LỖI MEMUSE",
    "File này không có mật khẩu, cookie, key, email, proxy hay mô tả video. Hãy đọc lại trước khi gửi.",
    "",
    `Tạo lúc: ${time(new Date(now).toISOString())} UTC, gồm ${days} ngày gần nhất`,
    `MeMuse ${version} · Node ${process.version} · Windows ${os.release()} · ${os.cpus().length} luồng CPU · RAM trống ${Math.round(os.freemem() / 1024 ** 3)}/${Math.round(os.totalmem() / 1024 ** 3)} GB`,
    `Trình duyệt: ${redact(status.activeEngine || "không rõ", 30)} · cài đặt ${redact(status.runtimeMode || "auto", 20)} · ${/(chrome|msedge|brave)\.exe$/i.exec(status.nativeBrowser?.executablePath || "")?.[1] || "không thấy Chrome/Edge/Brave"}`,
    `Lượt cùng lúc: ${governor.active_running ?? 0}/${governor.max_global_concurrent ?? "?"} · đang chờ ${governor.waiting_queue_depth ?? 0}`,
    `Tài khoản: ${accounts.length}${accounts.length ? ` (${countBy(accounts, (a) => a.group || "?").map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}`,
    `Lượt đã gửi: ${jobs.length}${jobs.length ? ` (${countBy(jobs, (j) => j.status).map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}`,
    "",
    "== Lỗi theo loại",
    ...(failed.length ? countBy(failed, (f) => line(f.kind, f.reason, f.code !== f.reason ? f.code : "")).map(([k, n]) => `${n} × ${k}`) : ["Không có lượt nào lỗi."]),
    "",
    "== 40 lượt lỗi mới nhất",
    ...failed.slice(0, 40).map((f) => line(time(f.created_at), f.kind, f.reason, `${f.seconds}s`, f.detail)),
    "",
    "== Lỗi của ứng dụng",
    ...(events.length ? countBy(events, (e) => e.text).slice(0, 30).map(([text, n]) => `${n} × ${text} · lần cuối ${time(events.find((e) => e.text === text).ts)}`) : ["Không có."]),
  ];
  const bad = [...(importReport?.failed || []), ...(importReport?.needsAttention || [])];
  if (bad.length) out.push("", "== Tài khoản chưa nhập được (lần gần nhất)", ...countBy(bad, (p) => redact(p.reason)).map(([k, n]) => `${n} × ${k}`));
  return out.join("\r\n") + "\r\n";
}
