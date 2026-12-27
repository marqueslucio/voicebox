"""MLX Whisper speech recognition."""

import gc
import logging
import lzma
import shutil
import sys
from contextlib import suppress
from pathlib import Path
from types import ModuleType
from typing import Optional

from . import WHISPER_HF_REPOS
from .base import cached_whisper_path, model_load_progress

logger = logging.getLogger(__name__)


def _prepare_metal_library():
    if not getattr(sys, "frozen", False):
        return
    library = Path(sys._MEIPASS) / "mlx/lib/mlx.metallib"
    if library.is_file():
        return
    compressed = library.with_suffix(".metallib.xz")
    temporary = library.with_suffix(".metallib.tmp")
    try:
        with lzma.open(compressed, "rb") as source, temporary.open("wb") as target:
            shutil.copyfileobj(source, target)
        temporary.replace(library)
    finally:
        temporary.unlink(missing_ok=True)
    with suppress(OSError):
        compressed.unlink()


class MLXSTTBackend:
    def __init__(self, model_size: str = "base"):
        self.model = None
        self.model_size = model_size

    def is_loaded(self) -> bool:
        return self.model is not None

    def load_model(self, download_task=None):
        if self.is_loaded():
            return

        model_size = self.model_size
        progress_model_name = f"whisper-{model_size}"
        model_name = WHISPER_HF_REPOS[model_size]
        cached_path = cached_whisper_path(model_name)
        is_cached = cached_path is not None

        with model_load_progress(
            progress_model_name, is_cached, download_task=download_task
        ) as check_cancelled:
            _prepare_metal_library()
            check_cancelled()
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
        logger.info("MLX Whisper model %s loaded successfully", model_size)

    def unload_model(self):
        self.model = None
        mx = sys.modules.get("mlx.core")
        if mx is not None:
            gc.collect()
            mx.clear_cache()
        logger.info("MLX Whisper model unloaded")

    def transcribe(self, audio, language: Optional[str] = None) -> str:
        decode_options = {
            "condition_on_previous_text": False,
            "word_timestamps": False,
        }
        if language:
            decode_options["language"] = language

        result = self.model.generate(audio, **decode_options)
        if isinstance(result, dict):
            result = result.get("text", "")
        return str(getattr(result, "text", result)).strip()
