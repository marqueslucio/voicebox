"""Models available to the local dictation API."""

from dataclasses import dataclass
from pathlib import Path

from . import cohere_backend
from .base import cached_whisper_path
from .parakeet_backend import HF_REPO, MODEL_FILENAME, MODEL_NAME, MODEL_SIZE, ParakeetSTTBackend

WHISPER_HF_REPOS = {
    "base": "openai/whisper-base",
    "small": "openai/whisper-small",
    "medium": "openai/whisper-medium",
    "large": "openai/whisper-large-v3",
    "turbo": "openai/whisper-large-v3-turbo",
}


@dataclass(frozen=True)
class ModelConfig:
    model_name: str
    display_name: str
    engine: str
    hf_repo_id: str
    model_size: str
    size_mb: int = 0
    weight_filename: str | None = None


MODELS = (
    *(ModelConfig(f"whisper-{size}", f"Whisper {size.title()}", "whisper", repo, size)
      for size, repo in WHISPER_HF_REPOS.items()),
    ModelConfig(MODEL_NAME, "Parakeet v3 (Q8)", "parakeet", HF_REPO, MODEL_SIZE, 714,
                MODEL_FILENAME),
    ModelConfig(
        cohere_backend.MODEL_NAME, "Cohere Transcribe 2 Nano (Q4)", "cohere",
        cohere_backend.HF_REPO, cohere_backend.MODEL_SIZE, round(cohere_backend.MODEL_BYTES / 1_000_000),
        cohere_backend.MODEL_FILENAME,
    ),
)
MODELS_BY_SIZE = {model.model_size: model for model in MODELS}
_MODELS_BY_NAME = {model.model_name: model for model in MODELS}


def check_model_cached(config: ModelConfig) -> bool:
    if config.engine == "parakeet":
        return ParakeetSTTBackend._cached_path() is not None
    if config.engine == "cohere":
        return cohere_backend.CohereSTTBackend._cached_path() is not None
    return cached_whisper_path(config.hf_repo_id) is not None


def get_model_config(model_name: str) -> ModelConfig | None:
    return _MODELS_BY_NAME.get(model_name)


def model_cache_dir(config: ModelConfig) -> Path:
    from huggingface_hub import constants

    return Path(constants.HF_HUB_CACHE) / ("models--" + config.hf_repo_id.replace("/", "--"))


def check_model_loaded(config: ModelConfig) -> bool:
    backend = get_stt_backend()
    return backend.model_size == config.model_size and backend.is_loaded()


_stt_backend = None


def get_stt_backend():
    global _stt_backend
    if _stt_backend is None:
        from .stt_backend import STTBackendRouter

        _stt_backend = STTBackendRouter()
    return _stt_backend
