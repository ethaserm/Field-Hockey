#!/usr/bin/env python3
"""Renders every sound in the game from scratch (no samples) to packages/client/src/sounds/*.mp3.

Needs numpy, scipy and ffmpeg:  python3 tools/render-sounds.py [name ...]
Loops are periodic, with PAD seconds wrapped on each end so MP3 padding can't cause a gap;
the game loops from PAD to PAD + length (see audio.ts).
"""
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.signal import butter, sosfilt, sosfiltfilt

SR = 44100
PAD = 0.15
OUT = Path(__file__).resolve().parent.parent / 'packages/client/src/sounds'
rng = np.random.default_rng(11)


def T(d): return np.arange(int(d * SR)) / SR
def filt(x, lo=None, hi=None, order=2):
    if lo and hi: s = butter(order, [lo, hi], 'band', fs=SR, output='sos')
    elif lo: s = butter(order, lo, 'high', fs=SR, output='sos')
    else: s = butter(order, hi, 'low', fs=SR, output='sos')
    return sosfilt(s, x, axis=-1)
def noise(d): return rng.standard_normal(int(d * SR))
def decay(d, tau, attack=0.0005):
    t = T(d)
    return np.minimum(1, t / attack) * np.exp(-t / tau)
def modes(d, table):
    """Struck object: (frequency, level, decay time)."""
    t = T(d)
    return sum(a * np.sin(2 * np.pi * f * t + rng.uniform(0, 0.6)) * np.exp(-t / tau) for f, a, tau in table)
def put(dst, src, at, gain=1.0, wrap=False):
    i = int(at * SR)
    if wrap:
        idx = (i + np.arange(src.shape[-1])) % dst.shape[-1]
        np.add.at(dst, idx, src * gain) if dst.ndim == 1 else [np.add.at(dst[c], idx, src * gain) for c in range(2)]
    else:
        n = min(src.shape[-1], dst.shape[-1] - i)
        if n > 0: dst[..., i:i + n] += src[..., :n] * gain
def space(x, seconds=1.6, wet=0.35, loop=False, bright=3500, pre=0.03):
    """Open-air stadium reverb: stereo decaying noise, duller as it fades."""
    x = np.atleast_2d(x)
    if x.shape[0] == 1: x = np.repeat(x, 2, 0)
    n = int(seconds * SR)
    ir = rng.standard_normal((2, n)) * np.exp(-np.arange(n) / (seconds * SR / 5))
    ir = np.concatenate([np.zeros((2, int(pre * SR))), filt(ir, 150, bright)], 1)
    ir /= np.sqrt((ir ** 2).sum(1, keepdims=True))
    size = x.shape[1] if loop else x.shape[1] + ir.shape[1]
    if ir.shape[1] > size: ir = ir[:, :size]
    y = np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(ir, size), size)
    dry = np.zeros((2, size)); dry[:, :x.shape[1]] = x
    return dry * (1 - wet) + y * wet
def fades(x, i=0.0, o=0.05):
    n = x.shape[-1]
    e = np.ones(n)
    if i: k = int(i * SR); e[:k] = np.sin(np.linspace(0, np.pi / 2, k)) ** 2
    if o: k = min(n, int(o * SR)); e[-k:] *= np.cos(np.linspace(0, np.pi / 2, k)) ** 2
    return x * e


# ---- voices
VOWELS = {  # formant frequency, level, bandwidth
    'a': [(750, 1, 120), (1200, .6, 130), (2550, .25, 190), (3500, .12, 260)],
    'o': [(480, 1, 100), (850, .55, 110), (2500, .12, 190), (3400, .06, 260)],
    'u': [(330, 1, 80), (750, .3, 100), (2300, .06, 180), (3300, .03, 260)],
    'e': [(520, 1, 100), (1800, .45, 140), (2550, .3, 200), (3500, .12, 260)],
}
def voice(d, f0, v0, v1=None, breath=0.12):
    """One person: harmonics of a wavering pitch, shaped by the vowel(s)."""
    n = int(round(d * SR))
    t = np.arange(n) / SR
    f = np.broadcast_to(f0, n) * (1 + 0.012 * np.sin(2 * np.pi * rng.uniform(4.5, 6.5) * t + rng.uniform(0, 6)))
    f = f * (1 + 0.008 * np.interp(t, np.linspace(0, d, 12), rng.standard_normal(12)))
    ph = 2 * np.pi * np.cumsum(f) / SR + rng.uniform(0, 6)
    scale = rng.uniform(0.92, 1.16)  # size of the person
    mid = float(np.mean(f))
    m = np.linspace(0, 1, n)
    out = np.zeros(n)
    for k in range(1, int(min(4200 / mid, 26)) + 1):
        def env(v): return sum(a / (1 + ((k * mid - F * scale) / (B * 1.6)) ** 2) for F, a, B in VOWELS[v])
        a0 = env(v0); a1 = env(v1) if v1 else a0
        out += (a0 + (a1 - a0) * m) * k ** -0.35 * np.sin(k * ph + rng.uniform(0, 6))
    return out + breath * filt(rng.standard_normal(n), 600, 3500)

def crowd_shout(d, people, vowels, pitch, contour, spread=0.35, hold=(0.6, 1.0), late=0.3):
    """Many people making the same noise, each in their own way. contour: pitch over the shout."""
    out = np.zeros((2, int(d * SR)))
    for _ in range(people):
        start = abs(rng.normal(0, late))
        dur = (d - start - 0.05) * rng.uniform(*hold)
        if dur < 0.2: continue
        n = int(dur * SR)
        base = (rng.normal(1.0, .16) if rng.random() < .62 else rng.normal(1.75, .2)) * pitch
        c = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, len(contour)), contour) * rng.uniform(1 - spread / 3, 1 + spread / 3)
        v = voice(n / SR, base * c, *vowels[rng.integers(len(vowels))], breath=0.3)
        e = np.minimum(1, np.arange(n) / SR / rng.uniform(.06, .25)) * np.linspace(1, 0, n) ** rng.uniform(.5, 1.4)
        p = rng.uniform(.1, .9)
        g = rng.lognormal(0, .5)
        v = v * e * g
        put(out[0], v, start, np.sqrt(1 - p)); put(out[1], v, start, np.sqrt(p))
    return out / np.sqrt(people)

def babble(d, density, pitch, lift=0.0):
    """Thousands of overlapping syllables, wrapping round for a seamless loop."""
    grains = []
    for _ in range(170):
        dur = rng.uniform(.12, .34)
        base = (rng.normal(118, 16) if rng.random() < .6 else rng.normal(205, 24)) * pitch
        v = rng.choice(list(VOWELS), 2)
        g = voice(dur, base * np.linspace(rng.uniform(.92, 1.12), rng.uniform(.9, 1.08), int(dur * SR)), v[0], v[1], .2)
        k = np.hanning(len(g)) ** .6
        grains.append(g * k)
    out = np.zeros((2, int(d * SR)))
    n = int(d * density)
    at = rng.uniform(0, d, n)
    swell = 1 + .16 * np.sin(2 * np.pi * at / d + 1) + .12 * np.sin(6 * np.pi * at / d)
    for i in range(n):
        g = grains[rng.integers(len(grains))]
        level = rng.lognormal(-.4, .7) * swell[i]
        p = rng.uniform(.05, .95)
        idx = (int(at[i] * SR) + np.arange(len(g))) % out.shape[1]
        out[0][idx] += g * level * np.sqrt(1 - p); out[1][idx] += g * level * np.sqrt(p)
    out /= out.std()
    air = np.fft.rfft(rng.standard_normal((2, out.shape[1])))  # periodic wash
    f = np.fft.rfftfreq(out.shape[1], 1 / SR)
    air *= 1 / (1 + (f / 700) ** 2) * np.minimum(1, f / 120)
    air = np.fft.irfft(air, out.shape[1]); air /= air.std()
    return out + air * (.35 + lift)

CLAPS = []
def clap():
    if not CLAPS:
        for _ in range(40):
            f = rng.uniform(900, 2100)
            c = filt(noise(.05), f * .6, f * 1.7) * decay(.05, rng.uniform(.005, .011))
            CLAPS.append(c / np.abs(c).max())
    return CLAPS[rng.integers(len(CLAPS))]
def claps_at(out, at, people, spread=.022, gain=1.0, wrap=False):
    for _ in range(people):
        p = rng.uniform(.1, .9)
        c = clap() * rng.lognormal(0, .4) * gain
        t = max(0, at + rng.normal(0, spread))
        idx = int(t * SR) + np.arange(len(c))
        if wrap: idx %= out.shape[1]
        elif idx[-1] >= out.shape[1]: continue
        out[0][idx] += c * np.sqrt(1 - p); out[1][idx] += c * np.sqrt(p)


# ---- effects: stick, ball, goal
def stick(weight, bright, d=.35):
    """Composite stick on a hard plastic ball: a crack, a woody ring and a little body."""
    j = rng.uniform(.95, 1.05)
    x = modes(d, [(170 * j, .9 * weight, .03), (430 * j, .7 * weight, .02), (1080 * j, .9, .014), (1720 * j, .7, .011),
                  (2650 * j, .6 * bright, .008), (3900 * j, .45 * bright, .006), (5600 * j, .3 * bright, .004)])
    x += filt(noise(d), 1500, 9000) * decay(d, .0035) * 1.1 * bright
    x += filt(noise(d), 300, 1500) * decay(d, .014) * .7 * weight
    return x
def hit(k): return lambda: space(np.tanh(stick(1.25 + .1 * k, 1.1) * 1.5), .7, .16)
def shot(k): return lambda: space(np.tanh((stick(1.9, 1.2, .5) + modes(.5, [(92, 1.1, .06)])) * 2.1), 1.1, .22)
def push(k):
    def f():
        x = stick(.5, .45) * .7
        s = filt(noise(.35), 900, 3800) * np.exp(-((T(.35) - .05) / .035) ** 2) * .35  # the stick dragging the ball
        y = np.zeros(int(.4 * SR)); put(y, s, 0); put(y, x, .045)
        return space(y, .4, .1)
    return f
def tick(k): return lambda: space(stick(.3, .35, .12) * decay(.12, .02), .3, .08)
def trap(): return space(filt(stick(.6, .5, .2), None, 3200), .3, .1)
def clash():
    y = np.zeros(int(.45 * SR))
    for at, g in [(0, 1), (.028, .55), (.07, .3)]:
        put(y, modes(.2, [(620, .8, .02), (1340, 1, .022), (2130, .7, .015), (3350, .5, .01)]) + filt(noise(.2), 2000, 8000) * decay(.2, .004), at, g)
    return space(y, .6, .15)
def backboard():
    d = .9
    x = modes(d, [(74, 1.5, .11), (118, 1.5, .09), (187, 1.2, .075), (263, 1, .06), (391, .8, .045), (560, .6, .03), (835, .45, .022), (1290, .35, .014)])
    x += filt(noise(d), 200, 2600) * decay(d, .02) * 1.6 + filt(noise(d), 60, 400) * decay(d, .06) * 1.2
    x += filt(noise(d), 2500, 8000) * decay(d, .003) * .8
    return space(np.tanh(x * 1.1), 1.8, .28)
def post():
    x = modes(1.6, [(713, .8, .3), (1466, 1, .42), (2391, .8, .33), (3578, .55, .22), (5010, .4, .14), (6630, .25, .08)])
    return space(x + filt(noise(1.6), 3000, 9000) * decay(1.6, .003) * 1.5, 1.2, .2)
def board():
    x = modes(.4, [(130, 1, .05), (240, .9, .04), (455, .6, .025), (900, .3, .012)]) + filt(noise(.4), 150, 1800) * decay(.4, .02)
    return space(x, .8, .2)
def net():
    t = T(.55)
    x = filt(noise(.55), 900, 5200) * np.exp(-((t - .07) / .07) ** 2) + .4 * filt(noise(.55), 1500, 6000) * np.exp(-((t - .24) / .08) ** 2)
    return space(x * (1 + .5 * np.sin(2 * np.pi * 47 * t)), .5, .1)
def pads():
    x = modes(.35, [(98, 1.4, .05), (165, 1, .035), (310, .4, .02)]) + filt(noise(.35), 150, 1300) * decay(.35, .022) * 1.3
    return space(x, .7, .18)
def turf(): return space(modes(.2, [(115, 1, .025), (210, .5, .015)]) + filt(noise(.2), 400, 3000) * decay(.2, .008) * .5, .3, .08)

def blast(d, level=1.0):
    """A pea whistle: two close tones chopped by the rattling pea, plus breath."""
    n = int(d * SR); t = np.arange(n) / SR
    rate = 34 + 5 * np.interp(t, np.linspace(0, d, 14), rng.standard_normal(14))
    pea = .5 + .5 * np.sin(2 * np.pi * np.cumsum(rate) / SR)
    rise = 1 - .07 * np.exp(-t / .018)
    x = 0
    for f, a in [(2810, 1), (3090, .75), (5640, .16), (6180, .1)]:
        x = x + a * np.sin(2 * np.pi * np.cumsum(f * rise * (1 + .018 * pea)) / SR)
    x = x * (.45 + .55 * pea) + filt(rng.standard_normal(n), 2200, 7000) * .22
    return fades(x, .012, .045) * level
def whistle(parts):
    def f():
        y = np.zeros(int((max(a + d for a, d in parts) + .02) * SR))
        for a, d in parts: put(y, blast(d), a)
        return space(y, 1.5, .2, bright=6000, pre=.06)
    return f


# ---- crowd
def bed(): return space(babble(12, 420, 1.0), 1.4, .45, loop=True, bright=2600)
def tense():
    x = babble(8, 520, 1.45, .5)
    for _ in range(26):  # shouts of "go on!"
        at = rng.uniform(0, 8); dur = rng.uniform(.35, .8); p = rng.uniform(.1, .9)
        n = int(dur * SR)
        s = voice(dur, rng.uniform(210, 400) * np.linspace(1.08, .9, n), 'o', 'a', .3) * np.hanning(n) * rng.uniform(.5, 1.1)
        idx = (int(at * SR) + np.arange(n)) % x.shape[1]
        x[0][idx] += s * np.sqrt(1 - p); x[1][idx] += s * np.sqrt(p)
    return space(x, 1.4, .42, loop=True, bright=3200)
def roar():
    d = 6
    x = crowd_shout(d, 230, [('a',), ('e', 'a'), ('a', 'e'), ('o', 'a')], 235, [.8, 1.12, 1.08, 1.0, .92, .85], hold=(.35, 1), late=.22) * 1.4
    wash = filt(rng.standard_normal((2, int(d * SR))), 350, 3800)
    x += wash / wash.std() * x.std() * .8 * np.interp(T(d), [0, .25, 1.6, 4, d], [0, 1, .8, .35, 0])
    for _ in range(60):  # whistles and whoops
        p = rng.uniform(.1, .9); n = int(rng.uniform(.25, .6) * SR); at = rng.uniform(.4, 4.6)
        s = np.sin(2 * np.pi * np.cumsum(np.linspace(1, rng.uniform(1.15, 1.5), n) * rng.uniform(1500, 2500)) / SR) * np.hanning(n) * .035
        put(x[0], s, at, np.sqrt(1 - p)); put(x[1], s, at, np.sqrt(p))
    for at in np.arange(1.2, 5.5, .012): claps_at(x, at, 3, .1, .05)
    return fades(space(x, 1.8, .36), .02, 1.8)
def ooh(): return fades(space(crowd_shout(2.3, 170, [('u', 'o'), ('o',), ('u',)], 215, [.85, 1.18, 1.05, .82, .7], hold=(.55, 1), late=.09), 1.6, .4), .02, .7)
def aww(): return fades(space(crowd_shout(2.4, 160, [('a', 'o'), ('o',), ('a', 'u')], 205, [1.12, 1.05, .85, .7, .62], hold=(.6, 1), late=.13), 1.6, .4), .02, .8)
def applause():
    x = np.zeros((2, int(4.5 * SR)))
    for at in np.arange(.1, 4.2, .005):
        claps_at(x, at, 1 + (rng.random() < .8), .01, np.interp(at, [0, .5, 2, 4.2], [.2, 1, .8, .1]))
    x += crowd_shout(4.5, 26, [('e', 'a'), ('a',)], 230, [.9, 1.1, 1], hold=(.12, .35), late=1.0) * .3
    return fades(space(x, 1.4, .3, bright=6000), .1, 1.4)

def chant(bpm, melody, beats, drum, claps, root):
    """A section of the crowd singing over a drum. melody: (beat, length, semitones, vowels)."""
    def f():
        b = 60 / bpm; d = beats * b
        n = int(d * SR)
        x = np.zeros((2, n))
        for _ in range(70):
            octave = 1 if rng.random() < .68 else 2
            tune = rng.normal(0, .018); late = rng.normal(0, .028); p = rng.uniform(.2, .8); g = rng.lognormal(0, .35)
            for at, length, semi, vs in melody:
                m = int(length * b * SR * rng.uniform(.86, .97))
                f0 = root * octave * 2 ** (semi / 12) * (1 + tune + rng.normal(0, .006))
                scoop = 1 - .05 * np.exp(-np.arange(m) / SR / .05)
                s = voice(m / SR, f0 * scoop, *vs, breath=.22) * np.minimum(1, np.arange(m) / SR / .04) * np.minimum(1, np.arange(m)[::-1] / SR / .06) * g
                idx = (int((at * b + late) * SR) + np.arange(len(s))) % n
                x[0][idx] += s * np.sqrt(1 - p); x[1][idx] += s * np.sqrt(p)
        x /= x.std()
        t = T(.5)
        boom = np.sin(2 * np.pi * np.cumsum(72 + 60 * np.exp(-t / .02)) / SR) * np.exp(-t / .13) + filt(noise(.5), 100, 900) * np.exp(-t / .03) * .5
        for at in drum:
            idx = (int(at * b * SR) + np.arange(len(boom))) % n
            x[:, idx] += boom * 3.6
        for at in claps: claps_at(x, at * b, 60, .016, .33, wrap=True)
        return space(x, 1.6, .42, loop=True, bright=3600)
    return f
O, OA, A = ('o',), ('o', 'a'), ('a',)
home_chant = chant(112, [(0, 1.5, 0, O), (1.5, .5, 0, O), (2, 1, 4, O), (3, 1, 2, O), (4, 1.5, 0, O), (5.5, .5, -3, O), (6, 2, 0, OA),
                         (8, 1.5, 5, O), (9.5, .5, 5, O), (10, 1, 4, O), (11, 1, 2, O), (12, 3, 0, OA)],
                   16, [0, 1.5, 2, 4, 5.5, 6, 8, 9.5, 10, 12, 13.5, 14], [15, 15.5, 7, 7.5], 147)
away_chant = chant(128, [(0, 1, 0, A), (1, 1, 0, A), (4, 1, 3, A), (5, 1, 0, A), (8, .5, 5, O), (8.5, .5, 5, O), (9, 1, 3, O), (10, 1.5, 0, OA)],
                   16, [0, 1, 2, 2.5, 3, 4, 5, 6, 6.5, 7, 8, 9, 10, 12, 12.5, 13, 14, 14.5, 15], [2, 2.5, 3, 6, 6.5, 7, 12, 12.5, 13, 14, 14.5, 15], 165)


# ---- theme music (loops): D minor, 126 bpm, 16 bars
def music():
    bpm = 126; b = 60 / bpm; bars = 16; n = int(round(bars * 4 * b * SR)); x = np.zeros((2, n))
    def add(s, at, g=1.0, pan=.5):
        idx = (int(at * b * SR) + np.arange(s.shape[-1])) % n
        x[0][idx] += s * g * np.sqrt(2 * (1 - pan)); x[1][idx] += s * g * np.sqrt(2 * pan)
    hz = lambda m: 440 * 2 ** ((m - 69) / 12)
    def saw(m, d, det=.006, cut=2600, att=.01, voices=5):
        t = T(d); s = 0
        for i in range(voices):
            f = hz(m) * (1 + det * (i - (voices - 1) / 2) / 2)
            ph = (f * t + rng.random()) % 1
            s = s + 2 * ph - 1
        s = filt(s / voices, 40, cut)
        return s * np.minimum(1, t / att) * np.minimum(1, t[::-1] / .03)
    t = T(.4)
    kick = np.tanh(1.6 * np.sin(2 * np.pi * np.cumsum(48 + 130 * np.exp(-t / .025)) / SR) * np.exp(-t / .13))
    snare = filt(noise(.3), 900, 8000) * decay(.3, .07) + .7 * modes(.3, [(190, 1, .05), (285, .5, .035)])
    hat = filt(noise(.09), 7000) * decay(.09, .018)
    openhat = filt(noise(.3), 6500) * decay(.3, .09)
    tom = lambda f: np.sin(2 * np.pi * np.cumsum(f * (1 + .6 * np.exp(-T(.35) / .03))) / SR) * decay(.35, .11)
    roots = [38, 38, 34, 36, 38, 38, 41, 36, 34, 36, 38, 38, 34, 36, 33, 33]
    chords = {38: [62, 65, 69], 34: [58, 62, 65], 36: [60, 64, 67], 41: [60, 65, 69], 33: [61, 64, 69]}
    for bar in range(bars):
        at = bar * 4; r = roots[bar]; full = bar >= 4
        for k in ([0, 1, 2, 3] if full else [0, 1.5, 2, 3.5]): add(kick, at + k, .95)
        if bar % 8 != 7:
            for k in (1, 3): add(snare, at + k, .55)
        else:
            for i in range(16): add(snare if i % 4 == 0 else tom(95 + 12 * (i % 8)), at + i / 4, .25 + .03 * i, .3 + .4 * (i % 2))
        for i in range(8): add(openhat if i % 2 and full else hat, at + i / 2, .2, .62)
        if full:
            for i in range(16): add(hat, at + i / 4, .1, .35)
        for i in range(8):  # driving bass
            m = r + (12 if i in (3, 6) else 0)
            s = saw(m, b * .46, .004, 700, .005, 3)
            add(np.tanh(s * 2.5) * np.exp(-T(b * .46) / .25), at + i / 2, .5)
        for i, m in enumerate(chords[r]):  # brass stabs, pads underneath
            for k, l in [(0, .7), (1.5, .4), (2.5, .9)] if full else [(0, 1.2)]:
                add(saw(m, l * b, .012, 3300, .012) * np.exp(-T(l * b) / .3), at + k, .33, .35 + .15 * i)
            add(saw(m - 12, 4 * b, .02, 900, .25), at, .14, .3 + .2 * i)
    # The tune: a rising horn call, answered.
    tune = [(0, .75, 62), (.75, .25, 65), (1, 1, 69), (2, .75, 74), (2.75, .25, 72), (3, 1, 69),
            (4, .75, 70), (4.75, .25, 69), (5, 1, 65), (6, 2, 67),
            (8, .75, 62), (8.75, .25, 65), (9, 1, 69), (10, .75, 77), (10.75, .25, 76), (11, 1, 72), (12, 1, 74), (13, .5, 72), (13.5, .5, 70), (14, 2, 69)]
    for start in (16, 32, 48):
        for at, l, m in tune:
            for o, g in [(0, .42), (12, .16 if start == 48 else .08)]: add(saw(m + o, l * b * .95, .01, 4200, .02, 4), start + at, g, .5)
    return space(np.tanh(x * .55), 1.3, .16, loop=True, bright=5000)


SOUNDS = {  # name: (render, peak level, loop, bitrate)
    **{f'hit{i}': (hit(i), .9, False, 96) for i in (1, 2, 3)},
    **{f'shot{i}': (shot(i), .97, False, 96) for i in (1, 2)},
    **{f'push{i}': (push(i), .7, False, 80) for i in (1, 2)},
    **{f'tick{i}': (tick(i), .5, False, 64) for i in (1, 2, 3)},
    'trap': (trap, .6, False, 80), 'clash': (clash, .8, False, 80), 'backboard': (backboard, .98, False, 112),
    'post': (post, .85, False, 96), 'board': (board, .8, False, 80), 'net': (net, .6, False, 80),
    'pads': (pads, .9, False, 80), 'turf': (turf, .6, False, 64),
    'whistle': (whistle([(0, .28)]), .6, False, 80), 'whistle-long': (whistle([(0, .95)]), .6, False, 80),
    'whistle-end': (whistle([(0, .35), (.5, .35), (1.0, 1.3)]), .6, False, 80),
    'bed': (bed, .8, True, 96), 'tense': (tense, .85, True, 96),
    'roar': (roar, .95, False, 112), 'ooh': (ooh, .9, False, 96), 'aww': (aww, .9, False, 96), 'applause': (applause, .85, False, 96),
    'chant-home': (home_chant, .9, True, 96), 'chant-away': (away_chant, .9, True, 96),
    'music': (music, .9, True, 112),
}

def main():
    global rng
    OUT.mkdir(exist_ok=True)
    for name in sys.argv[1:] or SOUNDS:
        fn, peak, loop, rate = SOUNDS[name]
        rng = np.random.default_rng(sum(map(ord, name)) * 7)
        CLAPS.clear()
        x = np.atleast_2d(fn())
        x = x / np.abs(x).max() * peak
        length = x.shape[1] / SR
        if loop: x = np.concatenate([x[:, -int(PAD * SR):], x, x[:, :int(PAD * SR)]], 1)
        else: x = fades(x, 0, min(.05, length / 4))
        # Peaks matter for hits; long crowd sounds and mono-ish hits both go out as joint stereo.
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-map_metadata', '-1',
                        '-c:a', 'libmp3lame', '-b:a', f'{rate}k', str(OUT / f'{name}.mp3')],
                       input=x.T.astype('<f4').tobytes(), check=True)
        print(f'{name:13} {length:6.3f}s  rms {x.std():.3f}')

main()
