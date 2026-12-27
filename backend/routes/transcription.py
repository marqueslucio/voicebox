"""Transcription endpoints."""

import asyncio
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.orm import Session

from .. import models
from ..backends import MODELS_BY_SIZE, check_model_cached, check_model_loaded, get_stt_backend
from ..database import get_db
from ..services.settings import resolve_transcription_settings
from ..utils.audio import STT_SAMPLE_RATE, load_audio, resample
from .models import trigger_model_download

router = APIRouter()

UPLOAD_CHUNK_SIZE = 1024 * 1024  # 1MB

# Some decoders use the upload's extension to identify its format.
ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".ogg", ".flac", ".aac", ".webm", ".opus"}


def _prepare_transcription(path):
    audio, rate = load_audio(path, None)
    # Keep the API's 24 kHz duration rounding and each engine's exact 16 kHz input.
    duration = len(resample(audio, rate, 24000)) / 24000
    return resample(audio, rate, STT_SAMPLE_RATE), duration


@router.post("/transcribe", response_model=models.TranscriptionResponse)
async def transcribe_audio(
    file: UploadFile = File(...),
    language: str | None = Form(None),
    model: str | None = Form(None),
    db: Session = Depends(get_db),
):
    """Transcribe audio file to text."""
    uploaded_ext = Path(file.filename or "").suffix.lower()
    file_suffix = uploaded_ext if uploaded_ext in ALLOWED_AUDIO_EXTS else ".wav"

    try:
        with tempfile.NamedTemporaryFile(suffix=file_suffix) as tmp:
            while chunk := await file.read(UPLOAD_CHUNK_SIZE):
                tmp.write(chunk)
            tmp.flush()
            audio, duration = await asyncio.to_thread(_prepare_transcription, tmp.name)

        model_size, language = resolve_transcription_settings(model, language, db)
        config = MODELS_BY_SIZE.get(model_size)
        if config is None:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid model size '{model_size}'. Must be one of: {', '.join(MODELS_BY_SIZE)}",
            )

        backend = get_stt_backend()
        backend.validate_language(model_size, language)
        if not check_model_loaded(config) and not check_model_cached(config):
            await trigger_model_download(models.ModelDownloadRequest(model_name=config.model_name))
            raise HTTPException(
                status_code=202,
                detail={
                    "message": f"{config.display_name} is being downloaded. Please wait and try again.",
                    "model_name": config.model_name,
                    "downloading": True,
                },
            )

        text = await backend.transcribe(audio, language, model_size)
        return models.TranscriptionResponse(text=text, duration=duration)

    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
