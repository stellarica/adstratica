"""Pure-stdlib 16 kHz mono s16le PCM/WAV generator and validator matching ttrpg_copilot.py."""

from __future__ import annotations

import array
import io
import math
import struct
import wave
from typing import Any

SAMPLE_RATE: int = 16000
CHANNELS: int = 1
SAMPLE_WIDTH: int = 2
FRAME_MS: int = 100
FRAME_SAMPLES: int = SAMPLE_RATE * FRAME_MS // 1000  # 1600
FRAME_BYTES: int = FRAME_SAMPLES * SAMPLE_WIDTH  # 3200
DEFAULT_VAD_THRESHOLD: float = 300.0


def rms_s16le(pcm: bytes) -> float:
    """Compute root-mean-square amplitude of little-endian 16-bit signed PCM."""
    if len(pcm) < 2:
        return 0.0
    usable = len(pcm) - (len(pcm) % 2)
    samples = array.array("h")
    samples.frombytes(pcm[:usable])
    if not samples:
        return 0.0
    total_sq = sum(s * s for s in samples)
    return math.sqrt(total_sq / len(samples))


def generate_silence_pcm(duration_s: float = 1.0, sample_rate: int = SAMPLE_RATE) -> bytes:
    """Generate zeroed 16 kHz mono s16le PCM bytes (RMS == 0.0)."""
    total_samples = max(1, int(round(duration_s * sample_rate)))
    return b"\x00\x00" * total_samples


def generate_tone_pcm(
    duration_s: float = 1.0,
    freq_hz: float = 440.0,
    amplitude: int = 12000,
    sample_rate: int = SAMPLE_RATE,
) -> bytes:
    """Generate steady sine-wave 16 kHz mono s16le PCM bytes (RMS ~ amplitude / sqrt(2))."""
    total_samples = max(1, int(round(duration_s * sample_rate)))
    amp = max(0, min(32767, int(amplitude)))
    buf = bytearray(total_samples * 2)
    two_pi_f = 2.0 * math.pi * freq_hz / float(sample_rate)
    for i in range(total_samples):
        val = int(round(amp * math.sin(two_pi_f * i)))
        struct.pack_into("<h", buf, i * 2, val)
    return bytes(buf)


def generate_speech_envelope_pcm(
    duration_s: float = 2.0,
    base_freq_hz: float = 220.0,
    syllable_hz: float = 3.5,
    peak_amplitude: int = 14000,
    sample_rate: int = SAMPLE_RATE,
) -> bytes:
    """Generate a speech-like amplitude-modulated multi-harmonic PCM signal (RMS > 300)."""
    total_samples = max(1, int(round(duration_s * sample_rate)))
    amp = max(0, min(32767, int(peak_amplitude)))
    buf = bytearray(total_samples * 2)
    for i in range(total_samples):
        t = i / float(sample_rate)
        # Half-rectified syllable envelope between 0.15 and 1.0 so RMS clearly exceeds VAD threshold
        env = 0.15 + 0.85 * max(0.0, math.sin(2.0 * math.pi * syllable_hz * t))
        carrier = (
            0.65 * math.sin(2.0 * math.pi * base_freq_hz * t)
            + 0.25 * math.sin(2.0 * math.pi * (base_freq_hz * 2.0) * t)
            + 0.10 * math.sin(2.0 * math.pi * (base_freq_hz * 3.0) * t)
        )
        val = max(-32767, min(32767, int(round(amp * env * carrier))))
        struct.pack_into("<h", buf, i * 2, val)
    return bytes(buf)


def pcm_to_wav_bytes(
    pcm: bytes,
    sample_rate: int = SAMPLE_RATE,
    channels: int = CHANNELS,
    sample_width: int = SAMPLE_WIDTH,
) -> bytes:
    """Wrap raw PCM bytes in a standard RIFF/WAVE container in memory."""
    bio = io.BytesIO()
    with wave.open(bio, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sample_width)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return bio.getvalue()


def generate_silence_wav(duration_s: float = 1.0, sample_rate: int = SAMPLE_RATE) -> bytes:
    return pcm_to_wav_bytes(generate_silence_pcm(duration_s, sample_rate), sample_rate=sample_rate)


def generate_tone_wav(
    duration_s: float = 1.0,
    freq_hz: float = 440.0,
    amplitude: int = 12000,
    sample_rate: int = SAMPLE_RATE,
) -> bytes:
    return pcm_to_wav_bytes(
        generate_tone_pcm(duration_s, freq_hz=freq_hz, amplitude=amplitude, sample_rate=sample_rate),
        sample_rate=sample_rate,
    )


def generate_speech_envelope_wav(
    duration_s: float = 2.0,
    base_freq_hz: float = 220.0,
    syllable_hz: float = 3.5,
    peak_amplitude: int = 14000,
    sample_rate: int = SAMPLE_RATE,
) -> bytes:
    return pcm_to_wav_bytes(
        generate_speech_envelope_pcm(
            duration_s=duration_s,
            base_freq_hz=base_freq_hz,
            syllable_hz=syllable_hz,
            peak_amplitude=peak_amplitude,
            sample_rate=sample_rate,
        ),
        sample_rate=sample_rate,
    )


def split_frames(pcm: bytes, frame_bytes: int = FRAME_BYTES) -> list[bytes]:
    """Slice PCM stream into fixed-size 100ms frames (padding final partial frame with zeros)."""
    if not pcm:
        return []
    frames: list[bytes] = []
    for idx in range(0, len(pcm), frame_bytes):
        chunk = pcm[idx:idx + frame_bytes]
        if len(chunk) < frame_bytes:
            chunk = chunk + b"\x00" * (frame_bytes - len(chunk))
        frames.append(chunk)
    return frames


def validate_wav_bytes(wav_bytes: bytes) -> dict[str, Any]:
    """Validate RIFF/WAVE header, audio parameters, frame count, and RMS."""
    if len(wav_bytes) < 44 or wav_bytes[:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
        raise ValueError("Invalid RIFF/WAVE header")
    bio = io.BytesIO(wav_bytes)
    with wave.open(bio, "rb") as wf:
        channels = wf.getnchannels()
        sample_width = wf.getsampwidth()
        sample_rate = wf.getframerate()
        nframes = wf.getnframes()
        pcm = wf.readframes(nframes)
    rms = rms_s16le(pcm) if sample_width == 2 else 0.0
    return {
        "channels": channels,
        "sample_width": sample_width,
        "sample_rate": sample_rate,
        "nframes": nframes,
        "duration_s": nframes / float(sample_rate) if sample_rate else 0.0,
        "pcm_bytes": len(pcm),
        "rms": rms,
        "above_vad": rms >= DEFAULT_VAD_THRESHOLD,
    }
