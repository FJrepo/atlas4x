"""Render both social cards from the two live Pixi captures. Run at repository root."""

import base64
import io
import json
import math
import os
from pathlib import Path
from string import Template

# Bound libimagequant CPU use, including on shared build hosts.
os.environ.setdefault("OMP_NUM_THREADS", "2")

import cairo
import gi
from PIL import Image, ImageChops, ImageDraw, ImageFilter, PngImagePlugin

gi.require_version("Rsvg", "2.0")
from gi.repository import Rsvg

BRAND = Path("docs/brand")
PUBLIC = Path("web/public")
EVIDENCE = Path("data/evidence/social-cards")
COPY = {
    "en": ("Explore Austria,", "hex by hex", "Interactive open-data atlas in 5 km tiles"),
    "de": ("Österreich in", "5-km-Kartenfeldern", "Interaktiver Hex-Atlas aus offenen Daten"),
}


def read_json(path):
    return json.loads(path.read_text())


def data_uri(mime, content):
    return f"data:{mime};base64," + base64.b64encode(content).decode("ascii")


def terrain_layer(language):
    state = read_json(EVIDENCE / f"terrain-{language}.json")
    release = Path("data/releases") / state["releaseId"]
    tiles = read_json(release / "tiles/index.json")
    shares = read_json(release / "tiles/country-shares.json")
    shot = Image.open(EVIDENCE / f"terrain-{language}.png").convert("RGBA")
    camera = state["view"]
    width, height = shot.size
    dpr = width / state["viewport"]["width"]
    assert dpr == 2 and height == 2 * state["viewport"]["height"]
    scale = dpr * camera["zoom"] / 5000
    side = 5000 / math.sqrt(3)
    vertices = [
        (0, side), (2500, side / 2), (2500, -side / 2),
        (0, -side), (-2500, -side / 2), (-2500, side / 2),
    ]
    mask = Image.new("L", shot.size)
    draw = ImageDraw.Draw(mask)
    for index, country, share in zip(shares["tile"], shares["iso"], shares["share"], strict=True):
        if country == "AT" and share >= 0.25:  # Same coverage threshold as the app's map fog.
            r = tiles["r"][index]
            x = 5000 * (tiles["q"][index] + r / 2) - camera["x"]
            y = 1.5 * side * r - camera["y"]
            points = [
                (width / 2 + (x + dx) * scale, height / 2 - (y + dy) * scale)
                for dx, dy in vertices
            ]
            draw.polygon(points, fill=255)
    left, _, right, bottom = mask.getbbox()
    factor = 866 / (right - left)
    # Keep border labels intact. Restrict the surrounding ink to a soft ~25 card-pixel rim.
    for label in state["labels"]:
        box = label["text"]
        rect = tuple(dpr * box[k] for k in ("left", "top", "right", "bottom"))
        draw.rounded_rectangle(rect, radius=4 * dpr, fill=255)
    feather = mask.filter(ImageFilter.GaussianBlur(10 / factor)).point(lambda v: min(255, v * 1.35))
    shot.putalpha(ImageChops.lighter(mask, feather))
    bounds = shot.getbbox()
    layer = shot.crop(bounds)
    buffer = io.BytesIO()
    layer.save(buffer, format="PNG")
    return release, {
        "map": data_uri("image/png", buffer.getvalue()),
        "map_x": 318 + (bounds[0] - left) * factor,
        "map_y": 578 - (bottom - bounds[1]) * factor,
        "map_w": layer.width * factor,
        "map_h": layer.height * factor,
    }


def credits(release):
    shown = {
        "bev-boundaries", "copernicus-dem-glo30", "ghsl", "osm", "swissboundaries3d",
        "statat-municipality-register-2026", "statat-population-2026",
    }
    blocks = [
        f"Atlas4X · Austria terrain overview · {release.name}",
        "Cartography and Wabengipfel: Atlas4X contributors, CC BY 4.0.\n"
        "https://creativecommons.org/licenses/by/4.0/\n"
        "Atlas4X rendered the terrain, clipped the map and added localized labels.",
    ]
    sources = {item["source"]: item for item in read_json(release / "credits.json")}
    for source in sorted(shown):
        item = sources[source]
        lines = [item["name"], item["attribution"]]
        if item["changes"] not in item["attribution"]:
            lines.append(item["changes"])
        lines.extend([item["url"], item["licenceUrl"], *item.get("notices", [])])
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks) + "\n"


def render(language, line1, line2, description):
    release, layer = terrain_layer(language)
    notice = credits(release)
    template = Template((BRAND / "social-preview.svg.in").read_text())
    svg = template.substitute(
        **layer, line1=line1, line2=line2, description=description,
        lockup=data_uri("image/svg+xml", (BRAND / "lockup-dark.svg").read_bytes()),
    )
    (EVIDENCE / f"{language}-master.svg").write_text(svg)
    handle = Rsvg.Handle.new_from_data(svg.encode())
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 2560, 1280)
    rect = Rsvg.Rectangle()
    rect.width, rect.height = 2560, 1280
    handle.render_document(cairo.Context(surface), rect)
    buffer = io.BytesIO()
    surface.write_to_png(buffer)
    card = Image.open(buffer).convert("RGB").resize((1280, 640), Image.Resampling.LANCZOS)
    output = BRAND / "github-social-preview.png"
    if language == "de":
        card = card.crop((40, 5, 1240, 635))
        output = PUBLIC / "og-image.png"
        (PUBLIC / "map-credits.txt").write_text(notice)
    meta = PngImagePlugin.PngInfo()
    meta.add_itxt("Title", f"Atlas4X · {line1} {line2}", lang=language)
    meta.add_itxt("Copyright", notice, zip=True)
    indexed = card.quantize(colors=256, method=Image.Quantize.LIBIMAGEQUANT)
    indexed.save(output, optimize=True, pnginfo=meta)
    card = indexed.convert("RGB")
    preview = card.resize((400, round(400 * card.height / card.width)), Image.Resampling.LANCZOS)
    preview.save(EVIDENCE / f"{language}-400.png")
    inset = (card.width - card.height) // 2
    card.crop((inset, 0, inset + card.height, card.height)).save(EVIDENCE / f"{language}-square.png")


for lang, copy in COPY.items():
    render(lang, *copy)
