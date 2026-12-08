"""Puppet warp for still pose images: move a few control points, bend the art
smoothly around them (rigid moving-least-squares, Schaefer et al. 2006).

Coordinates are in source pixels of the 864x1152 pose images.
"""
from __future__ import annotations

import math
from typing import Callable, Iterable, Sequence

import numpy as np
from PIL import Image

Pt = tuple[float, float]
Pair = tuple[Pt, Pt]          # (source point, where it goes)
STEP = 8                      # mesh cell size in px


def rot(pt: Pt, pivot: Pt, deg: float) -> Pt:
    """Rotate on screen; positive degrees turn clockwise (y points down)."""
    a = math.radians(deg)
    x, y = pt[0] - pivot[0], pt[1] - pivot[1]
    return (pivot[0] + x * math.cos(a) - y * math.sin(a),
            pivot[1] + x * math.sin(a) + y * math.cos(a))


def move(pt: Pt, dx: float = 0.0, dy: float = 0.0) -> Pt:
    return (pt[0] + dx, pt[1] + dy)


def group(points: Iterable[Pt], fn: Callable[[Pt], Pt]) -> list[Pair]:
    return [(p, fn(p)) for p in points]


def fixed(points: Iterable[Pt]) -> list[Pair]:
    return [(p, p) for p in points]


def _mls_backward(v: np.ndarray, p: np.ndarray, q: np.ndarray, alpha: float) -> np.ndarray:
    """For output points v, find source points. p: handles in output, q: in source.
    Higher alpha keeps each handle's pull local."""
    vc = v[:, 0] + 1j * v[:, 1]
    pc = p[:, 0] + 1j * p[:, 1]
    qc = q[:, 0] + 1j * q[:, 1]
    d2 = np.abs(pc[None, :] - vc[:, None]) ** 2
    w = 1.0 / (d2 ** alpha + 1e-3)
    ws = w.sum(1, keepdims=True)
    ps = (w * pc[None, :]).sum(1, keepdims=True) / ws
    qs = (w * qc[None, :]).sum(1, keepdims=True) / ws
    m = (w * np.conj(pc[None, :] - ps) * (qc[None, :] - qs)).sum(1)
    unit = m / np.maximum(np.abs(m), 1e-9)
    f = (vc - ps[:, 0]) * unit + qs[:, 0]
    return np.stack([f.real, f.imag], 1)


def warp(img: Image.Image, pairs: Sequence[Pair], alpha: float = 1.0) -> Image.Image:
    """Bend img so each source point lands on its target. Always returns a new image,
    so callers can draw on the result without touching img."""
    if all(a == b for a, b in pairs):
        return img.copy()
    w, h = img.size
    xs = np.arange(0, w + STEP, STEP, dtype=np.float64)
    ys = np.arange(0, h + STEP, STEP, dtype=np.float64)
    gx, gy = np.meshgrid(xs, ys)
    v = np.stack([gx.ravel(), gy.ravel()], 1)
    q = np.array([a for a, _ in pairs], dtype=np.float64)
    p = np.array([b for _, b in pairs], dtype=np.float64)
    src = _mls_backward(v, p, q, alpha).reshape(len(ys), len(xs), 2)
    mesh = []
    for j in range(len(ys) - 1):
        for i in range(len(xs) - 1):
            box = (int(xs[i]), int(ys[j]), int(xs[i + 1]), int(ys[j + 1]))
            nw, sw, se, ne = src[j, i], src[j + 1, i], src[j + 1, i + 1], src[j, i + 1]
            mesh.append((box, (*nw, *sw, *se, *ne)))
    pre = img.convert("RGBa")
    out = pre.transform((w, h), Image.Transform.MESH, mesh, resample=Image.BICUBIC)
    return out.convert("RGBA")


def _polygon_mask(size: tuple[int, int], poly: Sequence[Pt]) -> np.ndarray:
    from PIL import ImageDraw
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).polygon([tuple(map(float, p)) for p in poly], fill=255)
    return np.asarray(m, dtype=np.float32) / 255.0


def layer_from(img: Image.Image, poly: Sequence[Pt], keep_inside: bool = True) -> Image.Image:
    """Copy of img keeping only the pixels inside poly (or only those outside)."""
    arr = np.asarray(img).astype(np.float32)
    m = _polygon_mask(img.size, poly)
    arr[..., 3] *= m if keep_inside else 1.0 - m
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def turn(layer: Image.Image, pivot: Pt, deg: float) -> Image.Image:
    """Rigid turn about pivot; positive degrees clockwise on screen."""
    out = layer.convert("RGBa").rotate(-deg, resample=Image.BICUBIC, center=pivot)
    return out.convert("RGBA")


def wave(t: float, phase: float = 0.0, cycles: float = 1.0) -> float:
    return math.sin(2 * math.pi * (cycles * t + phase))
