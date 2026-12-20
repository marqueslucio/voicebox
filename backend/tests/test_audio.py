"""Shared audio decoding and tail trimming preserve the dictation contract."""
import numpy as np
import pytest
import soundfile as sf

from backend.utils.audio import load_audio, trim_trailing_silence


def test_decode_stereo_resample_and_invalid(tmp_path):
    path = tmp_path / 'stereo.wav'
    sf.write(path, np.ones((4410, 2), dtype=np.float32) * .1, 44100)
    audio, rate = load_audio(str(path))
    assert rate == 24000 and audio.shape == (2400,)
    assert audio.dtype == np.float32
    path.write_bytes(b'not audio')
    with pytest.raises(ValueError, match='Could not decode'):
        load_audio(str(path))


def test_tail_matches_librosa_reference():
    # Stored centered-RMS algorithm parameters; quiet onset must be retained.
    rng = np.random.default_rng(4)
    for length in (1, 512, 2048, 16000):
        audio = rng.normal(size=length).astype(np.float32)
        audio[length // 2:] = 0
        audio[:length // 8] *= .00001
        padded = np.pad(audio, 1024)
        power = np.array([np.mean(padded[i:i+2048]**2)
                          for i in range(0, len(padded)-2047, 512)])
        db = 10*np.log10(np.maximum(1e-10, power))
        end = min(length, (np.flatnonzero(db-db.max() > -40)[-1]+1)*512)
        np.testing.assert_array_equal(trim_trailing_silence(audio), audio[:end])
    silent = np.zeros(3000, dtype=np.float32)
    np.testing.assert_array_equal(trim_trailing_silence(silent), silent)
