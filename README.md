# Steelmoth AGY Agent (Steelmoth Official Plugin #3)

Lightweight companion plugin for [Steelmoth](https://github.com/canarybuilds/steelmoth) that runs strictly inside your isolated **Agent VM**, allowing your normal Steelmoth agents (Mistral, OpenAI, Grok) to hand off heavy coding or research tasks to the unmodified Google Antigravity CLI (`agy acp --stdio --sandbox`).

## Why Use the Lightweight Helper

- **Zero extra Google quota on everyday chat:** Your normal Steelmoth model stays in charge of conversation, routines, memory, and connected apps.
- **Automatic Notion & app handoff without sharing:** When you ask your Steelmoth agent to implement a coding plan saved in Notion, your Steelmoth agent reads Notion itself and passes the plan text cleanly into `agy_ask_specialist`.
- **Agent VM isolated & auto-sleeping:** Runs with an allowlist-only scrubbed child environment, mandatory OS sandbox, Gemini-only model filtering, zero retry loops on account warnings, and a 10-minute idle sleep timer that frees ~400 MB RAM automatically.

## Tests

```bash
npm test
```
