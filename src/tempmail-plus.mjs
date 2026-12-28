/**
 * Zero-dependency `tempmail.plus` API reader & multi-line shop-block normalizer.
 * Supports `@mailto.plus`, `@fexpost.com`, `@merepost.com`, and sibling domains.
 */

export const TEMPMAIL_PLUS_DOMAINS_RE =
  /@(?:mailto\.plus|fexpost\.com|fexbox\.org|mailbox\.in\.ua|rover\.info|chitthi\.in|fextemp\.com|any\.pink|merepost\.com)$/i;

export function isTempMailPlusDomain(email) {
  return TEMPMAIL_PLUS_DOMAINS_RE.test(String(email || "").trim());
}

export function extractTempMailPlusEpin(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.includes("|")) {
    const tail = s.slice(s.lastIndexOf("|") + 1).trim();
    if (/^[A-Za-z0-9]{4,16}$/.test(tail)) return tail;
  }
  if (/^[A-Za-z0-9]{4,16}$/.test(s) && !/^https?$/i.test(s)) return s;
  return "";
}

/**
 * Collapses Vietnamese/English multi-line shop account blocks (`Tài khoản:` / `Mật khẩu:` / `Thông tin thêm:`)
 * into clean single lines while passing through unrelated lines untouched.
 */
export function normalizeMultiLineAccountBlocks(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  if (!text.trim()) return "";

  const lines = text.split(/\r?\n/);
  const out = [];
  let cur = null;

  const flush = () => {
    if (!cur) return;
    if (cur.email) {
      const epin = /tempmail\.plus/i.test(cur.extra || "")
        ? extractTempMailPlusEpin(cur.extra)
        : isTempMailPlusDomain(cur.email)
          ? extractTempMailPlusEpin(cur.extra)
          : "";
      if (epin) {
        out.push(`${cur.email}|${cur.password || ""}|tempmail_epin:${epin}`);
      } else if (cur.extra) {
        out.push(`${cur.email}|${cur.password || ""}|${cur.extra}`);
      } else {
        out.push(`${cur.email}|${cur.password || ""}`);
      }
    }
    cur = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (/^(?:📦|🔑|---+|===+)/.test(line)) {
      flush();
      continue;
    }
    if (/^sản phẩm\s+\d+/i.test(line) && !line.includes("@") && !line.includes("=")) {
      flush();
      continue;
    }

    const mAcc = /^(?:tài khoản|tai khoan|account|email|user(?:name)?)\s*:\s*(.+)$/i.exec(line);
    if (mAcc) {
      if (cur && cur.email) flush();
      cur = { email: mAcc[1].trim(), password: "", extra: "" };
      continue;
    }

    const mPass = /^(?:mật khẩu|mat khau|password|pass)\s*:\s*(.+)$/i.exec(line);
    if (mPass) {
      if (!cur) cur = { email: "", password: "", extra: "" };
      cur.password = mPass[1].trim();
      continue;
    }

    const mExtra = /^(?:thông tin thêm|thong tin them|extra|mail|link|epin|2fa)\s*:\s*(.+)$/i.exec(line);
    if (mExtra) {
      if (!cur) cur = { email: "", password: "", extra: "" };
      cur.extra = mExtra[1].trim();
      continue;
    }

    flush();
    out.push(line);
  }
  flush();
  return out.join("\n");
}

function stripHtmlForOtp(input) {
  return String(input || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractMetaOtpFromText(text) {
  const cleaned = stripHtmlForOtp(text);
  const direct = cleaned.match(
    /(?:use code|confirmation code|verification code|security code|login code|code|otp|mã)\s*(?:is|:)?\s*(\d{6,8})\b/i
  );
  if (direct && !/^(?:2025|2026|000000)$/.test(direct[1])) return direct[1];
  const all = cleaned.match(/\b(\d{6})\b/g) || [];
  for (const tok of all) {
    if (/^(?:2025|2026|000000)$/.test(tok)) continue;
    return tok;
  }
  return null;
}

async function fetchMailList(email, epin = "") {
  const qs = new URLSearchParams({
    email: String(email || "").trim(),
    limit: "10",
    epin: String(epin || "").trim(),
  });
  const res = await fetch(`https://tempmail.plus/api/mails?${qs.toString()}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json?.mail_list) ? json.mail_list : [];
}

export async function getTempMailPlusMaxId(email, epin = "") {
  try {
    const list = await fetchMailList(email, epin);
    let maxId = 0;
    for (const m of list) {
      const id = Number(m?.mail_id) || 0;
      if (id > maxId) maxId = id;
    }
    return maxId;
  } catch {
    return 0;
  }
}

export async function pollTempMailPlusOtp({
  email,
  epin = "",
  afterMailId = 0,
  sinceMs = 0,
  timeoutMs = 65000,
  pollIntervalMs = 2500,
} = {}) {
  const cleanEmail = String(email || "").trim();
  const cleanEpin = String(epin || "").trim();
  const deadline = Date.now() + Math.max(8000, Number(timeoutMs) || 65000);

  while (Date.now() < deadline) {
    try {
      const list = await fetchMailList(cleanEmail, cleanEpin);
      const fresh = list
        .filter((m) => {
          const mid = Number(m?.mail_id) || 0;
          if (afterMailId > 0) return mid > afterMailId;
          if (sinceMs > 0) return Number(m?.timestamp || 0) * 1000 >= sinceMs - 20000;
          return true;
        })
        .sort((a, b) => (Number(b?.mail_id) || 0) - (Number(a?.mail_id) || 0));

      for (const m of fresh) {
        const metaStr = `${m.from_mail || ""} ${m.from_name || ""} ${m.subject || ""}`;
        if (!/meta|muse|facebook|code|confirm|verify|log in/i.test(metaStr)) continue;

        const subjOtp = extractMetaOtpFromText(m.subject || "");
        if (subjOtp) return subjOtp;

        const detailQs = new URLSearchParams({ email: cleanEmail, epin: cleanEpin });
        const dRes = await fetch(
          `https://tempmail.plus/api/mails/${encodeURIComponent(String(m.mail_id))}?${detailQs.toString()}`,
          {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              Accept: "application/json",
            },
            signal: AbortSignal.timeout(10000),
          }
        );
        if (dRes.ok) {
          const detail = await dRes.json();
          const code = extractMetaOtpFromText(`${detail.subject || ""} ${detail.text || ""} ${detail.html || ""}`);
          if (code) return code;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  return null;
}

export function extractCustomWebmailApiBase(webmailUrl = "") {
  const s = String(webmailUrl || "").trim();
  if (!s || !/^https?:\/\//i.test(s) || /tempmail\.plus/i.test(s)) return "";
  try {
    const u = new URL(s);
    return u.origin;
  } catch {
    return "";
  }
}

function customWebmailSig(m) {
  return `${m?.id ?? ""}|${m?.created_at ?? m?.timestamp ?? ""}|${m?.otp ?? ""}|${m?.subject ?? ""}`;
}

async function fetchCustomWebmailList(apiBase, email) {
  const clean = String(email || "").trim();
  const at = clean.indexOf("@");
  if (!apiBase || at <= 0) return [];
  const user = clean.slice(0, at);
  const dom = clean.slice(at + 1);
  const url = `${String(apiBase).replace(/\/+$/, "")}/api/email/${encodeURIComponent(dom)}/${encodeURIComponent(user)}/?page=1&limit=20`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];
  const json = await res.json();
  if (Array.isArray(json?.emails)) return json.emails;
  if (Array.isArray(json?.messages)) return json.messages;
  return [];
}

export async function getCustomWebmailBaseline(apiBase, email) {
  try {
    const list = await fetchCustomWebmailList(apiBase, email);
    return list.map(customWebmailSig);
  } catch {
    return [];
  }
}

export async function pollCustomWebmailOtp({
  apiBase,
  email,
  baselineSigs = [],
  timeoutMs = 65000,
  pollIntervalMs = 2500,
} = {}) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanBase = String(apiBase || "").trim();
  if (!cleanEmail || !cleanBase) return null;
  const seen = new Set(Array.isArray(baselineSigs) ? baselineSigs : []);
  const deadline = Date.now() + Math.max(8000, Number(timeoutMs) || 65000);

  while (Date.now() < deadline) {
    try {
      const list = await fetchCustomWebmailList(cleanBase, cleanEmail);
      for (const m of list) {
        if (seen.has(customWebmailSig(m))) continue;
        if (m?.to && !String(m.to).toLowerCase().includes(cleanEmail)) continue;
        const directOtp = String(m?.otp || "").trim();
        if (/^\d{5,8}$/.test(directOtp) && !/^(?:2025|2026|000000)$/.test(directOtp)) {
          return directOtp;
        }
        const corpus = `${m?.subject || ""} ${m?.body || ""} ${m?.text || ""} ${m?.html || ""}`;
        if (!/meta|muse|facebook|code|confirm|verify|log in|otp/i.test(`${m?.from || ""} ${corpus}`)) continue;
        const extracted = extractMetaOtpFromText(corpus);
        if (extracted) return extracted;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  return null;
}
