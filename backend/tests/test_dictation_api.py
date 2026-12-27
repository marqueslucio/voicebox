"""Legacy capture settings and data remain usable in the dictation-only API."""

import io

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from backend import config
from backend.app import app
from backend.database import Capture, CaptureSettings
from backend.database import session
from backend.services import captures


def test_legacy_data_and_dictation_contract(tmp_path, monkeypatch):
    config.set_data_dir(tmp_path)
    with TestClient(app) as client:
        db = session.SessionLocal()
        db.add(CaptureSettings(id=1, auto_refine=True, stt_model="turbo", language="de"))
        db.add(Capture(id="old", audio_path="captures/old.wav", source="dictation",
                       transcript_raw="old raw", transcript_refined="old refined"))
        db.commit()
        db.close()

        class FakeSTT:
            async def transcribe(self, path, language, model):
                assert language == "de" and model == "turbo"
                return "new transcript"

        monkeypatch.setattr(captures, "get_stt_backend", lambda: FakeSTT())
        audio = io.BytesIO()
        sf.write(audio, np.ones(1600, dtype=np.float32) * 0.1, 16000, format="WAV")
        response = client.post("/captures", files={"file": ("test.wav", audio.getvalue(), "audio/wav")})
        assert response.status_code == 200, response.text
        assert response.json()["auto_refine"] is False
        assert response.json()["transcript_raw"] == "new transcript"
        assert client.get("/captures/old").json()["transcript_refined"] == "old refined"
        assert client.get("/capture/readiness").json().keys() == {"stt"}
        assert {m["model_name"] for m in client.get("/models/status").json()["models"]} == {
            "whisper-base", "whisper-small", "whisper-medium", "whisper-large", "whisper-turbo",
            "parakeet-tdt-0.6b-v3", "cohere-transcribe-2.0-nano-q4",
        }
        assert client.post("/captures/old/refine", json={}).status_code == 404
        assert client.post("/generate", json={}).status_code == 404
        db = session.SessionLocal()
        assert db.query(CaptureSettings).one().auto_refine is True
        db.close()


@pytest.mark.parametrize(("initial", "updated", "expected"), [
    (False, True, False),
    (True, False, False),
    (True, True, True),
])
def test_auto_paste_requires_permission_before_and_after_stt(tmp_path, monkeypatch, initial, updated, expected):
    config.set_data_dir(tmp_path)
    with TestClient(app) as client:
        assert client.put("/settings/captures", json={"allow_auto_paste": initial}).status_code == 200

        class FakeSTT:
            async def transcribe(self, audio, language, model):
                with session.SessionLocal() as db:
                    db.get(CaptureSettings, 1).allow_auto_paste = updated
                    db.commit()
                return "new transcript"

        monkeypatch.setattr(captures, "get_stt_backend", lambda: FakeSTT())
        audio = io.BytesIO()
        sf.write(audio, np.ones(1600, dtype=np.float32) * 0.1, 16000, format="WAV")
        response = client.post("/captures", files={"file": ("test.wav", audio.getvalue(), "audio/wav")})
        assert response.status_code == 200, response.text
        assert response.json()["allow_auto_paste"] is expected
        assert client.get("/settings/captures").json()["allow_auto_paste"] is updated


@pytest.mark.parametrize(("source", "language", "model", "raw", "expected"), [
    ("dictation", "de", "turbo", "Äh, der Zug kommt.", "Der Zug kommt."),
    ("dictation", "de-DE", "parakeet-v3", "Äh, der Zug kommt.", "Der Zug kommt."),
    ("dictation", "auto", "turbo", "Äh, ähm!", ""),
    ("dictation", "en", "turbo", "Äh, der Zug kommt.", "Äh, der Zug kommt."),
    ("recording", "de", "turbo", "Äh, der Zug kommt.", "Äh, der Zug kommt."),
    ("file", "de", "turbo", "Äh, der Zug kommt.", "Äh, der Zug kommt."),
])
def test_german_fillers_are_removed_only_from_dictation(
    tmp_path, monkeypatch, source, language, model, raw, expected,
):
    config.set_data_dir(tmp_path)

    class FakeSTT:
        async def transcribe(self, audio, resolved_language, resolved_model):
            assert resolved_language == (None if language == "auto" else language)
            assert resolved_model == model
            return raw

    monkeypatch.setattr(captures, "get_stt_backend", lambda: FakeSTT())
    audio = io.BytesIO()
    sf.write(audio, np.ones(1600, dtype=np.float32) * 0.1, 16000, format="WAV")
    with TestClient(app) as client:
        response = client.post(
            "/captures",
            files={"file": ("test.wav", audio.getvalue(), "audio/wav")},
            data={"source": source, "language": language, "stt_model": model},
        )
        assert response.status_code == 200, response.text
        assert response.json()["transcript_raw"] == expected
        capture_id = response.json()["id"]
        with session.SessionLocal() as db:
            row = db.get(Capture, capture_id)
            assert row.transcript_raw == expected
            row.transcript_raw = "old transcript"
            db.commit()

        response = client.post(
            f"/captures/{capture_id}/retranscribe", json={"language": language, "model": model},
        )
        assert response.status_code == 200, response.text
        assert response.json()["transcript_raw"] == expected
        assert client.get(f"/captures/{capture_id}").json()["transcript_raw"] == expected
