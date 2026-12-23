"""Makes the game's music and sound effects: a small additive synthesizer and four original
pieces in the spirit of Ragnarok Online's soundtrack (bright, melodic fantasy-pop: flute and
oboe tunes over piano, harp and strings, a town waltz on the accordion, a music-box lullaby).
None of RO's own melodies are used; everything here is written for this game.

Writes 16-bit WAV (32 kHz) under assets/audio/: bgm/<level>.wav, seamless loops, and sfx/<name>.wav
for hits, misses, the bow, monsters dying, skills and level-ups. The game reads WAV with its own
loader (src/audio.rs).

    python tools/make_audio.py            # everything
    python tools/make_audio.py sfx        # only the effects
"""
import math
import sys
import wave
from pathlib import Path

import numpy as np

SR = 32000
OUT = Path(__file__).resolve().parent.parent / "assets" / "audio"
rng = np.random.default_rng(7)

NOTE_INDEX = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6,
              "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}


def midi(name):
    """'F#5' -> 78."""
    pitch, octave = name[:-1], int(name[-1])
    return (octave + 1) * 12 + NOTE_INDEX[pitch]


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def seq(text):
    """'F#5:1 A5:0.5 R:1' -> [(78, 1.0), (81, 0.5), (None, 1.0)]."""
    out = []
    for token in text.split():
        name, beats = token.split(":")
        out.append((None if name == "R" else midi(name), float(beats)))
    return out


CHORD_SHAPES = {"": (0, 4, 7), "m": (0, 3, 7), "7": (0, 4, 7, 10), "m7": (0, 3, 7, 10),
                "maj7": (0, 4, 7, 11), "dim": (0, 3, 6)}


def chord(name, octave=3):
    """'F#m' -> midi notes of the chord, root in `octave`."""
    root = name[:2] if len(name) > 1 and name[1] in "#b" else name[:1]
    quality = name[len(root):]
    base = (octave + 1) * 12 + NOTE_INDEX[root]
    return [base + i for i in CHORD_SHAPES[quality]]


# ---------------------------------------------------------------- instruments

def additive(freq, dur, partials, attack=0.005, release=0.1, vibrato=None, velocity=1.0):
    """Sum of sine partials (ratio, amplitude, decay per second), with an attack ramp, a release
    after `dur`, optional vibrato (rate Hz, depth, delay s). Partials above 15 kHz are dropped."""
    n = int((dur + release) * SR)
    t = np.arange(n) / SR
    if vibrato:
        rate, depth, delay = vibrato
        ramp = np.clip((t - delay) / 0.3, 0.0, 1.0)
        f = freq * (1.0 + depth * ramp * np.sin(2 * np.pi * rate * t))
        phase = 2 * np.pi * np.cumsum(f) / SR
    else:
        phase = 2 * np.pi * freq * t
    out = np.zeros(n)
    for ratio, amp, decay in partials:
        if freq * ratio > 15000:
            continue
        out += amp * np.exp(-decay * t) * np.sin(ratio * phase + rng.uniform(0, 2 * np.pi))
    env = np.minimum(t / max(attack, 1e-4), 1.0)
    tail = t > dur
    env[tail] *= np.exp(-(t[tail] - dur) * 5.0 / release)
    return out * env * velocity


def noise(n):
    return rng.uniform(-1.0, 1.0, n)


def smooth(x, width):
    """Moving-average low pass."""
    if width <= 1:
        return x
    return np.convolve(x, np.ones(width) / width, mode="same")


def flute(freq, dur, velocity=1.0):
    tone = additive(freq, dur, [(1, 1.0, 0), (2, 0.22, 0), (3, 0.1, 0), (4, 0.03, 0)],
                    attack=0.045, release=0.12, vibrato=(5.2, 0.006, 0.18), velocity=velocity)
    breath = smooth(noise(len(tone)), 3) * 0.035 * np.minimum(np.arange(len(tone)) / (0.05 * SR), 1.0)
    return (tone + breath * velocity) * 0.5


def oboe(freq, dur, velocity=1.0):
    parts = [(1, 1.0, 0), (2, 0.85, 0), (3, 0.7, 0), (4, 0.45, 0), (5, 0.3, 0), (6, 0.18, 0), (7, 0.1, 0)]
    return additive(freq, dur, parts, attack=0.035, release=0.1, vibrato=(5.5, 0.005, 0.2), velocity=velocity) * 0.3


def accordion(freq, dur, velocity=1.0):
    parts = [(k, (1.0 / k) * (1.25 if k % 2 else 1.0), 0) for k in range(1, 13)]
    a = additive(freq * 1.0025, dur, parts, attack=0.025, release=0.07, velocity=velocity)
    b = additive(freq * 0.9975, dur, parts, attack=0.025, release=0.07, velocity=velocity)
    t = np.arange(len(a)) / SR
    return (a + b) * (1.0 + 0.07 * np.sin(2 * np.pi * 5.8 * t)) * 0.16


def piano(freq, dur, velocity=1.0):
    parts = [(k * math.sqrt(1 + 0.0004 * k * k), (1.0 / k) ** 1.1, 0.7 + 0.9 * k) for k in range(1, 11)]
    tone = additive(freq, dur, parts, attack=0.003, release=0.18, velocity=velocity)
    click = np.zeros(len(tone))
    m = min(len(tone), int(0.006 * SR))
    click[:m] = noise(m) * np.linspace(1, 0, m) * 0.08
    return (tone + click * velocity) * 0.35


def harp(freq, dur, velocity=1.0):
    parts = [(k, (1.0 / k) ** 1.5, 0.9 + 1.3 * k) for k in range(1, 7)]
    return additive(freq, max(dur, 0.6), parts, attack=0.002, release=0.35, velocity=velocity) * 0.4


def pizzicato(freq, dur, velocity=1.0):
    parts = [(k, 1.0 / k, 4.5 + 3.0 * k) for k in range(1, 7)]
    return additive(freq, min(dur, 0.35), parts, attack=0.003, release=0.06, velocity=velocity) * 0.45


def guitar(freq, dur, velocity=1.0):
    parts = [(k, (1.0 / k) ** 1.3, 1.4 + 1.6 * k) for k in range(1, 9)]
    return additive(freq, max(dur, 0.5), parts, attack=0.002, release=0.25, velocity=velocity) * 0.35


def music_box(freq, dur, velocity=1.0):
    parts = [(1, 1.0, 2.2), (3.0, 0.22, 5.0), (4.07, 0.16, 7.0), (6.8, 0.07, 10.0)]
    return additive(freq, max(dur, 0.8), parts, attack=0.001, release=0.4, velocity=velocity) * 0.35


def glockenspiel(freq, dur, velocity=1.0):
    parts = [(1, 1.0, 1.8), (2.76, 0.4, 4.0), (5.40, 0.18, 8.0), (8.93, 0.08, 12.0)]
    return additive(freq, max(dur, 0.6), parts, attack=0.001, release=0.4, velocity=velocity) * 0.28


def strings(freq, dur, velocity=1.0):
    parts = [(k, (1.0 / k) ** 1.4, 0) for k in range(1, 9)]
    out = sum(additive(freq * 2 ** (c / 1200), dur, parts, attack=0.35, release=0.5, velocity=velocity)
              for c in (-7, 0, 7))
    return out * 0.07


def bass(freq, dur, velocity=1.0):
    parts = [(1, 1.0, 2.0), (2, 0.45, 3.5), (3, 0.2, 6.0), (4, 0.08, 8.0)]
    return additive(freq, dur, parts, attack=0.004, release=0.09, velocity=velocity) * 0.55


def brass(freq, dur, velocity=1.0):
    parts = [(k, 1.0 / k, 0.4) for k in range(1, 11)]
    return additive(freq, dur, parts, attack=0.03, release=0.12, vibrato=(5.5, 0.004, 0.25), velocity=velocity) * 0.25


def kick(velocity=1.0):
    t = np.arange(int(0.35 * SR)) / SR
    f = 45 + 85 * np.exp(-t * 32)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9) * velocity * 0.8


def snare(velocity=1.0):
    t = np.arange(int(0.25 * SR)) / SR
    n = np.diff(noise(len(t) + 1)) * 0.5
    return (n * np.exp(-t * 24) + 0.4 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 30)) * velocity * 0.35


def shaker(velocity=1.0):
    t = np.arange(int(0.08 * SR)) / SR
    n = np.diff(noise(len(t) + 1))
    return n * np.minimum(t / 0.008, 1.0) * np.exp(-t * 55) * velocity * 0.12


def triangle(velocity=1.0):
    return additive(4200, 0.05, [(1, 1.0, 2.5), (2.4, 0.4, 4.0)], attack=0.001, release=0.8, velocity=velocity) * 0.08


# ---------------------------------------------------------------- arranging

class Track:
    """A stereo loop of `beats` beats at `bpm`: notes are mixed in, then the part past the loop's
    end folds back onto its start and a circular reverb runs over it, so it loops seamlessly."""

    def __init__(self, bpm, beats):
        self.spb = 60.0 / bpm
        self.n = int(round(beats * self.spb * SR))
        self.tail = 4 * SR
        self.mix = np.zeros((2, self.n + self.tail))

    def place(self, sound, beat, pan=0.0, gain=1.0):
        start = int(round(beat * self.spb * SR))
        end = min(start + len(sound), self.mix.shape[1])
        if end <= start:
            return
        angle = (pan + 1) * math.pi / 4
        part = sound[: end - start] * gain
        self.mix[0, start:end] += part * math.cos(angle)
        self.mix[1, start:end] += part * math.sin(angle)

    def line(self, notes, instrument, start=0.0, pan=0.0, gain=1.0, legato=0.95, velocity=1.0, octave=0):
        beat = start
        for note, beats in notes:
            if note is not None:
                sound = instrument(hz(note + 12 * octave), beats * self.spb * legato, velocity)
                self.place(sound, beat, pan, gain)
            beat += beats
        return beat

    def render(self, reverb=0.22, room=1.6):
        loop = self.mix[:, : self.n].copy()
        loop[:, : self.tail] += self.mix[:, self.n:]
        # A simple stereo hall: decaying, slightly smoothed noise, convolved circularly so the
        # tail wraps round to the start of the loop.
        length = int(room * SR)
        t = np.arange(length) / SR
        wet = []
        for channel in range(2):
            ir = smooth(noise(length), 5) * np.exp(-t * 3.8)
            ir[: int(0.012 * SR)] = 0.0
            ir /= np.sqrt(np.sum(ir ** 2))
            padded = np.zeros(self.n)
            padded[: min(length, self.n)] = ir[: self.n]
            wet.append(np.fft.irfft(np.fft.rfft(loop[channel]) * np.fft.rfft(padded), self.n))
        out = loop + reverb * np.array(wet)
        out = np.tanh(out / (np.max(np.abs(out)) + 1e-9) * 1.1) * 0.85
        return out


def write_wav(path, samples):
    """samples: (channels, n) floats in -1..1."""
    path.parent.mkdir(parents=True, exist_ok=True)
    data = np.clip(samples, -1, 1)
    pcm = (data.T * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(data.shape[0])
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print(f"  {path.relative_to(OUT.parent.parent)}: {data.shape[1] / SR:.1f} s, {path.stat().st_size // 1024} KiB")


def comp(track, chords, beats_per_bar, pattern, instrument, pan, gain, octave=3, velocity=0.8):
    """Accompaniment: for each bar's chord, play `pattern` = [(beat in bar, chord tone index, length)];
    tone index -1 is the bass note an octave down."""
    for bar, name in enumerate(chords):
        notes = chord(name, octave)
        for at, tone, length in pattern:
            m = notes[0] - 12 if tone == -1 else notes[tone % len(notes)] + 12 * (tone // len(notes))
            sound = instrument(hz(m), length * track.spb, velocity)
            track.place(sound, bar * beats_per_bar + at, pan, gain)


def pads(track, chords, beats_per_bar, pan_spread=0.4, gain=1.0, octave=4):
    for bar, name in enumerate(chords):
        for i, m in enumerate(chord(name, octave)[:3]):
            pan = (i - 1) * pan_spread
            track.place(strings(hz(m), beats_per_bar * track.spb * 0.98, 0.7), bar * beats_per_bar, pan, gain)


# ---------------------------------------------------------------- the pieces (all original)

def training_area():
    """'Morning Drill': D major, 4/4, a flute tune over piano, pizzicato bass and a light beat."""
    a_chords = ["D", "A", "Bm", "G", "D", "G", "Em", "A"]
    b_chords = ["G", "A", "F#m", "Bm", "G", "A", "D", "A7"]
    a = seq("F#5:1 A5:1 D6:1 C#6:0.5 B5:0.5  A5:1.5 E5:0.5 A5:1 C#6:1  B5:1 F#5:0.5 A5:0.5 B5:1 D6:1 "
            "D6:1.5 C#6:0.5 B5:1 G5:1  A5:1 F#5:0.5 A5:0.5 D6:1 E6:1  F#6:1.5 E6:0.5 D6:1 B5:1 "
            "G5:1 B5:1 E6:1 D6:0.5 C#6:0.5  C#6:2 A5:1 R:1")
    b = seq("B5:1 D6:1 G6:1 F#6:0.5 E6:0.5  E6:1.5 C#6:0.5 A5:2  A5:1 C#6:1 F#6:1 E6:0.5 C#6:0.5 "
            "D6:2 B5:1 F#5:1  G5:1 B5:0.5 D6:0.5 G6:1 F#6:1  E6:1 C#6:0.5 E6:0.5 A6:1 G6:1 "
            "F#6:1.5 E6:0.5 D6:1 A5:1  C#6:1 E6:1 G6:1 E6:1")
    chords = (a_chords + b_chords) * 2
    track = Track(112, len(chords) * 4)
    beat = track.line(a, flute, 0, pan=0.0, gain=1.0)
    beat = track.line(b, flute, beat, pan=0.0, gain=1.0)
    beat = track.line(a, oboe, beat, pan=-0.1, gain=0.9)
    track.line(b, flute, beat, pan=0.1, gain=1.0)
    track.line(b, flute, beat, pan=-0.3, gain=0.35, octave=-1)  # a harmony an octave down
    comp(track, chords, 4, [(0, -1, 1), (2, 1, 1)], bass, 0.0, 0.9, octave=3)
    comp(track, chords, 4, [(i * 0.5, [0, 1, 2, 1][i % 4] + 3, 0.5) for i in range(8)], piano, 0.25, 0.6, octave=3)
    pads(track, chords, 4, gain=0.8)
    for bar in range(len(chords)):
        for beat_in in (0, 2):
            track.place(kick(0.8), bar * 4 + beat_in, 0, 0.7)
        for beat_in in (1, 3):
            track.place(snare(0.55), bar * 4 + beat_in, 0.05, 0.6)
        for eighth in range(8):
            track.place(shaker(0.7 if eighth % 2 else 1.0), bar * 4 + eighth * 0.5, 0.35, 0.8)
    return track.render(reverb=0.22)


def test_field():
    """'Little Town Waltz': F major, 3/4, accordion over oom-pah-pah, a glockenspiel the second time."""
    a_chords = ["F", "F", "C7", "C7", "F", "F", "Bb", "Bb", "Gm", "C7", "F", "Dm", "Gm", "C7", "F", "F"]
    b_chords = ["Dm", "Dm", "Am", "Am", "Bb", "F", "Gm", "C7", "Dm", "Dm", "Am", "Am", "Bb", "C7", "F", "F"]
    a = seq("C5:1 F5:1 A5:1  G5:2 F5:1  E5:1 G5:1 Bb5:1  A5:2 G5:1  F5:1 A5:1 C6:1  D6:1.5 C6:0.5 A5:1 "
            "Bb5:1 D6:1 F6:1  D6:2 Bb5:1  G5:1 Bb5:1 D6:1  C6:1 Bb5:1 G5:1  A5:1 C6:1 F6:1  F6:1.5 E6:0.5 D6:1 "
            "Bb5:1 A5:1 G5:1  E5:1 G5:1 C6:1  A5:3  F5:2 R:1")
    b = seq("A5:1 D6:1 F6:1  E6:2 D6:1  C6:1 E6:1 A6:1  G6:2 E6:1  F6:1 D6:1 Bb5:1  C6:1.5 A5:0.5 F5:1 "
            "G5:1 Bb5:1 D6:1  C6:2 R:1  D6:1 F6:1 A6:1  G6:1.5 F6:0.5 E6:1  E6:1 C6:1 A5:1  B5:1 C6:1 E6:1 "
            "D6:1 F6:1 Bb6:1  A6:1 G6:1 E6:1  F6:3  R:3")
    chords = a_chords + a_chords + b_chords
    track = Track(152, len(chords) * 3)
    beat = track.line(a, accordion, 0, pan=0.0, gain=1.0)
    beat2 = track.line(a, accordion, beat, pan=-0.05, gain=0.9)
    track.line(a, glockenspiel, beat, pan=0.3, gain=0.8, octave=1)
    track.line(b, accordion, beat2, pan=0.0, gain=1.0)
    track.line(b, flute, beat2, pan=-0.3, gain=0.45, octave=-1)
    comp(track, chords, 3, [(0, -1, 1)], bass, 0.0, 0.9, octave=3)
    comp(track, chords, 3, [(1, 0, 0.6), (1, 1, 0.6), (1, 2, 0.6), (2, 0, 0.6), (2, 1, 0.6), (2, 2, 0.6)],
         pizzicato, 0.25, 0.45, octave=4)
    for bar in range(len(chords)):
        track.place(triangle(0.8), bar * 3, 0.4, 0.6 if bar % 2 == 0 else 0.0)
    return track.render(reverb=0.2)


def meadow():
    """'Wind over the Meadow': G major, 6/8 (counted in eighths), harp and an oboe, no drums."""
    chords = ["G", "Em", "C", "D", "G", "Bm", "C", "D", "Em", "C", "G", "D", "Em", "C", "Am", "D"]
    tune = seq("B5:3 D6:2 B5:1  G5:3 E5:3  E5:2 G5:1 C6:3  A5:4 F#5:2  G5:3 B5:2 D6:1  F#6:3 D6:3 "
               "E6:2 D6:1 C6:2 B5:1  A5:6  B5:3 E6:3  G6:3 E6:2 C6:1  D6:2 B5:1 G5:3  A5:3 D6:3 "
               "E6:2 F#6:1 G6:3  E6:3 C6:2 E6:1  C6:2 B5:1 A5:3  F#5:3 A5:3")
    all_chords = chords * 2
    track = Track(198, len(all_chords) * 6)
    beat = track.line(tune, oboe, 0, pan=0.0, gain=0.9)
    track.line(tune, flute, beat, pan=0.1, gain=1.0)
    track.line(tune, harp, beat, pan=-0.35, gain=0.35, octave=-1)
    comp(track, all_chords, 6, [(0, 0, 1), (1, 1, 1), (2, 2, 1), (3, 3, 1), (4, 2, 1), (5, 1, 1)], harp, -0.2, 0.7, octave=3)
    comp(track, all_chords, 6, [(0, -1, 6)], bass, 0.0, 0.5, octave=3)
    pads(track, all_chords, 6, gain=0.9)
    return track.render(reverb=0.3, room=2.0)


def inn():
    """'Hearthside': B-flat major, 4/4, slow: a music box over nylon-string guitar and a warm pad."""
    chords = ["Bb", "Gm", "Eb", "F", "Bb", "Gm", "Cm", "Bb", "Eb", "F", "Dm", "Gm", "Eb", "F", "Bb", "F7"]
    a = seq("D6:1 F6:1 Bb6:1.5 A6:0.5  G6:2 D6:1 Bb5:1  Eb6:1 G6:1 Bb6:1 G6:1  F6:3 R:1 "
            "D6:1 Bb5:1 F6:1.5 Eb6:0.5  D6:1 Bb5:1 G5:2  Eb6:1 C6:1 A5:1 C6:1  Bb5:3 R:1")
    b = seq("G6:1 Bb6:1 Eb6:1 D6:0.5 C6:0.5  C6:1.5 A5:0.5 F5:2  F5:1 A5:1 D6:1 C6:1  Bb5:2 G5:2 "
            "Eb6:1 G6:1 Bb6:1 G6:1  A6:1 F6:1 C7:2  Bb6:1.5 F6:0.5 D6:1 F6:1  Eb6:2 A5:1 C6:1")
    track = Track(76, len(chords) * 4)
    beat = track.line(a, music_box, 0, pan=0.1, gain=1.0, octave=1)
    track.line(b, music_box, beat, pan=0.1, gain=1.0, octave=1)
    comp(track, chords, 4, [(i * 0.5, [0, 1, 2, 3, 2, 1, 0, 1][i] , 0.5) for i in range(8)], guitar, -0.2, 0.75, octave=3)
    comp(track, chords, 4, [(0, -1, 2), (2, -1, 2)], bass, 0.0, 0.5, octave=3)
    pads(track, chords, 4, gain=0.7)
    return track.render(reverb=0.3, room=1.8)


# ---------------------------------------------------------------- sound effects (mono)

def env_decay(n, rate):
    return np.exp(-np.arange(n) / SR * rate)


def sweep(f0, f1, seconds, decay):
    t = np.arange(int(seconds * SR)) / SR
    f = f1 + (f0 - f1) * np.exp(-t * 18)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * decay)


def whoosh(seconds, bright=1.0):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    shape = np.sin(np.pi * np.clip(t / seconds, 0, 1)) ** 2
    hiss = smooth(noise(n), max(1, int(6 / bright)))
    return hiss * shape


def ring(freqs, seconds, decay):
    t = np.arange(int(seconds * SR)) / SR
    return sum(np.sin(2 * np.pi * f * t + rng.uniform(0, 6)) * np.exp(-t * decay * (1 + i * 0.6)) / (1 + i)
               for i, f in enumerate(freqs))


def placed(sound, seconds, total):
    """`sound` starting `seconds` in, cut or padded to `total` seconds."""
    n = int(total * SR)
    out = np.zeros(n)
    start = int(seconds * SR)
    end = min(n, start + len(sound))
    if end > start:
        out[start:end] = sound[: end - start]
    return out


def mixdown(*parts):
    n = max(len(p) for p in parts)
    out = np.zeros(n)
    for p in parts:
        out[: len(p)] += p
    return out / (np.max(np.abs(out)) + 1e-9) * 0.9


def sfx():
    s = {}
    slash = np.diff(noise(int(0.09 * SR) + 1)) * env_decay(int(0.09 * SR), 40)
    s["hit_dagger"] = mixdown(slash * 0.7, sweep(2400, 900, 0.07, 45) * 0.4)
    s["hit_sword"] = mixdown(np.diff(noise(int(0.12 * SR) + 1)) * env_decay(int(0.12 * SR), 30) * 0.8,
                             ring([1150, 1720, 2630, 3390], 0.45, 9) * 0.35, sweep(220, 90, 0.12, 25) * 0.6)
    s["hit_rod"] = mixdown(sweep(170, 80, 0.16, 22), ring([620, 1130], 0.12, 30) * 0.3)
    s["hit_punch"] = mixdown(sweep(130, 55, 0.14, 26), smooth(noise(int(0.05 * SR)), 8) * env_decay(int(0.05 * SR), 60) * 0.5)
    s["hit_monster"] = mixdown(sweep(220, 70, 0.15, 20), smooth(noise(int(0.08 * SR)), 4) * env_decay(int(0.08 * SR), 45) * 0.6)
    s["hit_arrow"] = mixdown(sweep(320, 120, 0.09, 40), np.diff(noise(int(0.03 * SR) + 1)) * env_decay(int(0.03 * SR), 90) * 0.5)
    sparkle = sum(placed(ring([f], 0.35, 10), i * 0.035, 0.5) for i, f in enumerate([2093, 2637, 3136, 4186]))
    s["crit"] = mixdown(sweep(160, 50, 0.25, 12), np.diff(noise(int(0.15 * SR) + 1)) * env_decay(int(0.15 * SR), 22) * 0.9, sparkle * 0.5)
    s["miss"] = whoosh(0.22, bright=1.5) * 0.6
    twang = additive(196, 0.25, [(k, 1.0 / k, 3 + 2 * k) for k in range(1, 8)], attack=0.002, release=0.15)
    s["bow_shot"] = mixdown(twang, whoosh(0.18, 2.0) * 0.5)
    t = np.arange(int(0.3 * SR)) / SR
    pop = np.sin(2 * np.pi * np.cumsum(500 * np.exp(-t * 9) + 90 + 30 * np.sin(2 * np.pi * 18 * t)) / SR) * np.exp(-t * 11)
    s["monster_die"] = mixdown(pop, smooth(noise(len(t)), 3) * np.exp(-t * 25) * 0.4)
    chime = np.zeros(int(1.2 * SR))
    for i, name in enumerate(["C6", "E6", "G6", "C7"]):
        note = glockenspiel(hz(midi(name)), 0.6, 1.0)
        start = int(i * 0.07 * SR)
        end = min(len(chime), start + len(note))
        chime[start:end] += note[: end - start]
    s["heal"] = mixdown(chime, whoosh(0.5, 3.0) * 0.12)
    t = np.arange(int(0.6 * SR)) / SR
    fall = np.sin(2 * np.pi * np.cumsum(520 * np.exp(-t * 3.5) + 60) / SR) * np.exp(-t * 4) * 0.5
    thud = placed(sweep(110, 50, 0.2, 25), 0.35, 0.6)
    s["play_dead"] = mixdown(fall, thud)
    fanfare = np.zeros(int(1.6 * SR))
    for at, name, length in [(0.0, "C5", 0.12), (0.12, "E5", 0.12), (0.24, "G5", 0.12), (0.36, "C6", 0.9)]:
        for m in ([midi(name)] if length < 0.5 else [midi("C5"), midi("E5"), midi("G5"), midi(name)]):
            note = brass(hz(m), length, 1.0)
            start = int(at * SR)
            end = min(len(fanfare), start + len(note))
            fanfare[start:end] += note[: end - start]
    s["level_up"] = mixdown(fanfare, placed(sparkle, 0.36, len(fanfare) / SR) * 0.6)
    blip = np.zeros(int(0.35 * SR))
    for i, name in enumerate(["E6", "B6"]):
        note = glockenspiel(hz(midi(name)), 0.15, 1.0)
        start = int(i * 0.06 * SR)
        end = min(len(blip), start + len(note))
        blip[start:end] += note[: end - start]
    s["pickup"] = mixdown(blip)
    # The random state is put back afterwards, so the music (made next) comes out the same.
    state = rng.bit_generator.state
    skill_sounds(s)
    rng.bit_generator.state = state
    for name, sound in s.items():
        # A short fade in and out so nothing clicks.
        fade = min(64, len(sound) // 4)
        sound[:fade] *= np.linspace(0, 1, fade)
        sound[-fade:] *= np.linspace(1, 0, fade)
        write_wav(OUT / "sfx" / f"{name}.wav", sound[np.newaxis, :])


def notes(instrument, names, gap, length, total):
    """Notes one after another, `gap` seconds apart."""
    out = np.zeros(int(total * SR))
    for i, name in enumerate(names):
        out += placed(instrument(hz(midi(name)), length, 1.0), i * gap, total)
    return out


def skill_sounds(s):
    """The skills' sounds (see src/skills): casting, each bolt, blows, blasts, buffs, a theft,
    and a refusal. Made after the others, so theirs come out the same as before."""
    t = np.arange(int(0.7 * SR)) / SR
    shimmer = sum(np.sin(2 * np.pi * f * (1 + 0.25 * t) * t) * (0.5 + 0.5 * np.sin(2 * np.pi * 11 * t)) / (1 + i)
                  for i, f in enumerate([880, 1320, 1760]))
    s["cast"] = mixdown(shimmer * np.sin(np.pi * t / t[-1]) ** 2, whoosh(0.7, 4.0) * 0.15)

    n = int(0.55 * SR)
    roar = smooth(noise(n), 5) * env_decay(n, 7)
    crackle = np.diff(noise(n + 1)) * (rng.random(n) < 0.02) * env_decay(n, 9)
    s["fire_bolt"] = mixdown(roar, sweep(320, 70, 0.55, 6) * 0.8, crackle * 0.6)

    crack = np.diff(noise(int(0.05 * SR) + 1)) * env_decay(int(0.05 * SR), 80)
    s["cold_bolt"] = mixdown(ring([2637, 3520, 4699, 5588], 0.5, 9) * 0.6, crack, sweep(900, 400, 0.2, 20) * 0.3)

    n = int(0.6 * SR)
    gate = np.repeat(rng.random(n // 220 + 1) < 0.45, 220)[:n]
    zap = np.diff(noise(n + 1)) * gate * env_decay(n, 6)
    s["lightning_bolt"] = mixdown(zap, sweep(95, 38, 0.6, 5) * 0.9)

    t = np.arange(int(0.5 * SR)) / SR
    wail = np.sin(2 * np.pi * np.cumsum(620 * np.exp(-t * 4) + 140 + 40 * np.sin(2 * np.pi * 7 * t)) / SR) * np.exp(-t * 5)
    s["napalm_beat"] = mixdown(wail, whoosh(0.5, 0.8) * 0.5)

    s["bash"] = mixdown(sweep(170, 42, 0.3, 12), ring([980, 1470, 2230], 0.4, 10) * 0.45,
                        np.diff(noise(int(0.14 * SR) + 1)) * env_decay(int(0.14 * SR), 25) * 0.9)

    n = int(0.9 * SR)
    boom = smooth(noise(n), 9) * env_decay(n, 4)
    s["magnum_break"] = mixdown(boom, sweep(130, 32, 0.9, 3.5), np.diff(noise(n + 1)) * env_decay(n, 14) * 0.5)

    s["buff"] = mixdown(notes(harp, ["G5", "B5", "D6", "G6"], 0.06, 0.5, 0.8), whoosh(0.6, 3.0) * 0.15)

    s["steal"] = mixdown(whoosh(0.16, 2.5) * 0.7, placed(notes(glockenspiel, ["A6", "E7"], 0.05, 0.25, 0.35), 0.1, 0.45))

    s["skill_fail"] = mixdown(notes(lambda f, d, v: additive(f, d, [(1, 1.0, 8), (2, 0.3, 14)], attack=0.004, release=0.05),
                                    ["E4", "C4"], 0.09, 0.12, 0.25))

    # The body of a blow, layered under the weapon's sound (see src/audio.rs): a short low punch,
    # and a heavier one with a crunch for crits and killing blows.
    n = int(0.16 * SR)
    s["impact"] = mixdown(sweep(150, 48, 0.16, 26), smooth(noise(n), 6) * env_decay(n, 70) * 0.5)
    n = int(0.3 * SR)
    s["impact_heavy"] = mixdown(sweep(120, 34, 0.3, 14), smooth(noise(n), 3) * env_decay(n, 40) * 0.7,
                                np.diff(noise(n + 1)) * env_decay(n, 90) * 0.4)


# ---------------------------------------------------------------- the controller's speaker (mono)

def looped(sound, fade):
    """A seamless loop: the last `fade` seconds cross-fade into the start, then are cut."""
    n = int(fade * SR)
    head, tail = sound[:n].copy(), sound[-n:]
    ramp = np.linspace(0, 1, n)
    out = sound[:-n].copy()
    out[:n] = head * ramp + tail * (1 - ramp)
    return out


def band(x, low_width, high_width):
    """A crude band pass: smoothed with `high_width` minus smoothed with `low_width` (wider)."""
    return smooth(x, high_width) - smooth(x, low_width)


def chirp(f0, f1, seconds, trill=0.0, trill_rate=0.0):
    t = np.arange(int(seconds * SR)) / SR
    f = f0 + (f1 - f0) * (t / seconds) + trill * np.sin(2 * np.pi * trill_rate * t)
    shape = np.sin(np.pi * np.clip(t / seconds, 0, 1)) ** 1.5
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * shape


def controller_ambience():
    """Sounds for the DualSense's own speaker (see src/dualsense): small, close-up sounds of the
    world around the character. The speaker is tiny, so everything sits above ~400 Hz. Made with
    their own random seed, so the music and effects above never change because of them."""
    global rng
    saved, rng = rng, np.random.default_rng(23)
    out = OUT / "controller"
    s = {}
    # Birdsong: a few short phrases, picked at random by the game.
    s["bird_1"] = mixdown(*[placed(chirp(3200 + 400 * i, 4200, 0.09), 0.11 * i, 0.6) for i in range(4)])
    s["bird_2"] = mixdown(placed(chirp(2500, 3800, 0.18, 300, 40), 0, 0.5), placed(chirp(3800, 2600, 0.12), 0.24, 0.5))
    s["bird_3"] = mixdown(*[placed(chirp(4400, 3400, 0.05), 0.07 * i, 0.5) for i in range(6)])
    s["bird_4"] = mixdown(placed(chirp(2000, 2900, 0.3, 120, 18), 0, 0.7), placed(chirp(2900, 3300, 0.15), 0.38, 0.7))
    # A gust of wind: soft, swelling hiss.
    n = int(2.6 * SR)
    t = np.arange(n) / SR
    s["wind"] = mixdown(band(noise(n), 40, 6) * np.sin(np.pi * t / t[-1]) ** 2 * (0.7 + 0.3 * np.sin(2 * np.pi * 1.3 * t)))
    # Leaves rustling overhead: crackly bursts.
    n = int(1.4 * SR)
    t = np.arange(n) / SR
    gate = np.repeat(rng.random(n // 160 + 1) < 0.35, 160)[:n]
    s["leaves"] = mixdown(np.diff(noise(n + 1)) * gate * np.sin(np.pi * t / t[-1]) ** 2)
    # A stream: a babbling bed with bubbles, looped.
    n = int(6.0 * SR)
    bed = band(noise(n), 60, 8) * 0.6
    bubbles = np.zeros(n)
    for _ in range(70):
        start = rng.uniform(0, 5.6)
        f0 = rng.uniform(500, 1300)
        bubbles += placed(chirp(f0, f0 * 1.6, rng.uniform(0.03, 0.07)) * rng.uniform(0.2, 0.6), start, 6.0)
    s["water_loop"] = looped(mixdown(bed, bubbles), 0.4)
    # A fire: crackle and pops over a soft roar, looped.
    n = int(5.0 * SR)
    roar = band(noise(n), 30, 10) * 0.35
    pops = np.zeros(n)
    for _ in range(60):
        start = rng.uniform(0, 4.6)
        length = int(rng.uniform(0.004, 0.02) * SR)
        pops += placed(np.diff(noise(length + 1)) * np.exp(-np.arange(length) / length * 4) * rng.uniform(0.3, 1.0), start, 5.0)
    s["fire_loop"] = looped(mixdown(roar, pops), 0.4)
    # Tall grass brushing past: a soft swish, looped (the game sets its volume by how fast you
    # wade through it).
    n = int(3.0 * SR)
    t = np.arange(n) / SR
    swish = band(noise(n), 24, 4) * (0.55 + 0.45 * np.sin(2 * np.pi * 2.2 * t) ** 2)
    s["grass_loop"] = looped(mixdown(swish), 0.3)
    for name, sound in s.items():
        fade = min(64, len(sound) // 4)
        if not name.endswith("_loop"):
            sound[:fade] *= np.linspace(0, 1, fade)
            sound[-fade:] *= np.linspace(1, 0, fade)
        write_wav(out / f"{name}.wav", sound[np.newaxis, :] * 0.8)
    rng = saved


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else None
    if only in (None, "controller"):
        print("controller speaker:")
        controller_ambience()
    if only in (None, "sfx"):
        print("sound effects:")
        sfx()
    if only in (None, "bgm"):
        print("music:")
        for name, piece in (("training_area", training_area), ("test_field", test_field), ("meadow", meadow), ("inn", inn)):
            write_wav(OUT / "bgm" / f"{name}.wav", piece())


if __name__ == "__main__":
    main()
