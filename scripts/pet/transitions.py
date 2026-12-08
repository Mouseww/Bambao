"""Transition art between pet states: which drawn in-between frames play when the
pet goes from one state to another.

Frames live in docs/images/pet/transitions as 1024px green-screen images split
from four generated grids. The generator did not keep one size even within a grid,
so the build scales every frame by its own hood width (build_skin.hood_width).
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Frame:
    file: str                   # under transitions/
    size: float = 1.0           # extra size factor, to meet a rig drawn smaller (jumping)
    measure: str | None = None  # measure the hood on this file instead (tilted head)


FRAMES: dict[str, Frame] = {
    "sit_down_1": Frame("sit_down_1.png"),
    "sit_down_2": Frame("sit_down_2.png"),
    "sit_down_3": Frame("sit_down_3.png"),
    "sit_down_4": Frame("sit_down_4.png"),
    "squat_1": Frame("squat_1.png"),
    "squat_2": Frame("squat_2.png"),
    "fall_asleep_1": Frame("fall_asleep_1.png"),
    "fall_asleep_2": Frame("fall_asleep_2.png", measure="fall_asleep_1.png"),
    "ask_1": Frame("ask_1.png"),
    "ask_2": Frame("ask_2.png"),
    "fail_1": Frame("fail_1.png"),
    "joy_1": Frame("joy_1.png", size=0.95),
    "joy_2": Frame("joy_2.png", size=0.89),
    "wave_1": Frame("wave_1.png"),
    "review_1": Frame("review_1.png"),
    "doze_working": Frame("doze_working.png"),
    # third grid: in-betweens for the biggest jumps
    "sit_b": Frame("sit_b.png"),                # bottom on the floor, knees up
    "sit_c": Frame("sit_c.png"),                # cross-legged, closed laptop on lap
    "squat_a": Frame("squat_a.png"),            # knees half bent, paws to knees
    "doze_a": Frame("doze_a.png"),              # hugging knees, eyes half shut
    "yawn_laptop": Frame("yawn_laptop.png"),    # laptop set down, rubbing an eye
    "ask_mid": Frame("ask_mid.png"),            # sign up at the chest, last before the ask pose
    "joy_mid": Frame("joy_mid.png", size=0.92),  # rising out of the crouch
    # fourth grid: the gaps FILM could not bridge
    "crouch_half": Frame("crouch_half.png"),    # half way down, paws out
    "jump_ready": Frame("jump_ready.png"),      # knees bent, arms swinging back
    "sleep_sink": Frame("sleep_sink.png", measure="crouch_half.png"),  # head onto knees
    "squat_chin": Frame("squat_chin.png"),      # squatting, chin into paws
}

# Frames that take a standing pet into each state, in order. Leaving a state plays
# its list backwards. idle is the standing pose itself.
ENTER: dict[str, tuple[str, ...]] = {
    "idle": (),
    "running": ("sit_down_1", "crouch_half", "sit_down_2", "sit_b", "sit_down_3", "sit_c", "sit_down_4"),
    "waiting": ("squat_a", "squat_1", "squat_2", "squat_chin"),
    "sleep": ("squat_a", "squat_1", "squat_2", "doze_a", "fall_asleep_1", "fall_asleep_2", "sleep_sink"),
    "ask": ("ask_1", "ask_2", "ask_mid"),
    "failed": ("fail_1",),
    "jumping": ("jump_ready", "joy_1", "joy_mid", "joy_2"),
    "waving": ("wave_1",),
    "review": ("review_1",),
}

# Leaving a state plays its ENTER list backwards, except here. Leaving the
# celebration just lowers the arms: going back down through the crouch melts.
EXIT: dict[str, tuple[str, ...]] = {
    "jumping": ("joy_2",),
}

# Direct routes that skip standing up in between. None = no drawn frames; the
# player falls back to its squash-and-fade swap.
SHORTCUTS: dict[tuple[str, str], tuple[str, ...] | None] = {
    ("waiting", "sleep"): ("squat_chin", "doze_a", "fall_asleep_1", "fall_asleep_2", "sleep_sink"),
    ("sleep", "waiting"): ("sleep_sink", "fall_asleep_1", "doze_a", "squat_chin"),
    ("running", "sleep"): ("doze_working", "yawn_laptop", "doze_a", "fall_asleep_1", "fall_asleep_2",
                           "sleep_sink"),
    ("sleep", "running"): ("sleep_sink", "fall_asleep_1", "doze_a", "yawn_laptop", "sit_c"),
    ("jumping", "idle"): ("joy_2", "jump_ready"),
    ("running", "waiting"): None,
    ("waiting", "running"): None,
}


def sequence(a: str, b: str) -> tuple[str, ...] | None:
    """Frames played going from state a to state b, or None when nothing is drawn."""
    if (a, b) in SHORTCUTS:
        return SHORTCUTS[(a, b)]
    leave = EXIT.get(a, tuple(reversed(ENTER[a])))
    frames = leave + ENTER[b]
    return frames or None


def all_sequences() -> dict[str, list[str]]:
    names = list(ENTER)
    out = {}
    for a in names:
        for b in names:
            seq = sequence(a, b) if a != b else None
            if seq:
                out[f"{a}>{b}"] = list(seq)
    return out
