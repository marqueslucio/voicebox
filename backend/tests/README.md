# Backend tests

Run `just test-backend` from the repository root after `just setup-python`. The suite exercises the FastAPI contract, model switching and cancellation, offline loading, download progress, audio processing, capture retention and path handling.

For an end-to-end check, use a temporary directory with `python -m backend.main --data-dir <temporary-directory> --port 8000` in the project environment. Choose another free port if needed. Use synthetic audio and compare the transcript, model and duration returned by `POST /captures` for Whisper and Parakeet. Test the packaged server as well, since imported modules and native libraries can differ from the development environment.

Use `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1` with existing cached models to check offline transcription. For download or deletion tests, set `VOICEBOX_MODELS_DIR` to a separate temporary cache before starting the server. The manual download script `test_whisper_download.py` targets port 8000 and can download real weights. It is separate from the automated suite.
