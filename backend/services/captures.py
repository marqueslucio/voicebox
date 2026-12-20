"""
Captures service — persists raw audio alongside its STT transcript and,
optionally, an LLM-refined version.

A capture is a single voice input event (dictation, long-form recording, or
uploaded file). Storage mirrors the generations flow: audio lives under
``data/captures/<id>.wav`` and rows live in the ``captures`` table.
"""

import asyncio
from contextlib import suppress
import json
import logging
import uuid
from pathlib import Path
from typing import Optional

from sqlalchemy.orm import Session

from .. import config
from ..database import Capture as DBCapture
from ..models import CaptureResponse, RefinementFlagsModel
from ..utils.audio import load_audio, save_audio, trim_trailing_silence
from .transcript_cleanup import collapse_repetitive_artifacts
from .retention import audio_available, remove_unshared_audio
from .transcribe import get_whisper_model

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
        audio, sr = load_audio(str(raw_path), sample_rate=24000)
        trimmed = trim_trailing_silence(audio)
        is_wav = audio_bytes[:4] in (b"RIFF", b"RF64") and audio_bytes[8:12] == b"WAVE"
        if len(trimmed) != len(audio) or not is_wav or raw_path != audio_path:
            save_audio(trimmed, str(audio_path), sr)
        return int(len(trimmed) / sr * 1000)
    finally:
        if raw_path != audio_path:
            with suppress(OSError):
                raw_path.unlink(missing_ok=True)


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
            duration_ms = await asyncio.shield(preparation)
        except asyncio.CancelledError:
            with suppress(Exception):
                await preparation
            raise

        whisper = get_whisper_model()
        resolved_stt = stt_model or whisper.model_size
        transcript = await whisper.transcribe(str(audio_path), language, resolved_stt)
        # Strip STT hallucination loops ("canste" × 100 when audio trails
        # off) from the raw transcript itself, not just inside the LLM
        # refine path — with auto-refine off the raw text is what gets
        # pasted, and a deterministic collapse must not depend on the LLM
        # being enabled.
        transcript = collapse_repetitive_artifacts(transcript)

        row = DBCapture(
            id=capture_id,
            audio_path=config.to_storage_path(audio_path),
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

    if not audio_available(row.audio_path):
        raise FileNotFoundError(f"Audio for capture {capture_id} is missing")
    resolved = config.resolve_storage_path(row.audio_path)
    if not resolved or not resolved.exists():
        raise FileNotFoundError(f"Audio for capture {capture_id} is missing")

    whisper = get_whisper_model()
    resolved_stt = stt_model or whisper.model_size
    transcript = await whisper.transcribe(str(resolved), language, resolved_stt)
    # Same deterministic loop-strip as create_capture — see comment there.
    transcript = collapse_repetitive_artifacts(transcript)

    row.transcript_raw = transcript
    row.stt_model = resolved_stt
    row.language = language
    # Refined text is stale after a fresh STT pass — force a re-refine.
    row.transcript_refined = None
    row.llm_model = None
    row.refinement_flags = None
    db.commit()
    db.refresh(row)
    return _to_response(row)
