# codex-bridge

HTTP bridge that lets AI agents (Claude Code, Gemini CLI, etc.) programmatically drive [OpenAI Codex](https://github.com/openai/codex) via the app-server protocol.

Instead of terminal scraping or tmux hacks, `codex-bridge` talks structured JSON-RPC to Codex and exposes a simple HTTP API. Send a task, get back messages and diffs.

## Why

You're in Claude Code (or another agent) and want Codex to do some work:

```bash
codex-bridge run "Add input validation to the signup form" --cwd /my/project
```

You get back:
```json
{
  "status": "completed",
  "messages": [{ "text": "Added Zod schema validation to..." }],
  "diffs": [{ "diff": "diff --git a/src/signup.ts..." }]
}
```

No tmux. No screen scraping. Structured results your agent can parse and act on.

## Install

```bash
npm install -g codex-bridge
```

Requires:
- Node.js 18+
- [OpenAI Codex CLI](https://github.com/openai/codex) installed and authenticated

## Quick Start

```bash
# One-shot: start server + send task + return result
codex-bridge run "Write tests for utils.ts" --cwd /project

# Or manage the server yourself
codex-bridge start
codex-bridge run "Refactor the auth module" --cwd /project
codex-bridge stop
```

## How It Works

```
  Your Agent (Claude Code, Gemini, etc.)
       |
       | HTTP (localhost:4510)
       v
  codex-bridge server
       |
       | JSON-RPC over stdio
       v
  codex app-server
       |
       | OpenAI API
       v
  GPT-5.4 / Codex models
```

The bridge server:
1. Spawns `codex app-server` as a child process
2. Handles the JSON-RPC 2.0 handshake
3. Auto-approves tool executions (sandboxed)
4. Parks questions from Codex for your agent to answer
5. Tracks thread state, messages, and diffs

## CLI Reference

### Lifecycle

| Command | Description |
|---------|-------------|
| `codex-bridge start [--port] [--model]` | Start bridge server (background) |
| `codex-bridge stop` | Stop bridge server |
| `codex-bridge health` | Check bridge status |

### Tasks

| Command | Description |
|---------|-------------|
| `codex-bridge run "prompt" [--cwd] [--model]` | All-in-one: start + thread + task + poll |
| `codex-bridge thread [--cwd] [--model]` | Create a new conversation thread |
| `codex-bridge task <threadId> "prompt"` | Submit task to existing thread |
| `codex-bridge poll <threadId> [--timeout]` | Wait for turn completion |
| `codex-bridge state <threadId>` | Get full thread state |

### Questions

When Codex needs clarification, `run` exits with code 2 and outputs the question:

| Command | Description |
|---------|-------------|
| `codex-bridge questions` | List pending questions |
| `codex-bridge answer <threadId> "response"` | Answer a pending question |

### Info

| Command | Description |
|---------|-------------|
| `codex-bridge models` | List available models |
| `codex-bridge rpc <method> '{"key":"val"}'` | Raw JSON-RPC passthrough |

### Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Task completed successfully |
| 1 | Task failed or error |
| 2 | Codex is asking a question (stdout has details) |

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CODEX_BRIDGE_URL` | `http://127.0.0.1:4510` | Bridge server URL |
| `CODEX_BRIDGE_PORT` | `4510` | Server port |
| `CODEX_BRIDGE_MODEL` | `gpt-5.4` | Default model |
| `CODEX_BRIDGE_BIN` | `codex` | Path to Codex binary |

## Multi-Turn Conversations

```bash
# Create a thread
codex-bridge thread --cwd /project
# => Thread: thr_abc123

# First task
codex-bridge task thr_abc123 "Implement the user service"
codex-bridge poll thr_abc123

# Follow-up (context preserved)
codex-bridge task thr_abc123 "Add error handling to that service"
codex-bridge poll thr_abc123
```

## Agent Orchestration Pattern

The intended use case is agent-to-agent delegation:

1. **Claude Code** plans the work and breaks it into tasks
2. **Claude Code** sends implementation tasks to Codex via `codex-bridge run`
3. **Codex** writes the code in a sandbox
4. **Claude Code** reviews the diffs, fixes issues, runs tests
5. **User** sees the final result

This gives you the planning/review capabilities of one model with the implementation speed of another.

## HTTP API

The bridge server exposes these endpoints on `localhost:4510`:

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Server status |
| POST | `/thread/start` | Create thread |
| POST | `/turn/start` | Submit task |
| GET | `/turn/poll?threadId=X&timeout=Y` | Poll for completion |
| GET | `/thread/state?threadId=X` | Thread state |
| POST | `/answer` | Answer pending question |
| GET | `/questions` | List pending questions |
| GET | `/threads` | List all threads |
| GET | `/models` | List models |
| POST | `/rpc` | Raw JSON-RPC passthrough |
| GET | `/notifications?since=ts` | Event log |

## Using as a Claude Code Skill

Copy `skill.md` to your Claude Code skills directory, or reference it in your plugin:

```bash
cp skill.md ~/.claude/skills/codex-bridge.md
```

## License

MIT
