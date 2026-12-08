"""Per-state rigs: which still to use and how its control points move over one
loop (t in [0, 1)). Landmarks were read off the 864x1152 source images.

Motion rules: small amplitudes, head and ears lag behind the body, every loop
returns to its start pose so the row cycles without a jump.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from puppet import Pair, Pt, fixed, group, move, rot, wave


@dataclass(frozen=True)
class Limb:
    """A rigid copy of part of the original art, turned about a joint and drawn on
    top of the warped frame. The warp moves the same part the same way, so the joint
    stays seamless underneath while the part itself cannot stretch."""
    poly: tuple[Pt, ...]
    pivot: Pt
    angle: Callable[[float], float]
    cut: tuple[Pt, ...] | None = None   # removed from the warped base (lives only in the layer)


@dataclass(frozen=True)
class Rig:
    image: str
    pairs: Callable[[float], list[Pair]]
    hop: Callable[[float], tuple[float, float, float]] | None = None   # (dy, sx, sy) in cell px
    size: float = 1.0
    zzz: tuple[int, int, int, int] | None = None                      # box of a floating layer
    phases: tuple[float, ...] | None = None                           # explicit t per frame
    alpha: float = 1.0                                                # warp locality
    limbs: tuple[Limb, ...] = ()
    static: tuple[Pt, ...] | None = None    # region taken out of the warp, redrawn unchanged
    notes: str = field(default="")


# ---- shared standing-figure landmarks ----------------------------------
STAND_LEGS = [(335, 1060), (510, 1060), (340, 960), (520, 960), (430, 870), (430, 770)]


def head(pts: list[Pt], ears: list[Pt], neck: Pt, deg: float, dy: float = 0.0,
         ear_lag: float = 0.0) -> list[Pair]:
    """Head turns about the neck; ears follow and swing a bit extra (secondary motion)."""
    def tf(p: Pt) -> Pt:
        return move(rot(p, neck, deg), 0, dy)
    out = group(pts, tf)
    for e in ears:
        base = tf((e[0] + (430 - e[0]) * 0.35, e[1] + 70))
        out.append((e, rot(tf(e), base, ear_lag)))
    return out


def breath_body(chest: Pt, shoulders: list[Pt], b: float) -> list[Pair]:
    return [(chest, move(chest, 0, -3 * b))] + group(shoulders, lambda p: move(p, 0, -2.5 * b))


# ---- idle: standing, breathing, head drifts, ears swing ------------------
def _idle(t: float) -> list[Pair]:
    b = wave(t)
    hd = head([(430, 105), (430, 330), (430, 470), (245, 330), (615, 330)],
              [(265, 150), (600, 150)], (430, 500), 2.2 * wave(t, 0.1), -2 * b,
              ear_lag=4 * wave(t, -0.15))
    hands = [((225, 785), move(rot((225, 785), (300, 545), -1.5 * wave(t, 0.2)), 0, -2 * b)),
             ((640, 785), move(rot((640, 785), (560, 545), 1.5 * wave(t, 0.2)), 0, -2 * b))]
    return hd + hands + breath_body((430, 640), [(300, 545), (560, 545)], b) + fixed(STAND_LEGS)


# ---- ask: holding the sign, lifts it a little, worried head bob ----------
SIGN = [(300, 560), (560, 560), (300, 690), (560, 690), (430, 625), (305, 630), (565, 630)]


def _ask(t: float) -> list[Pair]:
    lift = -9 * (0.5 - 0.5 * wave(t, 0.25))          # 0 -> -9 -> 0
    tilt = 2.0 * wave(t)
    sign = group(SIGN, lambda p: move(rot(p, (430, 625), tilt), 0, lift))
    elbows = group([(250, 640), (610, 640)], lambda p: move(p, 0, lift * 0.5))
    hd = head([(430, 105), (430, 330), (430, 450), (245, 330), (615, 330)],
              [(265, 150), (600, 150)], (430, 500), 2.5 * wave(t, -0.12), lift * 0.35,
              ear_lag=5 * wave(t, -0.3))
    return sign + elbows + hd + fixed(STAND_LEGS + [(430, 770)])


# ---- waving: forearm swings about the elbow ------------------------------
WAVE_PIVOT = (612, 640)          # bottom of the V-shaped arm (the elbow)


def _wave_angle(t: float) -> float:
    return 12 * wave(t)


# paw and cuff, drawn rigid on top so the paw never deforms
WAVE_PAW = Limb(
    poly=((626, 476), (644, 458), (665, 451), (703, 455), (726, 478), (726, 548), (694, 566),
          (650, 574), (606, 560), (596, 530), (612, 500)),
    pivot=WAVE_PIVOT, angle=_wave_angle,
    cut=((622, 476), (644, 456), (665, 449), (705, 453), (730, 478), (730, 536), (606, 536),
         (608, 498)))

# head and hood, redrawn unchanged; the right edge runs through the hood-paw gap
WAVE_HEAD = ((190, 30), (700, 30), (700, 440), (660, 456), (643, 464), (635, 472), (619, 480),
             (611, 488), (604, 496), (596, 504), (584, 512), (190, 512))


def _waving(t: float) -> list[Pair]:
    """Forearm turns about the elbow; the upper arm and body stay put."""
    a = _wave_angle(t)
    forearm = group([(670, 500), (700, 470), (640, 470), (705, 540), (650, 560), (672, 600),
                     (640, 610)], lambda p: rot(p, WAVE_PIVOT, a))
    pinned = [WAVE_PIVOT, (566, 600), (575, 560), (545, 530), (300, 520), (430, 520),
              (520, 520), (300, 545), (225, 785), (430, 330), (430, 105)]
    return forearm + fixed(pinned) + fixed(STAND_LEGS)


# ---- jumping: crouch, lift, peak, fall, settle; arms pump ----------------
J_ARMS = {"lh": (151, 389), "rh": (710, 389), "le": (205, 470), "re": (665, 470)}
J_SH = [(300, 545), (560, 545)]
J_KEYS = [  # arms_down deg, head dy, cell hop dy, sx, sy
    (18, 8, 0, 1.05, 0.93),
    (-4, -2, -14, 0.97, 1.04),
    (-10, -4, -24, 1.0, 1.0),
    (-2, 0, -12, 0.98, 1.03),
    (10, 5, 0, 1.03, 0.96),
]


def _jump_key(t: float) -> tuple:
    return J_KEYS[min(int(round(t * len(J_KEYS))), len(J_KEYS) - 1)]


def _jumping(t: float) -> list[Pair]:
    down, hdy, *_ = _jump_key(t)
    out = group([J_ARMS["lh"], J_ARMS["le"]], lambda p: rot(p, J_SH[0], -down))
    out += group([J_ARMS["rh"], J_ARMS["re"]], lambda p: rot(p, J_SH[1], down))
    out += head([(430, 105), (430, 330), (430, 470), (245, 330), (615, 330)],
                [(274, 144), (598, 144)], (430, 510), 0, hdy, ear_lag=-0.6 * down)
    return out + fixed(J_SH + [(430, 760), (430, 870), (310, 1010), (562, 1010)])


def _jump_hop(t: float) -> tuple[float, float, float]:
    _, _, dy, sx, sy = _jump_key(t)
    return dy, sx, sy


# ---- failed: shakes head with hands on it --------------------------------
def _failed(t: float) -> list[Pair]:
    a = 5.5 * wave(t, 0, 2)
    neck = (430, 520)
    hd = head([(430, 105), (430, 330), (430, 470), (245, 330), (615, 330), (230, 370), (605, 370)],
              [(265, 150), (600, 150)], neck, a, 0, ear_lag=6 * wave(t, -0.1, 2))
    drop = [((565, 265), move(rot((565, 265), neck, a), 0, -4 * abs(wave(t, 0, 2))))]
    elbows = group([(195, 560), (665, 560)], lambda p: rot(p, neck, a * 0.4))
    return hd + drop + elbows + fixed([(300, 600), (560, 600)] + STAND_LEGS)


# ---- running (working): typing, small head nod ---------------------------
def _working(t: float) -> list[Pair]:
    k = wave(t, 0, 2)
    hands = [((440, 800), (440, 800 - 4 * max(k, 0))), ((500, 785), (500, 785 - 4 * max(-k, 0)))]
    hd = head([(446, 144), (446, 432), (446, 547), (230, 432), (691, 432)],
              [(274, 187), (619, 194)], (446, 580), 1.5 * wave(t), 2 * wave(t, 0.25),
              ear_lag=3 * wave(t, -0.1))
    laptop = fixed([(158, 677), (382, 698), (533, 828), (302, 878)])
    body = fixed([(302, 640), (619, 625), (187, 893), (634, 893), (432, 1008)])
    return hands + hd + laptop + body


# ---- review: peers around with the magnifier -----------------------------
def _review(t: float) -> list[Pair]:
    a = 3.0 * wave(t)
    neck = (430, 560)
    hd = head([(418, 105), (418, 346), (245, 346), (610, 346), (353, 367), (288, 518), (439, 497)],
              [(274, 144), (598, 144)], neck, a, -1.5 * wave(t, 0.25), ear_lag=4 * wave(t, -0.15))
    return hd + fixed([(245, 640), (562, 650), (300, 760), (560, 760), (430, 870),
                       (331, 1051), (518, 1051), (340, 960), (520, 960)])


# ---- waiting: chin on hands, forearms rock on the knees ------------------
def _waiting(t: float) -> list[Pair]:
    pivot = (446, 806)
    a = 2.5 * wave(t)
    hd = head([(418, 101), (418, 360), (245, 360), (600, 360), (360, 461), (511, 461)],
              [(259, 144), (605, 144)], pivot, a, -1.5 * wave(t, 0.25), ear_lag=4 * wave(t, -0.15))
    return hd + fixed([(331, 806), (562, 806), (360, 1051), (490, 1051), (446, 900),
                       (290, 620), (600, 620)])


# ---- sleep: curled up, slow breathing, Zzz floats away -------------------
def _sleep(t: float) -> list[Pair]:
    b = wave(t)
    neck = (389, 576)
    hd = head([(432, 194), (475, 432), (238, 360), (560, 470)],
              [(353, 209), (626, 274)], neck, 1.2 * b, -2 * b, ear_lag=2 * wave(t, -0.15))
    back = [((245, 720), (245 - 5 * b, 720 - 3 * b)), ((576, 634), (576 + 2 * b, 634 - 2 * b))]
    return hd + back + fixed([(288, 922), (518, 980), (605, 749), (400, 1000)])


RIGS: dict[str, Rig] = {
    "idle": Rig("正面.jpg", _idle),
    "ask": Rig("拿木板.jpg", _ask),
    "waving": Rig("waving.jpg", _waving, alpha=1.3, limbs=(WAVE_PAW,), static=WAVE_HEAD),
    "jumping": Rig("开心庆祝.jpg", _jumping, hop=_jump_hop, size=0.86,
                   phases=tuple(i / 5 for i in range(5))),
    "failed": Rig("failed.jpg", _failed),
    "running": Rig("工作.jpg", _working),
    "review": Rig("review.jpg", _review),
    "waiting": Rig("waiting.jpg", _waiting),
    "sleep": Rig("睡觉.jpg", _sleep, zzz=(540, 80, 700, 205)),
}
