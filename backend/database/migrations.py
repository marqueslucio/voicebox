"""Add capture settings columns to older databases without changing stored data."""

import json
import logging

from sqlalchemy import inspect, text

from ..utils.capture_chords import default_push_to_talk_chord, default_toggle_to_talk_chord

logger = logging.getLogger(__name__)


def run_migrations(engine) -> None:
    inspector = inspect(engine)
    table = "capture_settings"
    if not inspector.has_table(table):
        return
    columns = {column["name"] for column in inspector.get_columns(table)}
    additions = {
        "allow_auto_paste": "BOOLEAN NOT NULL DEFAULT 1",
        "default_playback_voice_id": "VARCHAR",
        "chord_push_to_talk_keys": f"TEXT NOT NULL DEFAULT '{json.dumps(default_push_to_talk_chord())}'",
        "chord_toggle_to_talk_keys": f"TEXT NOT NULL DEFAULT '{json.dumps(default_toggle_to_talk_chord())}'",
        "hotkey_enabled": "BOOLEAN NOT NULL DEFAULT 0",
        "audio_retention_hours": "INTEGER NOT NULL DEFAULT 24",
        "history_retention_days": "INTEGER NOT NULL DEFAULT 7",
    }
    for column, definition in additions.items():
        if column not in columns:
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))
            logger.info("Added %s column to %s", column, table)
