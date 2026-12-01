#!/usr/bin/env bash
set -euo pipefail
# Steelmoth AGY Agent (Official Plugin #3) installer — run inside your isolated Agent VM.

PORT="${PORT:-8096}"
INSTALL_DIR="${HOME}/.local/share/steelmoth-agy-agent"
SECRET_FILE="${HOME}/.config/steelmoth-agy-agent/secret"

command -v node >/dev/null 2>&1 || { echo "Node.js 22+ is required inside the Agent VM." >&2; exit 1; }
command -v agy  >/dev/null 2>&1 || { echo "Google Antigravity CLI (agy) is not installed yet. Install agy and run 'agy acp --login' first." >&2; exit 1; }

mkdir -p "$(dirname "$SECRET_FILE")" "$INSTALL_DIR"
if [ ! -f "$SECRET_FILE" ]; then
  umask 077
  node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))" > "$SECRET_FILE"
fi
SECRET="$(cat "$SECRET_FILE")"

echo "Steelmoth AGY Agent prepared on port ${PORT}."
echo "  Bridge URL    : http://127.0.0.1:${PORT}"
echo "  Shared Secret : stored in ${SECRET_FILE} (0600)"
echo "  Next step     : Open Steelmoth -> Settings -> Connections -> Plugins -> Steelmoth AGY Agent"
