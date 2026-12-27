"""
Shared cache and download-progress utilities for speech recognition.
"""

import logging
import json
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import Optional


from ..utils.progress import get_progress_manager
from ..utils.hf_progress import HFProgressTracker, create_hf_progress_callback
from ..utils.tasks import get_task_manager

logger = logging.getLogger(__name__)


def cached_whisper_path(hf_repo: str) -> Path | None:
    from huggingface_hub import try_to_load_from_cache

    try:
        cached = try_to_load_from_cache(hf_repo, "config.json", revision="main")
        if not isinstance(cached, str):
            return None
        snapshot = Path(cached).parent

        def present(name):
            path = snapshot / name
            return path.is_file() and path.stat().st_size > 0

        if not all(present(name) for name in ("config.json", "preprocessor_config.json")):
            return None
        if not (present("tokenizer.json") or (present("merges.txt") and present("vocab.json"))):
            return None
        index = snapshot / "model.safetensors.index.json"
        if index.exists():
            data = json.loads(index.read_text())
            weight_map = data.get("weight_map") if isinstance(data, dict) else None
            if not isinstance(weight_map, dict) or not weight_map:
                return None
            for name in weight_map.values():
                if (not isinstance(name, str) or Path(name).name != name
                        or not name.endswith(".safetensors") or not present(name)):
                    return None
        elif not any(present(path.name) for ext in ("*.safetensors", "*.npz")
                     for path in snapshot.glob(ext)):
            return None
        return snapshot
    except (OSError, ValueError):
        return None


def is_model_cached(hf_repo: str) -> bool:
    return cached_whisper_path(hf_repo) is not None


class DownloadCancelled(RuntimeError):
    """A transfer was explicitly cancelled by its user."""


@contextmanager
def model_load_progress(
    model_name: str,
    is_cached: bool,
    filter_non_downloads: Optional[bool] = None,
    download_task=None,
):
    """Track model download progress and yield a cancellation checker."""
    if filter_non_downloads is None:
        filter_non_downloads = is_cached

    progress_manager = get_progress_manager()
    task_manager = get_task_manager()

    if download_task is None and (not is_cached or task_manager.is_download_active(model_name)):
        download_task = task_manager.start_download(model_name)

    def check_cancelled():
        if download_task is not None and download_task.cancelled.is_set():
            raise DownloadCancelled("Model download cancelled")

    check_cancelled()
    report_progress = create_hf_progress_callback(model_name, progress_manager)

    def progress_callback(current, total, filename=""):
        check_cancelled()
        report_progress(current, total, filename)

    tracker = HFProgressTracker(progress_callback, filter_non_downloads=filter_non_downloads)

    with tracker.patch_download() if not is_cached else nullcontext():
        if not is_cached:
            progress_manager.update_progress(
                model_name=model_name, current=0, total=0,
                filename="Connecting to HuggingFace...", status="downloading",
            )
        try:
            check_cancelled()
            yield check_cancelled
            check_cancelled()
        except DownloadCancelled:
            raise
        except Exception as e:
            check_cancelled()
            progress_manager.mark_error(model_name, str(e))
            task_manager.error_download(model_name, str(e), download_task)
            raise
        else:
            if not is_cached or download_task is not None:
                progress_manager.mark_complete(model_name)
                task_manager.complete_download(model_name, download_task)
