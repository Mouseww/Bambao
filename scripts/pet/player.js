// Pet sprite player with state transitions and blinks. No dependencies; draws into a 2D canvas.
//
// Petdex sheets only hold looping rows, so the hand-over between rows is done here:
//  - drawn transitions: when the skin has in-between frames for a change of state
//    (extras sheet, pet.json bambao.transitions), they play like hand-drawn animation:
//    each frame holds frameMs and cuts to the next, with an optional cutMs blend (a long
//    dissolve shows two see-through figures at once), then the new loop starts.
//  - otherwise, posture changes (stand -> sit -> curl) squash down, cross-fade at
//    the bottom and pop up with a small overshoot; same posture only cross-fades.
//  - blinks: when the skin has a blink row for the current state, that row's frame
//    (same pose, eyes shut) is shown for a moment every few seconds.
// A new state always starts at its frame 0 (the original pose art).

const CELL_W = 192;
const CELL_H = 208;
const FLOOR = 202; // feet line inside a cell

const POSE_SWAP = { out: 110, mix: 100, in: 260 };
const SOFT_SWAP = { out: 0, mix: 150, in: 120 };
const SEQ_CUT = 40; // drawn in-betweens change with a 2-3 screen-frame blend, never a long dissolve
const BLINK = { ms: 130, gapMin: 2500, gapMax: 5500, doubleChance: 0.2, doubleGap: 110 };

const easeIn = (k) => k * k;
const easeOutBack = (k) => {
  const c = 1.9;
  return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2);
};
const clamp01 = (k) => Math.min(1, Math.max(0, k));
// solid-over cross-fade: the old image stays opaque for the first half
const fadeOld = (k) => (k < 0.5 ? 1 : 2 * (1 - k));
const fadeNew = (k) => Math.min(1, 2 * k);

export class PetPlayer {
  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {CanvasImageSource} sheet
   * @param {Record<string, {row:number, frames:number, ms:number, posture:string}>} states
   * @param {{scale?:number, transitions?:boolean, blinks?:boolean, random?:() => number,
   *   extras?: {sheet:CanvasImageSource, frameMs:number,
   *     cutMs?:number, frames:Record<string,[number,number]>, sequences:Record<string,string[]>,
   *     blinkRows:Record<string,number>}}} [opts]
   */
  constructor(ctx, sheet, states, opts = {}) {
    this.ctx = ctx;
    this.sheet = sheet;
    this.states = states;
    this.scale = opts.scale ?? 1;
    this.transitions = opts.transitions ?? true;
    this.blinks = opts.blinks ?? true;
    this.extras = opts.extras ?? null;
    this.random = opts.random ?? Math.random;
    this.current = null; // { name, t0 }
    this.swap = null; // squash swap { kind:'squash', from, to, start, timing } or drawn { kind:'seq', ... }
    this.blinkAt = Infinity; // start of the next blink
    this.blinkSecond = false; // whether the next blink is the second of a pair
  }

  get state() {
    return this.swap ? this.swap.to.name : this.current?.name;
  }

  setState(name, now = performance.now()) {
    if (!this.states[name]) throw new Error(`unknown pet state: ${name}`);
    if (!this.current) {
      this.current = { name, t0: now };
      this.scheduleBlink(now);
      return;
    }
    if (this.state === name) return;
    const from = this.swap ? this.swap.to : this.current;
    if (!this.transitions) {
      this.swap = null;
      this.current = { name, t0: now };
      return;
    }
    const drawn = this.extras?.sequences[`${from.name}>${name}`];
    if (drawn?.length) {
      const span = drawn.length * this.extras.frameMs;
      this.swap = { kind: 'seq', from, to: { name, t0: now + span }, start: now, frames: drawn };
      return;
    }
    const samePosture = this.states[from.name].posture === this.states[name].posture;
    const timing = samePosture ? SOFT_SWAP : POSE_SWAP;
    // the new loop starts when the cross-fade starts, so it opens on frame 0
    this.swap = { kind: 'squash', from, to: { name, t0: now + timing.out }, start: now, timing };
  }

  frameIndex(ref, now) {
    const s = this.states[ref.name];
    const t = Math.max(0, now - ref.t0);
    return Math.floor(((t % s.ms) / s.ms) * s.frames);
  }

  scheduleBlink(now) {
    const second = !this.blinkSecond && this.random() < BLINK.doubleChance;
    const gap = second ? BLINK.doubleGap : BLINK.gapMin + this.random() * (BLINK.gapMax - BLINK.gapMin);
    this.blinkSecond = second;
    this.blinkAt = now + gap;
  }

  blinking(now) {
    if (now < this.blinkAt) return false;
    if (now < this.blinkAt + BLINK.ms) return true;
    this.scheduleBlink(this.blinkAt + BLINK.ms);
    return this.blinking(now);
  }

  draw(now = performance.now()) {
    const { ctx } = this;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (!this.current) return;
    if (this.swap && now - this.swap.start >= this.swapLength(this.swap)) {
      this.current = this.swap.to;
      this.swap = null;
      this.scheduleBlink(now);
    }
    if (!this.swap) {
      this.drawState(this.current, now, 1, 1, 1, this.blinking(now));
    } else if (this.swap.kind === 'seq') {
      this.drawSequence(this.swap, now);
    } else {
      this.drawSquash(this.swap, now);
    }
  }

  swapLength(swap) {
    if (swap.kind === 'seq') return swap.frames.length * this.extras.frameMs + (this.extras.cutMs ?? SEQ_CUT);
    return swap.timing.out + swap.timing.mix + swap.timing.in;
  }

  // drawn in-betweens: drawing i holds from i * frameMs; the new state follows the last one
  drawSequence({ from, to, start, frames }, now) {
    const keys = [from, ...frames, to];
    const p = now - start;
    const s = Math.min(keys.length - 1, Math.floor(p / this.extras.frameMs) + 1);
    const cut = this.extras.cutMs ?? SEQ_CUT;
    const k = cut > 0 ? clamp01((p - (s - 1) * this.extras.frameMs) / cut) : 1;
    const show = (key, alpha) => {
      if (typeof key === 'string') this.drawExtra(key, alpha);
      else this.drawState(key, now, 1, 1, alpha, false);
    };
    if (k < 1) show(keys[s - 1], fadeOld(k));
    show(keys[s], k < 1 ? fadeNew(k) : 1);
  }

  drawSquash({ from, to, start, timing }, now) {
    const p = now - start;
    const outEnd = timing.out;
    const mixEnd = outEnd + timing.mix;
    const squash = timing === POSE_SWAP ? 0.11 : 0.03;
    if (p < outEnd) {
      // anticipation: sink into a squash
      const k = easeIn(clamp01(p / outEnd));
      this.drawState(from, now, 1 + squash * 0.6 * k, 1 - squash * k, 1, false);
    } else if (p < mixEnd) {
      // bottom of the squash: the new pose fades in over a still-solid old pose
      const k = clamp01((p - outEnd) / timing.mix);
      const sy = 1 - squash;
      const sx = 1 + squash * 0.6;
      this.drawState(from, now, sx, sy, fadeOld(k), false);
      this.drawState(to, now, sx, sy, fadeNew(k), false);
    } else {
      // pop up into the new pose with a little overshoot
      const k = clamp01((p - mixEnd) / timing.in);
      const sy = 1 - squash + squash * easeOutBack(k);
      const sx = 1 + squash * 0.6 * (1 - easeOutBack(k));
      this.drawState(to, now, sx, sy, 1, false);
    }
  }

  drawState(ref, now, sx, sy, alpha, blink) {
    const i = this.frameIndex(ref, now);
    const blinkRow = blink && this.blinks ? this.extras?.blinkRows[ref.name] : undefined;
    if (blinkRow !== undefined) this.drawCell(this.extras.sheet, i, blinkRow, sx, sy, alpha);
    else this.drawCell(this.sheet, i, this.states[ref.name].row, sx, sy, alpha);
  }

  drawExtra(name, alpha) {
    const [col, row] = this.extras.frames[name];
    this.drawCell(this.extras.sheet, col, row, 1, 1, alpha);
  }

  drawCell(sheet, col, row, sx, sy, alpha) {
    if (alpha <= 0) return;
    const { ctx, scale } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate((CELL_W / 2) * scale, FLOOR * scale);
    ctx.scale(sx * scale, sy * scale);
    ctx.drawImage(sheet, col * CELL_W, row * CELL_H, CELL_W, CELL_H,
      -CELL_W / 2, -FLOOR, CELL_W, CELL_H);
    ctx.restore();
  }
}
