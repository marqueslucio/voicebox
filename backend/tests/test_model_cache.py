"""Current-snapshot cache readiness without network access."""
import json
from types import SimpleNamespace

import pytest
from huggingface_hub import constants

from backend.backends.base import cached_whisper_path


@pytest.fixture
def snapshot(tmp_path, monkeypatch):
    monkeypatch.setattr(constants, 'HF_HUB_CACHE', str(tmp_path))
    repo = tmp_path / 'models--openai--whisper-base'
    (repo / 'refs').mkdir(parents=True)
    (repo / 'refs/main').write_text('a' * 40)
    path = repo / 'snapshots' / ('a' * 40)
    path.mkdir(parents=True)
    return path


def complete(path):
    for name in ('config.json', 'preprocessor_config.json', 'tokenizer.json', 'model.safetensors'):
        (path / name).write_text('{}')


def test_missing_bin_broken_and_complete(snapshot):
    assert cached_whisper_path('openai/whisper-base') is None
    complete(snapshot)
    (snapshot / 'model.safetensors').unlink()
    (snapshot / 'pytorch_model.bin').write_bytes(b'weights')
    assert cached_whisper_path('openai/whisper-base') is None
    (snapshot / 'model.safetensors').symlink_to(snapshot / 'missing')
    assert cached_whisper_path('openai/whisper-base') is None
    (snapshot / 'model.safetensors').unlink()
    (snapshot / 'model.safetensors').write_bytes(b'weights')
    assert cached_whisper_path('openai/whisper-base') == snapshot
    (snapshot / 'preprocessor_config.json').unlink()
    assert cached_whisper_path('openai/whisper-base') is None


def test_partial_and_invalid_shards(snapshot):
    complete(snapshot)
    index = snapshot / 'model.safetensors.index.json'
    index.write_text(json.dumps({'weight_map': {'a': 'part1.safetensors', 'b': 'part2.safetensors'}}))
    (snapshot / 'part1.safetensors').write_bytes(b'one')
    assert cached_whisper_path('openai/whisper-base') is None
    (snapshot / 'part2.safetensors').write_bytes(b'two')
    assert cached_whisper_path('openai/whisper-base') == snapshot
    for invalid in ('{', '[]', '{"weight_map": []}'):
        index.write_text(invalid)
        assert cached_whisper_path('openai/whisper-base') is None


@pytest.mark.asyncio
async def test_status_errors_and_pending(monkeypatch):
    from backend import backends
    from backend.routes import models
    from backend.utils.tasks import TaskManager

    manager = TaskManager()
    manager.start_download('whisper-base')
    manager.error_download('whisper-base', 'failed')
    manager.start_download('whisper-small')
    monkeypatch.setattr(models, 'get_task_manager', lambda: manager)
    monkeypatch.setattr(backends, 'check_model_cached', lambda config: True)
    monkeypatch.setattr(backends, 'check_model_loaded', lambda config: False)
    statuses = {entry.model_name: entry for entry in (await models.get_model_status()).models}
    assert statuses['whisper-base'].error == 'failed'
    assert statuses['whisper-base'].downloaded and not statuses['whisper-base'].downloading
    assert statuses['whisper-small'].downloading and not statuses['whisper-small'].downloaded
    assert statuses['whisper-small'].error is None
