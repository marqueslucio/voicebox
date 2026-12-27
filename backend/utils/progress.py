"""Thread-safe download state and per-listener SSE delivery."""

import asyncio
import json
import threading
import time
from datetime import datetime


class ProgressManager:
    THROTTLE_INTERVAL_SECONDS = 0.5
    THROTTLE_PROGRESS_DELTA = 1.0

    def __init__(self):
        self._lock = threading.Lock()
        self._progress = {}
        self._listeners = {}
        self._throttle = {}

    @staticmethod
    def _enqueue(queue, data):
        if queue.full():
            queue.get_nowait()
        queue.put_nowait(data)

    def _publish(self, data):
        name = data['model_name']
        with self._lock:
            previous = self._progress.get(name, {})
            self._progress[name] = data.copy()
            now = time.monotonic()
            last_time, last_pct = self._throttle.get(name, (0, -100))
            notify = (data['status'] in ('complete', 'error')
                      or previous.get('status') != data['status']
                      or now-last_time >= self.THROTTLE_INTERVAL_SECONDS
                      or abs(data['progress']-last_pct) >= self.THROTTLE_PROGRESS_DELTA)
            if not notify:
                return
            self._throttle[name] = (now, data['progress'])
            listeners = list(self._listeners.get(name, []))
        for loop, queue in listeners:
            try:
                loop.call_soon_threadsafe(self._enqueue, queue, data.copy())
            except RuntimeError:
                pass

    def update_progress(self, model_name, current, total, filename=None, status='downloading'):
        self._publish(dict(model_name=model_name, current=current, total=total,
                           progress=min(100.0, max(0.0, current/total*100)) if total > 0 else 0,
                           filename=filename, status=status, timestamp=datetime.now().isoformat()))

    def get_progress(self, model_name):
        with self._lock:
            data = self._progress.get(model_name)
            return data.copy() if data else None

    def get_all_active(self):
        with self._lock:
            return [data.copy() for data in self._progress.values()
                    if data['status'] in ('downloading', 'extracting')]

    def reset(self, model_name=None):
        with self._lock:
            removed = bool(self._progress) if model_name is None else model_name in self._progress
            if model_name is None:
                self._progress.clear()
                self._throttle.clear()
            else:
                self._progress.pop(model_name, None)
                self._throttle.pop(model_name, None)
            return removed

    async def subscribe(self, model_name):
        listener = (asyncio.get_running_loop(), asyncio.Queue(maxsize=10))
        with self._lock:
            self._listeners.setdefault(model_name, []).append(listener)
            initial = self._progress.get(model_name, {}).copy()
        try:
            if initial.get('status') in ('downloading', 'extracting'):
                yield f"data: {json.dumps(initial)}\n\n"
            while True:
                try:
                    data = await asyncio.wait_for(listener[1].get(), timeout=1)
                except asyncio.TimeoutError:
                    yield ': heartbeat\n\n'
                    continue
                yield f"data: {json.dumps(data)}\n\n"
                if data['status'] in ('complete', 'error'):
                    return
        finally:
            with self._lock:
                self._listeners[model_name].remove(listener)
                if not self._listeners[model_name]:
                    del self._listeners[model_name]

    def mark_complete(self, model_name):
        data = self.get_progress(model_name)
        if data:
            data.update(status='complete', progress=100.0)
            self._publish(data)

    def mark_error(self, model_name, error):
        data = self.get_progress(model_name) or dict(
            model_name=model_name, current=0, total=0, progress=0,
            filename=None, timestamp=datetime.now().isoformat())
        data.update(status='error', error=error)
        self._publish(data)


_progress_manager = None


def get_progress_manager():
    global _progress_manager
    if _progress_manager is None:
        _progress_manager = ProgressManager()
    return _progress_manager
