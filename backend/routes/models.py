"""Model management endpoints."""

import asyncio
import shutil
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from .. import models
from ..services.task_queue import create_background_task
from ..utils.progress import get_progress_manager
from ..utils.tasks import get_task_manager

router = APIRouter()


@router.post("/models/{model_name}/unload")
async def unload_model_by_name(model_name: str):
    """Unload a specific model from memory without deleting it from disk."""
    from ..backends import get_model_config, unload_model_by_config

    config = get_model_config(model_name)
    if not config:
        raise HTTPException(status_code=400, detail=f"Unknown model: {model_name}")

    try:
        was_loaded = await asyncio.to_thread(unload_model_by_config, config)
        if not was_loaded:
            return {"message": f"Model {model_name} is not loaded"}
        return {"message": f"Model {model_name} unloaded successfully"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/models/progress/{model_name}")
async def get_model_progress(model_name: str):
    """Get model download progress via Server-Sent Events."""
    progress_manager = get_progress_manager()

    return StreamingResponse(
        progress_manager.subscribe(model_name),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/models/status", response_model=models.ModelStatusListResponse)
async def get_model_status():
    from huggingface_hub import constants as hf_constants
    from ..backends import get_stt_model_configs, check_model_cached, check_model_loaded
    import stat

    tasks = {task.model_name: task for task in get_task_manager().get_active_downloads()}
    statuses = []
    for config in get_stt_model_configs():
        task = tasks.get(config.model_name)
        downloading = task is not None and task.status in ("downloading", "extracting")
        downloaded = check_model_cached(config) and not downloading
        size_mb = None
        if downloaded:
            blobs = Path(hf_constants.HF_HUB_CACHE) / ("models--" + config.hf_repo_id.replace("/", "--")) / "blobs"
            try:
                total = 0
                for path in blobs.iterdir():
                    if path.name.endswith(".incomplete"):
                        continue
                    info = path.stat()
                    if stat.S_ISREG(info.st_mode):
                        total += info.st_size
                size_mb = total / (1024 * 1024)
            except OSError:
                pass
        statuses.append(models.ModelStatus(
            model_name=config.model_name, display_name=config.display_name,
            hf_repo_id=config.hf_repo_id, downloaded=downloaded,
            downloading=downloading, loaded=check_model_loaded(config), size_mb=size_mb,
            error=task.error if task is not None and task.status == "error" else None,
        ))
    return models.ModelStatusListResponse(models=statuses)


@router.post("/models/download")
async def trigger_model_download(request: models.ModelDownloadRequest):
    """Trigger download of a specific model."""
    from ..backends import get_model_config, get_model_load_func

    task_manager = get_task_manager()
    progress_manager = get_progress_manager()

    config = get_model_config(request.model_name)
    if not config:
        raise HTTPException(status_code=400, detail=f"Unknown model: {request.model_name}")

    if any(task.model_name == request.model_name for task in task_manager.get_pending_downloads()):
        return {"message": f"Model {request.model_name} download started"}

    download_task = task_manager.start_download(request.model_name)
    load_func = get_model_load_func(config, download_task=download_task)

    async def download_in_background():
        try:
            result = load_func()
            if asyncio.iscoroutine(result):
                await result
            if any(task is download_task for task in task_manager.get_pending_downloads()):
                progress_manager.mark_complete(request.model_name)
                task_manager.complete_download(request.model_name, download_task)
        except Exception as e:
            if any(task is download_task for task in task_manager.get_pending_downloads()):
                progress_manager.mark_error(request.model_name, str(e))
                task_manager.error_download(request.model_name, str(e), download_task)

    progress_manager.update_progress(
        model_name=request.model_name,
        current=0,
        total=0,
        filename="Connecting to HuggingFace...",
        status="downloading",
    )

    create_background_task(download_in_background())

    return {"message": f"Model {request.model_name} download started"}


@router.post("/models/download/cancel")
async def cancel_model_download(request: models.ModelDownloadRequest):
    """Cancel or dismiss an errored/stale download task."""
    task_manager = get_task_manager()
    progress_manager = get_progress_manager()

    removed = task_manager.cancel_download(request.model_name)

    progress_removed = progress_manager.reset(request.model_name)

    if removed or progress_removed:
        return {"message": f"Download task for {request.model_name} cancelled"}
    return {"message": f"No active task found for {request.model_name}"}


@router.delete("/models/{model_name}")
async def delete_model(model_name: str):
    """Delete a downloaded model from the HuggingFace cache."""
    from huggingface_hub import constants as hf_constants
    from ..backends import get_model_config, unload_model_by_config

    config = get_model_config(model_name)
    if not config:
        raise HTTPException(status_code=400, detail=f"Unknown model: {model_name}")

    hf_repo_id = config.hf_repo_id

    try:
        await asyncio.to_thread(unload_model_by_config, config)

        cache_dir = hf_constants.HF_HUB_CACHE
        repo_cache_dir = Path(cache_dir) / ("models--" + hf_repo_id.replace("/", "--"))

        if not repo_cache_dir.exists():
            raise HTTPException(status_code=404, detail=f"Model {model_name} not found in cache")

        try:
            shutil.rmtree(repo_cache_dir)
        except OSError as e:
            raise HTTPException(status_code=500, detail=f"Failed to delete model cache directory: {str(e)}")

        return {"message": f"Model {model_name} deleted successfully"}

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete model: {str(e)}")
