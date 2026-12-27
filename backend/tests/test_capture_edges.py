import asyncio
import io
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

import numpy as np
import pytest
import soundfile as sf
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import config
from backend.database import get_db
from backend.routes import captures as routes
from backend.services import captures


@pytest.fixture
def environment(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "_data_dir", tmp_path)
    db = MagicMock()
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[get_db] = lambda: db
    saved = SimpleNamespace(stt_model="base", language="de", allow_auto_paste=False)
    monkeypatch.setattr(routes.settings_service, "get_capture_settings", lambda db: saved)
    monkeypatch.setattr("backend.services.settings.get_capture_settings", lambda db: saved)
    async def recognize(*args):
        return "transcript"
    monkeypatch.setattr(captures, "get_stt_backend", lambda: SimpleNamespace(model_size="base", transcribe=recognize))
    return tmp_path, db, TestClient(app)


def test_invalid_audio_leaves_no_files(environment):
    directory, db, _ = environment
    with pytest.raises(ValueError):
        asyncio.run(captures.create_capture(
            audio_bytes=b"invalid audio", filename="bad.wav", source="file",
            language=None, stt_model="base", db=db,
        ))
    assert list((directory / "captures").iterdir()) == []
    db.commit.assert_not_called()


def test_untrimmed_wav_remains_byte_identical(tmp_path, monkeypatch):
    data = io.BytesIO()
    sf.write(data, np.ones(2400, dtype=np.float32) * 0.2, 24000, format="WAV")
    original = data.getvalue()
    path = tmp_path / "capture.wav"
    monkeypatch.setattr(captures, "trim_trailing_silence", lambda audio: audio)
    captures._prepare_audio(original, path, path)
    assert path.read_bytes() == original


def capture_row(audio_path):
    return SimpleNamespace(
        id="capture", audio_path=audio_path, source="file", language="de",
        duration_ms=100, transcript_raw="old", transcript_refined=None,
        stt_model="base", llm_model=None, refinement_flags=None,
        created_at=datetime.now(timezone.utc),
    )


def test_auto_retranscribe_clears_language(environment):
    directory, db, client = environment
    folder = directory / "captures"
    folder.mkdir()
    path = folder / "capture.wav"
    path.write_bytes(b"audio")
    row = capture_row(str(path.relative_to(directory)))
    db.query.return_value.filter.return_value.first.return_value = row
    response = client.post("/captures/capture/retranscribe", json={"language": "auto"})
    assert response.status_code == 200
    assert row.language is None


def test_get_and_retranscribe_refuse_symlink(environment):
    directory, db, client = environment
    folder = directory / "captures"
    folder.mkdir()
    target = directory / "outside.wav"
    target.write_bytes(b"private")
    link = folder / "capture.wav"
    link.symlink_to(target)
    db.query.return_value.filter.return_value.first.return_value = capture_row("captures/capture.wav")
    assert client.get("/captures/capture/audio").status_code == 404
    assert client.post("/captures/capture/retranscribe", json={}).status_code == 410


def test_absolute_legacy_audio_uses_validated_capture_path(tmp_path, monkeypatch):
    from backend.services.retention import available_audio_path

    data_dir = tmp_path / "data" / "voicebox"
    monkeypatch.setattr(config, "_data_dir", data_dir)
    path = data_dir / "captures" / "one.wav"
    path.parent.mkdir(parents=True)
    path.touch()
    wrong = data_dir / "voicebox" / "captures" / "one.wav"
    wrong.parent.mkdir(parents=True)
    wrong.touch()
    assert available_audio_path(str(path)) == path


def test_inference_uses_original_wav_or_written_pcm_samples(tmp_path, monkeypatch):
    from backend.utils.audio import load_audio

    input_wav = tmp_path / "original.wav"
    stored = tmp_path / "capture.wav"
    samples = np.linspace(-1.25, 1.25, 4800, dtype=np.float32)
    sf.write(input_wav, samples, 48000, subtype="FLOAT")
    original, _ = load_audio(str(input_wav), 16000)
    audio_bytes = input_wav.read_bytes()

    monkeypatch.setattr(captures, "trim_trailing_silence", lambda audio: audio)
    duration, audio = captures._prepare_audio(audio_bytes, stored, stored)
    assert duration == 100
    assert stored.read_bytes() == audio_bytes
    np.testing.assert_array_equal(audio, original)

    monkeypatch.setattr(captures, "trim_trailing_silence", lambda audio: audio[:-500])
    duration, path = captures._prepare_audio(audio_bytes, stored, stored)
    written, rate = sf.read(stored)
    assert duration == int(len(written) / rate * 1000)
    assert path == str(stored)
    assert sf.info(stored).subtype == "PCM_16" and np.max(np.abs(written)) <= 1
