"""PyInstaller entrypoint for the local dictation server."""

import errno
import os
import sys


class _PipeSafeStream:
    def __init__(self, stream):
        self._stream = stream

    def write(self, data):
        try:
            return self._stream.write(data)
        except OSError as exc:
            if exc.errno != errno.EPIPE:
                raise
            return len(data)

    def flush(self):
        try:
            self._stream.flush()
        except OSError as exc:
            if exc.errno != errno.EPIPE:
                raise

    def __getattr__(self, name):
        return getattr(self._stream, name)


if __name__ == "__main__":
    import multiprocessing

    multiprocessing.freeze_support()
    if "--version" in sys.argv:
        from backend import __version__

        print(f"voicebox-server {__version__}")
        sys.exit(0)
    if getattr(sys, "frozen", False):
        import lzma
        import shutil
        from pathlib import Path

        library = Path(sys._MEIPASS) / "mlx/lib/mlx.metallib"
        compressed = library.with_suffix(".metallib.xz")
        with lzma.open(compressed, "rb") as source, library.open("wb") as target:
            shutil.copyfileobj(source, target)
        compressed.unlink()
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name) or open(os.devnull, "w")
        setattr(sys, name, _PipeSafeStream(stream))
    from backend.main import run

    run()
