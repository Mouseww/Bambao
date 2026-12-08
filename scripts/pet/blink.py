"""Make blink frames: take the closed eyes from a redrawn image and transplant them
onto the original pose, so nothing but the eyes changes between frames.

Usage: python scripts/pet/blink.py [CLOSED_DIR]
Reads the stills from docs/images/pet, the upscaled closed-eye cells from CLOSED_DIR
(<name>.png per entry in BLINKS) and writes docs/images/pet/transitions/blink_<name>.png.

Eye positions were read off the images by hand: automatic detection merged dark
hair strands with the eyes.
"""
from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Box = tuple[int, int, int, int]          # x0, y0, x1, y1 of an open eye in the still
Pt = tuple[float, float]


@dataclass(frozen=True)
class Blink:
    still: str
    eyes: tuple[Box, Box]                # open eyes in the still (left, right)
    lashes: tuple[Pt, Pt]                # centres of the closed lash lines in the redraw
    lash_half_h: float = 16.0            # half height of a lash line in the redraw


BLINKS = {
    "idle": Blink("正面.jpg", ((317, 345, 395, 401), (469, 345, 549, 401)), ((897, 684), (1151, 684))),
    "waiting": Blink("waiting.jpg", ((316, 347, 395, 401), (469, 347, 549, 401)), ((896, 684), (1148, 684))),
    "ask": Blink("拿木板.jpg", ((320, 339, 395, 401), (469, 337, 549, 401)), ((897, 684), (1149, 684))),
    "working": Blink("工作.jpg", ((312, 434, 384, 487), (456, 432, 544, 484)), ((862, 822), (1110, 818))),
}

LID_DROP = 0.42      # closed lid line sits this far down the open eye


def _skin_mask(px: np.ndarray) -> np.ndarray:
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    return (r > 200) & (g > 165) & (b > 135) & (r - b > 20) & (r - b < 90)


def _skin_median(px: np.ndarray) -> np.ndarray:
    flat = px.reshape(-1, 3)
    m = _skin_mask(flat)
    return np.median(flat[m], axis=0) if m.sum() > 20 else np.array([250.0, 228.0, 212.0])


def _hair_outside_eye(px: np.ndarray, eye: Box) -> np.ndarray:
    """1 where the still shows hair (brown, not skin) outside the open eye, softened."""
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    hair = (r - b > 35) & (lum < 175) & ~_skin_mask(px)
    x0, y0, x1, y1 = eye
    hair[max(y0, 0):y1, max(x0, 0):x1] = False
    soft = Image.fromarray((hair * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(5))
    soft = soft.filter(ImageFilter.GaussianBlur(1.5))
    return np.asarray(soft, dtype=np.float32)[..., None] / 255


def transplant(still: Image.Image, closed: Image.Image, spec: Blink) -> Image.Image:
    a = np.asarray(still.convert("RGB")).astype(np.float32)
    out = a.copy()
    (lx0, _, lx1, _), (rx0_, _, rx1_, _) = spec.eyes
    still_dist = (rx0_ + rx1_) / 2 - (lx0 + lx1) / 2
    scale = still_dist / (spec.lashes[1][0] - spec.lashes[0][0])    # redraw px -> still px
    for (x0, y0, x1, y1), (kx, ky) in zip(spec.eyes, spec.lashes):
        w, h = x1 - x0, y1 - y0
        rx0, rx1 = int(x0 - w * 0.22), int(x1 + w * 0.22)
        ry0, ry1 = int(y0 - 3), int(y1 + h * 0.28)
        tx, ty = (x0 + x1) / 2, y0 + h * LID_DROP
        sw, sh = rx1 - rx0, ry1 - ry0
        crop = closed.convert("RGB").crop((
            round(kx - (tx - rx0) / scale), round(ky - (ty - ry0) / scale),
            round(kx + (rx1 - tx) / scale), round(ky + (ry1 - ty) / scale)))
        patch = np.asarray(crop.resize((sw, sh), Image.LANCZOS)).astype(np.float32)
        skin_patch = _skin_median(patch)
        # drop the redraw's eyebrow: everything above the lash line becomes plain lid skin
        lash_top = int(ty - ry0 - spec.lash_half_h * scale) - 1
        if lash_top > 0:
            patch[:lash_top] = skin_patch
        ring = a[ry1:ry1 + 30, max(rx0 - 10, 0):rx1 + 10, :3]
        patch = np.clip(patch * (_skin_median(ring) / np.maximum(skin_patch, 1)), 0, 255)
        mask = Image.new("L", (sw, sh), 0)
        draw = ImageDraw.Draw(mask)
        draw.ellipse((1, -sh * 0.15, sw - 2, sh - 1), fill=255)
        # the whole open eye is replaced outright, so no rim of it can show through
        draw.rounded_rectangle((x0 - rx0 - 4, y0 - ry0, x1 - rx0 + 4, y1 - ry0 + 5),
                               radius=12, fill=255)
        m = np.asarray(mask.filter(ImageFilter.GaussianBlur(max(sw, sh) * 0.05)),
                       dtype=np.float32)[..., None] / 255
        m = m * (1 - _hair_outside_eye(a[ry0:ry1, rx0:rx1], (x0 - rx0, y0 - ry0, x1 - rx0, y1 - ry0)))
        out[ry0:ry1, rx0:rx1] = out[ry0:ry1, rx0:rx1] * (1 - m) + patch * m
    return Image.fromarray(out.astype(np.uint8), "RGB")


def main() -> None:
    root = Path(__file__).resolve().parents[2] / "docs/images/pet"
    closed_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "transitions/blink_cells"
    for name, spec in BLINKS.items():
        img = transplant(Image.open(root / spec.still), Image.open(closed_dir / f"{name}.png"), spec)
        img.save(root / "transitions" / f"blink_{name}.png")
        print("wrote blink_" + name)


if __name__ == "__main__":
    main()
