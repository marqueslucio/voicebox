"""Read and update the singleton capture settings stored in SQLite."""

from typing import Any

from sqlalchemy.orm import Session

from ..backends.cohere_backend import MODEL_SIZE as COHERE_MODEL_SIZE
from ..backends.cohere_backend import CohereSTTBackend
from ..database import CaptureSettings as DBCaptureSettings


def get_capture_settings(db: Session) -> DBCaptureSettings:
    row = db.query(DBCaptureSettings).filter(DBCaptureSettings.id == 1).first()
    if row is None:
        row = DBCaptureSettings(id=1)
        db.add(row)
        db.commit()
        db.refresh(row)
    return row


def update_capture_settings(db: Session, patch: dict[str, Any]) -> DBCaptureSettings:
    row = get_capture_settings(db)
    if "stt_model" in patch or "language" in patch:
        model = patch.get("stt_model") or row.stt_model
        language = patch.get("language")
        if model == COHERE_MODEL_SIZE:
            CohereSTTBackend.validate_language(row.language if language is None else language)
    for key, value in patch.items():
        column = DBCaptureSettings.__table__.columns.get(key)
        if column is not None and (value is not None or column.nullable):
            setattr(row, key, value)
    db.commit()
    db.refresh(row)
    return row


def resolve_transcription_settings(model, language, db, *, saved=None):
    if saved is None:
        saved = get_capture_settings(db)
    language = saved.language if language is None else language
    return model or saved.stt_model, None if language == "auto" else language
