"""Track byte progress through tqdm's shared update method."""

from contextlib import contextmanager
import threading


class HFProgressTracker:
    def __init__(self, progress_callback=None, filter_non_downloads=False):
        self.progress_callback = progress_callback
        self.filter_non_downloads = filter_non_downloads

    @contextmanager
    def patch_download(self):
        from tqdm.std import tqdm

        original = tqdm.update
        original_init = tqdm.__init__
        original_init_descriptor = tqdm.__dict__['__init__']
        lock = threading.Lock()
        sizes, downloaded = {}, {}
        extensions = ('.safetensors', '.gguf', '.npz', '.bin', '.pt', '.pth',
                      '.json', '.txt', '.py', '.msgpack', '.h5')

        def init(bar, *args, **kwargs):
            original_init(bar, *args, **kwargs)
            if bar.disable:
                bar.desc = kwargs.get('desc', '')
                bar.unit = kwargs.get('unit', 'it')

        def update(bar, n=1):
            result = original(bar, n)
            desc = getattr(bar, 'desc', '') or ''
            total = getattr(bar, 'total', 0)
            if (getattr(bar, 'unit', None) not in ('B', 'B/s', 'bytes')
                    or not total or total <= 0 or 'fetching' in desc.lower()):
                return result
            if self.filter_non_downloads and not desc.lower().endswith(extensions):
                return result
            with lock:
                sizes[desc] = total
                if getattr(bar, 'disable', False):
                    downloaded[desc] = downloaded.get(desc, getattr(bar, 'n', 0)) + n
                else:
                    downloaded[desc] = bar.n
                combined_total = sum(sizes.values())
                if combined_total >= 1_000_000 and self.progress_callback:
                    self.progress_callback(sum(downloaded.values()), combined_total, desc)
            return result

        tqdm.__init__ = init
        tqdm.update = update
        try:
            yield
        finally:
            tqdm.update = original
            tqdm.__init__ = original_init_descriptor


def create_hf_progress_callback(model_name, progress_manager):
    def callback(downloaded, total, filename=''):
        progress_manager.update_progress(
            model_name=model_name, current=downloaded, total=total,
            filename=filename or '', status='downloading',
        )
    return callback
