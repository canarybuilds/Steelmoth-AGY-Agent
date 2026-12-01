# Contributing to Steelmoth AGY Agent

Thank you for contributing to **Steelmoth AGY Agent**! We welcome bug reports, documentation improvements, and pull requests.

---

## Development Setup

### Prerequisites
- Node.js 22+
- Zero external npm packages required

### Running Tests

```bash
git clone https://github.com/canarybuilds/Steelmoth-AGY-Agent.git
cd Steelmoth-AGY-Agent
npm test
bash -n install.sh
```

The test suite uses mock ACP child scripts to test env scrubbing, Notion plan delegation, zero-retry account-disabled circuit breaking, consumer-tier fallback blocking, and >8 MiB stdout frame kills offline without requiring live Google credentials.

---

## Security & Compliance Guardrails

All pull requests must preserve these invariants:

1. **Zero runtime npm dependencies** — use Node.js 22+ built-in modules only.
2. **Allowlist-only child environment** — never pass `process.env` directly to `agy`; update `buildScrubbedAgyEnv()` conservatively.
3. **Zero OAuth token extraction or spoofing** — keep `clientInfo` honest (`steelmoth`) and never read/proxy Google credentials.
4. **Gemini-only & fail-closed guards** — preserve `isGeminiModel()`, `isConsumerTierId()`, `detectAccountDisabledText()`, `MAX_FRAME_BYTES`, and detached process-group reaping.
5. **Privacy hygiene** — never commit API keys, Bearer secrets, private hostnames, or local IP addresses.

---

## Submitting a Pull Request

1. Fork the repository and create a branch (`git checkout -b feat/my-change`).
2. Add or update unit tests in `test/agy-agent.test.mjs`.
3. Ensure `npm test` and `bash -n install.sh` pass cleanly.
4. Open a pull request explaining **what** changed, **why**, and **how** it was tested.
