#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
    echo "Voicebox requires Apple Silicon macOS." >&2
    exit 1
fi

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON="${VOICEBOX_PYTHON:-$ROOT_DIR/backend/venv/bin/python}"
if ! "$PYTHON" -c "import PyInstaller" 2>/dev/null; then
    "$PYTHON" -m pip install pyinstaller
fi
cd "$ROOT_DIR/backend"
"$PYTHON" build_binary.py
mkdir -p ../tauri/src-tauri/binaries
install -m755 dist/voicebox-server ../tauri/src-tauri/binaries/voicebox-server-aarch64-apple-darwin
