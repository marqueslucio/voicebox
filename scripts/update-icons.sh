#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

gen="tauri/src-tauri/gen"
icons="tauri/src-tauri/icons"
source="tauri/assets/voicebox_exports/voicebox-iOS-Dark-1024x1024@1x.png"

mkdir -p "$gen"
xcrun actool --compile "$gen" --output-format human-readable-text \
  --output-partial-info-plist "$gen/partial.plist" --app-icon voicebox \
  --include-all-app-icons --target-device mac --minimum-deployment-target 11.0 \
  --platform macosx tauri/assets/voicebox.icon

# Cargo only needs the generated bundle resources.
if [[ "${1:-}" == "--compile" ]]; then
  exit 0
fi

for entry in 32:32x32.png 64:64x64.png 128:128x128.png 256:128x128@2x.png 512:icon.png; do
  size="${entry%%:*}"
  sips -s format png -z "$size" "$size" "$source" --out "$icons/${entry#*:}"
done
cp "$gen/voicebox.icns" "$icons/icon.icns"
