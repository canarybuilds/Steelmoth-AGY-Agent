# Security, Isolation & Compliance Guide

**Steelmoth AGY Agent** is engineered to keep Google Antigravity strictly sandboxed, privacy-clean, and compliant with Google's official Antigravity ACP interface.

---

## 1. Two-Layer Isolation Boundary

1. **Hardware VM Isolation:** Runs exclusively inside Steelmoth's isolated **Agent VM** (never on your Server Machine). Your Steelmoth Vault, Postgres database, and connected-app OAuth tokens remain on the Server side behind a one-way firewall.
2. **Process & Environment Scrubbing:** Before spawning `agy acp --stdio --sandbox`, `buildScrubbedAgyEnv()` constructs an allowlist-only environment (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `TERM`, `TMPDIR`, `XDG_*`, plus an isolated `TMPDIR`). No parent secrets, `AGY_AGENT_SECRET`, or unrelated keys ever appear in `/proc/<pid>/environ`.

---

## 2. Wire-Level Compliance Boundaries

- **Unmodified binary:** Spawns the official `agy acp --stdio --sandbox` binary over newline-delimited JSON-RPC 2.0 stdin/stdout.
- **Honest client identity:** Identifies itself as `{ name: "steelmoth", version: "0.1.0" }`.
- **Zero OAuth token access:** Never reads, caches, proxies, or exports Google OAuth tokens.
- **Gemini-only model filtering:** `isGeminiModel()` allows only `gemini-*` models and blocks non-Gemini (`claude-*`) models.
- **API-key tier verification:** When configured for `gemini-api-key` mode, the supervisor creates an isolated temporary `--app-data-dir` and inspects the authenticated tier; if `agy` silently falls back to a consumer `g1-*` tier, the supervisor aborts fail-closed instead of silently consuming personal quota.
- **Zero-retry circuit breaker:** If Google returns an account/service restriction chunk (`detectAccountDisabledText()`), the supervisor immediately stops the turn, shuts down the child process, and surfaces the message cleanly without retrying.

---

## 3. Resource & Process Safety

- **Max 1 warm process:** Starts with 0 `agy` child processes at boot; spawns lazily on the first delegated task.
- **Runaway frame protection:** Enforces an 8 MiB hard limit (`MAX_FRAME_BYTES`) per NDJSON stdout line and terminates any runaway child process cleanly.
- **Orphan-free cleanup:** Spawns `agy` in its own detached process group and sends `SIGTERM` followed by `SIGKILL` to `-pid` on sleep, error, or server exit so no background processes leak inside the Agent VM.
