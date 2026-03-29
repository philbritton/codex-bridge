#!/usr/bin/env node

/**
 * Smoke test — verifies the bridge can start, connect to Codex, and run a task.
 * Requires: codex CLI installed and authenticated.
 */

const { execSync, spawn } = require("node:child_process");
const http = require("node:http");
const path = require("node:path");

const PORT = 4599; // Use non-default port for testing
const CLI = path.join(__dirname, "cli.js");
const SERVER = path.join(__dirname, "server.js");

function request(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: PORT,
      path: urlPath, method,
      headers: { "Content-Type": "application/json" },
    }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    });
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

let server;
let passed = 0;
let failed = 0;

function assert(label, condition) {
  if (condition) {
    console.log(`  PASS: ${label}`);
    passed++;
  } else {
    console.log(`  FAIL: ${label}`);
    failed++;
  }
}

async function main() {
  console.log("Starting bridge server on port", PORT);
  server = spawn("node", [SERVER, "--port", String(PORT)], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env },
  });

  // Wait for ready
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    try {
      const h = await request("GET", "/health");
      if (h.initialized) break;
    } catch {}
  }

  // Test 1: Health
  console.log("\n--- Health ---");
  const health = await request("GET", "/health");
  assert("health.ok is true", health.ok === true);
  assert("health.initialized is true", health.initialized === true);
  assert("health.pid is a number", typeof health.pid === "number");

  // Test 2: Models
  console.log("\n--- Models ---");
  const models = await request("GET", "/models");
  assert("models.data is an array", Array.isArray(models.data));
  assert("at least one model", models.data?.length > 0);

  // Test 3: Thread creation
  console.log("\n--- Thread ---");
  const thread = await request("POST", "/thread/start", {
    cwd: __dirname,
  });
  const threadId = thread?.thread?.id;
  assert("thread created", !!threadId);

  // Test 4: Task + poll
  if (threadId) {
    console.log("\n--- Task ---");
    await request("POST", "/turn/start", {
      threadId,
      input: "Respond with exactly: BRIDGE_TEST_OK",
      cwd: __dirname,
    });

    const result = await request("GET", `/turn/poll?threadId=${threadId}&timeout=30000`);
    assert("turn completed", result.status === "completed");
    assert("has messages", result.messages?.length > 0);
    const text = result.messages?.map((m) => m.text).join(" ") || "";
    assert("response contains BRIDGE_TEST_OK", text.includes("BRIDGE_TEST_OK"));
  }

  // Summary
  console.log(`\n--- Results: ${passed} passed, ${failed} failed ---`);
  cleanup();
  process.exit(failed > 0 ? 1 : 0);
}

function cleanup() {
  if (server) {
    server.kill("SIGTERM");
    try { execSync(`lsof -ti:${PORT} | xargs kill -9 2>/dev/null`); } catch {}
  }
}

process.on("SIGINT", () => { cleanup(); process.exit(1); });
process.on("uncaughtException", (e) => { console.error(e); cleanup(); process.exit(1); });

main();
