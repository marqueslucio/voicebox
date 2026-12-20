"""MLX Whisper speech recognition."""

import asyncio
import logging
import sys
from pathlib import Path
from types import ModuleType
from typing import Optional

from ..utils.audio import load_audio
from . import WHISPER_HF_REPOS
from .base import cached_whisper_path, is_model_cached, model_load_progress

logger = logging.getLogger(__name__)


class MLXSTTBackend:
    def __init__(self, model_size: str = "base"):
        self.model = None
        self.model_size = model_size
        self._download_task = None

    def is_loaded(self) -> bool:
        return self.model is not None

    def _is_model_cached(self, model_size: str) -> bool:
        hf_repo = WHISPER_HF_REPOS.get(model_size, f"openai/whisper-{model_size}")
        return is_model_cached(hf_repo)

    async def load_model_async(self, model_size: Optional[str] = None):
        if model_size is None:
            model_size = self.model_size

        if self.model is not None and self.model_size == model_size:
            return

        await asyncio.to_thread(self._load_model_sync, model_size)

    # Alias for compatibility
    load_model = load_model_async

    def _load_model_sync(self, model_size: str):
        progress_model_name = f"whisper-{model_size}"
        model_name = WHISPER_HF_REPOS.get(model_size, f"openai/whisper-{model_size}")
        cached_path = cached_whisper_path(model_name)
        is_cached = cached_path is not None

        with model_load_progress(
            progress_model_name, is_cached, download_task=self._download_task
        ) as check_cancelled:
            from ..utils import hf_offline_patch  # noqa: F401
            import mlx_audio.stt
            from mlx_audio.stt import load

            # mlx-audio eagerly imports every STT engine; Whisper does not need them.
            if "mlx_audio.stt.models" not in sys.modules:
                package = ModuleType("mlx_audio.stt.models")
                package.__path__ = [str(Path(mlx_audio.stt.__file__).parent / "models")]
                sys.modules[package.__name__] = package

            # Voicebox never requests word timestamps; omit their LLVM/SciPy stack.
            timing = ModuleType("mlx_audio.stt.models.whisper.timing")

            def add_word_timestamps(*args, **kwargs):
                raise NotImplementedError("Voicebox does not support word timestamps")

            timing.add_word_timestamps = add_word_timestamps
            sys.modules.setdefault(timing.__name__, timing)

            logger.info("Loading MLX Whisper model %s...", model_size)

            with hf_offline_patch.force_offline_if_cached(is_cached, model_name):
                model = load(cached_path or model_name)
            if getattr(model, "_processor", None) is None:
                raise RuntimeError("Whisper processor could not be loaded; model cache is incomplete")
            check_cancelled()

        self.model = model
        self.model_size = model_size
        logger.info("MLX Whisper model %s loaded successfully", model_size)

    def unload_model(self):
        if self.model is not None:
            del self.model
            self.model = None
            logger.info("MLX Whisper model unloaded")

    async def transcribe(
        self,
        audio_path: str,
        language: Optional[str] = None,
        model_size: Optional[str] = None,
    ) -> str:
        await self.load_model_async(model_size)

        def _transcribe_sync():
            audio, _ = load_audio(audio_path, sample_rate=16000)
            decode_options = {
                "condition_on_previous_text": False,
                "word_timestamps": False,
            }
            if language:
                decode_options["language"] = language

            result = self.model.generate(audio, **decode_options)

            if isinstance(result, str):
                return result.strip()
            elif isinstance(result, dict):
                return result.get("text", "").strip()
            elif hasattr(result, "text"):
                return result.text.strip()
            else:
                return str(result).strip()

        return await asyncio.to_thread(_transcribe_sync)
