"""Monitor the owning Tauri process and its shutdown pipe on macOS."""

import os
import select
import signal
import sys
import threading

_disabled = threading.Event()


def disable_watchdog():
    _disabled.set()
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGHUP, signal.SIG_IGN)


def start_watchdog(parent_pid):
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGHUP, signal.SIG_IGN)

    def watch():
        stream = getattr(sys.stdin, "buffer", None)
        pending = b""
        while not _disabled.is_set():
            if stream is not None:
                try:
                    ready, _, _ = select.select([stream], [], [], 1)
                    if ready:
                        chunk = os.read(stream.fileno(), 64)
                        if not chunk:
                            stream = None
                        else:
                            pending += chunk
                            while b"\n" in pending:
                                command, pending = pending.split(b"\n", 1)
                                if command == b"keep-running":
                                    disable_watchdog()
                                    return
                                if command == b"shutdown":
                                    os.kill(os.getpid(), signal.SIGTERM)
                                    return
                except (OSError, ValueError):
                    stream = None
            elif _disabled.wait(1):
                return
            if _disabled.is_set():
                return
            try:
                os.kill(parent_pid, 0)
            except ProcessLookupError:
                os.kill(os.getpid(), signal.SIGTERM)
                return
            except PermissionError:
                pass

    threading.Thread(target=watch, daemon=True, name="parent-watchdog").start()
