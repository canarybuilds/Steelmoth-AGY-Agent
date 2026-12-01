# Agent VM Setup & Workflows Guide

This guide walks through installing **Steelmoth AGY Agent** inside your isolated Steelmoth Agent VM, running it persistently with `systemd --user`, and using it alongside Notion, Memory, and your primary Steelmoth model.

---

## 1. Prepare Your Agent VM

Sign in to your **Agent VM** (never your Steelmoth Server Machine) and verify prerequisites:

```bash
node --version   # Must be v22.0.0+
agy --version    # Unmodified Google Antigravity CLI
```

If you plan to use personal Google sign-in, complete the interactive login once inside the Agent VM:

```bash
agy acp --login
```

---

## 2. Install Steelmoth AGY Agent

```bash
curl -fsSL https://raw.githubusercontent.com/canarybuilds/Steelmoth-AGY-Agent/main/install.sh | bash
```

This clones the plugin to `~/.local/share/steelmoth-agy-agent` and generates a 48-character random hex secret in `~/.config/steelmoth-agy-agent/secret` (`chmod 600`).

---

## 3. Run Automatically via `systemd --user`

Create `~/.config/systemd/user/steelmoth-agy-agent.service`:

```ini
[Unit]
Description=Steelmoth AGY Agent (Lightweight Antigravity Specialist)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/workspace
Environment=HOST=127.0.0.1
Environment=PORT=8096
Environment=AGY_WORKSPACE=%h/workspace
ExecStart=/usr/bin/env bash -lc 'export AGY_AGENT_SECRET="$(cat "$HOME/.config/steelmoth-agy-agent/secret")"; exec node "$HOME/.local/share/steelmoth-agy-agent/src/server.mjs"'
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

Enable and start it:

```bash
systemctl --user daemon-reload
systemctl --user enable --now steelmoth-agy-agent.service
systemctl --user status steelmoth-agy-agent.service
```

> **Two Separate VMs note:** If your Steelmoth Server VM reaches the Agent VM over a private sibling subnet or SSH loopback forward, keep `HOST=127.0.0.1` when forwarding over SSH (`-L 8096:127.0.0.1:8096`) or bind strictly to the Agent VM's private sibling interface. Never expose port `8096` to the public internet.

---

## 4. Connect in Steelmoth

1. Open **Steelmoth → Settings → Connections → Plugins → Steelmoth AGY Agent**.
2. Enter your Bridge URL (`http://127.0.0.1:8096`) and the secret from `~/.config/steelmoth-agy-agent/secret`.
3. Click **Detect** and **Install Plugin**.
4. Open **Steelmoth → Settings → Google** to verify status and configure the idle sleep timer.

---

## 5. Everyday Workflows (Notion, Memory & Heavy Coding)

With **Steelmoth AGY Agent** enabled:
- Keep your main Steelmoth agent on Mistral, OpenAI, Grok, or any regular chat provider.
- Ask naturally in chat:
  - *"Read the Q4 Architecture Plan page in Notion and have Antigravity implement the API router inside my workspace."*
  - *"Review our memory notes for the billing refactor and ask Antigravity to audit edge cases."*
- Your main Steelmoth agent reads Notion/Memory locally, extracts only the relevant plan text, and passes it into `agy_ask_specialist({ task, context })`.
- After 10 minutes of inactivity (configurable), the warm `agy acp` process shuts down automatically to free ~400 MB of Agent VM RAM.
