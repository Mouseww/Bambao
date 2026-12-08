"""Copy what the desktop app needs into apps/web/public/pet: the sheet, a slim blink-only
extras sheet (the drawn in-between frames stay out: the app plays states with a hard cut), and the layered rig.

Usage: python scripts/pet/export_app.py   (run build_skin.py and build_rig.py first)
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
MOCK = ROOT / "docs/mockups/pet-skin"
OUT = ROOT / "apps/web/public/pet"
CELL_W, CELL_H = 192, 208


def main() -> None:
    skin = OUT / "bambao-girl"
    skin.mkdir(parents=True, exist_ok=True)
    src = MOCK / "bambao-girl"
    pet = json.loads((src / "pet.json").read_text(encoding="utf-8"))
    rows = pet["bambao"]["transitions"]["blinkRows"]
    extras = Image.open(src / "extras.png")
    slim = extras.crop((0, 0, extras.width, CELL_H * len(rows)))
    slim.save(skin / "extras.webp", lossless=True, quality=100, method=6)
    shutil.copy(src / "spritesheet.webp", skin / "spritesheet.webp")
    pet["bambao"]["transitions"] = {"spritesheetPath": "extras.webp", "blinkRows": rows}
    (skin / "pet.json").write_text(json.dumps(pet, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    rig = OUT / "rig"
    rig.mkdir(exist_ok=True)
    for f in ("parts.webp", "rig.json"):
        shutil.copy(MOCK / "rig" / f, rig / f)
    for f in sorted(OUT.rglob("*")):
        if f.is_file():
            print(f.relative_to(OUT), f.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
