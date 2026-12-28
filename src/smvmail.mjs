/**
 * MeMuse SMVMail.com inbox reader: finds the sign-in code or confirmation link for an account whose mailbox is there.
 *
 * Designed for `https://smvmail.com/` (`name.country@smvmail.com` instant disposable inbox
 * at `https://smvmail.com/email/inbox?email=...`):
 * - Generates country-tagged disposable addresses (`<prefix><rand>.<cc>@smvmail.com`).
 * - Polls `/email/inbox?email=...` directly via lightweight HTTP fetch (and optional
 *   Playwright page fallback in the same browser context).
 * - Extracts 4-8 digit OTP verification codes or confirmation URLs cleanly.
 */
import crypto from "node:crypto";

const SMV_DOMAIN = "smvmail.com";

export function generateSmvAddress({ prefix = "memuse", country = "us" } = {}) {
  const cleanPrefix =
    String(prefix || "memuse")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 14) || "memuse";
  const cc =
    String(country || "us")
      .toLowerCase()
      .replace(/[^a-z]/g, "")
      .slice(0, 2) || "us";
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${cleanPrefix}${suffix}.${cc}@${SMV_DOMAIN}`;
}

export function generateStrongPassword(length = 14) {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const sym = "!@#$%";
  const all = upper + lower + digits + sym;
  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    sym[crypto.randomInt(sym.length)],
  ];
  while (chars.length < Math.max(10, length)) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  // Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/**
 * Extracts visible inbox text from Next.js SSR HTML (stripping scripts/styles/tags).
 */
export function stripHtmlToVisibleText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts verification OTP codes (4-8 digits) or confirmation links from SMVMail inbox text/HTML.
 */
export function extractOtpOrLinkFromInbox(rawHtmlOrText) {
  const raw = String(rawHtmlOrText || "");
  const visible = stripHtmlToVisibleText(raw);

  // Ignore static page chrome strings
  const cleaned = visible
    .replace(/Smvmail Utils[^.]*\./gi, " ")
    .replace(/Temporary email,\s*2FA\s*&\s*account tools/gi, " ")
    .replace(/Refresh inbox/gi, " ");

  // 1. Check for verification / confirm / auth magic links inside raw HTML or text
  const linkMatches = raw.match(
    /https:\/\/(?:[a-z0-9-]+\.)*(?:muse\.ai|meta\.com|auth\.meta\.com|accounts\.google\.com)\/[^\s"'<>\\)]*(?:verify|confirm|token|code|magic|auth)[^\s"'<>\\)]*/gi
  );
  const verifyLink = linkMatches && linkMatches.length ? linkMatches[0].replace(/&amp;/g, "&") : null;

  // 2. Check explicit OTP patterns ("Confirmation code 591104", "verification code: 123456", "OTP is 482910")
  let otp = null;
  const contextual = cleaned.match(
    /(?:confirmation code|verification code|security code|one-time code|your code|passcode|otp|mã xác (?:nhận|thực)|mã otp)\s*(?:is|:|là)?\s*[:#-]?\s*(\d{4,8})\b/i
  );
  if (contextual) {
    otp = contextual[1];
  } else {
    // Look for isolated 6-digit code in mail body area (after inbox header)
    const afterHeader = cleaned.split(/Inbox/i).slice(1).join(" ") || cleaned;
    const digits6 = afterHeader.match(/\b(\d{6})\b/);
    if (digits6) otp = digits6[1];
  }

  return {
    otp,
    verifyLink,
    hasMessages:
      Boolean(otp || verifyLink) ||
      !/no messages|empty inbox|waiting for|no emails/i.test(cleaned),
    preview: cleaned.slice(0, 500),
  };
}

export async function fetchSmvInboxOnce(email) {
  const cleanEmail = String(email || "").trim();
  const apiUrl = `https://api.smvmail.com/email?page=1&q=&email=${encodeURIComponent(cleanEmail)}`;
  const uiUrl = `https://smvmail.com/email/inbox?email=${encodeURIComponent(cleanEmail)}`;

  // Prefer official SMVMail JSON API (`https://api.smvmail.com/email`) — instant, zero Socket.IO wait!
  try {
    const apiRes = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Accept: "application/json",
        Origin: "https://smvmail.com",
        Referer: "https://smvmail.com/",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (apiRes.ok) {
      const json = await apiRes.json();
      const docs = Array.isArray(json?.data?.docs) ? json.data.docs : [];
      if (docs.length > 0) {
        const combined = docs
          .map((d) => `${d.from || ""} ${d.subject || ""} ${d.text || ""} ${d.html || ""}`)
          .join("\n");
        const parsed = extractOtpOrLinkFromInbox(combined);
        return {
          url: uiUrl,
          apiUrl,
          status: apiRes.status,
          totalDocs: docs.length,
          latestFrom: docs[0].from || null,
          latestSubject: docs[0].subject || null,
          ...parsed,
          hasMessages: true,
        };
      }
      return {
        url: uiUrl,
        apiUrl,
        status: apiRes.status,
        totalDocs: 0,
        otp: null,
        verifyLink: null,
        hasMessages: false,
        preview: "Inbox empty (0 messages)",
      };
    }
  } catch {}

  const res = await fetch(uiUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`SMVMail HTTP ${res.status}`);
  }
  const html = await res.text();
  return { url: uiUrl, status: res.status, ...extractOtpOrLinkFromInbox(html) };
}

/**
 * Reads structured messages & extracted OTP/links for an email via `api.smvmail.com`.
 */
export async function readSmvInboxMessagesViaApi(email) {
  const cleanEmail = String(email || "").trim();
  const apiUrl = `https://api.smvmail.com/email?page=1&q=&email=${encodeURIComponent(cleanEmail)}`;
  const uiUrl = `https://smvmail.com/email/inbox?email=${encodeURIComponent(cleanEmail)}`;
  const res = await fetch(apiUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Accept: "application/json",
      Origin: "https://smvmail.com",
      Referer: "https://smvmail.com/",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`SMVMail API HTTP ${res.status}`);
  const json = await res.json();
  const docs = Array.isArray(json?.data?.docs) ? json.data.docs : [];
  const messages = docs.map((d) => {
    const parsed = extractOtpOrLinkFromInbox(`${d.from || ""} ${d.subject || ""} ${d.text || ""} ${d.html || ""}`);
    return {
      id: d._id || null,
      from: d.from || null,
      to: d.to || cleanEmail,
      subject: d.subject || "",
      createdAt: d.createdAt || null,
      otp: parsed.otp,
      verifyLink: parsed.verifyLink,
      preview: stripHtmlToVisibleText(d.text || d.html || "").slice(0, 280),
    };
  });
  const latestWithOtp = messages.find((m) => m.otp) || null;
  const latestWithLink = messages.find((m) => m.verifyLink) || null;
  return {
    ok: true,
    email: cleanEmail,
    uiUrl,
    apiUrl,
    retentionMinutes: Number(json?.retentionMinutes || 5),
    totalDocs: Number(json?.data?.totalDocs ?? docs.length),
    otp: latestWithOtp?.otp || null,
    verifyLink: latestWithLink?.verifyLink || null,
    messages,
  };
}

/**
 * Polls `api.smvmail.com/email` directly via fast HTTP JSON first (<200ms/poll, never steals
 * browser window focus!), falling back to a background Playwright tab only if API is unreachable.
 */
export async function pollSmvMailOtp({
  email,
  timeoutMs = 75000,
  pollIntervalMs = 2500,
  browserContext = null,
  keepFocusPage = null,
} = {}) {
  const deadline = Date.now() + Math.max(8000, Number(timeoutMs) || 75000);
  let mailPage = null;

  try {
    while (Date.now() < deadline) {
      let apiChecked = false;
      try {
        const res = await fetchSmvInboxOnce(email);
        apiChecked = Boolean(res.apiUrl);
        if (res.otp || res.verifyLink) {
          return res;
        }
      } catch {}

      // Only open a background tab if api.smvmail.com itself failed
      if (!apiChecked && browserContext) {
        try {
          if (!mailPage) {
            mailPage = await browserContext.newPage();
            await mailPage.goto(
              `https://smvmail.com/email/inbox?email=${encodeURIComponent(email)}`,
              { waitUntil: "domcontentloaded", timeout: 25000 }
            );
            if (keepFocusPage && !keepFocusPage.isClosed()) {
              await keepFocusPage.bringToFront().catch(() => {});
            }
          }
          await new Promise((r) => setTimeout(r, 1500));
          const domHtml = await mailPage.content();
          const parsed = extractOtpOrLinkFromInbox(domHtml);
          if (parsed.otp || parsed.verifyLink) {
            return { url: mailPage.url(), status: 200, ...parsed };
          }
        } catch {}
      }

      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  } finally {
    try {
      await mailPage?.close();
    } catch {}
  }
  return { otp: null, verifyLink: null, timedOut: true };
}
