"""Track the current download attempt for each model."""

from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from threading import Event, RLock

from .progress import ProgressManager

_PENDING = {"downloading", "extracting"}


@dataclass
class DownloadTask:
    """Represents one download attempt."""

    model_name: str
    status: str = "downloading"
    started_at: datetime = field(default_factory=datetime.utcnow)
    error: str | None = None
    cancelled: Event = field(default_factory=Event, repr=False)


class TaskManager:
    def __init__(self):
        self._active_downloads: dict[str, DownloadTask] = {}
        self._lock = RLock()

    @contextmanager
    def publishing(self, task: DownloadTask):
        """Keep validation and progress publication atomic against cancel and retry."""
        with self._lock:
            yield (
                self._active_downloads.get(task.model_name) is task
                and task.status in _PENDING
                and not task.cancelled.is_set()
            )

    def start_download(self, model_name: str, *, only_if_present: bool = False) -> DownloadTask | None:
        """Reuse pending work so requests and loaders share its cancellation token."""
        with self._lock:
            current = self._active_downloads.get(model_name)
            if current and current.status in _PENDING:
                return current
            if current is None and only_if_present:
                return None
            task = DownloadTask(model_name)
            self._active_downloads[model_name] = task
            return task

    def complete_download(self, model_name: str, task: DownloadTask | None = None) -> None:
        with self._lock:
            current = self._active_downloads.get(model_name)
            if current is not None and (task is None or current is task):
                del self._active_downloads[model_name]

    def error_download(self, model_name: str, error: str, task: DownloadTask | None = None) -> None:
        with self._lock:
            current = self._active_downloads.get(model_name)
            if current is not None and (task is None or current is task):
                current.status = "error"
                current.error = error

    def finish_download(self, task: DownloadTask, progress: ProgressManager, *, error: str | None = None) -> bool:
        with self.publishing(task) as current_attempt:
            if not current_attempt:
                return False
            if error is None:
                progress.mark_complete(task.model_name)
                self.complete_download(task.model_name, task)
            else:
                progress.mark_error(task.model_name, error)
                self.error_download(task.model_name, error, task)
            return True

    def get_active_downloads(self) -> list[DownloadTask]:
        with self._lock:
            return list(self._active_downloads.values())

    def get_pending_downloads(self) -> list[DownloadTask]:
        with self._lock:
            return [task for task in self._active_downloads.values() if task.status in _PENDING]

    def cancel_download(self, model_name: str) -> bool:
        with self._lock:
            task = self._active_downloads.pop(model_name, None)
            if task:
                task.cancelled.set()
            return task is not None

    def clear_all(self) -> None:
        with self._lock:
            for task in self._active_downloads.values():
                task.cancelled.set()
            self._active_downloads.clear()


_task_manager = TaskManager()


def get_task_manager() -> TaskManager:
    return _task_manager
