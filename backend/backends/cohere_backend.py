"""Cohere Transcribe 2 Nano Q4 via the transcribe.cpp native provider."""

import hashlib
import stat
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np

from .base import model_load_progress

if TYPE_CHECKING:
    from transcribe_cpp import Model

    from ..utils.tasks import DownloadTask


MODEL_NAME = "cohere-transcribe-2.0-nano-q4"
MODEL_SIZE = "cohere-nano"
HF_REPO = "handy-computer/cohere-transcribe-2.0-nano-gguf"
MODEL_REVISION = "e964315c3683c5c767418452ccce0819f455ac11"
MODEL_FILENAME = "cohere-transcribe-2.0-nano-Q4_K_M.gguf"
MODEL_BYTES = 334728224
MODEL_SHA256 = "96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81"
LANGUAGES = frozenset("de en fr it es pt el nl pl zh ja ko vi ar".split())


def _language_code(language: str | None) -> str | None:
    if language is None or language.lower() == "auto":
        return None
    return language.split("-", 1)[0].lower()


class CohereSTTBackend:
    """Own the native model and use a fresh session per transcription."""

    def __init__(self) -> None:
        self._model: Model | None = None

    @staticmethod
    def validate_language(language: str | None) -> None:
        """Reject languages unsupported by Cohere Nano."""
        code = _language_code(language)
        if code is not None and code not in LANGUAGES:
            raise ValueError(f"Cohere Transcribe 2 Nano does not support language '{language}'.")

    @staticmethod
    def _cached_file() -> tuple[Path, int] | None:
        from huggingface_hub import try_to_load_from_cache

        path = try_to_load_from_cache(HF_REPO, MODEL_FILENAME, revision=MODEL_REVISION)
        if isinstance(path, str):
            weights = Path(path)
            try:
                info = weights.stat()
                if stat.S_ISREG(info.st_mode):
                    return weights, info.st_size
            except OSError:
                pass
        return None

    @classmethod
    def _cached_path(cls) -> Path | None:
        cached = cls._cached_file()
        return cached[0] if cached is not None and cached[1] == MODEL_BYTES else None

    def is_loaded(self) -> bool:
        """Return whether the native model is open."""
        return self._model is not None

    def load_model(self, download_task: "DownloadTask | None" = None) -> None:
        """Verify and open the pinned model, downloading it when needed."""
        if self.is_loaded():
            return

        cached = self._cached_file()
        path = cached[0] if cached is not None and cached[1] == MODEL_BYTES else None
        if path is None and download_task is None:
            raise ValueError("Cohere Transcribe 2 Nano is unavailable. Download this model in Settings.")

        model = None
        try:
            with model_load_progress(MODEL_NAME, path is not None, download_task=download_task) as check_cancelled:
                from transcribe_cpp import Model  # lazy: loads the native Metal provider

                check_cancelled()
                if path is None:
                    path = _download(force_download=cached is not None)
                check_cancelled()
                with path.open("rb") as weights:
                    if (
                        path.stat().st_size != MODEL_BYTES
                        or hashlib.file_digest(weights, "sha256").hexdigest() != MODEL_SHA256
                    ):
                        raise ValueError(
                            "Cohere Nano Q4 weights are incomplete or corrupt. Delete and download this model again."
                        )
                check_cancelled()
                model = Model(path)
        except Exception:
            if model is not None:
                model.close()
            raise
        self._model = model

    def unload_model(self) -> None:
        """Release native model resources."""
        model, self._model = self._model, None
        if model is not None:
            model.close()

    def transcribe(
        self,
        audio: np.ndarray,
        language: str | None,
    ) -> str:
        """Transcribe 16 kHz mono samples with the open model."""
        model = self._model
        if model is None:
            raise RuntimeError("Cohere Transcribe 2 Nano is not loaded")

        audio = np.ascontiguousarray(audio, dtype=np.float32)
        if audio.ndim != 1 or not audio.size or not np.isfinite(audio).all():
            raise ValueError("Audio must contain non-empty, finite mono samples")
        with model.session() as session:
            return session.run(audio, language=_language_code(language), transcript_style="verbatim").text.strip()


def _download(*, force_download: bool) -> Path:
    from huggingface_hub import constants, hf_hub_download

    # Route through Python HTTP chunks so the shared progress callback can interrupt the transfer.
    http_flags = {"HF_HUB_DISABLE_XET": True, "HF_HUB_ENABLE_HF_TRANSFER": False}
    previous = {name: getattr(constants, name) for name in http_flags if hasattr(constants, name)}
    vars(constants).update({name: http_flags[name] for name in previous})
    try:
        return Path(hf_hub_download(
            HF_REPO, MODEL_FILENAME, revision=MODEL_REVISION, token=False, force_download=force_download,
        ))
    finally:
        vars(constants).update(previous)
