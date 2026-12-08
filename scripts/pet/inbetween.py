"""Fill the gaps between transition drawings with machine in-betweens (FILM,
Google's frame interpolation for large motion, TorchScript port by dajes).

Usage: python scripts/pet/inbetween.py MODEL.pt
MODEL.pt: film_net_fp32.pt from github.com/dajes/frame-interpolation-pytorch/releases.

Every pair of neighbouring keys in a transition sequence (a state's first loop frame
or a drawn frame) gets IN_BETWEENS frames, written to docs/images/pet/transitions/film
as <a>__<b>__<i>.png (green background, already placed like a cell at FILM_K times
cell size). build_skin.py only reads these files, so it does not need torch.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_skin as B  # noqa: E402
from rigs import RIGS  # noqa: E402
from transitions import FRAMES, all_sequences  # noqa: E402

FILM_K = 2.5                       # work at 2.5x cell size: 480x520
PAD = (512, 544)                   # FILM wants sides divisible by 32


def key_pairs() -> set[tuple[str, str]]:
    """Unordered neighbouring key pairs over all sequences; states are '@name'."""
    pairs = set()
    for name, frames in all_sequences().items():
        a, b = name.split(">")
        keys = ["@" + a, *frames, "@" + b]
        pairs.update(tuple(sorted(p)) for p in zip(keys, keys[1:]))
    return pairs


def render_key(key: str, src: Path, scale: float) -> Image.Image:
    if key.startswith("@"):
        state = key[1:]
        n = next(f for nm, _r, f, _d in B.STATES if nm == state)
        return B.render_rig(src, RIGS[state], n, scale)[0]
    return B.render_transition(src / "transitions", FRAMES[key], scale)


def on_green(im: Image.Image) -> Image.Image:
    bg = Image.new("RGBA", PAD, (0, 255, 0, 255))
    bg.alpha_composite(im, (0, 0))
    return bg.convert("RGB")


def main() -> None:
    import torch

    model = torch.jit.load(sys.argv[1], map_location="cpu").eval()
    root = Path(__file__).resolve().parents[2]
    src = root / "docs/images/pet"
    out = src / "transitions/film"
    out.mkdir(exist_ok=True)
    # render keys at FILM_K x cell size by widening the cell for this run
    B.CELL_W, B.CELL_H, B.FLOOR = round(192 * FILM_K), round(208 * FILM_K), round(202 * FILM_K)
    stand = B.key_green(Image.open(src / "正面.jpg"))
    bb = B.bbox(stand)
    scale = B.CHAR_H / (bb[3] - bb[1]) * FILM_K
    cache: dict[str, Image.Image] = {}

    def tensor(key: str):
        if key not in cache:
            cache[key] = on_green(render_key(key, src, scale))
        arr = np.asarray(cache[key], dtype=np.float32) / 255
        return torch.from_numpy(arr).permute(2, 0, 1)[None]

    pairs = sorted(key_pairs())
    for n, (a, b) in enumerate(pairs, 1):
        names = [out / f"{a}__{b}__{i}.png" for i in range(1, B.IN_BETWEENS + 1)]
        if all(f.exists() for f in names):
            continue
        x0, x1 = tensor(a), tensor(b)
        for i, f in enumerate(names, 1):
            with torch.no_grad():
                y = model(x0, x1, torch.full((1, 1), i / (B.IN_BETWEENS + 1)))
            px = (y[0].permute(1, 2, 0).clamp(0, 1).numpy() * 255).astype(np.uint8)
            Image.fromarray(px).crop((0, 0, B.CELL_W, B.CELL_H)).save(f)
        print(f"{n}/{len(pairs)} {a} -> {b}", flush=True)


if __name__ == "__main__":
    main()
