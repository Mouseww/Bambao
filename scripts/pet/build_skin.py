"""Build a Petdex-compatible v2 spritesheet (8x11 grid, 192x208 frames) from
green-screen pose images.

Usage: python scripts/pet/build_skin.py [SRC_DIR] [OUT_DIR]
Defaults: docs/images/pet -> docs/mockups/pet-skin/bambao-girl

Each state is one still pose bent by a puppet rig (rigs.py, puppet.py): head
tilts, arms swing, the sign lifts, ears lag behind. Walking comes from the
walk GIF. A clip in SRC_DIR/clips/<state>.(gif|webp|mp4) replaces a rig.
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from puppet import layer_from, turn, warp  # noqa: E402
from rigs import RIGS, Rig  # noqa: E402
from transitions import FRAMES, Frame, all_sequences  # noqa: E402

CELL_W, CELL_H = 192, 208
COLS, ROWS = 8, 11
FLOOR = 202            # feet line inside the cell
CHAR_H = 188           # standing figure height in the cell
MAX_W = 186
MARGIN = 80            # source px kept around a pose so moving parts are not cut
BG = np.array([0.0, 255.0, 0.0])

# name, row, frames, duration ms (Petdex rows 0-8; sleep and ask are Bambao rows)
STATES = [
    ("idle", 0, 6, 1100), ("running-right", 1, 8, 1060), ("running-left", 2, 8, 1060),
    ("waving", 3, 4, 700), ("jumping", 4, 5, 840), ("failed", 5, 8, 1220),
    ("waiting", 6, 6, 1010), ("running", 7, 6, 820), ("review", 8, 6, 1030),
    ("sleep", 9, 8, 2200), ("ask", 10, 8, 1400),
]


def key_green(img: Image.Image) -> Image.Image:
    """Unmix a green background: alpha from green dominance, colour despilled."""
    a = np.asarray(img.convert("RGB")).astype(np.float32)
    d = a[..., 1] - np.maximum(a[..., 0], a[..., 2])
    alpha = np.clip(1.0 - (d - 12.0) / 200.0, 0.0, 1.0)
    alpha[alpha < 0.06] = 0.0
    safe = np.maximum(alpha, 1e-3)[..., None]
    rgb = np.clip((a - (1.0 - alpha[..., None]) * BG) / safe, 0, 255)
    edge = (alpha > 0) & (alpha < 0.98)
    g = rgb[..., 1]
    rgb[..., 1] = np.where(edge, np.minimum(g, np.maximum(rgb[..., 0], rgb[..., 2])), g)
    return Image.fromarray(np.dstack([rgb, alpha * 255.0]).astype(np.uint8), "RGBA")


def bbox(img: Image.Image, thr: int = 128) -> tuple[int, int, int, int]:
    a = np.asarray(img)[..., 3]
    ys, xs = np.where(a > thr)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _paste_clipped(canvas: Image.Image, s: Image.Image, x: int, y: int) -> None:
    layer = Image.new("RGBA", canvas.size)
    layer.paste(s, (x, y))
    canvas.alpha_composite(layer)


def head_centre(img: Image.Image) -> float:
    """x of the hood's middle: median centre of the rows 22-32% down the figure.
    Every pose and in-between frame is placed by this, so the head does not jump."""
    x0, y0, x1, y1 = bbox(img)
    a = np.asarray(img)[..., 3] > 128
    h = y1 - y0
    centres = []
    for y in range(y0 + int(h * 0.22), y0 + int(h * 0.32)):
        xs = np.nonzero(a[y])[0]
        if len(xs):
            centres.append((xs[0] + xs[-1]) / 2)
    return float(np.median(centres)) if centres else (x0 + x1) / 2


HOOD_W = 428.0         # hood_width of the standing still 正面.jpg
HOOD_BAND = (0.40, 0.70)   # cheek-level rows, in hood widths below the top of the ears
TILTED = {"sleep"}     # head tilted: the hood cannot be measured, keep the plain scale


def hood_width(img: Image.Image) -> float:
    """Width of the hood at cheek level: the solid run through the head's middle,
    so paws held beside the head (a gap away) do not count. Rows are placed relative
    to the hood's own size, found by a few rounds of refinement."""
    a = np.asarray(img)[..., 3] > 128
    _x0, y0, _x1, _y1 = bbox(img)
    w = HOOD_W
    for _ in range(4):
        cx = round(head_centre(img))
        widths = []
        for y in range(y0 + int(HOOD_BAND[0] * w), y0 + int(HOOD_BAND[1] * w)):
            row = a[y]
            if not row[cx]:
                continue
            gaps_l = np.nonzero(~row[:cx])[0]
            gaps_r = np.nonzero(~row[cx:])[0]
            left = gaps_l[-1] + 1 if len(gaps_l) else 0
            right = cx + (gaps_r[0] if len(gaps_r) else len(row) - cx)
            widths.append(right - left)
        w = float(np.median(widths)) if widths else HOOD_W
    return w


def to_cell(full: Image.Image, box: tuple[int, int, int, int], scale: float,
            dy: float = 0.0, sx: float = 1.0, sy: float = 1.0,
            cx: float | None = None) -> Image.Image:
    """Same box and scale for every frame of a pose, so only the rig moves things.
    The pose's feet line (box bottom) sits on FLOOR; squash is about the feet.
    cx (source x, default box middle) lands on the cell's middle."""
    x0, y0, x1, y1 = box
    m = MARGIN
    cx = (x0 + x1) / 2 if cx is None else cx
    region = full.crop((x0 - m, y0 - m, x1 + m, y1 + m))
    tw = max(1, round(region.width * scale * sx))
    th = max(1, round(region.height * scale * sy))
    s = region.convert("RGBa").resize((tw, th), Image.LANCZOS).convert("RGBA")
    c = Image.new("RGBA", (CELL_W, CELL_H))
    px = round(CELL_W / 2 - (cx - x0 + m) * scale * sx)
    py = round(FLOOR + dy - (y1 - y0 + m) * scale * sy)
    _paste_clipped(c, s, px, py)
    return c


def split_layer(img: Image.Image, box: tuple[int, int, int, int]) -> tuple[Image.Image, Image.Image]:
    """Lift the pixels inside box onto their own layer (e.g. the Zzz)."""
    layer = Image.new("RGBA", img.size)
    layer.paste(img.crop(box), box[:2])
    base = img.copy()
    base.paste(Image.new("RGBA", (box[2] - box[0], box[3] - box[1])), box[:2])
    return base, layer


def float_layer(layer: Image.Image, t: float) -> Image.Image:
    """Zzz drifts up and to the right, fading in then out, once per loop."""
    import math
    a = math.sin(math.pi * t)
    moved = Image.new("RGBA", layer.size)
    moved.paste(layer, (round(10 * t), round(-36 * t)))
    arr = np.asarray(moved).copy()
    arr[..., 3] = (arr[..., 3] * a).astype(np.uint8)
    return Image.fromarray(arr, "RGBA")


def render_rig(src: Path, rig: Rig, n: int, scale: float,
               image: Path | None = None) -> list[Image.Image]:
    """Render a rig's loop. image swaps in a same-size variant of the still (closed
    eyes); box and placement still come from the original, so frames line up exactly."""
    orig = key_green(Image.open(src / rig.image))
    box, cx = bbox(orig), head_centre(orig)
    full = key_green(Image.open(image)) if image else orig
    if rig.image not in {RIGS[n].image for n in TILTED}:
        scale *= HOOD_W / hood_width(orig)        # the generator drew some poses larger
    base, zzz = split_layer(full, rig.zzz) if rig.zzz else (full, None)
    static = layer_from(base, rig.static) if rig.static else None
    limbs = [(limb, layer_from(base, limb.poly)) for limb in rig.limbs]
    for cut in [limb.cut for limb in rig.limbs if limb.cut] + ([rig.static] if rig.static else []):
        base = layer_from(base, cut, keep_inside=False)
    phases = rig.phases or tuple(i / n for i in range(n))
    out = []
    for t in phases:
        frame = warp(base, rig.pairs(t), rig.alpha)
        if static is not None:
            frame.alpha_composite(static)
        for limb, layer in limbs:
            frame.alpha_composite(turn(layer, limb.pivot, limb.angle(t)))
        if zzz is not None:
            frame.alpha_composite(float_layer(zzz, t))
        dy, sx, sy = rig.hop(t) if rig.hop else (0.0, 1.0, 1.0)
        out.append(to_cell(frame, box, scale * rig.size, dy, sx, sy, cx))
    return out


def render_transition(tdir: Path, fr: Frame, scale: float) -> Image.Image:
    """One drawn in-between frame: hood as wide as the stills', hood centre on the cell
    middle, feet on FLOOR."""
    full = key_green(Image.open(tdir / fr.file))
    ref = key_green(Image.open(tdir / fr.measure)) if fr.measure else full
    k = scale * fr.size * HOOD_W / hood_width(ref)
    return to_cell(full, bbox(full), k, cx=head_centre(full))


BLINK_ROWS = {"idle": "idle", "waiting": "waiting", "ask": "ask", "running": "working"}
FRAME_MS = 36          # per transition frame (drawn or machine in-between), about 28 fps; user picked 1.25x of 45
IN_BETWEENS = 3        # machine frames between two drawn keys (scripts/pet/inbetween.py)
SMEAR_MAX = 0.07       # above this share of half-transparent pixels the machine frames melt; cut instead


def build_extras(src: Path, scale: float) -> tuple[Image.Image, dict]:
    """Second sheet: one blink row per state that blinks (same rig, eyes shut), then
    the drawn transition frames packed eight to a row."""
    tdir = src / "transitions"
    cells: list[tuple[int, int, Image.Image]] = []
    blink_rows = {}
    row = 0
    for state, still in BLINK_ROWS.items():
        n = next(f for nm, _r, f, _d in STATES if nm == state)
        for col, f in enumerate(render_rig(src, RIGS[state], n, scale, tdir / f"blink_{still}.png")):
            cells.append((col, row, f))
        blink_rows[state] = row
        row += 1
    named = [(name, render_transition(tdir, fr, scale)) for name, fr in FRAMES.items()]
    sequences, machine = expand_sequences(all_sequences(), tdir / "film")
    named += machine
    frames = {}
    for i, (name, cell) in enumerate(named):
        col, r = i % COLS, row + i // COLS
        cells.append((col, r, cell))
        frames[name] = [col, r]
    rows = row + (len(named) + COLS - 1) // COLS
    sheet = Image.new("RGBA", (CELL_W * COLS, CELL_H * rows))
    for col, r, f in cells:
        sheet.alpha_composite(f, (col * CELL_W, r * CELL_H))
    meta = {"spritesheetPath": "extras.webp", "frameMs": FRAME_MS, "cutMs": 0,
            "frames": frames, "sequences": sequences, "blinkRows": blink_rows}
    return sheet, meta


def smear(path: Path) -> float:
    """Half-transparent pixels per solid pixel: high when FILM melted the figure."""
    a = np.asarray(key_green(Image.open(path)))[..., 3] / 255
    return float(((a > 0.1) & (a < 0.9)).sum() / max((a > 0.5).sum(), 1))


def expand_sequences(seqs: dict[str, list[str]], film: Path
                     ) -> tuple[dict[str, list[str]], list[tuple[str, Image.Image]]]:
    """Put the machine in-betweens (inbetween.py) between every two neighbouring keys.
    A pair whose files are missing, or whose middle frame smears, keeps just its keys."""
    loaded: dict[str, Image.Image] = {}

    def between(a: str, b: str) -> list[str]:
        lo, hi = sorted((a, b))
        files = [film / f"{lo}__{hi}__{i}.png" for i in range(1, IN_BETWEENS + 1)]
        if not all(f.exists() for f in files) or smear(files[IN_BETWEENS // 2]) > SMEAR_MAX:
            return []
        names = [f"{lo}~{hi}~{i}" for i in range(1, IN_BETWEENS + 1)]
        for name, f in zip(names, files):
            if name not in loaded:
                big = key_green(Image.open(f))
                loaded[name] = big.convert("RGBa").resize((CELL_W, CELL_H), Image.LANCZOS).convert("RGBA")
        return names if (a, b) == (lo, hi) else names[::-1]

    out = {}
    for name, frames in seqs.items():
        a, b = name.split(">")
        keys = ["@" + a, *frames, "@" + b]
        full: list[str] = []
        for x, y in zip(keys, keys[1:]):
            if not x.startswith("@"):
                full.append(x)
            full += between(x, y)
        out[name] = full
    return out, list(loaded.items())


def read_clip(path: Path) -> list[Image.Image]:
    if path.suffix.lower() in (".mp4", ".webm"):
        try:
            import imageio.v3 as iio
        except ImportError as exc:
            raise SystemExit("mp4/webm clips need: pip install imageio imageio-ffmpeg") from exc
        return [Image.fromarray(f).convert("RGB") for f in iio.imiter(path)]
    im = Image.open(path)
    out = []
    for i in range(getattr(im, "n_frames", 1)):
        im.seek(i)
        out.append(im.convert("RGB"))
    return out


def loop_end(keyed: list[Image.Image]) -> int:
    """Index (exclusive) at which the clip best closes back onto frame 0."""
    def small(f: Image.Image) -> np.ndarray:
        bg = Image.new("RGBA", f.size, (255, 255, 255, 255))
        bg.alpha_composite(f)
        return np.asarray(bg.convert("L").resize((48, 64)), dtype=np.float32)
    first = small(keyed[0])
    lo = max(2, len(keyed) // 2)
    errs = [(float(np.abs(small(keyed[j]) - first).mean()), j) for j in range(lo, len(keyed))]
    return min(errs)[1] if errs else len(keyed)


def row_from_clip(path: Path, n: int, ref_h: float) -> list[Image.Image]:
    """Sample n loop frames from a clip. Scale comes from the first frame so the
    character matches its still pose; one crop box keeps relative motion (bob, hop)."""
    keyed = [key_green(f) for f in read_clip(path)]
    end = loop_end(keyed)
    boxes = [bbox(f) for f in keyed]
    x0, y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
    x1, y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
    f0 = boxes[0]
    gs = min(ref_h / (f0[3] - f0[1]), (FLOOR - 2) / (y1 - y0), MAX_W / (x1 - x0))
    cx0 = (f0[0] + f0[2]) / 2
    out = []
    for k in range(n):
        f = keyed[min(round(k * end / n), len(keyed) - 1)].crop((x0, y0, x1, y1))
        tw, th = max(1, round(f.width * gs)), max(1, round(f.height * gs))
        s = f.convert("RGBa").resize((tw, th), Image.LANCZOS).convert("RGBA")
        c = Image.new("RGBA", (CELL_W, CELL_H))
        _paste_clipped(c, s, round(CELL_W / 2 - (cx0 - x0) * gs), round(FLOOR - (f0[3] - y0) * gs))
        out.append(c)
    return out


def find_clip(src: Path, name: str) -> Path | None:
    for ext in ("gif", "webp", "mp4", "webm"):
        f = src / "clips" / f"{name}.{ext}"
        if f.exists():
            return f
    legacy = {"running-right": src / "Gemini_Generated_Gif.gif"}.get(name)
    return legacy if legacy and legacy.exists() else None


def build(src: Path, out: Path) -> None:
    stand = key_green(Image.open(src / "正面.jpg"))
    b = bbox(stand)
    scale = CHAR_H / (b[3] - b[1])       # one scale for every pose keeps proportions
    rows: dict[str, list[Image.Image]] = {}
    for name, _row, n, _ms in STATES:
        clip = find_clip(src, name)
        if clip:
            rows[name] = row_from_clip(clip, n, CHAR_H)
            print("clip:", name, "<-", clip.name)
        elif name in RIGS:
            rows[name] = render_rig(src, RIGS[name], n, scale)
            print("rig: ", name)
    if "running-left" not in rows:
        rows["running-left"] = [f.transpose(Image.FLIP_LEFT_RIGHT) for f in rows["running-right"]]

    # assemble
    sheet = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS))
    for name, row, n, _ in STATES:
        fr = rows[name]
        assert len(fr) == n, (name, len(fr), n)
        for col, f in enumerate(fr):
            sheet.alpha_composite(f, (col * CELL_W, row * CELL_H))
    out.mkdir(parents=True, exist_ok=True)
    sheet.save(out / "spritesheet.png")
    sheet.save(out / "spritesheet.webp", lossless=True, quality=100, method=6)
    extras, transitions = build_extras(src, scale)
    extras.save(out / "extras.png")
    extras.save(out / "extras.webp", lossless=True, quality=100, method=6)
    (out / "pet.json").write_text(json.dumps({
        "id": "bambao-girl",
        "displayName": "Bambao",
        "description": "A sleepy chibi girl in a panda onesie. Original art for Bambao.",
        "spriteVersionNumber": 2,
        "spritesheetPath": "spritesheet.webp",
        "bambao": {
            "extraRows": {n: {"row": r, "frames": f, "durationMs": d}
                          for n, r, f, d in STATES if r >= 9},
            "stateMap": {"idle": "idle", "working": "running", "ask": "ask",
                         "done": "jumping", "error": "failed", "sleep": "sleep"},
            "transitions": transitions,
        },
    }, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    write_preview(out, transitions)
    print("wrote", out, sheet.size)


POSTURE = {"running": "sit", "waiting": "sit", "sleep": "curl"}   # everything else stands

PREVIEW = """<!doctype html><meta charset=utf-8><title>Bambao pet skin preview</title>
<style>
body{font:14px system-ui,sans-serif;margin:0;background:#f4f4f2;color:#222}
header{padding:16px 24px 8px}h1{font-size:18px;margin:0 0 4px}h2{font-size:15px;margin:0 0 8px}
.m{color:#888;font-size:12px}.k{font-weight:600}
.stage{display:flex;gap:24px;align-items:flex-start;padding:8px 24px 20px;flex-wrap:wrap}
.pet{background:#fff;border:1px solid #ddd;border-radius:14px;padding:12px;text-align:center}
.pet.dark{background:#1d1f23;border-color:#333}
.panel{max-width:520px}
.btns{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}
button{font:inherit;padding:6px 12px;border:1px solid #ccc;border-radius:8px;background:#fff;cursor:pointer}
button.on{background:#222;color:#fff;border-color:#222}
.now{font-size:20px;font-weight:600;margin:6px 0}
.log{font:12px ui-monospace,monospace;color:#666;height:150px;overflow:auto;background:#fafafa;border:1px solid #eee;border-radius:8px;padding:8px}
label{margin-right:16px}
.row{display:flex;flex-wrap:wrap;gap:12px;padding:0 24px 24px}
.card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:10px;width:210px;text-align:center}
.card.dark{background:#1d1f23;color:#eee;border-color:#333}
canvas.c{width:192px;height:208px}
</style>
<header><h1>Bambao pet skin (Petdex v2 sheet, 8x11 of 192x208)</h1>
<div class=m>Top: the pet as it would run, with transitions between states. Below: every row looping on its own.</div></header>
<div class=stage>
 <div class=pet><canvas id=big width=384 height=416></canvas></div>
 <div class="pet dark"><canvas id=bigd width=384 height=416></canvas></div>
 <div class=panel>
  <h2>Agent state demo</h2>
  <div class=now id=now></div>
  <div class=btns id=btns></div>
  <label><input type=checkbox id=auto checked> auto-play a work session</label>
  <label><input type=checkbox id=tr checked> transitions (off = hard cut)</label>
  <label><input type=checkbox id=dr checked> drawn in-between frames</label>
  <label>speed <select id=sp><option value=2>2x</option><option value=1.5>1.5x</option><option value=1.25>1.25x</option><option value=1 selected>1x</option><option value=0.5>0.5x</option><option value=0.25>0.25x</option></select></label>
  <div class=log id=log></div>
 </div>
</div>
<div class=row id=r></div>
<script type=module>
__PLAYER__
const ROWS=__STATES__;
const LABEL={idle:'idle / 空闲',running:'working / 干活',ask:'ask / 需要确认',jumping:'done / 做完了',failed:'error / 失败',sleep:'sleep / 勿扰',waving:'greet / 打招呼',waiting:'waiting',review:'review'};
const BUTTONS=['idle','running','ask','jumping','failed','sleep','waving','waiting','review'];
const SCRIPT=[['idle',2600],['waving',1400],['running',3200],['ask',3400],['running',2200],['jumping',1700],['idle',2400],['review',2200],['running',1800],['failed',2500],['idle',2000],['waiting',2400],['sleep',4200]];
const TRANS=__TRANS__;
const img=new Image();img.src="data:image/png;base64,__B64__";
const ximg=new Image();ximg.src="data:image/png;base64,__B64X__";
await img.decode();await ximg.decode();
const states={};for(const [n,row,f,ms,post] of ROWS) states[n]={row,frames:f,ms,posture:post};
const extras={...TRANS,sheet:ximg};
const players=['big','bigd'].map(id=>new PetPlayer(document.getElementById(id).getContext('2d'),img,states,{scale:2,extras}));
const now=document.getElementById('now'),log=document.getElementById('log'),btns=document.getElementById('btns');
const auto=document.getElementById('auto'),tr=document.getElementById('tr'),dr=document.getElementById('dr');
const sp=document.getElementById('sp');let vt=0,last=null;
function go(n){players.forEach(p=>{p.transitions=tr.checked;p.extras=dr.checked?extras:{...extras,sequences:{}};p.setState(n,vt)});now.textContent=LABEL[n]||n;
 [...btns.children].forEach(b=>b.classList.toggle('on',b.dataset.s===n));
 const line=document.createElement('div');line.textContent=new Date().toLocaleTimeString()+'  '+(LABEL[n]||n);log.prepend(line);}
for(const n of BUTTONS){const b=document.createElement('button');b.textContent=LABEL[n]||n;b.dataset.s=n;b.onclick=()=>{auto.checked=false;go(n)};btns.appendChild(b)}
let step=0,next=0;
go('idle');
// grid of raw rows
const r=document.getElementById('r');const cards=[];
for(const [name,row,n,ms] of ROWS){for(const dark of [false,true]){const el=document.createElement('div');el.className='card'+(dark?' dark':'');
 el.innerHTML='<canvas class=c width=192 height=208></canvas><div class=k>'+name+'</div><div class=m>row '+row+' / '+n+' frames / '+ms+'ms</div>';
 r.appendChild(el);cards.push({c:el.querySelector('canvas').getContext('2d'),row,n,ms});}}
const t0=performance.now();
function tick(t){
 vt+=last===null?0:(t-last)*Number(sp.value);last=t;
 if(auto.checked&&vt>=next){const [s,d]=SCRIPT[step%SCRIPT.length];go(s);next=vt+d;step++;}
 players.forEach(p=>p.draw(vt));
 for(const k of cards){const f=Math.floor(((t-t0)%k.ms)/k.ms*k.n);k.c.clearRect(0,0,192,208);k.c.drawImage(img,f*192,k.row*208,192,208,0,0,192,208);}
 requestAnimationFrame(tick);}
requestAnimationFrame(tick);
</script>"""


def write_preview(out: Path, transitions: dict) -> None:
    b64 = base64.b64encode((out / "spritesheet.png").read_bytes()).decode()
    b64x = base64.b64encode((out / "extras.png").read_bytes()).decode()
    player = (Path(__file__).resolve().parent / "player.js").read_text(encoding="utf-8")
    player = player.replace("export class", "class")
    states = [[n, r, c, d, POSTURE.get(n, "stand")] for n, r, c, d in STATES]
    html = (PREVIEW.replace("__PLAYER__", player)
            .replace("__STATES__", json.dumps(states))
            .replace("__TRANS__", json.dumps(transitions))
            .replace("__B64X__", b64x).replace("__B64__", b64))
    (out / "preview.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else root / "docs/images/pet"
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "docs/mockups/pet-skin/bambao-girl"
    build(src, out)
