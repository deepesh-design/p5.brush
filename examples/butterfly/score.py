"""Synthesises the (voice-free) score for BLOOM, cue-locked to the shot list in SCRIPT.md.

    python3 examples/butterfly/score.py out.wav

Rain, wind and thunder are filtered noise; the music is additive synthesis
(pad, bells, celesta arpeggio) through a convolution reverb. numpy only.
"""
import sys, wave
import numpy as np

SR, DUR = 44100, 84.0
N = int(SR * DUR)
t = np.arange(N) / SR
rng = np.random.default_rng(7)


def ss(e0, e1, x):
    u = np.clip((x - e0) / (e1 - e0), 0, 1)
    return u * u * (3 - 2 * u)


def env(points):
    """Piecewise-linear envelope from [(time, value), ...]."""
    xs, ys = zip(*points)
    return np.interp(t, xs, ys)


def band(sig, lo, hi):
    """Band-pass by FFT mask (soft edges)."""
    f = np.fft.rfftfreq(len(sig), 1 / SR)
    S = np.fft.rfft(sig)
    m = 1 / (1 + (lo / np.maximum(f, 1)) ** 4) * 1 / (1 + (f / hi) ** 4)
    return np.fft.irfft(S * m, len(sig))


def hz(note):
    names = {"C": -9, "C#": -8, "D": -7, "D#": -6, "E": -5, "F": -4, "F#": -3, "G": -2, "G#": -1, "A": 0, "A#": 1, "B": 2}
    n, o = note[:-1], int(note[-1])
    return 440.0 * 2 ** ((names[n] + 12 * (o - 4)) / 12)


def place(buf, start, sig, gain=1.0):
    i = int(start * SR)
    if i >= len(buf):
        return
    j = min(len(buf), i + len(sig))
    buf[i:j] += gain * sig[: j - i]


# ── Sound effects ────────────────────────────────────────────────────────────
fx = np.zeros((2, N))

# rain: light at dawn, a downpour in the storm, easing away in the grass
rain_amt = env([(0, 0), (1.5, 0.22), (14, 0.2), (29.5, 0.2), (33, 1.0), (45.8, 1.0), (46, 0.55), (56.5, 0.05), (58, 0.25), (62, 0.0), (84, 0)])
for ch in range(2):
    n = rng.standard_normal(N)
    hiss = band(n, 1800, 9000) * 0.5 + band(n, 400, 1800) * 0.35
    patter = band(rng.standard_normal(N) * (rng.random(N) < 0.004) * 6, 1500, 7000)
    fx[ch] += (hiss + patter) * rain_amt * 0.22

# wind: a slow, swelling band of noise in the storm
wind_amt = ss(29.5, 32.5, t) * (1 - ss(44, 47, t)) + 0.35 * ss(58, 59, t) * (1 - ss(60, 63, t))
gust = 0.55 + 0.45 * np.sin(2 * np.pi * 0.23 * t) * np.sin(2 * np.pi * 0.071 * t + 1)
for ch in range(2):
    w = band(rng.standard_normal(N), 150, 900)
    fx[ch] += w * wind_amt * gust * 0.85

# thunder: distant rumble at 0:31.5, the double strike at 0:36.0/0:36.3
def thunder(length, crack):
    n = int(length * SR)
    tt = np.arange(n) / SR
    low = band(rng.standard_normal(n), 25, 180) * np.exp(-tt / (length * 0.35)) * (1 - np.exp(-tt * 30))
    hi = band(rng.standard_normal(n), 900, 6000) * np.exp(-tt * 12) * crack
    return low * 2.4 + hi * 0.8

for ch in range(2):
    place(fx[ch], 31.5, thunder(4.0, 0.0), 0.5)
    place(fx[ch], 36.0, thunder(5.0, 1.0), 1.0)
    place(fx[ch], 36.3, thunder(3.0, 0.6), 0.6)

# heartbeat under the hook, quickening toward the crack
def thump(f0=52, length=0.25):
    n = int(length * SR)
    tt = np.arange(n) / SR
    return np.sin(2 * np.pi * (f0 - 20 * tt / length) * tt) * np.exp(-tt * 18) * (1 - np.exp(-tt * 400))

beat, bpm = 1.2, 62
while beat < 6.6:
    for ch in range(2):
        place(fx[ch], beat, thump(), 0.4 * ss(1.0, 2.5, beat))
        place(fx[ch], beat + 0.22, thump(46), 0.26 * ss(1.0, 2.5, beat))
    bpm += 7
    beat += 60 / bpm

# the drop that knocks it out of the sky
for ch in range(2):
    place(fx[ch], 38.5, thump(70, 0.4), 0.9)

# ── Music ────────────────────────────────────────────────────────────────────
mus = np.zeros((2, N))


def tone(f, length, attack=1.2, release=2.0, harm=(1, 0.35, 0.12), vib=0.0025, det=0.0018):
    n = int(length * SR)
    tt = np.arange(n) / SR
    a = np.minimum(1, tt / attack) * np.minimum(1, np.maximum(0, (length - tt) / release))
    out = np.zeros((2, n))
    for ch, d in enumerate((-det, det)):
        ph = 2 * np.pi * f * (1 + d) * (tt + vib * np.sin(2 * np.pi * 4.6 * tt) / (2 * np.pi * 4.6) * 2 * np.pi)
        s = sum(h * np.sin(k * ph) for k, h in enumerate(harm, start=1))
        out[ch] = s * a
    return out


def bell(f, length=4.0):
    n = int(length * SR)
    tt = np.arange(n) / SR
    s = np.zeros(n)
    for ratio, amp, dec in ((1, 1, 1.6), (2.76, 0.45, 0.9), (5.4, 0.25, 0.5), (8.93, 0.12, 0.3)):
        s += amp * np.sin(2 * np.pi * f * ratio * tt) * np.exp(-tt / dec)
    s *= 1 - np.exp(-tt * 600)
    return np.vstack([s, s])


def celesta(f, length=1.6):
    n = int(length * SR)
    tt = np.arange(n) / SR
    s = (np.sin(2 * np.pi * f * tt) + 0.3 * np.sin(4 * np.pi * f * tt) + 0.08 * np.sin(6 * np.pi * f * tt)) * np.exp(-tt * 3.2) * (1 - np.exp(-tt * 900))
    return np.vstack([s, s])


def add(buf, start, sig, gain, pan=0.0):
    l, r = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    place(buf[0], start, sig[0] * l * 1.414, gain)
    place(buf[1], start, sig[1] * r * 1.414, gain)


def chord(start, length, notes, gain=0.05, attack=1.5, release=2.5):
    for i, n in enumerate(notes):
        add(mus, start, tone(hz(n), length, attack, release), gain, pan=(i / max(1, len(notes) - 1) - 0.5) * 0.6)


# chime on the crack: the first colour
add(mus, 4.0, bell(hz("A5")), 0.10, 0.2)
add(mus, 5.3, bell(hz("E6")), 0.06, -0.2)

# Act I: A minor, then the motive's F and the goal's rise
chord(7.0, 8.0, ["A2", "E3", "A3", "C4"], 0.045, attack=3.0)
chord(14.0, 8.5, ["F2", "C3", "A3", "C4"], 0.045)
chord(22.0, 4.5, ["C3", "G3", "C4", "E4"], 0.05)
chord(26.0, 4.5, ["G2", "D3", "B3", "D4"], 0.055, release=0.4)

# the pulse motif, in time with the glow (every 2 s, from 0:15)
for k in range(8):
    s0 = 15.0 + 2 * k
    add(mus, s0, celesta(hz("E5")), 0.10, -0.15)
    add(mus, s0 + 0.5, celesta(hz("A5")), 0.08, 0.15)
for k in range(6):  # goal: the motif climbs
    s0 = 23.0 + 1.2 * k
    for j, n in enumerate(["A4", "C5", "E5", "A5"]):
        add(mus, s0 + j * 0.15, celesta(hz(n), 1.2), 0.05 + 0.01 * k, (j - 1.5) * 0.2)

# Act II: the storm's drone, the fall, then one held note in the grass
chord(31.0, 12.0, ["D2", "D#2", "A2"], 0.03, attack=4.0, release=1.0)
n = int(3.6 * SR)
tt = np.arange(n) / SR
gl = np.sin(2 * np.pi * np.cumsum(600 * np.exp(-tt * 0.55) + 80) / SR) * np.minimum(1, tt * 8) * np.exp(-tt * 0.6)
add(mus, 42.0, np.vstack([gl, gl]), 0.05)
add(mus, 46.6, tone(hz("A2"), 8.5, attack=3.0, release=3.0, harm=(1, 0.2)), 0.05)
add(mus, 48.0, tone(hz("E3"), 7.0, attack=3.0, release=3.0, harm=(1, 0.2)), 0.025)

# the petal: the motif returns, high and fragile, then turns to major
add(mus, 54.6, celesta(hz("E6"), 2.4), 0.06, 0.3)
add(mus, 55.6, celesta(hz("A6"), 2.4), 0.05, 0.2)
add(mus, 56.25, bell(hz("C#6"), 5.0), 0.09, 0.0)
add(mus, 56.25, bell(hz("A5"), 5.0), 0.06, 0.0)

# Act III: the ascent brightens, then the bloom in A major
chord(57.5, 5.0, ["D3", "A3", "D4", "F#4"], 0.05)
chord(62.0, 5.0, ["E3", "B3", "E4", "G#4"], 0.055)
chord(66.5, 17.5, ["A2", "E3", "A3", "C#4", "E4", "A4"], 0.06, attack=2.0, release=6.0)
arp = ["A4", "C#5", "E5", "A5", "E5", "C#5", "B4", "E5"]
s0, k = 68.1, 0
while s0 < 79.5:
    g = 0.035 + 0.03 * ss(68, 72, s0) - 0.04 * ss(77, 79.5, s0)
    add(mus, s0, celesta(hz(arp[k % len(arp)]), 1.4), max(0.0, g), np.sin(k * 0.9) * 0.5)
    s0 += 0.3
    k += 1
add(mus, 68.1, bell(hz("A5"), 6.0), 0.07)
add(mus, 79.4, bell(hz("E5"), 6.0), 0.06, -0.1)
add(mus, 79.4, bell(hz("A5"), 6.0), 0.05, 0.1)

# convolution reverb on the music bus
ir_len = int(3.2 * SR)
it = np.arange(ir_len) / SR
L = 1 << int(np.ceil(np.log2(N + ir_len)))
wet = np.zeros_like(mus)
for ch in range(2):
    ir = rng.standard_normal(ir_len) * np.exp(-it / 0.75)
    ir = band(ir, 200, 7000)
    ir /= np.sqrt(np.sum(ir ** 2))
    wet[ch] = np.fft.irfft(np.fft.rfft(mus[ch], L) * np.fft.rfft(ir, L), L)[:N]
music = mus * 0.75 + wet * 0.55

# the storm smash-cut silences the music for a beat
duck = 1 - 0.85 * ss(29.8, 30.2, t) * (1 - ss(30.6, 33, t))
mix = (music * duck + fx * 0.8)

# master: fades, gentle limiting, normalise
master = np.minimum(ss(0, 1.2, t), 1 - ss(82.6, 84, t))
mix *= master
mix = np.tanh(mix * 1.4) / np.tanh(1.4)
mix /= np.max(np.abs(mix)) / 0.89

out = sys.argv[1] if len(sys.argv) > 1 else "score.wav"
with wave.open(out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((mix.T * 32767).astype(np.int16).tobytes())
print("wrote", out)
