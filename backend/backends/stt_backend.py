"""One worker owns the active recognizer and serializes its operations."""

import asyncio
import shutil
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import numpy as np

from ..utils.audio import STT_SAMPLE_RATE, load_audio
from . import MODELS_BY_SIZE, model_cache_dir
from .base import DownloadCancelled
from .cohere_backend import MODEL_SIZE as COHERE_MODEL_SIZE
from .cohere_backend import CohereSTTBackend
from .parakeet_backend import MODEL_SIZE, ParakeetSTTBackend


class STTBackendRouter:
    def __init__(self):
        self.model_size = "base"
        self._backend = None
        self._worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voicebox-stt")

    async def _run(self, operation, *args):
        return await asyncio.get_running_loop().run_in_executor(self._worker, operation, *args)

    @staticmethod
    def validate_language(model_size, language):
        if model_size == MODEL_SIZE:
            ParakeetSTTBackend.validate_language(language)
        elif model_size == COHERE_MODEL_SIZE:
            CohereSTTBackend.validate_language(language)

    def is_loaded(self):
        backend = self._backend
        return backend is not None and backend.is_loaded()

    def _unload(self, model_size=None):
        if self._backend is None or (model_size is not None and self.model_size != model_size):
            return False
        was_loaded = self.is_loaded()
        self._backend.unload_model()
        self._backend = None
        return was_loaded

    async def unload_model(self, model_size=None):
        return await self._run(self._unload, model_size)

    def _delete(self, config):
        self._unload(config.model_size)
        cache = model_cache_dir(config)
        if not cache.exists():
            return False
        shutil.rmtree(cache)
        return True

    async def delete_model(self, config):
        return await self._run(self._delete, config)

    def _select(self, model_size):
        if self._backend is None or self.model_size != model_size:
            self._unload()
            if model_size == MODEL_SIZE:
                backend = ParakeetSTTBackend()
            elif model_size == COHERE_MODEL_SIZE:
                backend = CohereSTTBackend()
            else:
                from .mlx_backend import MLXSTTBackend

                backend = MLXSTTBackend(model_size)
            self.model_size = model_size
            self._backend = backend
        return self._backend

    def _load(self, model_size, download_task=None):
        def check_cancelled():
            if download_task is not None and download_task.cancelled.is_set():
                raise DownloadCancelled("Model download cancelled")

        if model_size not in MODELS_BY_SIZE:
            raise ValueError(f"Invalid STT model '{model_size}'")
        check_cancelled()
        backend = self._select(model_size)
        check_cancelled()
        backend.load_model(download_task)
        return backend

    async def load_model(self, model_size, download_task=None):
        await self._run(self._load, model_size, download_task)

    def _transcribe(self, audio, language, model_size, cancelled=None):
        backend = self._load(model_size)
        if isinstance(audio, str):
            audio, _ = load_audio(audio, STT_SAMPLE_RATE)
        if cancelled is not None and cancelled.is_set():
            return ""
        return backend.transcribe(audio, language)

    def _transcribe_cohere(self, audio, language, cancelled):
        try:
            return self._transcribe(audio, language, COHERE_MODEL_SIZE, cancelled)
        except Exception:
            self._unload(COHERE_MODEL_SIZE)
            raise
        finally:
            # Awaiter cancellation leaves an in-flight native call on the worker.
            if cancelled.is_set():
                self._unload(COHERE_MODEL_SIZE)

    async def transcribe(
        self,
        audio: str | np.ndarray,
        language: str | None,
        model_size: str,
    ) -> str:
        """Transcribe a local audio path or prepared 16 kHz mono samples."""
        self.validate_language(model_size, language)
        if model_size != COHERE_MODEL_SIZE:
            return await self._run(self._transcribe, audio, language, model_size)

        cancelled = Event()
        try:
            return await self._run(self._transcribe_cohere, audio, language, cancelled)
        except asyncio.CancelledError:
            cancelled.set()
            raise
