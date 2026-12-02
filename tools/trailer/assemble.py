"""Assemble the 30 fps proof from a CUDA render and a one-page production capture."""

import argparse
import json
import math
import subprocess
import wave
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

parser = argparse.ArgumentParser()
parser.add_argument("work", type=Path)
parser.add_argument("out", type=Path)
args = parser.parse_args()
work, out = args.work, args.out
out.mkdir(exist_ok=True, parents=True)
capture = json.loads((work / "capture.json").read_text())
size = 1920, 1080
fps, frames = 30, 240
navy = (11, 20, 36)
gold = "#f6cf55"


def smooth(t):
    t = min(1, max(0, t))
    return t * t * (3 - 2 * t)


def face(family, size):
    path = subprocess.check_output(["fc-match", "-f", "%{file}", family], text=True)
    return ImageFont.truetype(path, size)


def label(layer, xy, text, font, fill):
    ImageDraw.Draw(layer).text(xy, text, font=font, fill=fill, anchor="lt")


def card():
    layer = Image.new("RGBA", size)
    draw = ImageDraw.Draw(layer)
    draw.rounded_rectangle(
        (62, 820, 846, 1007), radius=12, fill=(*navy, 246), outline="#4c596b"
    )
    draw.rounded_rectangle((62, 824, 68, 1003), radius=3, fill=gold)
    # The English decision text is split at a natural line break on the field-note card.
    rounded = round(capture["population"] / 1000) * 1000
    km = capture["width"] / 1000
    label(
        layer,
        (92, 844),
        f"Vienna · ≈{rounded:,} people",
        face("Liberation Serif:style=Bold", 54),
        "#fff5dc",
    )
    label(
        layer,
        (94, 901),
        f"in one {km:g} km tile",
        face("Liberation Serif", 42),
        "#fff5dc",
    )
    label(
        layer,
        (94, 966),
        "Height scales linearly with population   ·   Landmarks not to scale",
        face("Lato", 23),
        "#c9d4db",
    )
    return layer


def masthead():
    layer = Image.new("RGBA", size)
    # Render the supplied six SVG polygons at 4x for antialiased edges.
    mark = Image.new("RGBA", (256, 256))
    for poly in ET.parse("docs/brand/mark-dark.svg").getroot():
        points = [
            tuple(4 * float(p) for p in pair.split(","))
            for pair in poly.attrib["points"].split()
        ]
        ImageDraw.Draw(mark).polygon(points, fill=poly.attrib["fill"])
    layer.alpha_composite(mark.resize((54, 54), Image.Resampling.LANCZOS), (62, 46))
    label(
        layer, (130, 51), "Atlas4X", face("Liberation Serif:style=Bold", 36), "#fff5dc"
    )
    label(layer, (131, 91), "atlas4x.pages.dev", face("Lato", 19), "#c6d3dd")
    return layer


def tag(text, anchor):
    layer = Image.new("RGBA", size)
    font = face("Lato", 21)
    draw = ImageDraw.Draw(layer)
    width = math.ceil(font.getlength(text)) + 34
    x, y = anchor
    draw.rounded_rectangle((x - width, y - 36, x, y), radius=6, fill=(*navy, 236))
    label(layer, (x - width + 17, y - 27), text, font, "#e0e6ea")
    return layer


def apply_layer(image, layer, opacity):
    if opacity <= 0:
        return image
    result = image.copy()
    result.paste(layer, (0, 0), layer)
    return result if opacity >= 1 else Image.blend(image, result, opacity)


def plate(name):
    with Image.open(work / (name + ".png")) as im:
        return im.convert("RGB")


def pointer(im, xy, pulse):
    x, y = xy
    d = ImageDraw.Draw(im)
    if 0 <= pulse < 1:
        radius = 6 + 17 * pulse
        d.ellipse(
            (x - radius, y - radius, x + radius, y + radius), outline=gold, width=2
        )
    d.polygon(
        [
            (x, y),
            (x + 1, y + 20),
            (x + 6, y + 15),
            (x + 11, y + 24),
            (x + 15, y + 22),
            (x + 10, y + 13),
            (x + 18, y + 13),
        ],
        fill="white",
        outline=navy,
        width=2,
    )


def interpolate(a, b, t):
    return [p + (q - p) * smooth(t) for p, q in zip(a, b)]


def foley():
    sr = 48000
    audio = np.zeros(frames * sr // fps)
    rng = np.random.default_rng(634649)
    for when, level, pitch in [(120, 0.42, 420), (165, 0.20, 740), (194, 0.13, 890)]:
        t = np.arange(int(0.115 * sr)) / sr
        hit = (
            np.sin(2 * np.pi * pitch * t) * np.exp(-t * 82)
            + 0.46 * np.sin(2 * np.pi * pitch * 2.35 * t) * np.exp(-t * 122)
            + 0.35 * rng.normal(size=len(t)) * np.exp(-t * 360)
        ) * np.minimum(t / 0.0008, 1)
        start = when * sr // fps
        audio[start : start + len(t)] += level * hit
    with wave.open(str(work / "clacks.wav"), "wb") as w:
        w.setparams((1, 2, sr, 0, "NONE", "not compressed"))
        w.writeframes((audio * 32767).astype("<i2").tobytes())


foley()
headline, brand = card(), masthead()
data_tag = tag(
    "Statistik Austria, 1 Jan 2026   ·   Modelled with GHSL (EU/JRC)", (1858, 1007)
)
osm = tag("© OpenStreetMap contributors", (1280, 1016))
canvas, interface, inspector, source, drag_end = [
    plate(n) for n in ("canvas", "interface", "inspector", "source", "drag-end")
]
flat_app = plate("flat-app")
last = plate("render/119")
cmd = [
    "ffmpeg",
    "-v",
    "error",
    "-y",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-s",
    "1920x1080",
    "-r",
    "30",
    "-i",
    "-",
    "-i",
    str(work / "clacks.wav"),
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "15",
    "-pix_fmt",
    "yuv420p",
    "-vf",
    "scale=out_color_matrix=bt709",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "iec61966-2-1",
    "-threads",
    "6",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    str(out / ".vienna-poc.part.mp4"),
]
with subprocess.Popen(cmd, stdin=subprocess.PIPE) as encoder:
    for f in range(frames):
        if f <= 119:
            im = plate(f"render/{f:03}")
        elif f <= 131:
            im = Image.blend(last, flat_app, smooth((f - 119) / 12))
        elif f <= 138:
            im = Image.blend(flat_app, canvas, smooth((f - 131) / 7))
        elif f <= 145:
            im = Image.blend(canvas, interface, smooth((f - 138) / 7))
        elif f <= 157:
            im = plate(f"drag-{f - 145:02}")
        elif f < 165:
            im = drag_end.copy()
        elif f < 194:
            im = inspector.copy()
        else:
            im = source.copy()

        if f < 120:
            im = apply_layer(im, headline, 1 - smooth((f - 54) / 18))
            im = apply_layer(im, data_tag, 1 - smooth((f - 86) / 19))
            im = apply_layer(im, brand, 1 - smooth((f - 96) / 18))
        if f >= 136:
            if f < 146:
                xy = interpolate((370, 788), (700, 680), (f - 136) / 9)
            elif f <= 157:
                xy = (700 + (f - 145) * 3, 680 + (f - 145))
            elif f < 165:
                xy = interpolate((736, 692), capture["click"], (f - 157) / 7)
            elif f < 178:
                xy = capture["click"]
            elif f < 194:
                xy = interpolate(
                    capture["click"], capture["sourceClick"], (f - 178) / 15
                )
            else:
                xy = interpolate(capture["sourceClick"], (1490, 360), (f - 198) / 13)
            pointer(im, xy, (f - 165) / 8 if f < 194 else (f - 194) / 8)
        if f >= 165:
            # Inspector proof: smooth editorial push after the viewer has seen the full real UI.
            z = 1 + 0.43 * smooth((f - 165) / 33)
            w, h = size[0] / z, size[1] / z
            left, top = size[0] - w, 48 * (1 - 1 / z)
            im = im.resize(
                size, Image.Resampling.BICUBIC, box=(left, top, left + w, top + h)
            )
        if f >= 120:
            im = apply_layer(im, osm, 1)
        name = {32: "column-rise", 78: "crane-midway", 125: "hand-over"}.get(f)
        if name:
            im.save(out / (name + ".png"))
        encoder.stdin.write(im.tobytes())
    encoder.stdin.close()
    if encoder.wait():
        raise RuntimeError("H.264 encoding failed")

(out / ".vienna-poc.part.mp4").replace(out / "vienna-poc.mp4")
