"""Already imported HF tqdm bars share byte tracking and restoration."""
from concurrent.futures import ThreadPoolExecutor

import pytest
from huggingface_hub.utils.tqdm import tqdm as hf_tqdm
from tqdm.std import tqdm

from backend.utils.hf_progress import HFProgressTracker


def test_parallel_files_and_restore():
    reports = []
    original = tqdm.update
    original_init = tqdm.__dict__['__init__']
    tracker = HFProgressTracker(lambda *args: reports.append(args), True)
    with pytest.raises(RuntimeError, match='stop'):
        with tracker.patch_download():
            first = hf_tqdm(total=2_000_000, desc='a.safetensors', unit='B', disable=True)
            second = hf_tqdm(total=3_000_000, desc='b.safetensors', unit='B', disable=True)
            with ThreadPoolExecutor(2) as pool:
                list(pool.map(lambda bar: bar.update(1_000_000), (first, second)))
            assert reports[-1][:2] == (2_000_000, 5_000_000)
            first.update(500_000)
            assert reports[-1][:2] == (2_500_000, 5_000_000)
            first.close()
            second.close()
            raise RuntimeError('stop')
    assert tqdm.update is original
    assert tqdm.__dict__['__init__'] is original_init


@pytest.mark.asyncio
async def test_terminal_survives_full_queue():
    import asyncio
    import json
    from backend.utils.progress import ProgressManager

    manager = ProgressManager()
    manager.update_progress('model', 0, 100)
    stream = manager.subscribe('model')
    await anext(stream)
    for value in range(20):
        manager.update_progress('model', value, 100)
    manager.mark_complete('model')
    await asyncio.sleep(0)
    async with asyncio.timeout(3):
        events = [json.loads(event[6:]) async for event in stream]
    assert events[-1]['status'] == 'complete'


@pytest.mark.asyncio
async def test_thread_error_delivery():
    import asyncio
    import json
    from backend.utils.progress import ProgressManager

    manager = ProgressManager()
    manager.update_progress('model', 0, 100)
    stream = manager.subscribe('model')
    await anext(stream)
    await asyncio.to_thread(manager.mark_error, 'model', 'failed')
    event = json.loads((await anext(stream))[6:])
    assert event['status'] == 'error' and event['error'] == 'failed'
    await stream.aclose()


@pytest.mark.parametrize("retry", [False, True])
def test_cancel_during_tracker_entry_cannot_republish_progress(monkeypatch, retry):
    import asyncio
    from contextlib import contextmanager

    from backend.backends import base
    from backend.routes import tasks as task_routes
    from backend.utils.progress import ProgressManager
    from backend.utils.tasks import TaskManager

    manager, progress = TaskManager(), ProgressManager()
    name = "whisper-base"
    original = manager.start_download(name)
    progress.update_progress(name, 0, 100, "original")
    replacement = None

    @contextmanager
    def tracker(_):
        nonlocal replacement
        manager.cancel_download(name)
        progress.reset(name)
        if retry:
            replacement = manager.start_download(name)
            progress.update_progress(name, 0, 100, "retry")
        yield

    for module in (base, task_routes):
        monkeypatch.setattr(module, "get_task_manager", lambda: manager)
        monkeypatch.setattr(module, "get_progress_manager", lambda: progress)
    monkeypatch.setattr(base.HFProgressTracker, "patch_download", tracker)

    with pytest.raises(base.DownloadCancelled), base.model_load_progress(name, False, download_task=original):
        pytest.fail("Cancelled downloader reached the engine")
    downloads = asyncio.run(task_routes.get_active_tasks()).downloads
    if retry:
        assert manager.get_pending_downloads() == [replacement]
        assert [download.filename for download in downloads] == ["retry"]
    else:
        assert progress.get_progress(name) is None
        assert downloads == []


@pytest.mark.asyncio
async def test_successful_cached_load_clears_previous_download_error(monkeypatch):
    from backend import backends
    from backend.backends import base
    from backend.routes import models, tasks
    from backend.utils.progress import ProgressManager
    from backend.utils.tasks import TaskManager

    manager, progress = TaskManager(), ProgressManager()
    name = "whisper-base"
    for module in (base, models, tasks):
        monkeypatch.setattr(module, "get_task_manager", lambda: manager)
        monkeypatch.setattr(module, "get_progress_manager", lambda: progress)
    monkeypatch.setattr(backends, "check_model_cached", lambda config: True)
    monkeypatch.setattr(backends, "check_model_loaded", lambda config: config.model_name == name)

    previous = manager.start_download(name)
    assert manager.finish_download(previous, progress, error="transient load failure")
    assert (await tasks.get_active_tasks()).downloads[0].status == "error"

    with base.model_load_progress(name, True):
        assert manager.get_pending_downloads()[0] is not previous
        [download] = (await tasks.get_active_tasks()).downloads
        assert download.status == "downloading" and download.error is None
    assert (await tasks.get_active_tasks()).downloads == []
    status = next(entry for entry in (await models.get_model_status()).models if entry.model_name == name)
    assert status.loaded and status.error is None
    assert progress.get_progress(name)["status"] == "complete"
    assert "error" not in progress.get_progress(name)

    with base.model_load_progress(name, True):
        assert manager.get_pending_downloads() == []
