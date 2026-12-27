"""Offline checks for Cohere's API integration, file integrity and native ownership."""

import asyncio
import hashlib
import io
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from backend import backends, config
from backend.app import app
from backend.backends import cohere_backend as cohere
from backend.backends.base import DownloadCancelled
from backend.backends.stt_backend import STTBackendRouter
from backend.utils.tasks import TaskManager


@pytest.fixture
def native(monkeypatch, tmp_path):
    """Provide a pinned cache file and substitute native model and session handles."""
    weights = tmp_path / "weights.gguf"
    payload = b"fixture weights"
    weights.write_bytes(payload)
    monkeypatch.setattr(cohere, "MODEL_BYTES", len(payload))
    monkeypatch.setattr(cohere, "MODEL_SHA256", hashlib.sha256(payload).hexdigest())
    lookup = Mock(return_value=str(weights))
    monkeypatch.setattr("huggingface_hub.try_to_load_from_cache", lookup)
    session = MagicMock()
    session.__enter__.return_value = session
    session.run.return_value = SimpleNamespace(text=" Probetext ")
    model = Mock()
    model.session.return_value = session
    factory = Mock(return_value=model)
    monkeypatch.setitem(sys.modules, "transcribe_cpp", SimpleNamespace(Model=factory))
    return SimpleNamespace(weights=weights, lookup=lookup, session=session, model=model, factory=factory)


def test_cohere_dictation_api_uses_selected_model(monkeypatch, tmp_path, native):
    native.session.run.return_value.text = " Probetext, äh. "
    monkeypatch.setattr(backends, "_stt_backend", STTBackendRouter())
    config.set_data_dir(tmp_path)
    file = io.BytesIO()
    sf.write(file, np.full(3200, 0.1, dtype=np.float32), 32000, format="WAV")
    audio = {"file": ("sample.wav", file.getvalue(), "audio/wav")}

    with TestClient(app) as client:
        assert client.get("/settings/captures").json()["stt_model"] == "turbo"
        applied = client.put("/settings/captures", json={"stt_model": cohere.MODEL_SIZE, "language": "de"})
        assert applied.status_code == 200
        rejected = client.put("/settings/captures", json={"language": "ru"})
        assert rejected.status_code == 400
        assert client.get("/settings/captures").json()["language"] == "de"

        ready = client.get("/capture/readiness").json()["stt"]
        assert ready["ready"] and ready["model_name"] == cohere.MODEL_NAME and ready["size"] == cohere.MODEL_SIZE
        native.lookup.assert_called_with(cohere.HF_REPO, cohere.MODEL_FILENAME, revision=cohere.MODEL_REVISION)
        assert client.post("/transcribe", files=audio, data={"language": "ru"}).status_code == 400
        capture = client.post("/captures", files=audio, data={"source": "dictation"})
        assert capture.status_code == 200, capture.text
        assert capture.json()["stt_model"] == cohere.MODEL_SIZE
        assert capture.json()["transcript_raw"] == "Probetext."
        response = client.post("/transcribe", files=audio, data={"language": "auto"})
        assert response.status_code == 200, response.text
        assert response.json() == {"text": "Probetext, äh.", "duration": 0.1}
        languages = []
        for args, kwargs in native.session.run.call_args_list:
            pcm, = args
            assert pcm.shape == (1600,) and pcm.dtype == np.float32 and pcm.flags.c_contiguous
            assert kwargs["transcript_style"] == "verbatim"
            languages.append(kwargs["language"])
        assert languages == ["de", None]
        native.factory.assert_called_once_with(native.weights)
        assert native.session.__exit__.call_count == 2

        capture_id = capture.json()["id"]
        retry = client.post(f"/captures/{capture_id}/retranscribe", json={"model": cohere.MODEL_SIZE, "language": "de-DE"})
        assert retry.status_code == 200, retry.text
        assert retry.json()["transcript_raw"] == "Probetext."
        assert native.session.run.call_args.kwargs["language"] == "de"

        statuses = client.get("/models/status").json()["models"]
        status = next(item for item in statuses if item["model_name"] == cohere.MODEL_NAME)
        assert status["downloaded"] and status["loaded"]
        unloaded = client.post(f"/models/{cohere.MODEL_NAME}/unload")
        assert unloaded.status_code == 200
        native.model.close.assert_called_once()


def test_missing_weights_tell_dictation_to_download_in_settings(monkeypatch, tmp_path, native):
    monkeypatch.setattr(backends, "_stt_backend", STTBackendRouter())
    native.lookup.return_value = None
    download = Mock()
    monkeypatch.setattr("huggingface_hub.hf_hub_download", download)
    config.set_data_dir(tmp_path)
    file = io.BytesIO()
    sf.write(file, np.full(1600, 0.1, dtype=np.float32), 16000, format="WAV")
    audio = {"file": ("sample.wav", file.getvalue(), "audio/wav")}

    with TestClient(app) as client:
        response = client.put("/settings/captures", json={"stt_model": cohere.MODEL_SIZE})
        assert response.status_code == 200
        assert not client.get("/capture/readiness").json()["stt"]["ready"]
        response = client.post("/captures", files=audio)
        assert response.status_code == 400
        assert "Download this model in Settings" in response.json()["detail"]
        assert client.get("/captures").json()["items"] == []
    download.assert_not_called()
    native.factory.assert_not_called()


def test_explicit_download_replaces_a_short_snapshot(monkeypatch, native):
    manager = TaskManager()
    task = manager.start_download(cohere.MODEL_NAME)
    monkeypatch.setattr("backend.backends.base.get_task_manager", lambda: manager)
    repaired = native.weights.with_name("repaired.gguf")
    repaired.write_bytes(native.weights.read_bytes())
    native.weights.write_bytes(b"short")
    download = Mock(return_value=str(repaired))
    monkeypatch.setattr("huggingface_hub.hf_hub_download", download)

    backend = cohere.CohereSTTBackend()
    assert backend._cached_path() is None
    backend.load_model(task)
    download.assert_called_once_with(
        cohere.HF_REPO, cohere.MODEL_FILENAME, revision=cohere.MODEL_REVISION, token=False, force_download=True,
    )
    native.factory.assert_called_once_with(repaired)
    assert native.weights.read_bytes() == b"short"


def test_corrupt_file_never_reaches_native_model(native):
    native.weights.write_bytes(b"z" * cohere.MODEL_BYTES)
    backend = cohere.CohereSTTBackend()
    with pytest.raises(ValueError, match="incomplete or corrupt"):
        backend.load_model()
    native.factory.assert_not_called()
    assert not backend.is_loaded()


def test_native_inference_failure_releases_session_and_model(native):
    native.session.run.side_effect = RuntimeError("native inference aborted")
    router = STTBackendRouter()
    with pytest.raises(RuntimeError, match="native inference aborted"):
        asyncio.run(router.transcribe(np.ones(1600, dtype=np.float32), None, cohere.MODEL_SIZE))
    native.session.__exit__.assert_called_once()
    native.model.close.assert_called_once()
    assert not router.is_loaded()


def test_cancel_after_native_constructor_releases_model(monkeypatch, native):
    manager = TaskManager()
    task = manager.start_download(cohere.MODEL_NAME)
    monkeypatch.setattr("backend.backends.base.get_task_manager", lambda: manager)

    def construct(path):
        manager.cancel_download(cohere.MODEL_NAME)
        return native.model

    native.factory.side_effect = construct
    backend = cohere.CohereSTTBackend()
    with pytest.raises(DownloadCancelled):
        backend.load_model(task)
    native.model.close.assert_called_once()
    assert not backend.is_loaded()


def test_transfer_cancels_from_progress_callback(monkeypatch, native):
    from huggingface_hub import constants
    from tqdm.std import tqdm

    manager = TaskManager()
    task = manager.start_download(cohere.MODEL_NAME)
    native.lookup.return_value = None
    monkeypatch.setattr("backend.backends.base.get_task_manager", lambda: manager)
    monkeypatch.setattr(constants, "HF_HUB_DISABLE_XET", False, raising=False)

    def download(repo_id, filename, *, revision, token, force_download):
        assert not force_download
        assert (repo_id, filename, revision, token) == (cohere.HF_REPO, cohere.MODEL_FILENAME, cohere.MODEL_REVISION, False)
        assert constants.HF_HUB_DISABLE_XET
        with tqdm(total=2_000_000, unit="B", disable=True) as progress:
            progress.update(100_000)
            manager.cancel_download(cohere.MODEL_NAME)
            progress.update(100_000)
            pytest.fail("Cancelled transfer must stop at the next chunk")

    monkeypatch.setattr("huggingface_hub.hf_hub_download", download)
    backend = cohere.CohereSTTBackend()
    with pytest.raises(DownloadCancelled):
        backend.load_model(task)
    assert not constants.HF_HUB_DISABLE_XET
    native.factory.assert_not_called()
    assert not backend.is_loaded()
