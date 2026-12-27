"""Health and infrastructure endpoints."""

import asyncio
import os
import shutil
import signal
import tempfile
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

from .. import config, models
from ..backends import get_stt_backend
from ..utils.platform_detect import get_backend_type

router = APIRouter()
_frontend_index = Path(__file__).resolve().parents[2] / "frontend/index.html"

@router.get("/")
async def root():
    from .. import __version__

    if _frontend_index.is_file():
        return FileResponse(_frontend_index, media_type="text/html")
    return {"message": "voicebox API", "version": __version__}


@router.post("/shutdown")
async def shutdown():
    """Gracefully shutdown the server."""

    asyncio.get_running_loop().call_later(0.1, os.kill, os.getpid(), signal.SIGTERM)
    return {"message": "Shutting down..."}


@router.post("/watchdog/disable")
async def watchdog_disable():
    """Disable the parent process watchdog so the server keeps running."""
    from ..watchdog import disable_watchdog

    disable_watchdog()
    return {"message": "Watchdog disabled"}


@router.get("/health", response_model=models.HealthResponse)
async def health():
    backend = get_stt_backend()
    loaded = backend.is_loaded()
    backend_type = get_backend_type()
    return models.HealthResponse(
        status="healthy",
        model_loaded=loaded,
        model_size=backend.model_size if loaded else None,
        gpu_available=backend_type == "mlx",
        gpu_type="Metal (Apple Silicon via MLX)" if backend_type == "mlx" else None,
        backend_type=backend_type,
        backend_variant="mlx" if backend_type == "mlx" else "cpu",
    )


def _check_directory(path: Path) -> models.DirectoryCheck:
    exists = path.exists()
    error = None
    if not exists:
        error = "Directory does not exist"
    else:
        try:
            with tempfile.TemporaryFile(dir=path) as probe:
                probe.write(b"ok")
                probe.flush()
        except PermissionError:
            error = "Permission denied"
        except OSError as exc:
            error = str(exc)
    return models.DirectoryCheck(path=str(path.resolve()), exists=exists, writable=error is None, error=error)


@router.get("/health/filesystem", response_model=models.FilesystemHealthResponse)
def filesystem_health():
    """Check capture storage write access and disk space."""
    data = config.get_data_dir()
    checks = [_check_directory(path) for path in (config.get_captures_dir(), data)]
    free = total = None
    try:
        usage = shutil.disk_usage(data)
        free = round(usage.free / (1024 * 1024), 1)
        total = round(usage.total / (1024 * 1024), 1)
    except OSError:
        pass
    return models.FilesystemHealthResponse(
        healthy=free is not None and free >= 500 and all(check.writable for check in checks),
        disk_free_mb=free,
        disk_total_mb=total,
        directories=checks,
    )
