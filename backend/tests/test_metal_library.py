import lzma
import sys

import pytest

from backend.backends.mlx_backend import _prepare_metal_library
from backend.utils import platform_detect


def test_frozen_whisper_extracts_once_after_successful_copy(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    library = tmp_path / "mlx/lib/mlx.metallib"
    library.parent.mkdir(parents=True)
    compressed = library.with_suffix(".metallib.xz")
    payload = b"metal library" * 10_000
    compressed.write_bytes(lzma.compress(payload)[:-16])

    with pytest.raises(EOFError):
        _prepare_metal_library()
    assert list(library.parent.iterdir()) == [compressed]

    compressed.write_bytes(lzma.compress(payload))
    _prepare_metal_library()
    assert library.read_bytes() == payload
    assert list(library.parent.iterdir()) == [library]
    _prepare_metal_library()
    assert library.read_bytes() == payload


def test_health_detection_only_discovers_top_level_package(monkeypatch):
    monkeypatch.setattr(platform_detect.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(platform_detect.platform, "machine", lambda: "arm64")
    names = []
    monkeypatch.setattr(platform_detect, "find_spec", lambda name: names.append(name) or object())
    assert platform_detect.get_backend_type() == "mlx"
    assert names == ["mlx"]
