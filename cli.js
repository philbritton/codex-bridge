#!/usr/bin/env node

/**
 * codex-bridge CLI
 *
 * Drive the Codex app-server bridge from any AI agent or terminal.
 *
 * Usage:
 *   codex-bridge <command> [options]
 *
 * Environment:
 *   CODEX_BRIDGE_URL  Base URL (default: http://127.0.0.1:4510)
 */

const http = require("node:http");

const BASE = process.env.CODEX_BRIDGE_URL || "http://127.0.0.1:4510";

// --- HTTP helper ------------------------------------------------------

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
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

function out(obj) { console.log(JSON.stringify(obj, null, 2)); }
function info(...a) { console.error("[codex-bridge]", ...a); }

// --- CLI arg parsing --------------------------------------------------

const args = process.argv.slice(2);
const cmd = args[0];

function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

function hasFlag(name) {
  return args.includes(`--${name}`);
}

// --- Commands ---------------------------------------------------------

async function main() {
  switch (cmd) {
    case "start": {
      // Launch the bridge server as a background process
      const { spawn } = require("node:child_process");
      const port = flag("port", "4510");
      const model = flag("model", "gpt-5.4");
      const serverPath = require("node:path").join(__dirname, "server.js");
      const child = spawn("node", [serverPath, "--port", port, "--model", model], {
        stdio: "ignore",
        detached: true,
      });
      child.unref();
      info(`Server started (pid=${child.pid}, port=${port}, model=${model})`);
      // Wait for it to be ready
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 500));
        try {
          const h = await request("GET", "/health");
          if (h.initialized) { info("Ready"); out(h); return; }
        } catch { /* not ready yet */ }
      }
      info("Warning: server started but health check not responding yet");
      break;
    }

    case "stop": {
      try {
        const h = await request("GET", "/health");
        if (h.pid) {
          process.kill(h.pid, "SIGTERM");
          // Also kill the parent node process
          info(`Stopped codex process (pid=${h.pid})`);
        }
      } catch { /* already stopped */ }
      // Kill anything on the port
      const { execSync } = require("node:child_process");
      try {
        const pids = execSync(`lsof -ti:${flag("port", "4510")} 2>/dev/null`).toString().trim();
        if (pids) {
          execSync(`kill -9 ${pids.split("\n").join(" ")} 2>/dev/null`);
          info("Stopped bridge server");
        } else {
          info("No bridge server running");
        }
      } catch { info("No bridge server running"); }
      break;
    }

    case "health": {
      out(await request("GET", "/health"));
      break;
    }

    case "models": {
      const res = await request("GET", "/models");
      if (res.data) {
        for (const m of res.data) {
          console.log(`  ${m.id}${m.isDefault ? " (default)" : ""}${m.hidden ? " (hidden)" : ""}`);
        }
      } else {
        out(res);
      }
      break;
    }

    case "thread": {
      const res = await request("POST", "/thread/start", {
        cwd: flag("cwd", process.cwd()),
        model: flag("model"),
      });
      if (res.thread?.id) {
        info(`Thread: ${res.thread.id}`);
      }
      out(res);
      break;
    }

    case "task": {
      const threadId = args[1];
      const input = args[2];
      if (!threadId || !input) {
        console.error('Usage: codex-bridge task <threadId> "prompt" [--cwd /path]');
        process.exit(1);
      }
      out(await request("POST", "/turn/start", {
        threadId,
        input,
        cwd: flag("cwd"),
        model: flag("model"),
        effort: flag("effort", "medium"),
      }));
      break;
    }

    case "poll": {
      const threadId = args[1];
      if (!threadId) {
        console.error("Usage: codex-bridge poll <threadId> [--timeout 120000]");
        process.exit(1);
      }
      out(await request("GET", `/turn/poll?threadId=${threadId}&timeout=${flag("timeout", "120000")}`));
      break;
    }

    case "state": {
      const threadId = args[1];
      if (!threadId) {
        console.error("Usage: codex-bridge state <threadId>");
        process.exit(1);
      }
      out(await request("GET", `/thread/state?threadId=${threadId}`));
      break;
    }

    case "answer": {
      const threadId = args[1];
      const answer = args[2];
      if (!threadId || !answer) {
        console.error('Usage: codex-bridge answer <threadId> "response"');
        process.exit(1);
      }
      out(await request("POST", "/answer", { threadId, answer }));
      break;
    }

    case "questions": {
      out(await request("GET", "/questions"));
      break;
    }

    case "run": {
      const input = args[1];
      if (!input) {
        console.error('Usage: codex-bridge run "prompt" [--cwd /path] [--model gpt-5.4] [--timeout 300000]');
        process.exit(1);
      }

      const cwd = flag("cwd", process.cwd());
      const model = flag("model");
      const timeout = flag("timeout", "300000");
      const effort = flag("effort", "medium");

      // Ensure server is running
      try {
        const h = await request("GET", "/health");
        if (!h.initialized) throw new Error("not init");
      } catch {
        info("Bridge not running — starting...");
        const { execSync } = require("node:child_process");
        const serverPath = require("node:path").join(__dirname, "server.js");
        execSync(`node ${serverPath} --port ${flag("port", "4510")} --model ${model || "gpt-5.4"} &`, { stdio: "ignore" });
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 500));
          try { const h = await request("GET", "/health"); if (h.initialized) break; } catch {}
        }
      }

      // Create thread
      info("Creating thread...");
      const thread = await request("POST", "/thread/start", { cwd, model });
      const threadId = thread?.thread?.id;
      if (!threadId) {
        console.error("Failed to create thread:", JSON.stringify(thread));
        process.exit(1);
      }
      info(`Thread: ${threadId}`);

      // Submit task
      info("Submitting task...");
      await request("POST", "/turn/start", { threadId, input, cwd, model, effort });

      // Poll loop — handles questions if the orchestrating agent provides --auto-answer
      const deadline = Date.now() + parseInt(timeout, 10);
      while (Date.now() < deadline) {
        const remaining = Math.min(deadline - Date.now(), 30_000);
        const result = await request("GET", `/turn/poll?threadId=${threadId}&timeout=${remaining}`);

        if (result.status === "waiting_for_input") {
          // In non-interactive mode, output the question and exit with code 2
          // so the orchestrating agent can answer via `codex-bridge answer`
          info("Codex is asking a question:");
          out(result);
          process.exit(2);
        }

        if (result.status === "completed" || result.status === "failed" || result.status === "interrupted") {
          out(result);
          process.exit(result.status === "completed" ? 0 : 1);
        }

        // polling_timeout from server — loop and try again
      }
      console.error("Overall timeout reached");
      out(await request("GET", `/thread/state?threadId=${threadId}`));
      process.exit(1);
      break;
    }

    case "rpc": {
      const method = args[1];
      let params = {};
      if (args[2]) {
        try { params = JSON.parse(args[2]); } catch {
          console.error("Params must be valid JSON");
          process.exit(1);
        }
      }
      out(await request("POST", "/rpc", { method, params }));
      break;
    }

    default:
      console.log(`codex-bridge — Drive OpenAI Codex from any AI agent

Usage: codex-bridge <command> [options]

Lifecycle:
  start   [--port] [--model]          Start the bridge server (background)
  stop    [--port]                     Stop the bridge server
  health                               Check bridge status

Tasks:
  run     "prompt" [--cwd] [--model]   All-in-one: start + thread + task + poll
  thread  [--cwd] [--model]            Create a new conversation thread
  task    <threadId> "prompt"          Submit a task to an existing thread
  poll    <threadId> [--timeout]       Wait for turn completion
  state   <threadId>                   Get full thread state

Questions:
  questions                            List pending questions from Codex
  answer  <threadId> "response"        Answer a pending question

Info:
  models                               List available models
  rpc     <method> '{"key":"val"}'     Raw JSON-RPC passthrough

Environment:
  CODEX_BRIDGE_URL    Base URL  (default: http://127.0.0.1:4510)
  CODEX_BRIDGE_PORT   Port      (default: 4510)
  CODEX_BRIDGE_MODEL  Model     (default: gpt-5.4)
  CODEX_BRIDGE_BIN    Binary    (default: codex)

Exit codes:
  0  Success / task completed
  1  Error / task failed
  2  Codex is asking a question (read stdout for details, then use 'answer')
`);
  }
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
