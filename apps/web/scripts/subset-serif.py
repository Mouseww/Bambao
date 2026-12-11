"""Builds the creation studio's serif (src/assets/fonts/noto-serif-sc-gb2312.woff2) from Noto Serif SC (OFL).

The full font is ~10 MB per weight; the studio only needs everyday Chinese, so this keeps the GB2312 set (6763 hanzi plus
its symbols), Latin and the usual punctuation, and only the weight range the studio uses (400-700) in one variable file.
Characters outside the set fall back to the next font in --font-serif.

Usage (needs fonttools and brotli):
  python scripts/subset-serif.py <NotoSerifSC[wght].ttf from github.com/google/fonts/tree/main/ofl/notoserifsc> <out.woff2>
"""

import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

WEIGHTS = (400, 700)
RANGES = [
    (0x0020, 0x007E),  # ASCII
    (0x00A0, 0x00FF),  # Latin-1
    (0x2000, 0x206F),  # general punctuation: dashes, quotes, ellipsis
    (0x2100, 0x218F),  # letterlike symbols, number forms
    (0x2190, 0x21FF),  # arrows
    (0x2460, 0x24FF),  # enclosed numbers
    (0x25A0, 0x25FF),  # geometric shapes
    (0x3000, 0x303F),  # CJK symbols and punctuation
    (0xFF00, 0xFFEF),  # full-width forms
]


def gb2312() -> set[int]:
    chars: set[int] = set()
    for hi in range(0xA1, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                chars.add(ord(bytes([hi, lo]).decode("gb2312")))
            except UnicodeDecodeError:
                pass
    return chars


def main(src: str, out: str) -> None:
    font = TTFont(src)
    unicodes = gb2312()
    for start, end in RANGES:
        unicodes.update(range(start, end + 1))
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.notdef_outline = True
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=sorted(unicodes))
    subsetter.subset(font)
    # Subset first: limiting the axis before subsetting leaves stale variation entries the subsetter trips over.
    font = instancer.instantiateVariableFont(font, {"wght": WEIGHTS})
    font.flavor = "woff2"
    font.save(out)
    print(f"{out}: {len(unicodes)} code points requested, {len(font.getGlyphOrder())} glyphs")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
