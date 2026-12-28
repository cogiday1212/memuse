import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMeMuseApp } from "../server.mjs";
import { checkRequestSource } from "../src/request-guard.mjs";

const lanIp = Object.values(os.networkInterfaces())
  .flat()
  .find((n) => n.family === "IPv4" && !n.internal)?.address;

test("Request guard, key scopes and approval PIN", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "memuse-sec-"));
  const app = createMeMuseApp({ dataDir: path.join(tmpRoot, "data"), outputDir: path.join(tmpRoot, "output") });
  app.db.setSetting("muse4ai", { baseUrl: "http://127.0.0.1:1", apiKey: "" });
  await new Promise((r) => app.server.listen(0, "0.0.0.0", r));
  const port = app.server.address().port;
  t.after(() => {
    app.server.closeAllConnections();
    app.server.close();
    app.db.db.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const call = (method, url, { body, headers = {}, ip = "127.0.0.1" } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: ip, port, method, path: url, headers: { "Content-Type": "application/json", ...headers } }, (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let json = null;
          try { json = JSON.parse(raw); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      });
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  const post = (url, body, opts = {}) => call("POST", url, { body, ...opts });
  const key = (...scopes) => ({ "x-api-key": app.link.issueScopedToken({ name: "t", scopes }).token });

  await t.test("foreign websites and rebinding hosts are blocked", async () => {
    for (const origin of ["https://evil.example", "null", "http://127.0.0.1:1"]) {
      const r = await post("/api/link/tasks", { title: "x", command: "echo 1" }, { headers: { Origin: origin, "Content-Type": "text/plain" } });
      assert.equal(r.status, 403, origin);
      assert.equal(r.headers["access-control-allow-origin"], undefined);
    }
    assert.equal(app.link.listTasks().length, 0);
    assert.equal((await call("GET", "/api/kameleo/export-team-pack", { headers: { Origin: "https://evil.example" } })).status, 403);
    assert.equal((await call("GET", "/api/smvmail/new", { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
    assert.equal((await call("GET", "/api/repos", { headers: { Host: `evil.example:${port}` } })).status, 403);
    assert.equal((await call("OPTIONS", "/api/link/tasks", { headers: { Origin: "https://evil.example" } })).status, 403);
  });

  await t.test("own UI, non-browser clients and trusted origins still work", async () => {
    assert.equal((await call("GET", "/api/repos")).status, 200);
    assert.equal((await post("/api/rag/search", { query: "x" }, { headers: { Origin: `http://127.0.0.1:${port}` } })).status, 200);
    const env = { MEMUSE_ALLOWED_ORIGINS: "http://192.168.1.50:3000/", MEMUSE_ALLOWED_HOSTS: "memuse.lan" };
    const ok = checkRequestSource({ host: "memuse.lan:47899", origin: "http://192.168.1.50:3000" }, "/v1/jobs", env);
    assert.deepEqual(ok, { allowed: true, corsOrigin: "http://192.168.1.50:3000" });
  });

  await t.test("scopes apply to every route", async () => {
    const ro = key("read");
    const gen = key("read", "chat", "generate", "mcp");
    for (const url of ["/api/link/tasks", "/api/link/tasks/run", "/api/memory/forget", "/api/kameleo/stop-idle", "/v1/jobs", "/mcp"]) {
      assert.equal((await post(url, {}, { headers: ro })).status, 403, url);
    }
    assert.equal((await call("PATCH", "/v1/employees/x", { body: {}, headers: ro })).status, 403);
    assert.equal((await call("GET", "/v1/status", { headers: ro })).status, 200);
    // This server listens on every interface, so the setup page may list LAN addresses.
    assert.equal((await call("GET", "/api/agent-setup/info")).json.lanOpen, true);
    assert.equal((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { headers: gen })).status, 200);
    assert.equal((await post("/api/settings", { requireApiKey: false }, { headers: gen })).status, 403);
    // Opening a sign-in window on the owner's desktop is the owner's call, not an agent's.
    assert.equal((await post("/api/accounts/interactive-login", {}, { headers: gen })).status, 403);
    assert.equal((await call("GET", "/api/accounts/interactive-login", { headers: ro })).status, 403);
    // Updating or stopping the app is the owner's business.
    assert.equal((await post("/api/app/update", {}, { headers: gen })).status, 403);
    assert.equal((await post("/api/app/shutdown", { home: app.homeId }, { headers: gen })).status, 403);
    // The failed-account report can carry pasted passwords: never for an ordinary key.
    assert.equal((await call("GET", "/api/accounts/import-report?format=txt", { headers: gen })).status, 403);
    assert.equal((await post("/api/link/tasks", { title: "x", command: "echo 1" }, { headers: gen })).status, 403);
    assert.equal((await post("/api/link/tasks", { title: "x", command: "echo 1" }, { headers: key("generate", "workspace") })).json.approval_state, "pending");
  });

  await t.test("approval needs a PIN, on this PC, without an agent key", async () => {
    const id = (await post("/api/link/tasks", { title: "x", command: "Write-Output PIN_OK" })).json.id;
    const decide = (extra = {}, opts) => post("/api/approval/decide", { taskId: id, decision: "approve", ...extra }, opts);
    assert.equal((await decide()).status, 403, "no PIN configured");
    assert.equal((await post("/api/settings", { approvalPin: "" })).status, 400);
    assert.equal((await post("/api/approval/pin", { pin: "123" })).status, 400);
    assert.equal((await post("/api/approval/pin", { pin: "secret-1" })).status, 200);
    assert.equal((await post("/api/approval/pin", { pin: "secret-2", currentPin: "wrong" })).status, 403);
    assert.ok(!JSON.stringify(app.db.getSetting("approvalPin")).includes("secret-1"));
    assert.equal((await decide({ pin: "secret-1" }, { headers: key("admin") })).status, 403);
    if (lanIp) assert.equal((await decide({ pin: "secret-1" }, { ip: lanIp })).status, 403);
    assert.equal((await decide({ pin: "secret-1" })).status, 200);
    const run = await post("/api/link/tasks/run", { id });
    assert.equal(run.json.result.output, "PIN_OK");
    assert.equal((await post("/api/link/tasks/run", { id })).status, 409, "finished task cannot rerun");

    const rejected = (await post("/api/link/tasks", { title: "y", command: "echo 1" })).json.id;
    await post("/api/approval/decide", { taskId: rejected, decision: "reject", pin: "secret-1" });
    assert.equal((await post("/api/link/tasks/run", { id: rejected })).status, 409, "rejected task cannot run");
  });

  await t.test("repeated wrong PINs lock approvals", async () => {
    for (let i = 0; i < 5; i++) await post("/api/approval/decide", { taskId: "x", pin: "bad-pin" });
    assert.equal((await post("/api/approval/decide", { taskId: "x", pin: "secret-1" })).status, 429);
  });
});
