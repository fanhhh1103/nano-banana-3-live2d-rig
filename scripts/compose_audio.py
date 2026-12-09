#!/usr/bin/env python3
"""
Synthesizes crisp, understated studio sound design for the B27 DeepSeek Live2D showcase video:
- Soft warm lo-fi aquatic ambient chord bed (very gentle, never overpowers visual focus)
- Crisp glassy UI micro-clicks on expression & motion switches
- Soft spatial whoosh + chime on 2.5D Layer Split explode & snap-back
- Playful elastic boing/pop on Bounce
- Subtle ticking sonar ping during the 487s Thinking Easter egg
"""
import math
import struct
import wave
from pathlib import Path
import numpy as np

SR = 48000


def make_audio(duration_sec: float, cues: list, out_wav: Path):
    n = int(round(duration_sec * SR))
    t = np.arange(n, dtype=np.float64) / SR
    L = np.zeros(n, dtype=np.float64)
    R = np.zeros(n, dtype=np.float64)

    # 1. Gentle warm aquatic Rhodes/pad progression (Fmaj7 -> G6 -> Em7 -> Am9)
    chords = [
        [174.61, 220.00, 261.63, 329.63, 392.00],  # Fmaj9
        [196.00, 246.94, 293.66, 329.63, 440.00],  # G6/9
        [164.81, 196.00, 246.94, 293.66, 392.00],  # Em7
        [220.00, 261.63, 329.63, 392.00, 493.88],  # Am9
    ]
    bar_len = 4.0
    for bar_idx in range(int(math.ceil(duration_sec / bar_len))):
        t0 = bar_idx * bar_len
        i0 = int(t0 * SR)
        i1 = min(n, int((t0 + bar_len + 0.6) * SR))
        if i0 >= n:
            break
        lt = np.arange(i1 - i0, dtype=np.float64) / SR
        env = np.minimum(lt / 0.35, 1.0) * np.exp(-lt * 0.42)
        notes = chords[bar_idx % len(chords)]
        for k, freq in enumerate(notes):
            pan = 0.32 + 0.36 * (k / max(1, len(notes) - 1))
            vib = 1.0 + 0.0018 * np.sin(2 * np.pi * (2.6 + k * 0.3) * lt)
            sig = (
                0.70 * np.sin(2 * np.pi * freq * vib * lt)
                + 0.22 * np.sin(2 * np.pi * freq * 2.0 * lt) * np.exp(-lt * 1.4)
                + 0.08 * np.sin(2 * np.pi * freq * 3.0 * lt) * np.exp(-lt * 2.5)
            )
            gain = 0.030 * (0.85 if k == 0 else 0.65)
            L[i0:i1] += sig * env * gain * (1.0 - pan * 0.5)
            R[i0:i1] += sig * env * gain * (0.5 + pan * 0.5)

    # Subtle gentle high sparkle arpeggio pulse every 0.5s
    arp_freqs = [523.25, 659.25, 783.99, 987.77, 880.00, 659.25, 587.33, 783.99]
    for step_idx in range(int(duration_sec / 0.5)):
        t0 = step_idx * 0.5 + 0.1
        i0 = int(t0 * SR)
        i1 = min(n, int((t0 + 0.65) * SR))
        if i0 >= n:
            break
        lt = np.arange(i1 - i0, dtype=np.float64) / SR
        f = arp_freqs[step_idx % len(arp_freqs)]
        env = np.minimum(lt / 0.012, 1.0) * np.exp(-lt * 6.5)
        sig = np.sin(2 * np.pi * f * lt) * env * 0.016
        pan = 0.25 if (step_idx % 2 == 0) else 0.75
        L[i0:i1] += sig * (1.0 - pan * 0.45)
        R[i0:i1] += sig * (0.55 + pan * 0.45)

    # 2. Event SFX Cues
    rng = np.random.default_rng(42)
    for cue in cues:
        ct = cue["t"]
        kind = cue["kind"]
        i0 = int(ct * SR)
        if i0 < 0 or i0 >= n:
            continue

        if kind == "click":
            dur = 0.075
            i1 = min(n, i0 + int(dur * SR))
            lt = np.arange(i1 - i0) / SR
            env = np.exp(-lt * 65.0)
            sig = (np.sin(2 * np.pi * 1380 * lt) * 0.6 + np.sin(2 * np.pi * 2420 * lt) * 0.4) * env * 0.11
            L[i0:i1] += sig
            R[i0:i1] += sig

        elif kind == "chime":
            dur = 0.65
            i1 = min(n, i0 + int(dur * SR))
            lt = np.arange(i1 - i0) / SR
            env = np.minimum(lt / 0.01, 1.0) * np.exp(-lt * 6.5)
            f0 = cue.get("freq", 880.0)
            sig = (0.65 * np.sin(2 * np.pi * f0 * lt) + 0.35 * np.sin(2 * np.pi * f0 * 1.5 * lt)) * env * 0.12
            L[i0:i1] += sig * 0.9
            R[i0:i1] += sig * 1.0

        elif kind in ("whoosh_out", "whoosh_in"):
            dur = 0.65
            i1 = min(n, i0 + int(dur * SR))
            lt = np.arange(i1 - i0) / SR
            noise = rng.normal(0, 1, size=len(lt))
            # Smooth filtered air swell + tonal sweep
            win = np.sin(np.pi * lt / dur) ** 1.6
            f_start, f_end = (340.0, 920.0) if kind == "whoosh_out" else (960.0, 320.0)
            phase = 2 * np.pi * np.cumsum(np.linspace(f_start, f_end, len(lt))) / SR
            # Soft moving average on noise for warm whoosh
            k = np.ones(48) / 48.0
            smooth_n = np.convolve(noise, k, mode="same")
            sig = (smooth_n * 0.22 + np.sin(phase) * 0.09) * win * 0.75
            L[i0:i1] += sig * 0.95
            R[i0:i1] += sig * 1.05

        elif kind == "bounce":
            dur = 0.32
            i1 = min(n, i0 + int(dur * SR))
            lt = np.arange(i1 - i0) / SR
            freq = 320.0 + 360.0 * np.exp(-lt * 10.0)
            phase = 2 * np.pi * np.cumsum(freq) / SR
            env = np.minimum(lt / 0.008, 1.0) * np.exp(-lt * 11.0)
            sig = np.sin(phase) * env * 0.16
            L[i0:i1] += sig
            R[i0:i1] += sig

        elif kind == "thinking":
            # Soft double-dot sonar ping for DeepSeek Thinking (487s)
            for off, fq in [(0.0, 620.0), (0.28, 740.0), (0.56, 880.0)]:
                j0 = int((ct + off) * SR)
                j1 = min(n, j0 + int(0.32 * SR))
                if j0 >= n:
                    continue
                lt = np.arange(j1 - j0) / SR
                env = np.minimum(lt / 0.01, 1.0) * np.exp(-lt * 10.5)
                sig = np.sin(2 * np.pi * fq * lt) * env * 0.08
                L[j0:j1] += sig
                R[j0:j1] += sig

    # Smooth fade in / out
    fi = int(0.45 * SR)
    fo = int(0.8 * SR)
    L[:fi] *= np.linspace(0, 1, fi)
    R[:fi] *= np.linspace(0, 1, fi)
    L[-fo:] *= np.linspace(1, 0, fo)
    R[-fo:] *= np.linspace(1, 0, fo)

    # Gentle soft limiter
    stereo = np.stack([L, R], axis=1)
    peak = np.max(np.abs(stereo)) + 1e-9
    if peak > 0.88:
        stereo = stereo * (0.88 / peak)
    pcm = np.clip(stereo * 32767.0, -32767, 32767).astype(np.int16)

    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


if __name__ == "__main__":
    print("Audio synthesizer ready.")
