# Security Policy

## Supported Versions

Security fixes are released on the `main` branch.

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

Use GitHub's private **Security Advisories** feature (**Security → Advisories → Report a vulnerability**) on this repository and include:

- A description of the vulnerability and its potential security or isolation impact
- Steps to reproduce or minimal test case
- Suggested mitigation, if known

We aim to acknowledge reports within 48 hours.

---

## Security Boundaries

- **Agent VM only:** This plugin is designed to run strictly inside an isolated Steelmoth Agent VM, never on the Server Machine holding Steelmoth's Vault or database.
- **Scrubbed child environment:** Child `agy acp` processes receive only allowlisted environment variables and never inherit `AGY_AGENT_SECRET` or parent secrets.
- **Process & memory limits:** Max 1 warm child process, 8 MiB per stdout NDJSON line, and full process-group termination on sleep or exit.

---

## Public Issue Hygiene

Never post `AGY_AGENT_SECRET`, `GEMINI_API_KEY`, Google account tokens, or private hostnames/LAN IPs in public issues or logs.
