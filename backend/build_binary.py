"""Build the Apple Silicon dictation server."""

import os
import platform
import lzma
import shutil
from importlib.metadata import distribution
from pathlib import Path

import PyInstaller.__main__

backend_dir = Path(__file__).resolve().parent
native = backend_dir / "native" / "nemo-speech"
if platform.system() != "Darwin" or platform.machine() != "arm64":
    raise RuntimeError("Voicebox dictation requires Apple Silicon macOS")
if not (native / "lib/libnemo_speech_asr_c.1.dylib").is_file():
    raise RuntimeError("Native Parakeet runtime is missing")

metal = Path(distribution("mlx").locate_file("mlx/lib/mlx.metallib"))
if not metal.is_file():
    raise FileNotFoundError(f"MLX Metal library is missing: {metal}")
compressed = backend_dir / "build/mlx.metallib.xz"
compressed.parent.mkdir(parents=True, exist_ok=True)
with metal.open("rb") as source, lzma.open(compressed, "wb", preset=6) as target:
    shutil.copyfileobj(source, target)

os.chdir(backend_dir)
args = [
    "server.py", "--onefile", "--name", "voicebox-server",
    "--paths", str(backend_dir.parent),
    "--distpath", str(backend_dir / "dist"),
    "--workpath", str(backend_dir / "build"),
    "--specpath", str(backend_dir / "build"),
    "--noconfirm", "--clean",
    "--collect-binaries", "mlx",
    "--collect-submodules", "mlx",
    "--add-data", f"{compressed}:mlx/lib",
    "--hidden-import", "mlx_audio.stt.models.whisper",
    "--hidden-import", "backend.backends.mlx_backend",
    "--hidden-import", "backend.backends.parakeet_backend",
    # Native provider discovery uses distribution metadata and imports the entry point at runtime.
    "--hidden-import", "transcribe_cpp_native",
    "--copy-metadata", "transcribe-cpp",
    "--copy-metadata", "transcribe-cpp-native",
    "--collect-binaries", "transcribe_cpp_native",
    "--collect-data", "transcribe_cpp_native",
    "--hidden-import", "mlx_audio.stt",
    "--hidden-import", "miniaudio",
    "--copy-metadata", "transformers",
    "--copy-metadata", "huggingface-hub",
    "--copy-metadata", "tokenizers",
    "--copy-metadata", "safetensors",
    "--copy-metadata", "tqdm",
    "--add-data", f"{native / 'licenses'}:backend/native/nemo-speech/licenses",
]
args.extend(["--add-binary", f"{native / 'lib/libnemo_speech_asr_c.1.dylib'}:backend/native/nemo-speech/lib"])
for package, directory, keep in (
    ("transformers", "transformers/models", {"whisper", "auto"}),
    ("mlx-audio", "mlx_audio/stt/models", {"whisper"}),
):
    root = Path(distribution(package).locate_file(directory))
    for child in root.iterdir():
        if (child / "__init__.py").is_file() and child.name not in keep:
            args.extend(["--exclude-module", directory.replace("/", ".") + "." + child.name])
for module in ("torch", "torchaudio", "torchvision", "mlx_audio.tts", "mlx_lm",
               "qwen_tts", "fastmcp", "mcp", "spacy", "pedalboard",
               "librosa", "numba", "llvmlite", "sklearn", "matplotlib", "pandas",
               "scipy", "pytest", "_pytest", "IPython",
               "watchfiles", "uvicorn.supervisors.watchfilesreload",
               "mlx_audio.stt.models.whisper.timing"):
    args.extend(["--exclude-module", module])
PyInstaller.__main__.run(args)
