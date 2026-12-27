"""Data directory and model cache overrides for the local server."""

import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)

_custom_models_dir = os.environ.get("VOICEBOX_MODELS_DIR")
if _custom_models_dir:
    os.environ["HF_HUB_CACHE"] = _custom_models_dir
    logger.info("Model download path set to: %s", _custom_models_dir)

_data_dir = Path("data").resolve()


def set_data_dir(path: str | Path):
    global _data_dir
    _data_dir = Path(path).resolve()
    _data_dir.mkdir(parents=True, exist_ok=True)
    logger.info("Data directory set to: %s", _data_dir)


def get_data_dir() -> Path:
    return _data_dir


def get_db_path() -> Path:
    return _data_dir / "voicebox.db"


def get_captures_dir() -> Path:
    path = _data_dir / "captures"
    path.mkdir(parents=True, exist_ok=True)
    return path
