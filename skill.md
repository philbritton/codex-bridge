---
name: codex-bridge
description: Delegate tasks to OpenAI Codex from Claude Code or any AI agent via the codex-bridge HTTP API. Use when the user asks to "use Codex", "send to Codex", "delegate to Codex", "run with Codex", or when a task would benefit from a second AI agent.
---

# Codex Bridge Skill

You can delegate work to OpenAI Codex by driving the `codex-bridge` CLI. Codex runs in a sandboxed environment and returns structured results (messages, diffs, status).

## Prerequisites

The bridge must be installed. Check with:
```bash
codex-bridge health
```

If not installed, install globally:
```bash
npm install -g codex-bridge
```

Or run directly from the repo:
```bash
node ~/dev/codex-app-server/cli.js health
```

## Quick Start — One-Shot Task

The simplest way to send work to Codex:

```bash
codex-bridge run "Your task description here" --cwd /path/to/project
```

This automatically:
1. Starts the bridge server if not running
2. Creates a thread
3. Submits the task
4. Polls until completion
5. Returns JSON with `status`, `messages`, and `diffs`

**Exit codes:** 0 = completed, 1 = failed, 2 = Codex is asking a question.

## Handling Questions (Exit Code 2)

If `codex-bridge run` exits with code 2, Codex needs input before continuing.

```bash
# The stdout contains the question in JSON:
# { "status": "waiting_for_input", "pendingQuestion": { "questions": [...] }, ... }

# Answer it:
codex-bridge answer <threadId> "Your answer to the question"

# Then poll for the final result:
codex-bridge poll <threadId> --timeout 120000
```

## Multi-Turn Conversations

For complex tasks requiring back-and-forth:

```bash
# 1. Create a thread
codex-bridge thread --cwd /path/to/project

# 2. Submit first task (use threadId from step 1)
codex-bridge task <threadId> "Implement the auth middleware"

# 3. Poll for result
codex-bridge poll <threadId>

# 4. Submit follow-up on same thread (context preserved)
codex-bridge task <threadId> "Now add tests for that middleware"

# 5. Poll again
codex-bridge poll <threadId>
```

## Server Lifecycle

```bash
codex-bridge start                    # Start background server
codex-bridge start --model gpt-5.4   # Use a specific model
codex-bridge health                   # Check status
codex-bridge stop                     # Stop server
```

## Workflow Pattern for Agent Orchestration

When you (Claude Code) want to delegate work to Codex:

1. **Decide what to delegate.** Codex is good at: implementing well-specified features, writing tests, refactoring, file operations. Keep planning and review on your side.

2. **Write a clear, specific prompt.** Codex works best with concrete instructions, not vague goals.

3. **Send the task:**
   ```bash
   result=$(codex-bridge run "Implement function X that does Y in file Z" --cwd /project 2>/dev/null)
   ```

4. **Parse the result:**
   - `status` — "completed", "failed", "waiting_for_input"
   - `messages` — array of `{ turnId, text }` — what Codex said
   - `diffs` — array of `{ diff }` — unified diffs of file changes

5. **Review what Codex did.** Read the changed files, verify correctness, fix issues.

6. **Handle questions (exit code 2):**
   ```bash
   codex-bridge answer <threadId> "Use the new JWT library, not the legacy one"
   codex-bridge poll <threadId>
   ```

## Available Models

```bash
codex-bridge models    # List what's available on your account
```

## Tips

- Always pass `--cwd` pointing to the project root so Codex operates in the right directory.
- Use `--effort high` for complex tasks, `--effort low` for simple ones.
- The bridge auto-approves all tool executions (file writes, commands). Codex runs in a sandbox.
- Threads persist — you can resume them later with `codex-bridge task <threadId>`.
- The bridge server stays running between tasks. Use `codex-bridge stop` to clean up.
