"""Cut the generated layer sheets (docs/images/pet/parts/A-D.jpeg, 2x2 each) into
parts and register each part onto the standing still 正面.jpg.

Each part is found in the still by multi-scale template matching on its alpha mask
against the still's own alpha, edges and colour, so a part keeps its own size and
lands where it sits in the full picture. Writes parts/cut/<name>.png (RGBA, cropped to
its bounding box) and parts/placement.json (scale and top-left in still pixels).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_skin import bbox, key_green  # noqa: E402

ROOT = Path(__file__).resolve().parents[2] / "docs/images/pet"
CELLS = {
    "A": ["hood", "hair_back", "face", "hair_front"],
    "B": ["eyes_open", "eyes_closed", "mouth_closed", "mouth_open"],
    "C": ["torso", "legs", "arm_l_down", "arm_r_down"],
    "D": ["arm_r_wave", "arm_l_wave", "iris", "full"],
    "E": ["eye_bases", "eyes_closed_2", "mouth_o", "mouth_frown"],
}


def cut_all() -> dict[str, Image.Image]:
    out: dict[str, Image.Image] = {}
    for sheet, names in CELLS.items():
        im = Image.open(ROOT / "parts" / f"{sheet}.jpeg").convert("RGB")
        w = im.width // 2
        for i, name in enumerate(names):
            r, c = divmod(i, 2)
            cell = key_green(im.crop((c * w, r * w, (c + 1) * w, (r + 1) * w)))
            if np.asarray(cell)[..., 3].max() < 128:
                continue
            out[name] = cell.crop(bbox(cell, 40))
    return out


def main() -> None:
    parts = cut_all()
    cut = ROOT / "parts/cut"
    cut.mkdir(exist_ok=True)
    for name, im in parts.items():
        im.save(cut / f"{name}.png")
        print(name, im.size)


if __name__ == "__main__":
    main()
