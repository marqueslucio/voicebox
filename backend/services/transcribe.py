"""Shared STT backend and capture settings."""
from ..backends import get_stt_backend


def get_whisper_model():
    return get_stt_backend()


def unload_whisper_model():
    get_stt_backend().unload_model()


def resolve_transcription_settings(model, language, db, *, saved=None):
    from .settings import get_capture_settings

    if saved is None:
        saved = get_capture_settings(db)
    language = saved.language if language is None else language
    return model or saved.stt_model, None if language == "auto" else language
