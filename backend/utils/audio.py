"""
Audio processing utilities.
"""

import numpy as np
import soundfile as sf
import audioread
import soxr
from typing import Tuple


def load_audio(
    path: str,
    sample_rate: int = 24000,
    mono: bool = True,
) -> Tuple[np.ndarray, int]:
    """
    Load audio file with normalization.
    
    Args:
        path: Path to audio file
        sample_rate: Target sample rate
        mono: Convert to mono
        
    Returns:
        Tuple of (audio_array, sample_rate)
    """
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
        if sr != sample_rate:
            audio = soxr.resample(audio.T, sr, sample_rate, quality="HQ").T
        return np.ascontiguousarray(audio, dtype=np.float32), sample_rate
    except Exception as exc:
        raise ValueError(f"Could not decode audio: {exc}") from exc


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
    """
    Save audio file with atomic write and error handling.

    Writes to a temporary file first, then atomically renames to the
    target path.  This prevents corrupted/partial WAV files if the
    process is interrupted mid-write.

    Args:
        audio: Audio array
        path: Output path
        sample_rate: Sample rate

    Raises:
        OSError: If file cannot be written
    """
    from pathlib import Path
    import os

    temp_path = f"{path}.tmp"
    try:
        # Ensure parent directory exists
        Path(path).parent.mkdir(parents=True, exist_ok=True)

        # Write to temporary file first (explicit format since .tmp
        # extension is not recognised by soundfile)
        sf.write(temp_path, audio, sample_rate, format='WAV')

        # Atomic rename to final path
        os.replace(temp_path, path)

    except Exception as e:
        # Clean up temp file on failure
        try:
            if Path(temp_path).exists():
                Path(temp_path).unlink()
        except Exception:
            pass  # Best effort cleanup

        raise OSError(f"Failed to save audio to {path}: {e}") from e
