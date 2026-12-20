"""Transcription endpoints."""

import asyncio
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.orm import Session

from ..database import get_db

from .. import models
from ..services import transcribe
from .models import trigger_model_download

router = APIRouter()

UPLOAD_CHUNK_SIZE = 1024 * 1024  # 1MB

# Same set profiles.py accepts for voice samples. The decoder also uses the
# file extension, so the temp file has to keep the uploaded one.
ALLOWED_AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".ogg", ".flac", ".aac", ".webm", ".opus"}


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
        from ..utils.audio import load_audio
        from ..backends import get_stt_model_configs

        with tempfile.NamedTemporaryFile(suffix=file_suffix) as tmp:
            while chunk := await file.read(UPLOAD_CHUNK_SIZE):
                tmp.write(chunk)
            tmp.flush()
            audio, sr = await asyncio.to_thread(load_audio, tmp.name)
            duration = len(audio) / sr
            del audio

            whisper_model = transcribe.get_whisper_model()
            model_size, language = transcribe.resolve_transcription_settings(model, language, db)
            stt_configs = {cfg.model_size: cfg for cfg in get_stt_model_configs()}
            valid_sizes = list(stt_configs)
            if model_size not in valid_sizes:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid model size '{model_size}'. Must be one of: {', '.join(valid_sizes)}",
                )

            whisper_model.validate_language(model_size, language)
            already_loaded = whisper_model.is_loaded() and whisper_model.model_size == model_size
            if not already_loaded and not whisper_model._is_model_cached(model_size):
                progress_model_name = stt_configs[model_size].model_name
                await trigger_model_download(models.ModelDownloadRequest(model_name=progress_model_name))

                raise HTTPException(
                    status_code=202,
                    detail={
                        "message": f"{stt_configs[model_size].display_name} is being downloaded. Please wait and try again.",
                        "model_name": progress_model_name,
                        "downloading": True,
                    },
                )

            text = await whisper_model.transcribe(tmp.name, language, model_size)

            return models.TranscriptionResponse(
                text=text,
                duration=duration,
            )

    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
