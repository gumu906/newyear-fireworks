"""Generate deterministic local test media for the optical/audio pipeline.

Usage:
  python scripts/make-fixtures.py
Outputs into tests/fixtures/: 4 PNG photos, 1 WAV melody (16s, 120 BPM), 1 LRC, 1 TXT.
"""
from __future__ import annotations

import math
import random
import struct
import wave
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tests" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)

FONT_PATHS = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\segoeui.ttf",
]


def font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for p in FONT_PATHS:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def vgrad(size, top, bottom):
    w, h = size
    img = Image.new("RGB", size, top)
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        c = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
        for x in range(w):
            px[x, y] = c
    return img


def make_photo(name: str, palette, title: str, subtitle: str, kind: str):
    rnd = random.Random(name)
    w, h = 1600, 1200
    img = vgrad((w, h), palette[0], palette[1])
    d = ImageDraw.Draw(img, "RGBA")
    # stars
    for _ in range(140):
        x, y = rnd.randint(0, w), rnd.randint(0, int(h * 0.55))
        r = rnd.choice([1, 1, 1, 2, 2, 3])
        a = rnd.randint(90, 230)
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 250, 230, a))
    # sun / moon glow
    cx, cy = int(w * palette[4]), int(h * palette[5])
    for r in range(palette[3], 0, -6):
        a = int(150 * (1 - r / palette[3]) + 10)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(*palette[2], a))
    d.ellipse((cx - 70, cy - 70, cx + 70, cy + 70), fill=(*palette[2], 255))
    # layered hills
    for layer, base in enumerate([0.66, 0.76, 0.88]):
        pts = [(0, h)]
        for x in range(0, w + 40, 40):
            y = h * base + math.sin(x * 0.004 + layer * 1.7) * (70 - layer * 12) + math.sin(x * 0.011 + layer) * 22
            pts.append((x, y))
        pts += [(w, h)]
        col = palette[6 + layer]
        d.polygon(pts, fill=(*col, 255))
    # water band + reflections
    if kind == "sea":
        d.rectangle((0, int(h * 0.78), w, h), fill=(*palette[1], 255))
        for i in range(70):
            y = int(h * 0.79) + i * 5 + rnd.randint(0, 2)
            half = rnd.randint(40, 280) * (1 - i / 110)
            x = cx + rnd.randint(-40, 40)
            d.rounded_rectangle((x - half, y, x + half, y + 3), radius=2, fill=(*palette[8], rnd.randint(40, 130)))
    # soft glow overlay
    glow = img.filter(ImageFilter.GaussianBlur(18))
    img = Image.blend(img, glow, 0.22)
    d = ImageDraw.Draw(img, "RGBA")
    # vignette
    vig = Image.new("L", (w, h), 0)
    vd = ImageDraw.Draw(vig)
    vd.ellipse((-w * 0.2, -h * 0.25, w * 1.2, h * 1.25), fill=255)
    vig = vig.filter(ImageFilter.GaussianBlur(160))
    black = Image.new("RGB", (w, h), (0, 0, 0))
    img = Image.composite(img, black, vig)
    d = ImageDraw.Draw(img, "RGBA")
    # caption
    ft = font(78)
    fs = font(30)
    d.text((90, h - 230), title, font=ft, fill=(255, 245, 225, 245))
    d.text((96, h - 130), subtitle, font=fs, fill=(255, 232, 190, 220))
    d.line((96, h - 86, 430, h - 86), fill=(255, 210, 140, 180), width=2)
    img.save(OUT / name, quality=92)
    print("wrote", OUT / name)


PALETTES = {
    "sea": ((10, 18, 46), (56, 36, 66), (255, 186, 120), 360, 0.62, 0.52, (24, 20, 46), (14, 14, 32), (255, 190, 120)),
    "snow": ((12, 28, 58), (92, 126, 168), (236, 244, 255), 300, 0.68, 0.40, (38, 64, 104), (166, 190, 220), (255, 255, 255)),
    "city": ((18, 12, 40), (110, 42, 84), (255, 170, 140), 260, 0.45, 0.40, (24, 16, 52), (12, 8, 30), (255, 160, 130)),
    "forest": ((8, 28, 32), (24, 86, 78), (255, 224, 150), 320, 0.56, 0.38, (12, 52, 52), (8, 32, 36), (255, 220, 150)),
}

make_photo("photo-01-sea.png", PALETTES["sea"], "海的那边，是新年", "遇见你的第 365 天 · 12.31", "sea")
make_photo("photo-02-snow.png", PALETTES["snow"], "雪落下的声音", "最冷的一夜，最暖的愿望", "hill")
make_photo("photo-03-city.png", PALETTES["city"], "灯火里的归途", "每一盏灯，都在等你回家", "hill")
make_photo("photo-04-forest.png", PALETTES["forest"], "向山野借一束光", "愿新的一年，自由且明亮", "hill")


def make_wav(path: Path, seconds: float = 16.0, bpm: float = 120.0, sr: int = 44100):
    n = int(seconds * sr)
    beat = 60.0 / bpm
    chords = [
        [220.0, 277.18, 329.63],
        [196.0, 246.94, 293.66],
        [174.61, 220.0, 261.63],
        [164.81, 207.65, 246.94],
    ]
    arp = [523.25, 659.25, 783.99, 1046.5, 880.0, 783.99, 659.25, 587.33]
    frames = bytearray()
    rnd = random.Random(7)
    for i in range(n):
        t = i / sr
        b = int(t / beat)
        chord = chords[(b // 4) % len(chords)]
        # warm pad
        pad = sum(math.sin(2 * math.pi * f * t) * (0.085 if k else 0.11) for k, f in enumerate(chord))
        pad *= 0.72 + 0.28 * math.sin(2 * math.pi * t / (beat * 4))
        # arpeggio pluck on every half beat
        pos = t - b * beat
        env = math.exp(-pos * 6.5) * 0.24
        pluck = (math.sin(2 * math.pi * arp[b % len(arp)] * t) + 0.35 * math.sin(4 * math.pi * arp[b % len(arp)] * t)) * env
        # kick on beat
        kick_t = t - b * beat
        kick = math.sin(2 * math.pi * (52 + 64 * math.exp(-kick_t * 28)) * kick_t) * math.exp(-kick_t * 10) * 0.5
        # hat on offbeat eighth
        off = t - (b + 0.5) * beat
        hat = (rnd.random() * 2 - 1) * math.exp(-off * 55) * 0.09 if off >= 0 else 0.0
        # fade in/out
        fade = min(1.0, t / 0.8) * min(1.0, (seconds - t) / 1.6)
        v = max(-1.0, min(1.0, (pad + pluck + kick + hat) * 0.72)) * fade
        pcm = int(v * 32767)
        frames += struct.pack("<hh", pcm, int(pcm * 0.82))
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(frames)
    print("wrote", path)


make_wav(OUT / "new-year-dream.wav")

lrc = """[ti:New Year Dream]
[ar:Test Ensemble]
[al:Fixture Sessions]
[offset:0]
[00:00.30]当零点的钟声响起
[00:00.30]When midnight bells begin to ring
[00:02.10]我们把这一年放成满天星
[00:02.10]We scatter this year across the sky
[00:04.20]海风记得 每一次相拥
[00:04.20]The sea breeze remembers every embrace
[00:06.00]<00:06.00>愿<00:06.45>新<00:06.90>年<00:07.35>如<00:07.80>星<00:08.25>长<00:08.70>明
[00:06.00]May the new year shine like a lasting star
[00:09.20]把没说完的话 交给烟花
[00:09.20]Leave the words unsaid to the fireworks
[00:11.20][01:00.00]此去经年 万事胜意
[00:11.20]Through the years ahead, may everything go well
[00:13.50]下一站，春天见
"""
(OUT / "new-year-dream.lrc").write_text(lrc, encoding="utf-8")
print("wrote", OUT / "new-year-dream.lrc")
