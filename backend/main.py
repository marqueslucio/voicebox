"""Shared development and bundled server entrypoint."""


def run():
    import argparse
    import logging
    import signal
    import sys
    parser = argparse.ArgumentParser(description="voicebox backend server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data-dir")
    parser.add_argument("--parent-pid", type=int)
    parser.add_argument("--version", action="store_true")
    args = parser.parse_args()
    if args.parent_pid is not None and args.parent_pid <= 0:
        parser.error("--parent-pid must be a positive integer")
    if args.version:
        from . import __version__

        print(f"voicebox-server {__version__}")
        return

    logging.basicConfig(level=logging.INFO)
    from . import config

    if args.data_dir:
        config.set_data_dir(args.data_dir)
    # Uvicorn replays SIGTERM after draining requests.
    # A normal exit lets Python finalize multiprocessing locks.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    if args.parent_pid is not None:
        from .watchdog import start_watchdog

        start_watchdog(args.parent_pid)
    import uvicorn
    from .app import app

    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    import multiprocessing

    multiprocessing.freeze_support()
    run()
else:
    import sys

    if not getattr(sys, "frozen", False):
        from .app import app
