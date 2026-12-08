"""Pack the cut parts (parts.py) into one atlas plus a rig description for the layered
pet (apps/web/src/lib/petRig.ts, scripts/pet/rig_preview.html).

Usage: python scripts/pet/build_rig.py [OUT_DIR]
Everything is positioned in the pixel space of the standing still 正面.jpg (864x1152),
where the parts were registered (see placement below). The atlas holds the parts at ATLAS_K
of that size, enough for a pet shown about 120 px tall on a 2x screen.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

ROOT = Path(__file__).resolve().parents[2] / "docs/images/pet/parts/cut"
ATLAS_K = 0.4
ATLAS_W = 1536

# name: (source file, scale, x, y) in still pixels; registered by eye against 正面.jpg
PLACE = {
    "legs": ("legs", 1.0, 290, 766),
    "arm_l_down": ("arm_l_down", 1.02, 189, 509),
    "arm_r_down": ("arm_r_down", 1.02, 500, 509),
    "torso": ("torso", 1.1, 279, 465),
    "hair_back": ("hair_back", 0.975, 254, 206),
    "face": ("face", 1.0, 304, 212),
    "hair_front": ("hair_front", 0.975, 254, 206),
    "hood": ("hood", 1.139, 190, 85),
}
EYES = (314, 300)            # top-left of eye_bases at scale 1.0 in the still
EYE_SPLIT = 24               # rows above this are the eyebrows
MOUTH = (432, 442)           # centre of the closed smile in the still
NECK = (431, 490)
IRIS_SCALE = 0.72
CLOSED_Y = 374               # lash line of closed eyes


def load(name: str) -> Image.Image:
    return Image.open(ROOT / f"{name}.png").convert("RGBA")


def scaled(im: Image.Image, s: float) -> Image.Image:
    return im.convert("RGBa").resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS).convert("RGBA")


def alpha_centroid(im: Image.Image, box: tuple[int, int, int, int]) -> tuple[float, float]:
    a = np.asarray(im)[..., 3][box[1]:box[3], box[0]:box[2]] > 128
    ys, xs = np.nonzero(a)
    return float(xs.mean() + box[0]), float(ys.mean() + box[1])


def white_mask(eyes: Image.Image) -> Image.Image:
    a = np.asarray(eyes).astype(int)
    white = (a[..., 3] > 128) & (a[..., 0] > 225) & (a[..., 1] > 225) & (a[..., 2] > 225)
    lab, n = ndi.label(white)
    sizes = ndi.sum(white, lab, range(1, n + 1))
    keep = np.isin(lab, [i + 1 for i in np.argsort(sizes)[-2:]])
    keep = ndi.binary_dilation(keep, iterations=2) & (a[..., 3] > 128)
    out = np.zeros(a.shape, np.uint8)
    out[keep] = (255, 255, 255, 255)
    return Image.fromarray(out, "RGBA")


def build_parts() -> tuple[dict[str, tuple[Image.Image, float, float]], dict]:
    """name -> (image already scaled to still pixels, x, y); plus anchors."""
    parts: dict[str, tuple[Image.Image, float, float]] = {}
    for name, (src, s, x, y) in PLACE.items():
        parts[name] = (scaled(load(src), s), x, y)
    # wave arms: the shoulder end sits where the hanging arm's shoulder is
    down_r, rx, ry = parts["arm_r_down"]
    down_l, lx, ly = parts["arm_l_down"]
    sh_r = alpha_centroid(down_r, (0, 0, down_r.width, round(down_r.height * 0.12)))
    sh_l = alpha_centroid(down_l, (0, 0, down_l.width, round(down_l.height * 0.12)))
    wave_r = scaled(load("arm_r_wave"), 1.02)
    wave_l = scaled(load("arm_l_wave"), 1.02)
    wr = alpha_centroid(wave_r, (0, 0, round(wave_r.width * 0.12), wave_r.height))
    wl = alpha_centroid(wave_l, (round(wave_l.width * 0.88), 0, wave_l.width, wave_l.height))
    parts["arm_r_wave"] = (wave_r, rx + sh_r[0] - wr[0], ry + sh_r[1] - wr[1])
    parts["arm_l_wave"] = (wave_l, lx + sh_l[0] - wl[0], ly + sh_l[1] - wl[1])
    # eyes: split the eyebrows from the eye shapes so a blink squashes only the eyes
    eb = load("eye_bases")
    parts["brows"] = (eb.crop((0, 0, eb.width, EYE_SPLIT)), EYES[0], EYES[1])
    eyes = eb.crop((0, EYE_SPLIT, eb.width, eb.height))
    parts["eyes"] = (eyes, EYES[0], EYES[1] + EYE_SPLIT)
    parts["eye_mask"] = (white_mask(eyes), EYES[0], EYES[1] + EYE_SPLIT)
    iris = scaled(load("iris"), IRIS_SCALE)
    parts["iris"] = (iris, 0.0, 0.0)          # drawn centred on each eye by the runtime
    closed = load("eyes_closed")
    cx = EYES[0] + eb.width / 2
    parts["eyes_closed"] = (closed, cx - closed.width / 2, CLOSED_Y - closed.height / 2)
    parts["eyes_happy"] = (closed.transpose(Image.FLIP_TOP_BOTTOM), cx - closed.width / 2, CLOSED_Y - closed.height / 2)
    for name in ("mouth_closed", "mouth_open", "mouth_o", "mouth_frown"):
        m = load(name)
        parts[name] = (m, MOUTH[0] - m.width / 2, MOUTH[1] - m.height / 2 + (4 if name != "mouth_closed" else 0))
    wc = np.asarray(white_mask(eyes))[..., 3] > 0
    lab, n = ndi.label(wc)
    cents = sorted((ndi.center_of_mass(wc, lab, i) for i in range(1, n + 1)), key=lambda c: c[1])
    eye_c = [(EYES[0] + c[1], EYES[1] + EYE_SPLIT + c[0]) for c in cents]
    anchors = {
        "neck": list(NECK),
        "shoulderR": [rx + sh_r[0], ry + sh_r[1]],
        "shoulderL": [lx + sh_l[0], ly + sh_l[1]],
        "eyeL": [round(eye_c[0][0], 1), round(eye_c[0][1], 1)],
        "eyeR": [round(eye_c[-1][0], 1), round(eye_c[-1][1], 1)],
        "lidY": EYES[1] + EYE_SPLIT + 14,
        "mouth": list(MOUTH),
        "feet": 1084,
    }
    return parts, anchors


def pack(parts: dict[str, tuple[Image.Image, float, float]]) -> tuple[Image.Image, dict]:
    pad = 2
    x = y = row_h = 0
    placed = {}
    tiles = {n: scaled(im, ATLAS_K) for n, (im, _x, _y) in parts.items()}
    for n, t in sorted(tiles.items(), key=lambda kv: -kv[1].height):
        if x + t.width + pad > ATLAS_W:
            x, y, row_h = 0, y + row_h + pad, 0
        placed[n] = (x, y)
        x += t.width + pad
        row_h = max(row_h, t.height)
    atlas = Image.new("RGBA", (ATLAS_W, y + row_h + pad))
    meta = {}
    for n, (px, py) in placed.items():
        t = tiles[n]
        atlas.alpha_composite(t, (px, py))
        im, ox, oy = parts[n]
        meta[n] = {"ax": px, "ay": py, "aw": t.width, "ah": t.height,
                   "x": round(ox, 1), "y": round(oy, 1), "w": im.width, "h": im.height}
    return atlas, meta


PREVIEW = """<!doctype html><meta charset=utf-8><title>Bambao layered pet preview</title>
<style>
body{font:14px system-ui,sans-serif;margin:0;background:#f4f4f2;color:#222}
header{padding:16px 24px 4px}h1{font-size:18px;margin:0 0 4px}.m{color:#888;font-size:12px}
.stage{display:flex;gap:24px;align-items:flex-start;padding:8px 24px 20px;flex-wrap:wrap}
.pet{background:#fff;border:1px solid #ddd;border-radius:14px;padding:12px;text-align:center}
.pet.dark{background:#1d1f23;border-color:#333}
.btns{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px;max-width:420px}
button{font:inherit;padding:6px 12px;border:1px solid #ccc;border-radius:8px;background:#fff;cursor:pointer}
button.on{background:#222;color:#fff;border-color:#222}
</style>
<header><h1>Bambao layered pet (parts moved by code)</h1>
<div class=m>Her eyes and head follow your mouse. Left: large. Right: real desktop size, light and dark.</div></header>
<div class=stage>
 <div class=pet><canvas id=big width=400 height=520 style="width:400px;height:520px"></canvas></div>
 <div>
  <div class=btns id=btns></div>
  <div class=pet style="display:inline-block"><canvas id=sm style="width:98px;height:130px"></canvas></div>
  <div class="pet dark" style="display:inline-block"><canvas id=sd style="width:98px;height:130px"></canvas></div>
 </div>
</div>
<script type=module>
__RIG__
const RIG=__JSON__;
const img=new Image();img.src="data:image/png;base64,__B64__";await img.decode();
const mk=(id,scale,dpr)=>{const c=document.getElementById(id);c.width=Math.round(c.clientWidth*dpr);c.height=Math.round(c.clientHeight*dpr);return new RigPuppet(c.getContext('2d'),img,RIG,{scale:scale*dpr})};
const dpr=window.devicePixelRatio||1;
const pets=[mk('big',0.4,1),mk('sm',0.1,dpr),mk('sd',0.1,dpr)];
const btns=document.getElementById('btns');
for(const m of ['idle','wave','joy','sad','surprised']){const b=document.createElement('button');b.textContent=m;b.onclick=()=>{pets.forEach(p=>p.set({mood:m}));[...btns.children].forEach(x=>x.classList.toggle('on',x===b))};btns.appendChild(b)}
const bb=document.createElement('button');bb.textContent='blink';bb.onclick=()=>pets.forEach(p=>p.blink());btns.appendChild(bb);
btns.children[0].classList.add('on');
addEventListener('mousemove',e=>{for(const [i,p] of pets.entries()){const c=document.querySelectorAll('canvas')[i].getBoundingClientRect();
 p.look((e.clientX-(c.left+c.width/2))/(innerWidth*0.35),(e.clientY-(c.top+c.height*0.32))/(innerHeight*0.35))}});
const q=new URLSearchParams(location.search);
if(q.get('mood'))pets.forEach(p=>p.set({mood:q.get('mood')},-1e9));
if(q.get('look')){const [x,y]=q.get('look').split(',').map(Number);pets.forEach(p=>{p.gaze.x=p.gaze.sx=x;p.gaze.y=p.gaze.sy=y})}
if(q.get('blink'))pets.forEach(p=>{p.forceBlink=Number(q.get('blink'))});
const tick=t=>{pets.forEach(p=>p.draw(t));requestAnimationFrame(tick)};requestAnimationFrame(tick);
</script>"""


def write_preview(out: Path, meta: dict) -> None:
    import base64
    js = (Path(__file__).resolve().parent / "rig.js").read_text(encoding="utf-8").replace("export class", "class")
    b64 = base64.b64encode((out / "parts.png").read_bytes()).decode()
    html = PREVIEW.replace("__RIG__", js).replace("__JSON__", json.dumps(meta)).replace("__B64__", b64)
    (out / "preview.html").write_text(html, encoding="utf-8")


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "docs/mockups/pet-skin/rig"
    out.mkdir(parents=True, exist_ok=True)
    parts, anchors = build_parts()
    atlas, meta = pack(parts)
    atlas.save(out / "parts.png")
    atlas.save(out / "parts.webp", lossless=True, quality=100, method=6)
    rig = {"k": ATLAS_K, "size": [864, 1152], "parts": meta, "anchors": anchors}
    (out / "rig.json").write_text(json.dumps(rig, indent=1), encoding="utf-8")
    write_preview(out, rig)
    print("atlas", atlas.size, "parts", len(meta), "anchors", anchors)


if __name__ == "__main__":
    main()
