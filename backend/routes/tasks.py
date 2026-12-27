"""Task and cache management endpoints."""

from datetime import datetime

from fastapi import APIRouter

from .. import models
from ..utils.progress import get_progress_manager
from ..utils.tasks import get_task_manager

router = APIRouter()


@router.post("/tasks/clear")
async def clear_all_tasks():
    """Clear all download tasks and progress state."""
    task_manager = get_task_manager()
    progress_manager = get_progress_manager()

    task_manager.clear_all()

    progress_manager.reset()

    return {"message": "All task state cleared"}


@router.get("/tasks/active", response_model=models.ActiveTasksResponse)
async def get_active_tasks():
    """Return all currently active downloads."""
    task_manager = get_task_manager()
    progress_manager = get_progress_manager()

    active_downloads = []
    download_map = {task.model_name: task for task in task_manager.get_active_downloads()}
    progress_map = {data["model_name"]: data for data in progress_manager.get_all_active()}
    for model_name in download_map.keys() | progress_map.keys():
        task = download_map.get(model_name)
        progress = progress_map.get(model_name) or progress_manager.get_progress(model_name) or {}
        if task:
            started_at = task.started_at
        else:
            try:
                started_at = datetime.fromisoformat(progress.get("timestamp", "").replace("Z", "+00:00"))
            except (ValueError, AttributeError):
                started_at = datetime.utcnow()
        active_downloads.append(models.ActiveDownloadTask(
            model_name=model_name,
            status=task.status if task else progress.get("status", "downloading"),
            started_at=started_at,
            error=(task.error if task else None) or progress.get("error"),
            progress=progress.get("progress"), current=progress.get("current"),
            total=progress.get("total"), filename=progress.get("filename"),
        ))
    return models.ActiveTasksResponse(downloads=active_downloads)
