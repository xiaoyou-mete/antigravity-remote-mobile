#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="${REPO_DIR}/plugin"
DEST_DIR="${HOME}/.gemini/config/plugins/lan-remote"

mkdir -p "${DEST_DIR}"

if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete --exclude '.data' "${SRC_DIR}/" "${DEST_DIR}/"
else
  cp -R "${SRC_DIR}/." "${DEST_DIR}/"
fi

echo "Installed Antigravity LAN Remote plugin to: ${DEST_DIR}"
echo "Next: open Antigravity Desktop App -> Plugins -> Installed -> LAN Remote, enable it, then open the LAN Remote panel from the right auxiliary pane (+) menu."
