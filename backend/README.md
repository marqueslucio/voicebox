# Voicebox dictation server

The macOS app starts a local FastAPI server on port 17495. On Apple Silicon, Whisper runs through MLX, Parakeet v3 Q8 uses the native NeMo Speech library, and Cohere Transcribe 2 Nano (Q4) uses transcribe.cpp with Metal. Switching models unloads the previous recognizer.

## Development

Run `just setup` from the repository root with Python 3.12 and Bun available. Use `just dev` for the desktop app and a separate development database on port 17494. Development shares the Hugging Face model cache by default.

For a standalone server use `just server` with port 17495 free. The module entry point `python -m backend.main` accepts `--host`, `--port`, `--data-dir` and `--version`. It defaults to loopback, port 8000 and the working directory's `data` folder. Set `VOICEBOX_MODELS_DIR` before startup to select an independent model cache.

## API

Use the server's `/docs` or `/openapi.json` for the full contract.

- `/capture/readiness` checks whether the selected model is available on disk.
- `/captures` stores recordings and transcripts. Each capture has endpoints for its audio, retranscription and deletion.
- `/transcribe` accepts a file without creating a history entry.
- `/settings/captures` reads and updates the model, language, shortcuts, paste behavior and retention periods.
- `/models` routes manage model files, downloads and loaded weights. `/tasks/active` reports download state.
- `/health` and `/health/filesystem` report server and storage status.

The server initializes `voicebox.db` and stores recordings under `captures/` in its data directory. Cleanup runs on startup and hourly. By default, dictation audio expires after 24 hours and history after 7 days. Always use a separate data directory for [tests](tests/README.md).

## Packaging

`scripts/build-server.sh` builds the Apple Silicon sidecar from `backend/venv/bin/python` or the interpreter named by `VOICEBOX_PYTHON`. PyInstaller includes the NeMo and transcribe.cpp runtimes, the transcribe.cpp provider metadata and licenses, and a compressed MLX Metal library. The first Whisper load expands the library in the temporary runtime directory. Models stay in the existing cache. See [development instructions](../docs/DEVELOPMENT.md).
