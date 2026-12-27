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
