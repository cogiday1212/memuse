import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { createMeMuseApp, homeIdOf, MEMUSE_VERSION } from "../server.mjs";
import { autostartArgs, autostartScript } from "../src/autostart.mjs";
import { AppUpdater, compareVersions, readRelease } from "../src/updater.mjs";
import { redactSecrets } from "../src/db.mjs";
import { rankMusePoolQuant, analyzeQuantSeries } from "../src/quant-risk.mjs";
import { buildMuseExtendMessage, museSandboxLocator, preparePromptWithDirectGuard, probeMediaBuffer } from "../src/muse-gateway.mjs";
import { assignProxyListToAccounts, normalizePlaywrightCookies, parseBulkFallback } from "../src/kameleo-bridge.mjs";
import { verifyPathInsideRoots } from "../src/link-dispatch.mjs";
import { alignPoseSequenceToReference, defaultStandingKeypoints, verifyDeliverableArtifact } from "../src/avatar-studio.mjs";
import { extractOtpOrLinkFromInbox } from "../src/smvmail.mjs";
import { buildMemuseSessionUsername, isSessionCapableProxy, sanitizeSessionTag } from "../src/proxy-login-pool.mjs";
import { extractTempMailPlusEpin, normalizeMultiLineAccountBlocks } from "../src/tempmail-plus.mjs";
import { discoverSystemBrowser, NativeBrowserEngine } from "../src/native-browser-engine.mjs";
import {
  buildDirectMuseMessage,
  buildNoisePageScript,
  checkProfilePath,
  classifyGatewaySignal,
  classifyMuseReply,
  ASYNC_MEDIA_PROMISE_RE,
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

    // A PC without Muse4AI installed (most users): the media library must still load. It once failed here only.
    const realAppData = process.env.APPDATA;
    process.env.APPDATA = path.join(tmpRoot, "no-muse4ai-here");
    try {
      const lib = await fetch(`${base}/api/media/library`);
      assert.equal(lib.status, 200, JSON.stringify(await lib.clone().json()));
      for (const route of ["/api/overview", "/api/accounts/manage", "/v1/status"]) {
        assert.equal((await fetch(`${base}${route}`)).status, 200, route);
      }
    } finally {
      if (realAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = realAppData;
    }

    // This server listens on 127.0.0.1 only, so the setup page must not offer LAN addresses that would not answer.
    const setup = await (await fetch(`${base}/api/agent-setup/info`)).json();
    assert.equal(setup.lanOpen, false);
    assert.deepEqual(setup.lanAddresses, []);
    assert.equal(setup.localUrl, base);

    // First run, nobody signed in, no Muse4AI to fall back on: the error must say where to sign in.
    const noAccount = await fetch(`${base}/v1/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "video", prompt: "x", account: "auto", request_id: "no-account-check" }),
    });
    assert.equal(noAccount.status, 400);
    assert.match((await noAccount.json()).error, /trang Tài khoản/);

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
    assert.equal(classifyMuseReply("I couldn't render this one — video generation has hit its limit for the last 7 days, so no clip was produced."), "quota");
    assert.equal(classifyMuseReply("I couldn't render this one yet — you're still at the video limit for the last 7 days, so no MP4 was produced."), "quota");
    assert.equal(classifyMuseReply("I couldn't make this clip — video generation isn't available for this account in its country or region."), "region");
    assert.equal(classifyMuseReply("I couldn't make the video — video generation isn't available in your country or region."), "region");
    for (const s of ["Got it — generating your 15-second vertical self-tape take now.", "Generating your 15-second vertical self-tape — still in medium framing.", "Animating your image now — 10-second clip."]) {
      assert.ok(ASYNC_MEDIA_PROMISE_RE.test(s), s);
      assert.equal(classifyMuseReply(s), "unknown");
    }
    assert.ok(!ASYNC_MEDIA_PROMISE_RE.test("I couldn't finish this take — the service failed twice."));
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
    assert.equal(tools.result.tools.some((x) => /reg_smv|register/i.test(x.name)), false);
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
    assert.ok(fs.readFileSync(path.join(pub, "import.html"), "utf8").includes(storeUrl));
    for (const page of ["index.html", "tools.html", "accounts.html", "api-agent.html", "guide.html"]) {
      const html = fs.readFileSync(path.join(pub, page), "utf8");
      assert.ok(html.includes(storeUrl), `${page} must link to the store`);
      assert.match(html, /<aside class="side">[\s\S]*side-store[\s\S]*<\/aside>/, `${page} needs the shared sidebar`);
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
    assert.match(html, /id="gov-max-global"/);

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
    assert.match(await htmlRes.text(), /id="card-mode-lan"/);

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
  await t.test("25. Import: preview, one proxy per account by line, and the failed-account report", async () => {
    const post = async (url, body) => (await fetch(`${base}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    const text = ["# ghi chú, bị bỏ qua", "a@example.com|Pass1", "b@example.com:Pass2", "c@example.com|Pass3|JBSWY3DPEHPK3PXPJBSWY3DP", "dong nay khong doc duoc", "a@example.com|Pass1"].join("\n");

    // Preview recognises each format, flags unreadable and duplicate lines, starts nothing and echoes no password.
    const pv = await post("/api/accounts/import-preview", { text, proxyMode: "vpn_direct" });
    assert.equal(pv.ok, true);
    assert.deepEqual([pv.summary.lines, pv.summary.accounts, pv.summary.unrecognized, pv.summary.duplicates], [5, 4, 1, 1]);
    assert.deepEqual(pv.accounts.map((r) => r.line), [1, 2, 3, 5]);
    assert.equal(pv.accounts[2].has2fa, true);
    assert.equal(pv.accounts[3].duplicateOfLine, 1);
    assert.equal(pv.unrecognized[0].line, 4);
    assert.equal(/Pass[123]/.test(JSON.stringify(pv)), false);
    assert.equal(app.kameleo.getAutoLoginStatus().running, false);

    // One proxy per account goes by line number: the account on line 5 gets the proxy on line 5.
    const proxies = [1, 2, 3, 4, 5].map((n) => `10.0.0.${n}:800${n}:user${n}:secret${n}`);
    const paired = await post("/api/accounts/import-preview", { text, proxyText: proxies.join("\n"), proxyMode: "paired" });
    assert.equal(paired.ok, true);
    assert.match(paired.accounts[0].proxy, /10\.0\.0\.1:8001/);
    assert.match(paired.accounts[3].proxy, /10\.0\.0\.5:8005/);
    assert.equal(paired.summary.withProxy, 4);
    assert.equal(/secret\d/.test(JSON.stringify(paired)), false, "proxy passwords are masked in the preview");

    // Too few proxies, or an unreadable one, stops the import instead of shifting the pairs.
    const short = await post("/api/accounts/import-preview", { text, proxyText: proxies.slice(0, 3).join("\n"), proxyMode: "paired" });
    assert.equal(short.ok, false);
    assert.match(short.error, /dòng 5/);
    const broken = await post("/api/accounts/import-preview", { text, proxyText: [proxies[0], "khong phai proxy", ...proxies.slice(2)].join("\n"), proxyMode: "paired" });
    assert.equal(broken.ok, false);
    assert.match(broken.error, /dòng proxy 2/);
    assert.equal(broken.invalidProxies[0].line, 2);

    // A proxy written on the account's own line always wins.
    const own = assignProxyListToAccounts(
      [{ line: 1, email: "x@example.com", proxy: "9.9.9.9:9000:u:p" }, { line: 2, email: "y@example.com" }],
      "10.0.0.1:8001\n10.0.0.2:8002",
      { pairByLine: true }
    ).accounts;
    assert.equal(own[0].proxy, "9.9.9.9:9000:u:p");
    assert.equal(own[1].proxy, "10.0.0.2:8002");

    // Lines nobody could read are skipped, not turned into empty accounts.
    await assert.rejects(app.kameleo.autoLoginBatch({ text: "dong nay khong doc duoc", skipUnrecognized: true }), /Chưa dán danh sách/);

    // Report: what failed and why. The .txt keeps the pasted lines of the accounts that did not get in, and only those.
    const before = app.kameleo.autologinJob;
    app.kameleo.autologinJob = {
      running: false, startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:05:00.000Z", total: 3, done: 3, readyCount: 1, failedCount: 1, manualCount: 1,
      items: [
        { index: 1, line: 1, alias: "a", email: "a@example.com", status: "ready", note: "ok" },
        { index: 2, line: 2, alias: "b", email: "b@example.com", status: "failed", note: "Sai mật khẩu" },
        { index: 3, line: 3, alias: "c", email: "c@example.com", status: "needs_human_verification", note: "Phát hiện CAPTCHA" },
      ],
    };
    app.kameleo._autologinLines = ["a@example.com|Pass1", "b@example.com:Pass2", "c@example.com|Pass3|JBSWY3DPEHPK3PXPJBSWY3DP"];
    try {
      const rep = await (await fetch(`${base}/api/accounts/import-report`)).json();
      assert.deepEqual([rep.ready, rep.total, rep.failed.length, rep.needsAttention.length], [1, 3, 1, 1]);
      assert.equal(rep.failed[0].name, "b@example.com");
      assert.equal(rep.failed[0].reason, "Sai mật khẩu");
      assert.equal(/Pass\d/.test(JSON.stringify(rep)), false, "the JSON report carries no pasted line");
      const txt = await (await fetch(`${base}/api/accounts/import-report?format=txt`)).text();
      assert.ok(txt.includes("b@example.com:Pass2") && txt.includes("c@example.com|Pass3|"));
      assert.equal(txt.includes("a@example.com|Pass1"), false);
      // The file can be pasted straight back: comment lines are skipped and exactly the two accounts come out.
      const again = await post("/api/accounts/import-preview", { text: txt, proxyMode: "vpn_direct" });
      assert.deepEqual([again.summary.accounts, again.summary.unrecognized], [2, 0]);
    } finally {
      app.kameleo.autologinJob = before;
      app.kameleo._autologinLines = [];
    }
  });
  await t.test("26. Updates: version order, checksum-verified download, file swap, and hand-over to a newer exe", async () => {
    assert.deepEqual(
      [compareVersions("1.8.0", "1.7.9"), compareVersions("1.8.0", "1.8.0"), compareVersions("1.8.0-dev", "1.8.0"), compareVersions("v1.10.0", "1.9.9"), compareVersions("1.8", "1.8.0")],
      [1, 0, -1, 1, 0]
    );

    // A stand-in for the release page: one exe, its checksum file, and a switch to publish a wrong checksum.
    const payload = Buffer.from("MZ stand-in exe " + "x".repeat(6000));
    const goodSum = crypto.createHash("sha256").update(payload).digest("hex");
    let publishedSum = goodSum;
    const releases = http.createServer((req, res) => {
      const self = `http://127.0.0.1:${releases.address().port}`;
      if (req.url === "/latest") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({
          tag_name: "v9.9.9", html_url: `${self}/page`, body: "Ghi chú bản 9.9.9",
          assets: [
            { name: "MeMuse-9.9.9-Setup-win-x64.exe", size: payload.length, browser_download_url: `${self}/exe` },
            { name: "MeMuse-9.9.9-Setup-win-x64.exe.sha256.txt", size: 91, browser_download_url: `${self}/sum` },
          ],
        }));
      }
      if (req.url === "/exe") { res.writeHead(200, { "Content-Length": payload.length }); return res.end(payload); }
      if (req.url === "/sum") return res.end(`${publishedSum}  MeMuse-9.9.9-Setup-win-x64.exe\n`);
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => releases.listen(0, "127.0.0.1", resolve));
    const apiUrl = `http://127.0.0.1:${releases.address().port}/latest`;
    const exe = path.join(tmpRoot, "MeMuse.exe");
    fs.writeFileSync(exe, "the running exe");
    try {
      let relaunched = null;
      const up = new AppUpdater({ currentVersion: "1.8.0", exePath: exe, relaunch: (p) => { relaunched = p; }, apiUrl });
      const seen = await up.check();
      assert.deepEqual([seen.latest, seen.hasUpdate, seen.selfUpdate, seen.asset.name], ["9.9.9", true, true, "MeMuse-9.9.9-Setup-win-x64.exe"]);

      // A download that does not match the published checksum is thrown away; the running exe is left alone.
      publishedSum = "0".repeat(64);
      await assert.rejects(up.install(), /không khớp mã băm/);
      assert.equal(fs.readFileSync(exe, "utf8"), "the running exe");
      assert.equal(fs.existsSync(`${exe}.download`), false);
      assert.equal(relaunched, null);
      assert.equal(up.status().progress.state, "failed");

      // A matching one replaces the exe, keeps the old file aside and asks for the restart.
      publishedSum = goodSum;
      const done = await up.install();
      assert.equal(done.progress.state, "restarting");
      assert.ok(fs.readFileSync(exe).equals(payload));
      assert.equal(fs.readFileSync(`${exe}.old`, "utf8"), "the running exe");
      assert.equal(relaunched, exe);

      // Nothing to do when already on that version, and no update when started from source.
      await assert.rejects(new AppUpdater({ currentVersion: "9.9.9", exePath: exe, relaunch: () => {}, apiUrl }).install(), /bản mới nhất/);
      await assert.rejects(new AppUpdater({ currentVersion: "1.0.0", apiUrl }).install(), /không phải file MeMuse\.exe/);

      // Without a custom address, files are accepted only from this project's own release page.
      const strict = new AppUpdater({ currentVersion: "1.0.0", exePath: exe, relaunch: () => {} });
      strict.latest = readRelease({ tag_name: "v9.9.9", assets: [
        { name: "MeMuse-9.9.9-Setup-win-x64.exe", browser_download_url: "https://downloads.example/MeMuse.exe" },
        { name: "MeMuse-9.9.9-Setup-win-x64.exe.sha256.txt", browser_download_url: "https://downloads.example/sum.txt" },
      ] });
      strict.check = async () => strict.status();
      await assert.rejects(strict.install(), /không thuộc trang phát hành/);

      // The routes: anyone on this PC may look; this copy runs from source, so it only offers the download page.
      app.updater.apiUrl = apiUrl;
      const st = await (await fetch(`${base}/api/app/update?refresh=1`)).json();
      assert.deepEqual([st.current, st.latest, st.hasUpdate, st.selfUpdate], [MEMUSE_VERSION, "9.9.9", true, false]);
      assert.equal((await fetch(`${base}/api/app/update`, { method: "POST" })).status, 202);
    } finally {
      await new Promise((resolve) => releases.close(resolve));
    }

    // Hand-over to a newer exe: only without a key, and only for the copy that owns the same data folder.
    assert.equal(app.homeId, homeIdOf(dataDir));
    let asked = 0;
    app.hooks.onShutdownRequest = () => { asked += 1; };
    const shut = (body, headers = {}) => fetch(`${base}/api/app/shutdown`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    try {
      assert.equal((await shut({ home: "another-data-folder" })).status, 409);
      assert.equal((await shut({ home: app.homeId }, { "x-api-key": "mmk_some_agent_key" })).status, 403);
      assert.equal(asked, 0);
      assert.equal((await shut({ home: app.homeId })).status, 200);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(asked, 1);
    } finally {
      app.hooks.onShutdownRequest = null;
    }
  });

  await t.test("27. Four languages: every text on the pages has English, Chinese and Japanese", async () => {
    const pub = path.join(PUBLIC_ROOT, "public");
    const read = (f) => fs.readFileSync(path.join(pub, f), "utf8");
    const TICK = String.fromCharCode(96);

    // The texts the pages can show, keyed exactly as the scripts look them up.
    const keys = new Set();
    const add = (k) => { if (k && /\p{L}/u.test(k)) keys.add(k); };
    for (const f of ["studio.js", "import.js", "update-chip.js"]) {
      const src = read(f);
      for (const m of src.matchAll(/(?<![\w$.])tx\(("(?:[^"\\\n]|\\.)*")/g)) add(JSON.parse(m[1]));
      for (let at = src.indexOf("Tx" + TICK); at !== -1; at = src.indexOf("Tx" + TICK, at + 1)) {
        if (/[\w$.]/.test(src[at - 1] || "")) continue;
        let i = at + 3;
        let raw = "";
        let n = 0;
        while (i < src.length && src[i] !== TICK) {
          if (src[i] === "\\") { raw += src.slice(i, i + 2); i += 2; continue; }
          if (src[i] === "$" && src[i + 1] === "{") {
            let depth = 1;
            for (i += 2; i < src.length && depth; i++) {
              const c = src[i];
              if (c === "{") depth++;
              else if (c === "}") depth--;
              else if (c === '"' || c === "'" || c === TICK) { for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++; }
            }
            raw += "{" + n++ + "}";
            continue;
          }
          raw += src[i++];
        }
        add(Function("return " + TICK + raw + TICK)());
      }
    }
    const decode = (x) => x.replace(/&#10;/g, "\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    const studioKeys = new Set(keys);
    // The advanced pages are translated as they render (data-i18n-auto), so their scripts hold plain Vietnamese.
    const VIET = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹàáãâèéêìíòóôõùúýĩũ]/i;
    for (const f of ["settings.js", "app.js", "accounts.js", "api-agent.js", "guide.js"]) {
      for (const m of read(f).matchAll(/"(?:[^"\\\n<>`$]|\\.)*"/g)) if (VIET.test(m[0])) add(JSON.parse(m[0]));
    }
    for (const f of ["studio.html", "import.html", "index.html", "tools.html", "accounts.html", "api-agent.html", "guide.html"]) {
      let html = read(f);
      const scripts = [...html.matchAll(/<script (?:type="module" )?src="([^"]+)"/g)].map((m) => m[1]);
      const own = scripts.findIndex((x) => /^\/(studio|import|settings|app|accounts|api-agent|guide)\.js$/.test(x));
      assert.ok(scripts.includes("/i18n-dict.js") && scripts.indexOf("/i18n-dict.js") < scripts.indexOf("/i18n.js") && scripts.indexOf("/i18n.js") < own, `${f} loads the dictionary and i18n.js before its own script`);
      const block = /<(\w+)[^>]*\sdata-i18n-html[^>]*>([\s\S]*?)<\/\1>/g;
      for (const m of html.matchAll(block)) add(m[2].trim().replace(/\s+/g, " "));
      html = html.replace(block, "").replace(/<(script|style|svg)[\s\S]*?<\/\1>/g, "").replace(/<code>[\s\S]*?<\/code>/g, "<x>").replace(/(<textarea[^>]*>)[\s\S]*?(<\/textarea>)/g, "$1$2");
      for (const m of html.matchAll(/<title>([^<]+)<\/title>/g)) add(decode(m[1].trim()));
      for (const m of html.matchAll(/>([^<>]+)</g)) add(decode(m[1].trim()));
      for (const m of html.matchAll(/\s(?:placeholder|title|aria-label)="([^"]+)"/g)) add(decode(m[1]));
    }
    assert.ok(keys.size > 250, `found the page texts (${keys.size})`);

    const load = (lang) => {
      const store = { "memuse.lang": lang };
      const sb = { document: { readyState: "loading", addEventListener() {}, documentElement: {} }, navigator: { languages: ["vi-VN"] }, localStorage: { getItem: (k) => store[k] ?? null, setItem() {} } };
      sb.window = sb;
      vm.createContext(sb);
      vm.runInContext(read("i18n-dict.js"), sb);
      vm.runInContext(read("i18n.js"), sb);
      return sb;
    };
    const en = load("en");
    const dict = en.MEMUSE_DICT;
    const same = new Set(dict.same);
    const slots = (x) => [...new Set([...String(x).matchAll(/\{(\d+)(?:#[^}]*)?\}/g)].map((m) => m[1]))].sort().join(",");
    const problems = [];
    for (const key of [...keys, ...dict.patterns]) {
      if (same.has(key) || !(VIET.test(key) || Object.hasOwn(dict.en, key) || studioKeys.has(key))) continue;
      for (const lang of ["en", "zh", "ja"]) {
        const value = Object.hasOwn(dict[lang], key) ? dict[lang][key] : "";
        if (!value) problems.push(`${lang} has no text for ${JSON.stringify(key)}`);
        else if (slots(value) !== slots(key)) problems.push(`${lang} changes the placeholders of ${JSON.stringify(key)}`);
        else if (/[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(value)) problems.push(`${lang} still has Vietnamese in ${JSON.stringify(key)}`);
      }
    }
    assert.deepEqual(problems, []);

    // Vietnamese is the source: it is shown exactly as written, and so is any sentence the dictionary does not know.
    const vi = load("vi");
    for (const key of keys) assert.equal(vi.tx(key), key);
    assert.equal(vi.Tx`${3} lượt`, "3 lượt");
    assert.equal(en.tx("Một câu máy chủ mới viết"), "Một câu máy chủ mới viết");
    assert.equal(en.tx("constructor"), "constructor");

    assert.equal(en.i18n.locale, "en-US");
    assert.equal(en.tx("Hàng chờ"), "Queue");
    assert.deepEqual([0, 1, 2].map((n) => en.Tx`${n} lượt`), ["0 jobs", "1 job", "2 jobs"]);
    assert.equal(load("zh").tx("Hàng chờ"), "队列");
    assert.equal(load("ja").Tx`Lỗi HTTP ${503}`, "HTTP エラー 503");
    // Sentences the server writes with numbers in them are recognised by their pattern.
    assert.equal(en.tx("Mỗi tài khoản một proxy: dòng proxy 2 không đọc được."), "One proxy per account: proxy line 2 could not be read.");
    assert.match(load("zh").tx("Quá tải proxy: có 9 acc nhưng chỉ 1 proxy tĩnh (giới hạn tối đa 3 acc/proxy = 3 slot). Hãy dán thêm proxy hoặc tăng giới hạn."), /^代理不足：有 9 个账号，但只有 1 个静态代理/);
    // Those sentences still exist in the server exactly as the dictionary expects them.
    const bridge = [path.join(PUBLIC_ROOT, "src", "kameleo-bridge.mjs"), path.join(PUBLIC_ROOT, "src", "muse-gateway.mjs"), ...["settings.js", "app.js", "accounts.js", "api-agent.js", "guide.js"].map((f) => path.join(pub, f))].map((f) => fs.readFileSync(f, "utf8")).join("\n").replaceAll("\\n", "\n");
    for (const key of dict.patterns) {
      const fixed = key.split(/\{\d+\}/).filter((part) => part.length > 3);
      assert.ok(fixed.every((part) => bridge.includes(part)), `server still writes: ${key}`);
    }

    // After an update the browser must fetch the page and its scripts again, or an old page would run new code.
    for (const file of ["/studio.html", "/import.html", "/studio.js", "/i18n.js", "/i18n-dict.js", "/studio.css"]) {
      const res = await fetch(base + file);
      await res.arrayBuffer();
      assert.equal(res.status, 200, file);
      assert.equal(res.headers.get("cache-control"), "no-cache", file);
    }
  });

  await t.test("28. Import: a line that mixes ':' and '|' keeps email, password and 2FA apart", () => {
    const parsed = parseBulkFallback(["one@example.com:Pw-1!|JBSWY3DPEHPK3PXP", "two@example.com|Pw-2!|JBSWY3DPEHPK3PXP", "three@example.com:Pw-3!"].join("\n"));
    const rows = Array.isArray(parsed) ? parsed : parsed.accounts;
    assert.deepEqual(rows.map((a) => [a.email, a.password, a.totpSecret || ""]), [
      ["one@example.com", "Pw-1!", "JBSWY3DPEHPK3PXP"],
      ["two@example.com", "Pw-2!", "JBSWY3DPEHPK3PXP"],
      ["three@example.com", "Pw-3!", ""],
    ]);
  });

  await t.test("29. Muse4AI takes over only when the owner turned it on", async () => {
    const muse4ai = http.createServer((req, res) => {
      hits.push(`${req.method} ${req.url}`);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(req.url === "/v1/health" ? { ok: true } : { jobs: [{ id: "m4-1", status: "queued" }] }));
    });
    const hits = [];
    await new Promise((resolve) => muse4ai.listen(0, "127.0.0.1", resolve));
    const before = app.db.getSetting("muse4ai", {});
    const send = () => fetch(`${base}/v1/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "video", prompt: "x", request_id: `fb-${hits.length}` }) });
    const setting = (value) => fetch(`${base}/api/settings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muse4aiFallback: value }) });
    const saved = process.env.MEMUSE_MUSE4AI_URL;
    delete process.env.MEMUSE_MUSE4AI_URL;
    app.gateway._pickLocalReadyAccount = () => null;
    try {
      app.db.setSetting("muse4ai", { baseUrl: `http://127.0.0.1:${muse4ai.address().port}`, apiKey: "msk_test" });
      const off = await send();
      assert.equal(off.ok, false);
      assert.match(JSON.stringify(await off.json()), /Chưa có tài khoản Muse/);
      await assert.rejects(app.gateway.generateMedia({ kind: "image", prompt: "x", wait: false }), /Chưa có tài khoản Muse/);
      await app.gateway.runChat({ messages: [{ role: "user", content: "x" }] });
      assert.deepEqual(hits, [], "nothing reaches Muse4AI while it is off");
      assert.equal((await setting("yes")).status, 400);
      assert.equal((await setting(true)).status, 200);
      assert.equal((await (await send()).json()).engine, "muse4ai-bridge");
      assert.ok(hits.includes("POST /v1/jobs"));
    } finally {
      delete app.gateway._pickLocalReadyAccount;
      if (saved !== undefined) process.env.MEMUSE_MUSE4AI_URL = saved;
      app.db.setSetting("muse4ai", before);
      app.db.setSetting("muse4aiFallback", false);
      muse4ai.closeAllConnections();
      await new Promise((resolve) => muse4ai.close(resolve));
    }
  });

  await t.test("30. Start with Windows: options kept, script quoting, and not offered outside MeMuse.exe", async () => {
    assert.deepEqual(autostartArgs(["--port", "47900", "--no-open", "--lan", "--home=D:\\Me Muse", "--install"]), ["--port", "47900", "--lan", "--home=D:\\Me Muse", "--background"]);
    assert.equal(autostartScript("C:\\Me Muse\\MeMuse.exe", ["--background"]), 'CreateObject("WScript.Shell").Run """C:\\Me Muse\\MeMuse.exe"" ""--background""", 0, False\r\n');
    const st = await (await fetch(`${base}/api/app/autostart`)).json();
    assert.deepEqual([st.supported, st.enabled], [false, false]);
    assert.equal((await fetch(`${base}/api/app/autostart`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"enabled":true}' })).status, 501);
  });

  await t.test("31. Kameleo: a profile it lost (404) is made again with the same account, and stopping the old id stops the new one", async () => {
    const k = app.kameleo;
    const id = "lost-profile";
    const now = app.db.now();
    app.db.db.prepare("INSERT INTO kameleo_profiles (id, kameleo_profile_id, alias, country, proxy_key, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("kp-404", id, "lost-acc", "US", "vpn:direct", "ready", now, now);
    const calls = [];
    k._kFetch = async (url, opts = {}) => {
      calls.push(`${opts.method || "GET"} ${url}`);
      if (url === "/profiles/new") return { ok: true, status: 200, data: { id: "fresh-profile" } };
      if (url.includes(id)) return { ok: false, status: 404, data: null };
      return { ok: true, status: 200, data: { id: "fresh-profile", name: "memuse_lost-acc", tags: ["memuse"] } };
    };
    k._pickFingerprint = async () => ({ id: "fp" });
    try {
      const [a, b] = await Promise.all([k._startProfileInternal(id), k._startProfileInternal(id)]);
      assert.equal(a.kameleoProfileId, "fresh-profile");
      assert.match(b.wsEndpoint, /fresh-profile$/);
      assert.equal(calls.filter((c) => c === "POST /profiles/new").length, 1, "two callers, one new profile");
      assert.equal(app.db.db.prepare("SELECT kameleo_profile_id AS v FROM kameleo_profiles WHERE id = 'kp-404'").get().v, "fresh-profile");
      await k._stopProfileInternal(id);
      assert.ok(calls.includes("POST /profiles/fresh-profile/stop"));
    } finally {
      delete k._kFetch;
      delete k._pickFingerprint;
      app.db.db.prepare("DELETE FROM kameleo_profiles WHERE id = 'kp-404'").run();
    }
  });

  await t.test("32. An account that is only resting is reported as resting, not as 'please sign in'", async () => {
    const now = app.db.now();
    const until = Date.now() + 5 * 60_000;
    app.db.db.prepare("INSERT INTO kameleo_profiles (id, kameleo_profile_id, alias, country, proxy_key, state, muse_ready, cooldown_until, created_at, updated_at) VALUES ('kp-rest', 'native:rest-acc', 'rest-acc', 'US', 'vpn:direct', 'ready', 1, ?, ?, ?)").run(until, now, now);
    try {
      const err = app.gateway._noReadyAccountError("rest-acc");
      assert.deepEqual([err.code, err.statusCode], ["ACCOUNT_COOLDOWN", 429]);
      assert.match(err.message, /đang nghỉ, dùng lại được sau khoảng 5 phút/);
      assert.ok(err.retryAfterSec > 200 && err.retryAfterSec <= 300);
      assert.match(app.gateway._noReadyAccountError("nobody").message, /Chưa có tài khoản Muse/);
    } finally {
      app.db.db.prepare("DELETE FROM kameleo_profiles WHERE id = 'kp-rest'").run();
    }
  });

  await t.test("33. Cancelling a running job stops the wait and frees its slot", async () => {
    const page = { evaluate: async (fn, arg) => fn(arg), isClosed: () => false };
    const nm = app.kameleo.noiseManager;
    const prevConnect = nm.ensureConnected, prevNoise = globalThis.__memuseNoise, prevExec = app.kameleo.executeNativeMuseJob;
    nm.ensureConnected = async () => ({ page, lastUsedAt: Date.now() });
    globalThis.__memuseNoise = new Proxy({}, { get: (_, k) => async () => (k === "history" ? { status: 200, history: { turns: [] } } : { open: true, events: [], ok: true }) });
    const now = app.db.now();
    app.db.db.prepare("INSERT INTO kameleo_profiles (id, kameleo_profile_id, alias, country, proxy_key, state, muse_ready, created_at, updated_at) VALUES ('kp-cancel', 'native:cancel-acc', 'cancel-acc', 'US', 'vpn:direct', 'ready', 1, ?, ?)").run(now, now);
    try {
      // The real waiting loop, following a video that never arrives.
      app.kameleo.executeNativeMuseJob = ({ jobId, isCancelled }) =>
        nm.runJob({ jobId, kind: "video", prompt: "x", row: { alias: "cancel-acc" }, resumeOnly: true, existingSessionId: "sess-1", isCancelled });
      const before = app.gateway._activeRunning;
      const made = await app.gateway.createMuseJob({ kind: "video", prompt: "x", account: "cancel-acc", request_id: "cancel-1" });
      const id = made.jobs[0].id;
      const until = async (ok) => { for (let n = 0; n < 60 && !ok(); n++) await new Promise((r) => setTimeout(r, 100)); return ok(); };
      assert.ok(await until(() => app.gateway._activeRunning === before + 1), "job started");
      app.gateway.cancelMuseJob(id);
      assert.ok(await until(() => app.gateway._activeRunning === before), "slot freed within seconds");
      assert.equal(app.db.db.prepare("SELECT status FROM muse_jobs WHERE id = ?").get(id).status, "cancelled");
    } finally {
      nm.ensureConnected = prevConnect; globalThis.__memuseNoise = prevNoise; app.kameleo.executeNativeMuseJob = prevExec;
      app.db.db.prepare("DELETE FROM kameleo_profiles WHERE id = 'kp-cancel'").run();
    }
  });

  await t.test("34. A browser left open with a dead tunnel port is restarted on the current one", async () => {
    const nm = app.kameleo.noiseManager, prev = app.kameleo._kFetch;
    const run = async (state, port) => {
      const calls = [];
      app.kameleo._kFetch = async (url, o = {}) => {
        calls.push(`${o.method || "GET"} ${url.split("/").slice(3).join("/")}${o.body ? o.body.proxy.extra.port : ""}`.trim());
        return { ok: true, data: { status: { lifetimeState: state }, proxy: { value: "http", extra: { host: "127.0.0.1", port } } } };
      };
      await nm._alignProfileProxy("p1", 5001);
      return calls;
    };
    try {
      assert.deepEqual(await run("running", 4000), ["GET", "POST stop", "PUT 5001"]);
      assert.deepEqual(await run("running", 5001), ["GET"]);
      assert.deepEqual(await run("terminated", 4000), ["GET", "PUT 5001"]);
    } finally {
      app.kameleo._kFetch = prev;
    }
  });

  await t.test("35. Bad input is refused: malformed address, unknown kind, missing reference, wrong key scope", async () => {
    const http = await import("node:http");
    const { denyReasonForScopes } = await import("../src/request-guard.mjs");
    const status = (path) => new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: new URL(base).port, path }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject);
    });
    assert.equal(await status("//"), 404);
    assert.equal(await status("/healthz"), 200);
    await assert.rejects(app.gateway.createMuseJob({ kind: "vidoe", prompt: "x" }), { code: "INVALID_KIND" });
    for (const p of ["/v1/accounts", "/api/proxies171/import", "/api/kameleo/open"]) assert.ok(denyReasonForScopes(["generate"], "POST", p), p);
    assert.equal(denyReasonForScopes(["generate"], "POST", "/v1/jobs"), null);
  });

  await t.test("36. Waits while Muse is still working, and never sends a job cancelled before sending", async () => {
    const nm = app.kameleo.noiseManager;
    const prevConnect = nm.ensureConnected, prevNoise = globalThis.__memuseNoise, realNow = Date.now;
    let skew = 0, minutes = 0, sends = 0;
    const page = { evaluate: async (fn, arg) => fn(arg), isClosed: () => false };
    nm.ensureConnected = async () => ({ page, lastUsedAt: realNow() });
    Date.now = () => realNow() + skew;
    const working = () => minutes < 18;
    const handlers = {
      // Every read of the conversation moves the clock three minutes on; Muse finishes after 18.
      history: async () => {
        skew += 3 * 60_000; minutes += 3;
        const text = working() ? "Generating your video now." : "I couldn't make this clip, the video service failed twice.";
        return { status: 200, history: { turns: [{ user: { text: "x", prompt: "x", atMs: null }, assistant: { text, ready: true, final: true, updatedAtMs: working() ? 1 : 2 }, status: "completed", files: [], choices: [] }] } };
      },
      sessions: async () => ({ sessions: [{ id: "sess-2", status: working() ? "running" : "completed", updatedAtMs: 1 }] }),
      send: async () => { sends += 1; return { ok: true }; },
    };
    globalThis.__memuseNoise = new Proxy({}, { get: (_, k) => handlers[k] || (async () => ({ open: true, events: [], ok: true })) });
    try {
      const res = await nm.runJob({ jobId: "w1", kind: "video", prompt: "x", row: { alias: "wait-acc" }, resumeOnly: true, existingSessionId: "sess-2" });
      assert.equal(res.status, "failed");
      assert.match(res.text, /failed twice/, "the final answer is reported, not the promise");
      const cancelled = await nm.runJob({ jobId: "w2", kind: "chat", prompt: "x", row: { alias: "wait-acc" }, isCancelled: () => true });
      assert.equal(cancelled.status, "cancelled");
      assert.equal(sends, 0);
    } finally {
      Date.now = realNow; nm.ensureConnected = prevConnect; globalThis.__memuseNoise = prevNoise;
    }
  });

  await t.test("37. Reasons, late files, account ids, strict accounts and draining", async () => {
    const { failureReason } = await import("../src/muse-noise-channel.mjs");
    const reasons = {
      "I couldn't render this one — video generation has hit its limit for the last 7 days, so no playable clip was produced": "QUOTA_WEEKLY",
      "I couldn't finish that clip — video generation is busy right now, so no playable 10-second video was rendered.": "PROVIDER_BUSY",
      "I couldn't generate that clip — the video tool declined it on its integrity check, so there's no draft to share.": "SAFETY_BLOCKED",
      "That one was blocked by the video tool's safety check, so no playable clip was produced": "SAFETY_BLOCKED",
      "That one didn't come through — the video service failed to confirm on both attempts, so there's no playable clip yet.": "PROVIDER_FAILED",
      "I couldn't finish this one — the generation was submitted twice, but no playable video came back either time": "PROVIDER_FAILED",
      "Got it — generating your 10-second vertical clip from that first frame now, with the locked-off framing.": "ACK_NO_FILE",
      "page.goto: net::ERR_PROXY_CONNECTION_FAILED at https://muse.ai/robots.txt": "PROXY_FAILED",
    };
    for (const [text, want] of Object.entries(reasons)) assert.equal(failureReason("PROVIDER_ERROR", text), want, text);

    const base = `http://127.0.0.1:${app.server.address().port}`;
    const call = async (method, url, body) => {
      const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const db = app.db.db, g = app.gateway, prevExec = app.kameleo.executeNativeMuseJob;
    const addAcc = (id) => db.prepare("INSERT INTO kameleo_profiles (id, alias, kameleo_profile_id, proxy_key, muse_ready, state, cookies_json, created_at, updated_at) VALUES (?, ?, ?, '', 1, 'ready', '[1]', ?, ?)").run(id, "alias-" + id, id, app.db.now(), app.db.now());
    addAcc("kp_t37a"); addAcc("kp_t37b");
    const seen = [];
    app.kameleo.executeNativeMuseJob = async (o) => { seen.push(o); return { status: "succeeded", text: "ok", files: [], choices: [] }; };
    try {
      const p = app.kameleo.listProfiles().find((x) => x.id === "kp_t37a");
      assert.deepEqual([p.hasCookies, p.hasPassword, p.hasTeamBundle], [true, false, false]);

      assert.equal((await call("POST", "/api/safety-limits", { drain: true })).body.draining, true);
      const sent = await call("POST", "/v1/jobs", { kind: "chat", prompt: "hi", account: "kp_t37a", account_strict: true });
      const id = sent.body.jobs[0].id;
      assert.equal(sent.body.jobs[0].account, "alias-kp_t37a");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(seen.length, 0, "nothing starts while draining");
      await call("POST", "/api/safety-limits", { drain: false });
      assert.equal((await call("GET", `/v1/jobs/${id}?wait=5`)).body.status, "succeeded");
      assert.equal(seen[0].accountAlias, "alias-kp_t37a");
      assert.equal((await call("POST", "/v1/jobs", { kind: "chat", prompt: "hi", account: "kp_nope" })).body.code, "ACCOUNT_NOT_FOUND");

      assert.equal((await call("POST", `/v1/jobs/${id}/recheck`)).status, 409);
      db.prepare("UPDATE muse_jobs SET status = 'failed', conversation_id = 'conv-37', error_json = ? WHERE id = ?").run(JSON.stringify({ code: "PROVIDER_ERROR", message: "Generating your clip now." }), id);
      assert.equal((await call("GET", `/v1/jobs/${id}`)).body.error.reason, "ACK_NO_FILE");
      assert.equal((await call("POST", `/v1/jobs/${id}/recheck`)).status, 202);
      assert.equal((await call("GET", `/v1/jobs/${id}?wait=5`)).body.status, "succeeded");
      assert.equal(seen.at(-1).resumeOnly, true, "a recheck only reads");

      g.telemetry["alias-kp_t37a"] = { successes: 0, failures: 2, streak: 2 };
      const others = app.kameleo.listReadyProfiles().length;
      assert.ok(others >= 2);
      assert.notEqual(g._pickLocalReadyAccount("auto", { peekOnly: true, kind: "video" }).alias, "alias-kp_t37a");
    } finally {
      g.draining = false;
      app.kameleo.executeNativeMuseJob = prevExec;
      delete g.telemetry["alias-kp_t37a"];
      db.prepare("DELETE FROM kameleo_profiles WHERE id LIKE 'kp_t37%'").run();
    }
  });

  await t.test("38. Simultaneous jobs are split evenly between callers", async () => {
    const g = app.gateway, db = app.db.db, before = g.getSafetyLimits();
    const saved = app.db.getSetting("safety_limits", {}), callers = g._callers, realNow = Date.now;
    const add = db.prepare("INSERT INTO kameleo_profiles (id, alias, kameleo_profile_id, proxy_key, muse_ready, state, created_at, updated_at) VALUES (?, ?, ?, '', 1, 'ready', ?, ?)");
    for (let i = 0; i < 40; i++) add.run("kp_t38" + i, "fair" + i, "t38" + i, app.db.now(), app.db.now());
    const leases = { a: [], b: [], c: [] };
    const ask = (who, n) => { for (let i = 0; i < n; i++) void g._acquireGovernorLease({ jobId: who + i, caller: who }).then((l) => leases[who].push(l)); };
    const settle = () => new Promise((r) => setTimeout(r, 20));
    const running = () => ["a", "b", "c"].map((k) => g._callers.get(k)?.running || 0);
    const finish = async (who, n) => { for (let i = 0; i < n; i++) leases[who].shift().release(false); await settle(); };
    try {
      g._callers = new Map();
      g.updateSafetyLimits({ maxGlobalConcurrent: 12 });
      ask("a", 20); await settle();
      assert.deepEqual(running(), [12, 0, 0], "alone: everything");
      ask("b", 20); await settle();
      await finish("a", 6);
      assert.deepEqual(running(), [6, 6, 0], "two callers: 6 each");
      ask("c", 20); await settle();
      await finish("a", 2); await finish("b", 2);
      assert.deepEqual(running(), [4, 4, 4], "three callers: 4 each");
      await finish("b", 1);
      assert.deepEqual(running(), [4, 4, 4], "a finished job is replaced by the same caller");
      assert.equal(g.getSafetyGovernorStatus().callers.find((x) => x.name === "a").share, 4);

      // b and c stop; ten minutes later a may use everything again.
      for (const w of g._waitQueue.filter((x) => x.caller !== "a")) w.checkCancelled = () => true;
      g._pumpWaitQueue(); await settle();
      while (leases.b.some((l) => l.release)) { const l = leases.b.shift(); l.release?.(false); }
      while (leases.c.some((l) => l.release)) { const l = leases.c.shift(); l.release?.(false); }
      await settle();
      assert.deepEqual(running(), [4, 0, 0], "their share is kept for a while");
      Date.now = () => realNow() + 11 * 60_000;
      ask("a", 8); await settle();
      assert.deepEqual(running(), [12, 0, 0]);
    } finally {
      Date.now = realNow;
      for (const w of g._waitQueue) w.checkCancelled = () => true;
      g._pumpWaitQueue(); await settle();
      for (const l of Object.values(leases).flat()) l.release?.(false);
      g._callers = callers;
      app.db.setSetting("safety_limits", saved);
      db.prepare("DELETE FROM kameleo_profiles WHERE id LIKE 'kp_t38%'").run();
      assert.equal(g._activeRunning, 0);
      assert.equal(g.getSafetyLimits().maxGlobalConcurrent, before.maxGlobalConcurrent);
    }
  });

  await t.test("40. A used-up video limit rests the account for video only, and callers are told", async () => {
    const { classifyMuseReply, failureReason } = await import("../src/muse-noise-channel.mjs");
    for (const text of [
      "I couldn't render this one — video generation hit its weekly limit, so the full 10-second clip is missing.",
      "She's queued as the 235th pending video overall, for retry in order when the 7-day video limit resets.",
      "This one couldn't render yet — the weekly video generation limit is still in effect, and no reset time was given.",
      "There's still no sign video capacity has returned after the 7-day limit, so I didn't attempt generation and no MP4 was produced.",
      "No playable video yet — the weekly video limit was still in effect for the last take at 02:22 UTC.",
    ]) assert.equal(failureReason("PROVIDER_ERROR", text), "QUOTA_WEEKLY", text);
    assert.notEqual(classifyMuseReply("Attempting this clip now, though yesterday's weekly video limit may still block it."), "quota");
    assert.notEqual(classifyMuseReply("The weekly video limit has reset, generating your clip now."), "quota");

    const db = app.db.db, k = app.kameleo, g = app.gateway;
    const limits40 = app.db.getSetting("safety_limits", {});
    const before = db.prepare("SELECT id, cooldown_until, notes FROM kameleo_profiles").all();
    db.prepare("INSERT INTO kameleo_profiles (id, alias, kameleo_profile_id, proxy_key, muse_ready, state, cookies_json, created_at, updated_at) VALUES ('kp_t40', 'acc-t40', 'kid_t40', '', 1, 'ready', '[1]', ?, ?)").run(new Date().toISOString(), new Date().toISOString());
    try {
      const row = { id: "kp_t40", alias: "acc-t40" };
      // the limit is named late in the reply: it still counts as a weekly one
      k.noiseManager.applySignalSideEffects(row, "quota", "x".repeat(200) + " the 7-day video limit resets", "video");
      const has = (kind) => k.listReadyProfiles({ kind }).some((p) => p.alias === "acc-t40");
      assert.deepEqual([has("video"), has("image"), has("chat")], [false, true, true]);
      assert.ok(Number(db.prepare("SELECT cooldown_until c FROM kameleo_profiles WHERE id = 'kp_t40'").get().c) > Date.now() + 20 * 3600_000);
      k.noiseManager.applySignalSideEffects(row, "quota", "image limit reached", "image");
      assert.deepEqual([has("video"), has("image"), has("chat")], [false, false, true]);

      db.prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = 'HET_TOKEN_3H'").run(Date.now() + 3600_000);
      const s = g.getSafetyGovernorStatus();
      assert.equal(s.video_accounts_ready, 0);
      assert.ok(s.video_accounts_cooling >= 1 && Date.parse(s.video_next_ready_at) > Date.now());
      const r = await fetch(`http://127.0.0.1:${app.server.address().port}/v1/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "video", prompt: "x" }) });
      assert.equal(r.status, 429);
      assert.ok(Number(r.headers.get("retry-after")) > 3000);
      assert.equal((await r.json()).code, "ACCOUNT_COOLDOWN");
      // a video already waiting is told too, an image still gets an account and that account rests afterwards
      const waiting = await g._acquireGovernorLease({ jobId: "t40-v", kind: "video" });
      assert.deepEqual([waiting.unavailable, waiting.error.code], [true, "ACCOUNT_COOLDOWN"]);
      db.prepare("INSERT INTO kameleo_profiles (id, alias, kameleo_profile_id, proxy_key, muse_ready, state, cooldown_until, notes, cookies_json, created_at, updated_at) VALUES ('kp_t40b', 'acc-t40b', 'kid_t40b', '', 1, 'ready', ?, 'HET_TOKEN_3H', '[1]', ?, ?), ('kp_t40c', 'acc-t40c', 'kid_t40c', '', 1, 'ready', ?, 'HET_TOKEN_3H', '[1]', ?, ?)").run(...Array(2).fill([Date.now() + 3600_000, new Date().toISOString(), new Date().toISOString()]).flat());
      g.updateSafetyLimits({ perAccountRestMinMs: 45_000, perAccountRestMaxMs: 75_000 });
      const img = await g._acquireGovernorLease({ jobId: "t40-i", kind: "image" });
      assert.ok(img.alias);
      img.release(true);
      assert.ok(g._accountRestUntil.get(img.alias.toLowerCase()) > Date.now() + 5_000);
    } finally {
      db.prepare("DELETE FROM kameleo_profiles WHERE id LIKE 'kp_t40%'").run();
      app.db.setSetting("safety_limits", limits40);
      g._accountRestUntil.clear();
      for (const b of before) db.prepare("UPDATE kameleo_profiles SET cooldown_until = ?, notes = ? WHERE id = ?").run(b.cooldown_until, b.notes, b.id);
    }
  });

  await t.test("41. A key never reaches another key's jobs, files, conversations or request ids", async () => {
    const base = `http://127.0.0.1:${app.server.address().port}`, db = app.db.db, g = app.gateway, prevExec = app.kameleo.executeNativeMuseJob;
    const keyOf = (name) => JSON.stringify(app.link.issueScopedToken({ name, scopes: ["read", "chat", "generate", "mcp"] })).match(/mmk_[A-Za-z0-9_-]+/)[0];
    const A = keyOf("t41-a"), B = keyOf("t41-b");
    const call = async (key, method, url, body) => {
      const r = await fetch(base + url, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" }, body: body && JSON.stringify(body) });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: r.status, text, body: json };
    };
    const now = new Date().toISOString();
    for (const n of [1, 2, 3]) db.prepare("INSERT INTO kameleo_profiles (id, alias, kameleo_profile_id, proxy_key, muse_ready, state, cookies_json, created_at, updated_at) VALUES (?, ?, ?, '', 1, 'ready', '[1]', ?, ?)").run("kp_t41" + n, "acc-t41" + n, "kid_t41" + n, now, now);
    app.kameleo.executeNativeMuseJob = async (o) => ({
      status: "succeeded", text: "ok", choices: [], conversationId: "conv-" + o.jobId,
      files: o.kind === "chat" ? [] : [{ buffer: Buffer.from("video of " + o.prompt), ext: ".mp4", mime: "video/mp4", sourceUrl: "x/" + o.jobId + ".mp4" }],
    });
    try {
      const make = async (key, prompt, extra = {}) => {
        const sent = await call(key, "POST", "/v1/jobs", { kind: "video", prompt, request_id: "same-id", ...extra });
        assert.ok(sent.body?.jobs, sent.text);
        return (await call(key, "GET", `/v1/jobs/${sent.body.jobs[0].id}?wait=10`)).body;
      };
      // the same request_id from two keys makes two jobs, and each key gets its own file
      const a = await make(A, "clip-of-A"), b = await make(B, "clip-of-B");
      assert.notEqual(a.id, b.id);
      const aa = a.outputs[0].asset_id, ba = b.outputs[0].asset_id;
      assert.match((await call(A, "GET", `/v1/assets/${aa}/content`)).text, /clip-of-A/);
      assert.match((await call(B, "GET", `/v1/assets/${ba}/content`)).text, /clip-of-B/);
      assert.equal((await make(A, "clip-of-A")).id, a.id, "sending again returns the caller's own job");

      // B tries every way to reach A's job and file
      const list = await call(B, "GET", "/v1/jobs?limit=200");
      assert.deepEqual(list.body.jobs.map((j) => j.id), [b.id]);
      const file = `${aa}.mp4`, full = db.prepare("SELECT file_path f FROM muse_assets WHERE id = ?").get(aa).f;
      const tries = [
        ["GET", `/v1/jobs/${a.id}`], ["POST", `/v1/jobs/${a.id}/cancel`], ["POST", `/v1/jobs/${a.id}/recheck`], ["GET", `/v1/videos/${a.id}`], ["GET", `/v1/images/tasks/${a.id}`],
        ["GET", `/v1/assets/${aa}/content`], ["DELETE", `/v1/assets/${aa}`], ["POST", `/v1/assets/${aa}/extend`, { target_seconds: 15 }],
        ["GET", `/v1/conversations/conv-${a.id}`], ["POST", `/v1/conversations/conv-${a.id}/extend`, {}],
        ["GET", `/output/assets/${file}`], ["GET", `/api/media/stream?path=${encodeURIComponent(full)}`],
        ["POST", "/v1/jobs", { kind: "video", prompt: "x", reference_ids: [aa] }], ["POST", "/v1/jobs", { kind: "chat", prompt: "x", conversation_id: "conv-" + a.id }],
      ];
      for (const [m, u, body] of tries) {
        const r = await call(B, m, u, body);
        assert.ok(r.status >= 400, `${m} ${u} answered ${r.status}`);
        assert.doesNotMatch(r.text, /clip-of-A/, `${m} ${u}`);
      }
      for (const u of ["/v1/status", "/api/media/library"]) {
        const r = await call(B, "GET", u);
        assert.ok(!r.text.includes(a.id) && !r.text.includes(aa), u);
      }
      const mcp = await call(B, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "muse_get_job", arguments: { job_id: a.id } } });
      assert.doesNotMatch(mcp.text, /clip-of-A/);
      assert.match((await call(A, "GET", `/v1/assets/${aa}/content`)).text, /clip-of-A/, "A's file is still there");

      // the person at this PC sees everything; a keyless download follows the keys used from that address
      const all = (await call(null, "GET", "/v1/jobs?limit=200")).body.jobs.map((j) => j.id);
      assert.ok(all.includes(a.id) && all.includes(b.id));
      const asset = db.prepare("SELECT * FROM muse_assets WHERE id = ?").get(aa);
      const owner = (id) => db.prepare("SELECT owner o FROM muse_jobs WHERE id = ?").get(id).o;
      g._ownersByAddress.set("10.0.0.9", new Set([owner(b.id)]));
      assert.equal(g.mayDownloadWithoutKey(asset, "10.0.0.9"), false);
      g._ownersByAddress.set("10.0.0.9", new Set([owner(a.id)]));
      assert.equal(g.mayDownloadWithoutKey(asset, "10.0.0.9"), true);
    } finally {
      app.kameleo.executeNativeMuseJob = prevExec;
      g._ownersByAddress.delete("10.0.0.9");
      db.prepare("DELETE FROM kameleo_profiles WHERE id LIKE 'kp_t41%'").run();
      db.prepare("DELETE FROM link_tokens WHERE name LIKE 't41-%'").run();
    }
  });

  await t.test("39. The error report explains failures without giving anything private away", async () => {
    const db = app.db.db, now = app.db.now();
    const secrets = ["rosa.private@mail.example", "rosa-private-mail.example", "Pa55-word!", "px.hidden.example", "pxuser77", "pxpass88", "mmk_abc123def456ghi789", "a cat on the moon", "Jane Doe", "203.0.113.9", "eyJhbGciOi12345678901234567890"];
    db.prepare("INSERT INTO kameleo_profiles (id, alias, email, password, kameleo_profile_id, proxy_key, muse_ready, state, created_at, updated_at) VALUES ('kp_t39', ?, ?, ?, 't39', '', 1, 'ready', ?, ?)").run(secrets[1], secrets[0], secrets[2], now, now);
    const addJob = db.prepare("INSERT INTO muse_jobs (id, kind, prompt, status, result_text, error_json, created_at, updated_at) VALUES (?, 'video', ?, 'failed', ?, ?, ?, ?)");
    const reply = "I couldn't finish a cat on the moon — generation failed twice.";
    addJob.run("t39a", "a cat on the moon", reply, JSON.stringify({ code: "PROVIDER_ERROR", message: reply }), now, now);
    const technical = [
      "page.goto: net::ERR_PROXY_CONNECTION_FAILED at https://muse.ai/thread/x?token=eyJhbGciOi12345678901234567890",
      "connect http://pxuser77:pxpass88@px.hidden.example:8080 failed from 203.0.113.9",
      "tunnel to px.hidden.example:9000 closed",
      "ENOENT: no such file, open 'C:\\Users\\Jane Doe\\AppData\\x.json'",
      "cannot read C:\\Users\\Jane Doe\\AppData\\Local\\MeMuse\\y.json",
      "Account rosa-private-mail.example (rosa.private@mail.example) wrong password Pa55-word! key mmk_abc123def456ghi789",
      "Prompt “a cat on the moon” rejected",
    ];
    technical.forEach((message, i) => addJob.run("t39b" + i, "a cat on the moon", null, JSON.stringify({ code: "PROVIDER_ERROR", message }), now, now));
    app.db.log("http", "request.error", "/v1/jobs: No account named rosa-private-mail.example", "error");
    try {
      const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/error-report`);
      const text = await res.text();
      assert.equal(res.status, 200, text);
      for (const s of secrets) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `leaks ${s}:\n${text}`);
      assert.match(text, /PROVIDER_FAILED/);
      assert.match(text, /PROXY_FAILED/);
      assert.match(text, /ERR_PROXY_CONNECTION_FAILED at https:\/\/muse\.ai\/…/);
      assert.match(text, /No account named <ẩn>/);
    } finally {
      db.prepare("DELETE FROM muse_jobs WHERE id LIKE 't39%'").run();
      db.prepare("DELETE FROM kameleo_profiles WHERE id = 'kp_t39'").run();
    }
  });
});
