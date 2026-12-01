"""Image post-processing in numpy: exact area resampling, outline, compositing, and a deterministic PNG writer.

All maths happens on premultiplied linear-light RGBA floats; output is 8-bit sRGB with straight alpha.
"""

from __future__ import annotations

import struct
import zlib

import bpy
import numpy as np


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def hex_to_linear(hex_colour: str) -> np.ndarray:
    h = hex_colour.lstrip("#")
    return srgb_to_linear(np.array([int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]))


def load_png(path: str) -> np.ndarray:
    """Load a PNG as raw (encoded) straight-alpha RGBA floats, shape (h, w, 4), row 0 at the top."""
    img = bpy.data.images.load(path, check_existing=False)
    img.colorspace_settings.name = "Non-Color"
    img.alpha_mode = "STRAIGHT"
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    return buf.reshape(h, w, 4)[::-1].astype(np.float64)


def to_straight_srgb8(premul: np.ndarray) -> np.ndarray:
    a = np.clip(premul[..., 3:4], 0.0, 1.0)
    rgb = np.where(a > 1e-6, premul[..., :3] / np.maximum(a, 1e-6), 0.0)
    out = np.concatenate([linear_to_srgb(rgb), a], axis=-1)
    out8 = np.floor(out * 255.0 + 0.5).astype(np.uint8)
    out8[out8[..., 3] == 0] = 0
    return out8


def alpha_bbox(alpha: np.ndarray, threshold: float = 1.5 / 255.0):
    rows = np.where(alpha.max(axis=1) > threshold)[0]
    cols = np.where(alpha.max(axis=0) > threshold)[0]
    return int(rows[0]), int(rows[-1]) + 1, int(cols[0]), int(cols[-1]) + 1


def area_weights(n_src: int, n_dst: int, scale: float, offset: float = 0.0, src0: int = 0) -> np.ndarray:
    """Matrix (n_dst, n_src): destination pixel i averages source span [(i - offset) / scale, (i + 1 - offset) / scale].

    Source coordinates are those of a reference grid; the source array starts at index `src0` of it (may be
    negative), so a wider crop resamples onto exactly the same destination pixels as the reference crop."""
    w = np.zeros((n_dst, n_src))
    for i in range(n_dst):
        a, b = (i - offset) / scale, (i + 1 - offset) / scale
        j0, j1 = max(int(np.floor(a)), src0), min(int(np.ceil(b)), src0 + n_src)
        for j in range(j0, j1):
            ov = min(b, j + 1) - max(a, j)
            if ov > 0:
                w[i, j - src0] = ov * scale
    return w


def resample(img: np.ndarray, wy: np.ndarray, wx: np.ndarray) -> np.ndarray:
    return np.einsum("ij,jkc,lk->ilc", wy, img, wx, optimize=True)


def dilate(alpha: np.ndarray, radius: float) -> np.ndarray:
    """Grey-scale dilation with a disc; fractional radius gives a soft rim."""
    r = int(np.ceil(radius))
    out = alpha.copy()
    h, w = alpha.shape
    padded = np.pad(alpha, r)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            dist = (dx * dx + dy * dy) ** 0.5
            if dist == 0 or dist > radius + 0.5:
                continue
            weight = min(1.0, radius + 0.5 - dist)
            shifted = padded[r + dy : r + dy + h, r + dx : r + dx + w] * weight
            np.maximum(out, shifted, out=out)
    return out


def over(top: np.ndarray, bottom: np.ndarray) -> np.ndarray:
    return top + (1.0 - top[..., 3:4]) * bottom


def flat_layer(alpha: np.ndarray, hex_colour: str, opacity: float = 1.0) -> np.ndarray:
    c = hex_to_linear(hex_colour)
    a = alpha[..., None] * opacity
    return np.concatenate([c[None, None, :] * a, a], axis=-1)


def unsharp(premul: np.ndarray, amount: float) -> np.ndarray:
    """Light 3x3 unsharp mask on the colour (not alpha) of a premultiplied image."""
    if amount <= 0:
        return premul
    k = np.array([[1, 2, 1], [2, 4, 2], [1, 2, 1]], dtype=np.float64) / 16.0
    p = np.pad(premul, ((1, 1), (1, 1), (0, 0)), mode="edge")
    blur = np.zeros_like(premul)
    h, w = premul.shape[:2]
    for dy in range(3):
        for dx in range(3):
            blur += k[dy, dx] * p[dy : dy + h, dx : dx + w]
    out = premul.copy()
    out[..., :3] = premul[..., :3] + amount * (premul[..., :3] - blur[..., :3])
    out[..., :3] = np.clip(out[..., :3], 0.0, out[..., 3:4])
    return out


def write_png(path: str, rgba8: np.ndarray) -> None:
    """Deterministic RGBA8 PNG (per-row adaptive filter, zlib level 9, no metadata chunks)."""
    h, w, _ = rgba8.shape
    img = rgba8.astype(np.int16)
    bpp = 4
    rows = []
    prev = np.zeros(w * bpp, dtype=np.int16)
    for y in range(h):
        cur = img[y].reshape(-1)
        left = np.concatenate([np.zeros(bpp, dtype=np.int16), cur[:-bpp]])
        upleft = np.concatenate([np.zeros(bpp, dtype=np.int16), prev[:-bpp]])
        p = left + prev - upleft
        pa, pb, pc = np.abs(p - left), np.abs(p - prev), np.abs(p - upleft)
        paeth = np.where((pa <= pb) & (pa <= pc), left, np.where(pb <= pc, prev, upleft))
        cands = [
            cur,
            cur - left,
            cur - prev,
            cur - ((left + prev) // 2),
            cur - paeth,
        ]
        cands = [(c % 256).astype(np.uint8) for c in cands]
        # minimum sum of absolute differences heuristic (bytes interpreted as signed)
        scores = [int(np.abs(c.astype(np.int8).astype(np.int32)).sum()) for c in cands]
        best = int(np.argmin(scores))
        rows.append(bytes([best]) + cands[best].tobytes())
        prev = cur
    raw = b"".join(rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)
