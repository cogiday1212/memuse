import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createMeMuseApp, MEMUSE_VERSION } from "../server.mjs";
import { redactSecrets } from "../src/db.mjs";
import { rankMusePoolQuant, analyzeQuantSeries } from "../src/quant-risk.mjs";
import { buildMuseExtendMessage, museSandboxLocator, preparePromptWithDirectGuard, probeMediaBuffer } from "../src/muse-gateway.mjs";
import { assignProxyListToAccounts, normalizePlaywrightCookies, parseBulkFallback } from "../src/kameleo-bridge.mjs";
import { verifyPathInsideRoots } from "../src/link-dispatch.mjs";
import { alignPoseSequenceToReference, defaultStandingKeypoints, verifyDeliverableArtifact } from "../src/avatar-studio.mjs";
import { extractOtpOrLinkFromInbox, generateSmvAddress } from "../src/smvmail.mjs";
import { buildMemuseSessionUsername, isSessionCapableProxy, sanitizeSessionTag } from "../src/proxy-login-pool.mjs";
import { extractTempMailPlusEpin, normalizeMultiLineAccountBlocks } from "../src/tempmail-plus.mjs";
import { discoverSystemBrowser, NativeBrowserEngine } from "../src/native-browser-engine.mjs";
import {
  buildDirectMuseMessage,
  buildNoisePageScript,
  checkProfilePath,
  classifyGatewaySignal,
  classifyMuseReply,
  fieldBytes,
  fieldVarint,
  HandshakeError,
  initiatorHandshake,
  matchTurn,
  normaliseHistory,
  publicMuseText,
  readMuseChoices,
  responderHandshake,
  runProfileFs,
  uploadTarget,
  uploadToWorkspace,
  concat,
} from "../src/muse-noise-channel.mjs";

const __filename = fileURLToPath(import.meta.url);
const PUBLIC_ROOT = path.resolve(path.dirname(__filename), "..");

test("MeMuse studio, gateway and account engine", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "memuse-pub-test-"));
  const dataDir = path.join(tmpRoot, "data");
  const outputDir = path.join(tmpRoot, "output");

  const app = createMeMuseApp({ dataDir, outputDir });
  app.db.setSetting("muse4ai", { baseUrl: "http://127.0.0.1:1", apiKey: "" });
  app.db.setSetting("kameleo", { baseUrl: "http://127.0.0.1:1", pat: "" });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const port = app.server.address().port;
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.kameleo.nativeBrowser.stopIdleProfiles(new Set()).catch(() => {});
    app.server.closeAllConnections?.();
    app.server.close();
    try {
      app.db.db.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  });

  await t.test("1. Health, one version everywhere, 20-Engine Matrix & Prometheus /metrics", async () => {
    const h = await (await fetch(`${base}/healthz`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.service, "memuse");
    assert.equal(h.version, MEMUSE_VERSION);
    assert.equal(h.reposIntegrated, 20);
    const pkg = JSON.parse(fs.readFileSync(path.join(PUBLIC_ROOT, "package.json"), "utf8"));
    assert.equal(pkg.version, MEMUSE_VERSION, "package.json and src/version.mjs must agree");

    // No master key is minted or served: on this PC no key is needed, and LAN keys are issued by the user.
    assert.equal(app.link.listTokens().length, 0);
    assert.equal((await fetch(`${base}/api/bootstrap-key`)).status, 404);

    // First run, nobody signed in, no Muse4AI to fall back on: the error must say where to sign in.
    const noAccount = await fetch(`${base}/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "video", prompt: "x", account: "auto", request_id: "no-account-check" }),
    });
    assert.equal(noAccount.status, 400);
    assert.match((await noAccount.json()).error, /tab Đăng Nhập/);

    const metrics = await (await fetch(`${base}/metrics`)).text();
    assert.match(metrics, /memuse_http_requests_total/);
  });

  await t.test("2. Cross-Lingual VI/EN/ZH CSLS Retrieval", async () => {
    const res = await (
      await fetch(`${base}/api/rag/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "ghép khẩu hình lồng tiếng lip sync", topK: 3 }),
      })
    ).json();
    assert.equal(res.queryLang, "vi");
    assert.ok(res.results.length >= 1);
    assert.match(res.results[0].title, /MuseTalk/i);
  });

  await t.test("3. Memory, Auto-Compression & Cascading Forget", async () => {
    assert.equal(redactSecrets("Bearer msk_1234567890abcdef token"), "Bearer [REDACTED] token");
    app.db.addMemory({ topic: "secret", content: "Project Codename FalconX99", tags: ["falconx99"] });
    app.rag.indexDocument({ title: "FalconX99 Spec", content: "Confidential FalconX99" });
    for (let i = 0; i < 18; i++) {
      app.db.appendMessage("conv_compress", i % 2 === 0 ? "user" : "assistant", `Turn ${i} FalconX99`);
    }
    const ctx = app.db.getConversationContext("conv_compress");
    assert.ok(ctx.summary.includes("FalconX99"));
    assert.ok(ctx.messages.length <= 16);
    const forgetRes = await (
      await fetch(`${base}/api/memory/forget`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: "FalconX99" }),
      })
    ).json();
    assert.equal(forgetRes.memories_purged, 1);
    assert.equal(forgetRes.rag_docs_purged, 1);
  });

  await t.test("4. Quant Risk Analytics & <=3/Proxy Pool Scorer", async () => {
    const mockSnap = {
      accounts: [
        { id: "a1", alias: "acc_healthy", state: "ready", lastUsedAt: Date.now() - 3600_000, proxyId: "p_ok", quota: { weekly_used_percent: 15, tier: "ok" } },
        { id: "a2", alias: "acc_overloaded", state: "ready", proxyId: "p_over", quota: { weekly_used_percent: 10, tier: "ok" } },
      ],
      proxies: [
        { id: "p_ok", label: "1.1.1.1:8080", status: "ok", latencyMs: 95, assignedCount: 2 },
        { id: "p_over", label: "2.2.2.2:8080", status: "ok", latencyMs: 80, assignedCount: 4 },
      ],
    };
    const ranked = rankMusePoolQuant(mockSnap);
    assert.equal(ranked.recommendedAccount, "acc_healthy");
    assert.equal(ranked.ranked.find((r) => r.alias === "acc_overloaded").eligible, false);
    const q = analyzeQuantSeries({ returns: [0.02, 0.015, -0.01, 0.03, 0.012] });
    assert.equal(q.ok, true);
  });

  await t.test("5. 5-Track Music Synth (.WAV + .MID + .MusicXML) & QA Gate", async () => {
    const mus = await (
      await fetch(`${base}/api/music/compose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Public Track", style: "cyberpunk", bars: 2, seed: "p1" }),
      })
    ).json();
    assert.equal(verifyDeliverableArtifact({ filePath: path.join(outputDir, path.basename(mus.files.wav)) }).passed, true);
    assert.equal(verifyDeliverableArtifact({ filePath: path.join(outputDir, path.basename(mus.files.midi)) }).passed, true);
    assert.equal(verifyDeliverableArtifact({ filePath: path.join(outputDir, path.basename(mus.files.musicxml)) }).passed, true);
    assert.equal(verifyDeliverableArtifact({ content: "Draft __PENDING__" }).passed, false);
  });

  await t.test("6. Avatar Pose-Align, MuseTalk Crop & Guarded Prompt", async () => {
    const aligned = alignPoseSequenceToReference(defaultStandingKeypoints(0.5, 0.22, 1.2), [defaultStandingKeypoints(0.55, 0.25, 0.8)]);
    assert.equal(aligned.framesAligned, 1);
    const guarded = preparePromptWithDirectGuard("Show @Image1 at 4s", { kind: "video", referenceCount: 1 });
    assert.match(guarded, /@Image1 = attached reference #1/);
  });

  await t.test("7. Zero-Trust Approval Gate, SSE & Generic Proxy Session Tagging", async () => {
    assert.equal(verifyPathInsideRoots("C:\\Users\\demo\\AppData\\Roaming\\MuseStudio\\vault.json", ["C:\\Users\\demo"]).allowed, false);
    const tok = app.link.issueScopedToken({ name: "worker", scopes: ["read"], allowedRoots: [tmpRoot] });
    const highTask = await (
      await fetch(`${base}/api/link/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "High Risk", riskTier: "high", prompt: "Test" }),
      })
    ).json();
    const deny = await fetch(`${base}/api/approval/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok.token}` },
      body: JSON.stringify({ taskId: highTask.id, decision: "approve" }),
    });
    assert.equal(deny.status, 403);

    // Generic session proxy patterns (no hardcoded private domain!)
    assert.equal(isSessionCapableProxy({ host: "proxy.example.com", username: "user-session-init" }), true);
    assert.equal(buildMemuseSessionUsername("user-session-init", { sessionTag: "acc1" }), "user-session-acc1");
    assert.equal(buildMemuseSessionUsername("user-{session}", { sessionTag: "acc2" }), "user-acc2");
    assert.equal(isSessionCapableProxy({ host: "static.example.com", username: "plainuser" }), false);
  });

  await t.test("8. Multi-Country Proxy Hard Cap (<=3 Acc/Port) & Zero-Popup Tunnel", async () => {
    await fetch(`${base}/api/proxies171/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "proxy.example.com:8001:demo:pass\nproxy.example.com:8002:demo:pass" }),
    });
    app.db.db.prepare("UPDATE country_proxies SET health='healthy', country='US', latency_ms=110 WHERE port=8001").run();
    for (let i = 1; i <= 3; i++) {
      const p = await (
        await fetch(`${base}/api/proxies171/profiles`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ alias: `us-acc-${i}`, country: "US" }),
        })
      ).json();
      assert.equal(p.proxyPort, 8001);
    }
    const overflow = await fetch(`${base}/api/proxies171/profiles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alias: "us-acc-4", country: "US" }),
    });
    assert.equal(overflow.status, 400);
  });

  await t.test("9. Xuong-Phim R10 Compiler & Cut Plan", async () => {
    const shot = await (
      await fetch(`${base}/api/xuong/compile-shot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shotId: "S01", kind: "video", promptClip: "Craftsman turning a brass watch under warm desk light.", r10: true }),
      })
    ).json();
    assert.equal(shot.qa.ok, true);
  });

  await t.test("10. Noise_XX_25519_AESGCM_SHA256 Handshake, Chunked Upload & 2-Strike Auth", async () => {
    const bundleSrc = buildNoisePageScript();
    assert.doesNotThrow(() => new Function(bundleSrc));
    let r1, r2, r3;
    const m1q = new Promise((r) => (r1 = r));
    const m2q = new Promise((r) => (r2 = r));
    const m3q = new Promise((r) => (r3 = r));
    let idx = 0;
    const [cTx, sRes] = await Promise.all([
      initiatorHandshake({
        payload1: fieldBytes(1, new Uint8Array(32).fill(9)),
        exchange: async (m1) => { r1(m1); return await m2q; },
        deliver: (m3) => r3(m3),
      }),
      responderHandshake({
        receive: async () => (idx++ === 0 ? await m1q : await m3q),
        send: (m2) => r2(m2),
        payload2: new Uint8Array(0),
      }),
    ]);
    const ct = await cTx.send.encrypt(new Uint8Array(0), new TextEncoder().encode("pub-noise-ok"));
    assert.equal(new TextDecoder().decode(await sRes.transport.recv.decrypt(new Uint8Array(0), ct)), "pub-noise-ok");

    const tgt = uploadTarget("clip.mp4", 0, "ab12", "11111111-2222-3333-4444-555555555555");
    let written = 0;
    const up = await uploadToWorkspace({
      fs: async (op, body) => {
        if (op === "write") written += Buffer.from(body.data_base64, "base64").length;
        return { ok: true, size: written, kind: "file" };
      },
    }, new Uint8Array(700_000).fill(1), tgt);
    assert.equal(up, tgt.final);
  });

  await t.test("11. Parity: Classifiers, ProfileFS, Extend, Trash, Employees, OpenAPI, MCP Batch, Boot Reconcile", async () => {
    assert.equal(classifyMuseReply("Standing against the warm ivory wall"), "unknown");
    assert.equal(classifyMuseReply("The hourly video-generation limit has been reached"), "quota");
    assert.equal(classifyMuseReply("You've hit the weekly video limit"), "quota");
    assert.equal(classifyMuseReply("This goes against meta policies"), "refused");
    assert.equal(classifyGatewaySignal(429, null, "rate limit"), "quota");
    assert.equal(publicMuseText("Hello [[hatch_widget:123]]"), "Hello");
    assert.deepEqual(readMuseChoices([{ kind: "option", data: { options: ["A", "B", "A"] } }]), [{ options: ["A", "B"] }]);
    assert.equal(checkProfilePath("write", "IDENTITY.md").ok, true);
    assert.equal(checkProfilePath("write", "config/skills.yaml").ok, false);
    assert.equal(checkProfilePath("delete", "SOUL.md").ok, false);
    assert.equal(buildDirectMuseMessage("video", buildMuseExtendMessage(museSandboxLocator("/workspace/a.mp4"), "auto")), buildMuseExtendMessage("sandbox://workspace/a.mp4", "auto"));
    assert.equal((await runProfileFs(async () => { throw new Error("nope"); }, "write", { path: "config/home.yaml", b64: "YQ==" })).code, "refused");

    const oapi = await (await fetch(`${base}/v1/openapi.json`)).json();
    assert.equal(oapi.info.version, MEMUSE_VERSION);

    const batch = await (
      await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "ping" },
          { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "memuse://guide/skill.md" } },
          { jsonrpc: "2.0", id: 3, method: "tools/list" },
        ]),
      })
    ).json();
    assert.equal(batch.length, 3);
    assert.ok(batch[2].result.tools.some((t) => t.name === "employee_list"));

    const emp = await (
      await fetch(`${base}/v1/employees`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Writer", handle: "writer" }) })
    ).json();
    assert.equal(emp.ok, true);
    const pngBuf = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBuf, 0);
    pngBuf.writeUInt32BE(13, 8);
    pngBuf.write("IHDR", 12, "ascii");
    pngBuf.writeUInt32BE(640, 16);
    pngBuf.writeUInt32BE(480, 20);
    assert.deepEqual(probeMediaBuffer(pngBuf, "image/png"), { width: 640, height: 480, duration_ms: null });
    assert.equal(extractOtpOrLinkFromInbox("Your code is 654321").otp, "654321");
    assert.match(generateSmvAddress({ prefix: "pub", country: "US" }), /@smvmail\.com$/);
    assert.equal(extractTempMailPlusEpin("https://tempmail.plus/en/#!|AB12CD"), "AB12CD");
    assert.equal(parseBulkFallback('a@fexpost.com|Pass1!||https://tempmail.plus/|[{"name":"__Host-x","value":"1","domain":"muse.ai","expires":1900000000}]').accounts.length, 1);
    assert.equal(normalizePlaywrightCookies([{ name: "__Host-x", value: "1", domain: "muse.ai", expires: 1900000000 }])[0].url, "https://muse.ai/");
    assert.equal(normalizeMultiLineAccountBlocks("Tài khoản: a@b.com\nMật khẩu: p1"), "a@b.com|p1");
    assert.equal(sanitizeSessionTag("acc-1").length > 3, true);
  });

  await t.test("17. No private host, password, personal path or database file ships in the repo", () => {
    // Every text file is scanned, tests included. Only this file is skipped, because it has to name the patterns.
    // Names of private hosts and people are checked by a separate pre-release audit that is not in this repo.
    const forbidden = [
      /duckdns/i,
      /[\\/]Users[\\/]+(?!demo\b)[a-z0-9._-]+[\\/]+(?:Downloads|Desktop|Documents|\.gemini|\.claude)\b/i,
      /reg-smvmail|regSmvMail|createSmvInbox|reg[ _-]?smv/i,
    ];
    const skipDirs = new Set(["data", "output", "node_modules", ".git", "dist"]);
    const hits = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name)) walk(fp);
        } else if (/\.sqlite(-wal|-shm)?$/i.test(entry.name)) {
          hits.push(`${path.relative(PUBLIC_ROOT, fp)} is a database file`);
        } else if (fp !== __filename && /\.(mjs|cjs|js|html|css|json|md|bat|ps1|txt|yml|yaml)$/i.test(entry.name)) {
          const content = fs.readFileSync(fp, "utf8");
          for (const re of forbidden) {
            if (re.test(content)) hits.push(`${path.relative(PUBLIC_ROOT, fp)} matched ${re}`);
          }
        }
      }
    };
    walk(PUBLIC_ROOT);
    assert.deepEqual(hits, [], `Private leak(s) found:\n${hits.join("\n")}`);
  });

  await t.test("17b. Bulk sign-up is not part of this build; signing in to your own account is", async () => {
    const tools = await (
      await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
    ).json();
    assert.equal(tools.result.tools.some((x) => /reg/i.test(x.name)), false);
    assert.equal((await fetch(`${base}/api/smvmail/new`)).status, 404);
    assert.equal((await fetch(`${base}/api/smvmail/inbox`, { method: "POST", body: "{}" })).status, 400);
    assert.equal(typeof app.kameleo.startInteractiveLogin, "function");
    const idle = await (await fetch(`${base}/api/accounts/interactive-login`)).json();
    assert.equal(idle.running, false);
    assert.equal(idle.state, "idle");
  });

  await t.test("17c. Every page carries the store link", () => {
    const storeUrl = "https://t.me/aloxstore_bot";
    const pub = path.join(PUBLIC_ROOT, "public");
    assert.ok(fs.readFileSync(path.join(pub, "studio.html"), "utf8").includes(storeUrl));
    assert.ok(fs.readFileSync(path.join(pub, "store-link.js"), "utf8").includes(storeUrl));
    for (const page of ["index.html", "accounts.html", "api-agent.html", "guide.html"]) {
      const html = fs.readFileSync(path.join(pub, page), "utf8");
      assert.ok(html.includes("/store-link.js"), `${page} must load store-link.js`);
      assert.match(html, /class="topbar"[\s\S]*class="brand"/, `${page} needs the top-left brand block the link is added to`);
    }
  });

  await t.test("18. Zero-Kameleo Native Chrome/Edge WebSocket CDP Engine & Zero-Proxy Fallback", async () => {
    const sysBrowser = discoverSystemBrowser();
    assert.equal(sysBrowser.found, true, "System Chrome, Edge, or Brave must be detected");

    // Kameleo is pointed at offline 127.0.0.1:1 -> must report activeEngine="native-cdp"
    const st = await (await fetch(`${base}/api/kameleo/status`)).json();
    assert.equal(st.online, false);
    assert.equal(st.activeEngine, "native-cdp");

    // With zero proxies in a fresh DB table, ensureKameleoProfile falls back cleanly to vpn:direct + native:<alias>
    app.db.db.prepare("DELETE FROM country_proxies").run();
    const ens = await app.kameleo.ensureKameleoProfile({ alias: "native-smoke-01", country: "US", proxyMode: "auto" });
    assert.equal(ens.profile.kameleoProfileId, "native:native-smoke-01");
    assert.equal(ens.profile.proxyKey, "vpn:direct");

    // Launch real headless Chrome/Edge via pure-Node WebSocket CDP, inject Noise bundle & verify zero orphan process
    const engine = app.kameleo.nativeBrowser;
    const startRes = await engine.startProfile("native:native-smoke-01", { headless: true, language: "en-US", timezone: "America/New_York" });
    assert.equal(startRes.ok, true);
    assert.ok(startRes.cdpPort > 0);
    assert.equal(engine.runningCount(), 1);

    const browser = await engine.connectCdp(startRes.cdpPort, { timezone: "America/New_York", language: "en-US" });
    try {
      const ctx = browser.contexts()[0];
      const page = ctx.pages()[0];
      await ctx.addCookies([{ name: "test_cookie", value: "ok123", url: "https://example.com/", secure: true }]);
      const cks = await ctx.cookies(["https://example.com"]);
      assert.ok(cks.some((c) => c.name === "test_cookie" && c.value === "ok123"));

      const injected = await page.evaluate(buildNoisePageScript());
      assert.equal(injected, true);
      const state = await page.evaluate(() => globalThis.__memuseNoise?.state());
      assert.equal(state?.installed, true);
      const wd = await page.evaluate(() => navigator.webdriver);
      assert.equal(wd, false);
    } finally {
      await browser.close();
      await engine.stopProfile("native:native-smoke-01");
    }
    assert.equal(engine.runningCount(), 0);
  });

  await t.test("19. AccountSafetyGovernor caps global concurrency & strictly enforces 1 job/account", async () => {
    const tsGov = app.db.now();
    for (const alias of ["pub-gov-1", "pub-gov-2", "pub-gov-3"]) {
      app.db.db.prepare(
        `INSERT OR IGNORE INTO kameleo_profiles (id, alias, kameleo_profile_id, proxy_key, country, state, muse_ready, source, created_at, updated_at)
         VALUES (?, ?, ?, 'vpn:direct', 'US', 'ready', 1, 'test', ?, ?)`
      ).run(`kp_${alias}`, alias, `native:${alias}`, tsGov, tsGov);
    }
    const cfgRes = await (
      await fetch(`${base}/api/safety-limits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxGlobalConcurrent: 2,
          dispatchStaggerMinMs: 15,
          dispatchStaggerMaxMs: 30,
          perAccountRestMinMs: 0,
          perAccountRestMaxMs: 0,
        }),
      })
    ).json();
    assert.equal(cfgRes.max_global_concurrent, 2);
    assert.equal(cfgRes.max_per_account_concurrent, 1);

    const prevExec = app.kameleo.executeNativeMuseJob;
    let activeGlobal = 0;
    let peakGlobal = 0;
    const activeByAcc = new Map();
    let peakPerAccount = 0;
    app.kameleo.executeNativeMuseJob = async ({ jobId, accountAlias }) => {
      activeGlobal += 1;
      if (activeGlobal > peakGlobal) peakGlobal = activeGlobal;
      const c = (activeByAcc.get(accountAlias) || 0) + 1;
      activeByAcc.set(accountAlias, c);
      if (c > peakPerAccount) peakPerAccount = c;
      await new Promise((r) => setTimeout(r, 60));
      activeGlobal -= 1;
      activeByAcc.set(accountAlias, (activeByAcc.get(accountAlias) || 1) - 1);
      return { status: "succeeded", text: "ok", threadUrl: "https://muse.ai/thread/1", conversationId: `conv-${jobId}`, files: [], choices: [], jobId };
    };
    try {
      const govSubs = await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          fetch(`${base}/v1/jobs`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "chat", prompt: `pub-gov-${n}` }),
          }).then((r) => r.json())
        )
      );
      const govDone = await Promise.all(
        govSubs.map((s) => fetch(`${base}/v1/jobs/${s.jobs[0].id}?wait=10`).then((r) => r.json()))
      );
      assert.equal(govDone.filter((j) => j.status === "succeeded").length, 5);
      assert.ok(peakGlobal <= 2, `expected peakGlobal <= 2, got ${peakGlobal}`);
      assert.equal(peakPerAccount, 1, `expected peakPerAccount === 1, got ${peakPerAccount}`);

      // Verify stateless duplicate-account 429 guard at capacity + immediate cancel purge from _waitQueue
      await fetch(`${base}/api/safety-limits`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxGlobalConcurrent: 1, dispatchStaggerMinMs: 0, dispatchStaggerMaxMs: 0 }),
      });
      let holdRelease;
      const holdPromise = new Promise((r) => (holdRelease = r));
      app.kameleo.executeNativeMuseJob = async ({ jobId }) => {
        await holdPromise;
        return { status: "succeeded", text: "held", threadUrl: "https://muse.ai/thread/1", conversationId: `conv-${jobId}`, files: [], choices: [], jobId };
      };
      const firstSub = await (await fetch(`${base}/v1/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "chat", prompt: "hold-1", account: "pub-gov-1" }),
      })).json();
      await new Promise((r) => setTimeout(r, 30));
      const dup429 = await fetch(`${base}/v1/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "chat", prompt: "dup-blocked", account: "pub-gov-1" }),
      });
      assert.equal(dup429.status, 429);
      assert.match((await dup429.json()).error, /already generating/i);

      const qSub = await (await fetch(`${base}/v1/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "chat", prompt: "cancel-me" }),
      })).json();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(app.gateway._waitQueue.length, 1);
      await fetch(`${base}/v1/jobs/${qSub.jobs[0].id}/cancel`, { method: "POST" });
      assert.equal(app.gateway._waitQueue.length, 0);
      holdRelease();
      await fetch(`${base}/v1/jobs/${firstSub.jobs[0].id}?wait=5`);
    } finally {
      app.kameleo.executeNativeMuseJob = prevExec;
    }
  });

  await t.test("20. Dedicated Account Manager GUI (/accounts), /api/accounts/manage & bulk-action", async () => {
    const htmlRes = await fetch(`${base}/accounts`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /AccountSafetyGovernor/);

    const jsRes = await fetch(`${base}/accounts.js`);
    assert.equal(jsRes.status, 200);

    const targetRow = app.db.db.prepare("SELECT id FROM kameleo_profiles LIMIT 1").get();
    assert.ok(targetRow);
    app.db.db
      .prepare("UPDATE kameleo_profiles SET password = ?, cookies_json = ?, cooldown_until = ?, fail_count = 2 WHERE id = ?")
      .run(
        "PUB_SECRET_PASS_888!",
        JSON.stringify([
          { name: "__Host-hatch_one_tap", value: "PUB_SECRET_COOKIE_1TAP" },
          { name: "hatch_sess", value: "PUB_SECRET_COOKIE_SESS" },
        ]),
        Date.now() + 600_000,
        targetRow.id
      );

    const mgmtRes = await fetch(`${base}/api/accounts/manage`);
    assert.equal(mgmtRes.status, 200);
    const mgmtText = await mgmtRes.text();
    assert.equal(mgmtText.includes("PUB_SECRET_PASS_888!"), false);
    assert.equal(mgmtText.includes("PUB_SECRET_COOKIE_1TAP"), false);
    const mgmt = JSON.parse(mgmtText);
    assert.equal(mgmt.ok, true);
    assert.ok(mgmt.ip_hygiene && typeof mgmt.ip_hygiene.unique_active_ips === "number");
    assert.ok(mgmt.safety_governor && typeof mgmt.safety_governor.max_global_concurrent === "number");

    const dis = await (
      await fetch(`${base}/api/accounts/bulk-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disable", ids: [targetRow.id] }),
      })
    ).json();
    assert.equal(dis.ok, true);
    assert.equal(app.db.db.prepare("SELECT muse_ready FROM kameleo_profiles WHERE id = ?").get(targetRow.id).muse_ready, 0);

    const en = await (
      await fetch(`${base}/api/accounts/bulk-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "enable", ids: [targetRow.id] }),
      })
    ).json();
    assert.equal(en.ok, true);
    assert.equal(app.db.db.prepare("SELECT muse_ready FROM kameleo_profiles WHERE id = ?").get(targetRow.id).muse_ready, 1);

    app.db.db.prepare("UPDATE kameleo_profiles SET cooldown_until = ?, fail_count = 3 WHERE id = ?").run(Date.now() + 60_000, targetRow.id);
    const clr = await (
      await fetch(`${base}/api/accounts/bulk-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear_cooldown", ids: [targetRow.id] }),
      })
    ).json();
    assert.equal(clr.ok, true);
    assert.equal(app.db.db.prepare("SELECT cooldown_until FROM kameleo_profiles WHERE id = ?").get(targetRow.id).cooldown_until, null);
  });

  await t.test("21. API & Agent Setup Page (/api-agent), /api/agent-setup/* & token lifecycle", async () => {
    const htmlRes = await fetch(`${base}/api-agent`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Phạm Vi Truy Cập/);

    const jsRes = await fetch(`${base}/api-agent.js`);
    assert.equal(jsRes.status, 200);

    const infoText = await (await fetch(`${base}/api/agent-setup/info`)).text();
    assert.equal(infoText.includes("token_sha256"), false);
    const info = JSON.parse(infoText);
    assert.equal(info.ok, true);
    assert.match(info.localUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(info.endpoints.mcp, "/mcp");
    assert.ok(info.mcpToolsCount > 10);

    const setLocal = await (
      await fetch(`${base}/api/agent-setup/access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessMode: "localhost_only", requireApiKey: false }),
      })
    ).json();
    assert.equal(setLocal.accessMode, "localhost_only");

    const setLan = await (
      await fetch(`${base}/api/agent-setup/access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessMode: "private_network", requireApiKey: false }),
      })
    ).json();
    assert.equal(setLan.accessMode, "private_network");

    const sk = await (await fetch(`${base}/api/agent-setup/skill`)).json();
    assert.equal(sk.ok, true);
    assert.equal(/mmk_[A-Za-z0-9_-]{8,}/.test(sk.agentInstructions), false);

    const issued = await (
      await fetch(`${base}/api/link/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "pub-agent-test", scopes: ["read", "chat", "generate", "mcp"] }),
      })
    ).json();
    assert.match(issued.token, /^mmk_/);

    const okTest = await (
      await fetch(`${base}/api/agent-setup/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: issued.token }),
      })
    ).json();
    assert.equal(okTest.keyValid, true);

    await fetch(`${base}/api/link/tokens/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: issued.id }),
    });

    const badTest = await (
      await fetch(`${base}/api/agent-setup/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: issued.token }),
      })
    ).json();
    assert.equal(badTest.keyValid, false);
  });

  await t.test("22. muse model alias & chat-only access on HET_TOKEN_3H video cooldown", async () => {
    const models = await (await fetch(`${base}/v1/models`)).json();
    assert.ok(models.data.some((m) => m.id === "muse"));
    assert.ok(models.data.some((m) => m.id === "memuse-chat"));

    const allRows = app.db.db.prepare("SELECT id, muse_ready, cooldown_until, notes FROM kameleo_profiles").all();
    const futureMs = Date.now() + 3600_000;
    try {
      app.db.db.prepare("UPDATE kameleo_profiles SET muse_ready = 0").run();
      const firstId = allRows[0].id;
      app.db.db
        .prepare("UPDATE kameleo_profiles SET muse_ready = 1, cooldown_until = ?, notes = 'HET_TOKEN_3H' WHERE id = ?")
        .run(futureMs, firstId);

      assert.equal(app.gateway._pickLocalReadyAccount("auto", { peekOnly: true, kind: "video" }), null);
      const chatPick = app.gateway._pickLocalReadyAccount("auto", { peekOnly: true, kind: "chat" });
      assert.ok(chatPick && chatPick.id === firstId);

      app.db.db
        .prepare("UPDATE kameleo_profiles SET notes = 'VM_RETRY_COOLDOWN_10M: No endpoint_url' WHERE id = ?")
        .run(firstId);
      assert.equal(app.gateway._pickLocalReadyAccount("auto", { peekOnly: true, kind: "video" }), null);
      assert.equal(app.gateway._pickLocalReadyAccount("auto", { peekOnly: true, kind: "chat" }), null);
    } finally {
      const restore = app.db.db.prepare("UPDATE kameleo_profiles SET muse_ready = ?, cooldown_until = ?, notes = ? WHERE id = ?");
      for (const r of allRows) restore.run(r.muse_ready, r.cooldown_until, r.notes, r.id);
    }
  });

  await t.test("23. Paste user/pass auto-login via proxy list (formats, round-robin, <=3 cap, masked labels)", async () => {
    const parsed = parseBulkFallback([
      "u1@example.com|PassOne1!",
      "u2@example.com:PassTwo2!",
      "u3@example.com PassThree3!",
      "u4@example.com|PassFour4!|http://puser:psecret@1.2.3.4:8080",
    ].join("\n")).accounts;
    assert.equal(parsed.length, 4);
    assert.equal(parsed[2].email, "u3@example.com");
    assert.equal(parsed[2].password, "PassThree3!");
    assert.equal(parsed[3].proxyLabel, "http://1.2.3.4:8080");
    assert.equal(parsed[3].proxyLabel.includes("psecret"), false);

    const five = Array.from({ length: 5 }, (_, i) => ({ email: `a${i}@example.com`, password: "pw", kind: "credentials" }));
    const twoPx = "10.0.0.1:8080:usr1:sec1\nhttp://usr2:sec2@10.0.0.2:8081";
    const resAssign = assignProxyListToAccounts(five, twoPx, { maxPerProxy: 3, requireProxyList: true });
    assert.equal(resAssign.proxyCount, 2);
    assert.equal(five.filter((a) => a.proxyLabel === "http://10.0.0.1:8080").length, 3);
    assert.equal(five.filter((a) => a.proxyLabel === "http://10.0.0.2:8081").length, 2);

    const seven = Array.from({ length: 7 }, (_, i) => ({ email: `b${i}@example.com`, password: "pw", kind: "credentials" }));
    assert.throws(() => assignProxyListToAccounts(seven, twoPx, { maxPerProxy: 3, requireProxyList: true }), /Quá tải proxy/);

    const calls = [];
    const origSingle = app.kameleo.autoLoginSingle;
    app.kameleo.autoLoginSingle = async (item, opts) => {
      calls.push({ email: item.email, proxyMode: opts.proxyMode, customProxy: opts.customProxy });
      return { alias: item.aliasHint, email: item.email, country: "US", state: "ready", museReady: true, note: "stubbed" };
    };
    try {
      const start = await (
        await fetch(`${base}/api/kameleo/autologin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: "x1@example.com|p1\nx2@example.com|p2",
            proxyText: "10.0.0.5:8080:u:pw1\n10.0.0.6:8080:u:pw2",
            proxyMode: "custom_list",
            maxPerProxy: 3,
          }),
        })
      ).json();
      assert.equal(start.total, 2);
      assert.equal(start.proxyCount, 2);
      assert.equal(JSON.stringify(start).includes("pw1"), false);
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(calls.length, 2);
      assert.ok(calls.every((c) => c.proxyMode === "custom" && c.customProxy.startsWith("10.0.0.")));
    } finally {
      app.kameleo.autoLoginSingle = origSingle;
    }
  });

  await t.test("24. Expanded weekly/7-day quota phrasings & request-guard Zero-Trust parity", async () => {
    const quotaSamples = [
      "Working on this take — preparing the reference. The weekly video limit was recently exhausted.",
      "One hundred eleven earlier takes are still pending after the 7-day video limit blocked rendering.",
      "Video generation is still at the weekly limit, so there's no playable 15-second take yet.",
      "No MP4 yet — I tried it once and the 7-day video limit is still blocking generation.",
      "Couldn't generate this one yet — the weekly video limit that blocked the earlier tapes is still exhausted.",
    ];
    for (const sample of quotaSamples) {
      assert.equal(classifyMuseReply(sample), "quota", `Expected quota for: ${sample}`);
      assert.equal(classifyGatewaySignal(200, null, sample), "quota", `Expected gateway quota for: ${sample}`);
    }

    // Foreign browser Origin must be rejected (no wildcard CORS leak)
    const crossOrigin = await fetch(`${base}/api/accounts/manage`, {
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(crossOrigin.status, 403);

    // Read-only key must be blocked on non-GET /api/* write routes too
    const ro = app.link.issueScopedToken({ name: "ro-audit", scopes: ["read"] });
    const roWrite = await fetch(`${base}/api/memory`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ro.token}` },
      body: JSON.stringify({ topic: "t", content: "c" }),
    });
    assert.equal(roWrite.status, 403);
  });
});
