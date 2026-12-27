"""Persist capture audio and transcripts in local storage."""

import asyncio
from contextlib import suppress
import json
import logging
import uuid
from pathlib import Path
from typing import Optional

from sqlalchemy.orm import Session

from .. import config
from ..backends import get_stt_backend
from ..database import Capture as DBCapture
from ..models import CaptureResponse, RefinementFlagsModel
from ..utils.audio import STT_SAMPLE_RATE, load_audio, resample, save_audio, trim_trailing_silence
from .transcript_cleanup import collapse_repetitive_artifacts, remove_german_fillers
from .retention import audio_available, available_audio_path, remove_unshared_audio

logger = logging.getLogger(__name__)


VALID_SOURCES = {"dictation", "recording", "file"}


def _to_response(row: DBCapture) -> CaptureResponse:
    flags_model: Optional[RefinementFlagsModel] = None
    if row.refinement_flags:
        try:
            flags_model = RefinementFlagsModel(**json.loads(row.refinement_flags))
        except (ValueError, TypeError):
            flags_model = None

    return CaptureResponse(
        id=row.id,
        audio_path=row.audio_path,
        audio_available=audio_available(row.audio_path),
        source=row.source,
        language=row.language,
        duration_ms=row.duration_ms,
        transcript_raw=row.transcript_raw or "",
        transcript_refined=row.transcript_refined,
        stt_model=row.stt_model,
        llm_model=row.llm_model,
        refinement_flags=flags_model,
        created_at=row.created_at,
    )


def _prepare_audio(audio_bytes, raw_path, audio_path):
    try:
        raw_path.write_bytes(audio_bytes)
        original, rate = load_audio(str(raw_path), None)
        audio = resample(original, rate, 24000)
        trimmed = trim_trailing_silence(audio)
        is_wav = audio_bytes[:4] in (b"RIFF", b"RF64") and audio_bytes[8:12] == b"WAVE"
        duration_ms = int(len(trimmed) / 24000 * 1000)
        if len(trimmed) != len(audio) or not is_wav or raw_path != audio_path:
            save_audio(trimmed, str(audio_path), 24000)
            # Inference here must see the stored PCM samples, including clipping.
            return duration_ms, str(audio_path)
        return duration_ms, resample(original, rate, STT_SAMPLE_RATE)
    finally:
        if raw_path != audio_path:
            with suppress(OSError):
                raw_path.unlink(missing_ok=True)


async def _transcribe(audio, language, stt_model, *, source):
    backend = get_stt_backend()
    model = stt_model or backend.model_size
    text = await backend.transcribe(audio, language, model)
    text = collapse_repetitive_artifacts(text)
    if source == "dictation" and (language is None or language.lower() in {"auto", "de", "de-de"}):
        text = remove_german_fillers(text)
    return model, text


async def create_capture(
    *,
    audio_bytes: bytes,
    filename: str,
    source: str,
    language: Optional[str],
    stt_model: Optional[str],
    db: Session,
) -> CaptureResponse:
    """Persist raw audio, run STT, store the row."""
    if source not in VALID_SOURCES:
        raise ValueError(f"Invalid source '{source}'. Must be one of {sorted(VALID_SOURCES)}")

    capture_id = str(uuid.uuid4())
    suffix = Path(filename).suffix.lower() or ".wav"
    if suffix not in (".wav", ".mp3", ".m4a", ".flac", ".ogg", ".webm"):
        suffix = ".wav"

    captures_dir = config.get_captures_dir()
    if captures_dir.is_symlink():
        raise ValueError("Captures directory must not be a symlink")
    raw_path = captures_dir / f"{capture_id}{suffix}"
    audio_path = captures_dir / f"{capture_id}.wav"

    try:
        preparation = asyncio.create_task(asyncio.to_thread(_prepare_audio, audio_bytes, raw_path, audio_path))
        try:
            duration_ms, audio = await asyncio.shield(preparation)
        except asyncio.CancelledError:
            with suppress(Exception):
                await preparation
            raise

        resolved_stt, transcript = await _transcribe(audio, language, stt_model, source=source)

        row = DBCapture(
            id=capture_id,
            audio_path=str(audio_path.relative_to(config.get_data_dir())),
            source=source,
            language=language,
            duration_ms=duration_ms,
            transcript_raw=transcript,
            stt_model=resolved_stt,
        )
        db.add(row)
        db.commit()
    except (Exception, asyncio.CancelledError):
        for path in (raw_path, audio_path):
            with suppress(OSError):
                path.unlink(missing_ok=True)
        raise

    db.refresh(row)
    return _to_response(row)


def list_captures(db: Session, limit: int = 50, offset: int = 0) -> tuple[list[CaptureResponse], int]:
    total = db.query(DBCapture).count()
    rows = (
        db.query(DBCapture)
        .order_by(DBCapture.created_at.desc(), DBCapture.id.desc())
        .limit(limit)
        .offset(offset)
        .all()
    )
    return [_to_response(r) for r in rows], total


def get_capture(capture_id: str, db: Session) -> Optional[CaptureResponse]:
    row = db.query(DBCapture).filter(DBCapture.id == capture_id).first()
    return _to_response(row) if row else None


def delete_capture(capture_id: str, db: Session) -> bool:
    row = db.query(DBCapture).filter(DBCapture.id == capture_id).first()
    if not row:
        return False

    remove_unshared_audio(row, db)

    db.delete(row)
    db.commit()
    return True


async def retranscribe_capture(
    capture_id: str,
    stt_model: Optional[str],
    language: Optional[str],
    db: Session,
) -> Optional[CaptureResponse]:
    row = db.query(DBCapture).filter(DBCapture.id == capture_id).first()
    if not row:
        return None

    resolved = available_audio_path(row.audio_path)
    if resolved is None:
        raise FileNotFoundError(f"Audio for capture {capture_id} is missing")

    resolved_stt, transcript = await _transcribe(str(resolved), language, stt_model, source=row.source)

    row.transcript_raw = transcript
    row.stt_model = resolved_stt
    row.language = language
    # Old refinement metadata belongs to the previous transcript.
    row.transcript_refined = None
    row.llm_model = None
    row.refinement_flags = None
    db.commit()
    db.refresh(row)
    return _to_response(row)
