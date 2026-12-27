"""Detect an available Apple Silicon MLX installation without importing it."""

import platform
from importlib.util import find_spec


def get_backend_type() -> str:
    if platform.system() == "Darwin" and platform.machine() == "arm64" and find_spec("mlx"):
        return "mlx"
    return "unavailable"
