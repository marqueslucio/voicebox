"""
Audio processing utilities.
"""

import numpy as np
import soundfile as sf
import audioread
import soxr
from contextlib import suppress
from pathlib import Path
import os

STT_SAMPLE_RATE = 16000


def load_audio(
    path: str,
    sample_rate: int | None = 24000,
    mono: bool = True,
) -> tuple[np.ndarray, int]:
    try:
        try:
            audio, sr = sf.read(path, dtype="float32", always_2d=True)
            audio = audio.T
        except (RuntimeError, sf.LibsndfileError):
            with audioread.audio_open(path) as source:
                sr = source.samplerate
                chunks = [np.frombuffer(block, dtype="<i2") for block in source]
                audio = np.concatenate(chunks).astype(np.float32) / 32768
                audio = audio.reshape(-1, source.channels).T
        if not audio.size or not np.isfinite(audio).all():
            raise ValueError("Audio is empty or invalid")
        if audio.shape[0] == 1:
            audio = audio[0]
        elif mono:
            audio = audio.mean(axis=0)
        target = sample_rate if sample_rate is not None else sr
        return resample(audio, sr, target), target
    except Exception as exc:
        raise ValueError(f"Could not decode audio: {exc}") from exc


def resample(audio: np.ndarray, source_rate: int, sample_rate: int) -> np.ndarray:
    """Convert audio to contiguous float32 samples at the target rate."""
    if source_rate != sample_rate:
        audio = soxr.resample(audio.T, source_rate, sample_rate, quality="HQ").T
    return np.ascontiguousarray(audio, dtype=np.float32)


def trim_trailing_silence(audio: np.ndarray) -> np.ndarray:
    """Match librosa's centered 2048/512 RMS trim, retaining quiet beginnings."""
    padded = np.pad(audio, (1024, 1024))
    frames = np.lib.stride_tricks.sliding_window_view(padded, 2048)[::512]
    power = np.einsum('ij,ij->i', frames, frames) / frames.shape[1]
    db = 10 * np.log10(np.maximum(1e-10, power))
    nonzero = np.flatnonzero(db - np.max(db) > -40)
    end = min(len(audio), (nonzero[-1] + 1) * 512) if nonzero.size else 0
    return audio[:end] if 0 < end < len(audio) else audio


def save_audio(
    audio: np.ndarray,
    path: str,
    sample_rate: int = 24000,
) -> None:
    """Save a WAV atomically."""
    temp_path = Path(f"{path}.tmp")
    try:
        temp_path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(temp_path, audio, sample_rate, format="WAV")
        os.replace(temp_path, path)
    except Exception as exc:
        with suppress(OSError):
            temp_path.unlink(missing_ok=True)
        raise OSError(f"Failed to save audio to {path}: {exc}") from exc
