#!/bin/bash
# Generate OpenAPI TypeScript client from an offline FastAPI schema export.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
PYTHON="${VOICEBOX_PYTHON:-$PWD/backend/venv/bin/python}"
SCHEMA_TEMP="$(mktemp "$PWD/app/openapi.json.XXXXXX")"
trap 'rm -f "$SCHEMA_TEMP"' EXIT

"$PYTHON" -c 'import json; from backend.app import app; print(json.dumps(app.openapi()))' > "$SCHEMA_TEMP"
mv "$SCHEMA_TEMP" app/openapi.json

bunx --bun openapi-typescript-codegen@0.29.0 \
    --input app/openapi.json \
    --output app/build/api \
    --client fetch \
    --useOptions \
    --exportSchemas true

echo "API client generated in app/build/api"
