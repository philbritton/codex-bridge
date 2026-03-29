#!/usr/bin/env node

/**
 * codex-bridge server
 *
 * Manages a Codex app-server child process (stdio JSON-RPC) and exposes
 * a simple HTTP API on localhost that any AI agent can drive.
 *
 * Usage:
 *   codex-bridge-server [--port 4510] [--model gpt-5.4] [--codex /path/to/codex]
 */

const { spawn } = require("node:child_process");
const http = require("node:http");
const readline = require("node:readline");

// --- Config -----------------------------------------------------------

const argv = process.argv.slice(2);

function flag(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
}

const PORT = parseInt(flag("port", process.env.CODEX_BRIDGE_PORT || "4510"), 10);
const MODEL = flag("model", process.env.CODEX_BRIDGE_MODEL || "gpt-5.4");
const CODEX_BIN = flag("codex", process.env.CODEX_BRIDGE_BIN || "codex");

// --- State ------------------------------------------------------------

let codexProc = null;
let rl = null;
let nextId = 1;
let initialized = false;

const pending = new Map();          // rpcId -> { resolve, reject, timer }
const threads = new Map();          // threadId -> ThreadState
const pendingQuestions = new Map();  // rpcId -> QuestionInfo
const notificationLog = [];
const MAX_LOG = 500;

/** @returns {ThreadState} */
function ensureThread(id) {
  if (!threads.has(id)) {
    threads.set(id, {
      turns: [], items: [], diffs: [], messages: [],
      pendingQuestion: null,
    });
  }
  return threads.get(id);
}

function log(...a) {
  const ts = new Date().toISOString().slice(11, 23);
  console.error(`[codex-bridge ${ts}]`, ...a);
}

// --- Codex process management -----------------------------------------

function startCodex() {
  log(`Starting ${CODEX_BIN} app-server (model=${MODEL}, port=${PORT})`);

  codexProc = spawn(CODEX_BIN, ["app-server"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env },
  });

  codexProc.stderr.on("data", (chunk) => {
    const text = chunk.toString().trim();
    if (text) log("codex:", text);
  });

  codexProc.on("exit", (code) => {
    log(`Codex exited (code ${code})`);
    initialized = false;
    for (const [, p] of pending) {
      p.reject(new Error(`Codex exited (code ${code})`));
      clearTimeout(p.timer);
    }
    pending.clear();
  });

  rl = readline.createInterface({ input: codexProc.stdout });
  rl.on("line", handleLine);

  // JSON-RPC handshake
  sendRpc("initialize", {
    clientInfo: {
      name: "codex-bridge",
      title: "Codex Bridge",
      version: require("./package.json").version,
    },
    capabilities: { experimentalApi: true },
  })
    .then(() => {
      sendNotification("initialized", {});
      initialized = true;
      log("Handshake complete — ready");
    })
    .catch((err) => log("Handshake failed:", err.message));
}

// --- JSON-RPC transport -----------------------------------------------

function sendRaw(obj) {
  if (!codexProc?.stdin?.writable) throw new Error("Codex process not running");
  codexProc.stdin.write(JSON.stringify(obj) + "\n");
}

function sendRpc(method, params, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout: ${method} (id=${id})`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    sendRaw({ method, id, params });
  });
}

function sendNotification(method, params) {
  sendRaw({ method, params });
}

// --- Inbound message handling -----------------------------------------

function handleLine(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  // Response to our request
  if (msg.id !== undefined && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(p.timer);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    return;
  }

  // Server request (Codex asking us something)
  if (msg.id !== undefined && msg.method) {
    handleServerRequest(msg);
    return;
  }

  // Notification
  handleNotification(msg);
}

function handleServerRequest(msg) {
  // Auto-approve tool executions
  if (msg.method === "item/commandExecution/requestApproval" ||
      msg.method === "item/fileChange/requestApproval") {
    log(`Auto-approve: ${msg.method}`);
    sendRaw({ id: msg.id, result: { decision: "accept" } });
    return;
  }

  // Codex is asking a question — park it for the orchestrating agent
  if (msg.method === "tool/requestUserInput") {
    const threadId = msg.params?.threadId || msg.params?.item?.threadId;
    const turnId = msg.params?.turnId || msg.params?.item?.turnId;
    const questions = msg.params?.questions || [msg.params];
    log(`Question from Codex (rpcId=${msg.id}):`, JSON.stringify(questions).slice(0, 200));

    pendingQuestions.set(msg.id, { threadId, turnId, questions, ts: Date.now() });
    if (threadId) {
      ensureThread(threadId).pendingQuestion = { rpcId: msg.id, questions, ts: Date.now() };
    }
    return; // Wait for /answer from the orchestrating agent
  }

  // Unknown — accept generically
  log(`Unknown server request: ${msg.method}`);
  sendRaw({ id: msg.id, result: {} });
}

function handleNotification(msg) {
  const { method, params } = msg;

  notificationLog.push({ method, params, ts: Date.now() });
  if (notificationLog.length > MAX_LOG) notificationLog.splice(0, notificationLog.length - MAX_LOG);

  const threadId = params?.threadId || params?.turn?.threadId || params?.item?.threadId;
  const thread = threadId ? ensureThread(threadId) : null;

  switch (method) {
    case "turn/started":
    case "turn/completed":
      if (thread) thread.turns.push({ method, ...params });
      break;
    case "item/started":
    case "item/completed":
      if (thread) thread.items.push({ method, ...params });
      break;
    case "item/agentMessage/delta":
      if (thread && params?.delta) {
        const last = thread.messages[thread.messages.length - 1];
        if (last && last.turnId === params.turnId) {
          last.text += params.delta;
        } else {
          thread.messages.push({ turnId: params.turnId, text: params.delta });
        }
      }
      break;
    case "turn/diff/updated":
      if (thread) thread.diffs.push(params);
      break;
    default:
      if (!method?.includes("delta")) log(`Event: ${method}`);
  }
}

// --- HTTP API ---------------------------------------------------------

function json(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  // Parse POST body
  let body = {};
  if (req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try { body = JSON.parse(raw); } catch { return json(res, 400, { error: "Invalid JSON" }); }
  }

  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const route = url.pathname;

    // --- Health -------------------------------------------------------
    if (route === "/health") {
      return json(res, 200, {
        ok: true,
        initialized,
        model: MODEL,
        pid: codexProc?.pid,
        threads: [...threads.keys()],
        pendingQuestions: pendingQuestions.size,
      });
    }

    // --- Thread lifecycle ---------------------------------------------
    if (route === "/thread/start" && req.method === "POST") {
      const result = await sendRpc("thread/start", {
        model: body.model || MODEL,
        cwd: body.cwd || process.cwd(),
        approvalPolicy: body.approvalPolicy || "never",
        sandbox: body.sandbox || "workspace-write",
      });
      const tid = result?.thread?.id;
      if (tid) ensureThread(tid);
      return json(res, 200, result);
    }

    // --- Turn (task) submission ---------------------------------------
    if (route === "/turn/start" && req.method === "POST") {
      if (!body.threadId) return json(res, 400, { error: "threadId required" });
      const input = typeof body.input === "string"
        ? [{ type: "text", text: body.input }]
        : body.input || [];
      const result = await sendRpc("turn/start", {
        threadId: body.threadId,
        input,
        cwd: body.cwd,
        approvalPolicy: body.approvalPolicy || "never",
        sandboxPolicy: body.sandboxPolicy || {
          type: "workspaceWrite",
          writableRoots: [body.cwd || process.cwd()],
          networkAccess: true,
        },
        model: body.model || MODEL,
        effort: body.effort || "medium",
      }, 120_000);
      return json(res, 200, result);
    }

    // --- Poll for turn completion or question -------------------------
    if (route === "/turn/poll") {
      const threadId = url.searchParams.get("threadId");
      const timeoutMs = parseInt(url.searchParams.get("timeout") || "60000", 10);
      const t = threadId && threads.get(threadId);
      if (!t) return json(res, 404, { error: "Thread not found" });

      const deadline = Date.now() + timeoutMs;
      const check = () => {
        if (t.pendingQuestion) {
          return json(res, 200, {
            threadId, status: "waiting_for_input",
            pendingQuestion: t.pendingQuestion,
            messages: t.messages, diffs: t.diffs,
          });
        }
        const status = t.turns[t.turns.length - 1]?.turn?.status;
        if (status === "completed" || status === "failed" || status === "interrupted") {
          return json(res, 200, { threadId, status, messages: t.messages, diffs: t.diffs });
        }
        if (Date.now() >= deadline) {
          return json(res, 200, { threadId, status: "polling_timeout", messages: t.messages, diffs: t.diffs });
        }
        setTimeout(check, 500);
      };
      return check();
    }

    // --- Thread state -------------------------------------------------
    if (route === "/thread/state") {
      const threadId = url.searchParams.get("threadId");
      const t = threadId && threads.get(threadId);
      if (!t) return json(res, 404, { error: "Thread not found" });
      return json(res, 200, {
        threadId,
        turns: t.turns,
        messages: t.messages,
        diffs: t.diffs,
        itemCount: t.items.length,
        pendingQuestion: t.pendingQuestion,
        lastTurnStatus: t.turns[t.turns.length - 1]?.turn?.status || "unknown",
      });
    }

    // --- Answer a pending question ------------------------------------
    if (route === "/answer" && req.method === "POST") {
      let question = null;
      let rpcId = body.rpcId;

      if (rpcId && pendingQuestions.has(rpcId)) {
        question = pendingQuestions.get(rpcId);
      } else if (body.threadId) {
        for (const [id, q] of pendingQuestions) {
          if (q.threadId === body.threadId) { question = q; rpcId = id; break; }
        }
      }
      if (!question) return json(res, 404, { error: "No pending question" });

      const answerList = Array.isArray(body.answers) ? body.answers : [body.answers || body.answer || ""];
      sendRaw({ id: rpcId, result: { answers: answerList } });
      log(`Answered rpcId=${rpcId}`);

      pendingQuestions.delete(rpcId);
      if (question.threadId && threads.has(question.threadId)) {
        threads.get(question.threadId).pendingQuestion = null;
      }
      return json(res, 200, { ok: true, answered: rpcId });
    }

    // --- List pending questions ---------------------------------------
    if (route === "/questions") {
      const out = [];
      for (const [rpcId, q] of pendingQuestions) out.push({ rpcId, ...q });
      return json(res, 200, out);
    }

    // --- List threads -------------------------------------------------
    if (route === "/threads") {
      return json(res, 200, await sendRpc("thread/list", { limit: 50 }));
    }

    // --- List models --------------------------------------------------
    if (route === "/models") {
      return json(res, 200, await sendRpc("model/list", {}));
    }

    // --- Raw RPC passthrough ------------------------------------------
    if (route === "/rpc" && req.method === "POST") {
      return json(res, 200, await sendRpc(body.method, body.params || {}, body.timeout || 30_000));
    }

    // --- Notification log ---------------------------------------------
    if (route === "/notifications") {
      const since = parseInt(url.searchParams.get("since") || "0", 10);
      return json(res, 200, notificationLog.filter((n) => n.ts > since));
    }

    json(res, 404, { error: "Not found" });
  } catch (err) {
    log("Error:", err.message);
    json(res, 500, { error: err.message });
  }
});

// --- Start ------------------------------------------------------------

server.listen(PORT, "127.0.0.1", () => {
  log(`Listening on http://127.0.0.1:${PORT}`);
  startCodex();
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    log("Shutting down...");
    if (codexProc) codexProc.kill();
    server.close();
    process.exit(0);
  });
}
