// Layered pet puppet: draws the parts of the standing girl and moves them.
// No dependencies; draws into a 2D canvas. Positions are in the pixel space of the
// standing still (864x1152, see build_rig.py); `scale` turns that into canvas pixels.
//
//   const pet = new RigPuppet(ctx, atlasImage, rigJson, { scale: 0.12 });
//   pet.set({ mood: 'wave' });          // 'idle' | 'wave' | 'joy' | 'sad' | 'surprised'
//   pet.look(dx, dy);                    // gaze target, each -1..1 (screen direction)
//   pet.blink();                         // one blink now
//   pet.draw(performance.now());

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, k) => a + (b - a) * k;
const BLINK_MS = 160;
const MOODS = {
  idle: { eyes: 'open', mouth: 'mouth_closed', browLift: 0 },
  wave: { eyes: 'open', mouth: 'mouth_open', browLift: 6 },
  joy: { eyes: 'happy', mouth: 'mouth_open', browLift: 8 },
  sad: { eyes: 'open', mouth: 'mouth_frown', browLift: -2 },
  surprised: { eyes: 'open', mouth: 'mouth_o', browLift: 12 },
};

export class RigPuppet {
  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {CanvasImageSource} atlas
   * @param {{k:number, size:number[], parts:Record<string,any>, anchors:Record<string,any>}} rig
   * @param {{scale?:number, random?:() => number}} [opts]
   */
  constructor(ctx, atlas, rig, opts = {}) {
    this.ctx = ctx;
    this.atlas = atlas;
    this.rig = rig;
    this.scale = opts.scale ?? 0.12;
    this.random = opts.random ?? Math.random;
    this.mood = 'idle';
    this.gaze = { x: 0, y: 0, sx: 0, sy: 0 }; // target and smoothed value
    this.blinkAt = 0;
    this.nextBlink = 2500;
    this.moodSince = 0;
    this.forceBlink = null; // tests: hold the blink at this amount (0..1)
    this.eyeBuf = document.createElement('canvas');
    this.irisBuf = document.createElement('canvas');
  }

  set({ mood }, now = performance.now()) {
    if (mood && mood !== this.mood && MOODS[mood]) {
      this.mood = mood;
      this.moodSince = now;
    }
  }

  look(dx, dy) {
    this.gaze.x = clamp(dx, -1, 1);
    this.gaze.y = clamp(dy, -1, 1);
  }

  blink(now = performance.now()) {
    this.blinkAt = now;
    this.nextBlink = now + 2500 + this.random() * 3000;
  }

  /** 0 = eyes open, 1 = shut. */
  blinkAmount(now) {
    if (this.forceBlink !== null) return this.forceBlink;
    if (now >= this.nextBlink && this.nextBlink > this.blinkAt + 1) this.blink(now);
    const t = (now - this.blinkAt) / BLINK_MS;
    if (t < 0 || t > 1) return 0;
    return Math.sin(Math.PI * t) ** 0.7;
  }

  piece(name, x, y, sx = 1, sy = 1) {
    const p = this.rig.parts[name];
    if (!p) return;
    this.ctx.drawImage(this.atlas, p.ax, p.ay, p.aw, p.ah, x ?? p.x, y ?? p.y, p.w * sx, p.h * sy);
  }

  /** Draw a part at its resting place, shifted by (dx, dy). */
  at(name, dx = 0, dy = 0) {
    const p = this.rig.parts[name];
    if (p) this.ctx.drawImage(this.atlas, p.ax, p.ay, p.aw, p.ah, p.x + dx, p.y + dy, p.w, p.h);
  }

  /** Rotate everything drawn in fn about (cx, cy) by deg (clockwise). */
  turned(cx, cy, deg, fn) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.translate(-cx, -cy);
    fn();
    ctx.restore();
  }

  draw(now = performance.now()) {
    const { ctx, rig, scale } = this;
    const A = rig.anchors;
    const m = MOODS[this.mood];
    const t = now / 1000;
    const since = (now - this.moodSince) / 1000;
    // smooth the gaze so the eyes and head glide instead of snapping
    this.gaze.sx = lerp(this.gaze.sx, this.gaze.x, 0.14);
    this.gaze.sy = lerp(this.gaze.sy, this.gaze.y, 0.14);
    const gx = this.gaze.sx;
    const gy = this.gaze.sy;

    const breath = Math.sin(t * TAU / 3.4);
    const joyHop = this.mood === 'joy' ? Math.abs(Math.sin(t * TAU * 1.3)) * -26 : 0;
    const bodyDy = breath * 5 + joyHop;
    const headRot = gx * 3 + Math.sin(t * TAU / 5.1) * 1.1 + (this.mood === 'sad' ? 4 : 0) + (this.mood === 'joy' ? Math.sin(t * TAU * 1.3) * 3 : 0);
    const headDy = breath * 7 + joyHop + (this.mood === 'sad' ? 14 : 0) + gy * 6;
    const sway = Math.sin(t * TAU / 4.2) * 1.5;

    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.save();
    // feet line near the bottom, figure centred
    const pad = 10;
    ctx.translate(ctx.canvas.width / 2 - 431.5 * scale, ctx.canvas.height - pad - A.feet * scale);
    ctx.scale(scale, scale);
    ctx.imageSmoothingQuality = 'high';

    // body
    this.at('legs', 0, joyHop * 0.4);
    const wave = this.mood === 'wave' ? Math.min(1, since / 0.25) : 0;
    this.turned(A.shoulderL[0], A.shoulderL[1], -sway, () => this.at('arm_l_down', 0, bodyDy * 0.6));
    if (wave > 0) {
      const w = Math.sin(t * TAU * 2.1) * 9 * wave;
      this.turned(A.shoulderR[0], A.shoulderR[1], w, () => this.at('arm_r_wave', 0, bodyDy * 0.6));
    } else {
      this.turned(A.shoulderR[0], A.shoulderR[1], sway, () => this.at('arm_r_down', 0, bodyDy * 0.6));
    }
    ctx.save();
    ctx.translate(0, 860 + bodyDy * 0.5);
    ctx.scale(1, 1 + breath * 0.008);
    ctx.translate(0, -860 - bodyDy * 0.5);
    this.at('torso', 0, bodyDy * 0.5);
    ctx.restore();

    // head: everything on it turns about the neck
    this.turned(A.neck[0], A.neck[1] + bodyDy, headRot, () => {
      ctx.save();
      ctx.translate(0, headDy);
      this.at('hair_back', -gx * 3, 0);
      this.at('face');
      this.drawFace(now, m, gx, gy);
      this.at('hair_front', gx * 3, -gy * 2);
      this.at('hood', -gx * 1.5, 0);
      ctx.restore();
    });
    ctx.restore();
  }

  drawFace(now, m, gx, gy) {
    const { ctx, rig } = this;
    const A = rig.anchors;
    const fx = gx * 9; // the features slide toward what she looks at
    const fy = gy * 6;
    const b = this.blinkAmount(now);
    const eyes = m.eyes === 'happy' ? 'happy' : b > 0.88 ? 'closed' : 'open';
    this.at('brows', fx, fy - m.browLift - b * 3);
    if (eyes === 'happy') this.at('eyes_happy', fx, fy);
    else if (eyes === 'closed') this.at('eyes_closed', fx, fy);
    else this.drawEyes(fx, fy, gx, gy, b);
    this.at(m.mouth, fx, fy);
  }

  /** Open eyes: base, iris clipped to the white, all squashed toward the upper lid when blinking. */
  drawEyes(fx, fy, gx, gy, b) {
    const { ctx, rig, atlas } = this;
    const P = rig.parts.eyes;
    const mask = rig.parts.eye_mask;
    const iris = rig.parts.iris;
    const K = rig.k;
    const w = P.aw;
    const h = P.ah;
    for (const c of [this.eyeBuf, this.irisBuf]) {
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
    }
    const ib = this.irisBuf.getContext('2d');
    ib.clearRect(0, 0, w, h);
    for (const e of [rig.anchors.eyeL, rig.anchors.eyeR]) {
      const cx = (e[0] - P.x + gx * 6) * K;
      const cy = (e[1] - P.y + gy * 4) * K;
      ib.drawImage(atlas, iris.ax, iris.ay, iris.aw, iris.ah, cx - iris.aw / 2, cy - iris.ah / 2, iris.aw, iris.ah);
    }
    ib.globalCompositeOperation = 'destination-in';
    ib.drawImage(atlas, mask.ax, mask.ay, mask.aw, mask.ah, 0, 0, w, h);
    ib.globalCompositeOperation = 'source-over';
    const eb = this.eyeBuf.getContext('2d');
    eb.clearRect(0, 0, w, h);
    eb.drawImage(atlas, P.ax, P.ay, P.aw, P.ah, 0, 0, w, h);
    eb.drawImage(this.irisBuf, 0, 0);
    const lid = rig.anchors.lidY - P.y;
    const k = 1 - b * 0.92;
    ctx.drawImage(this.eyeBuf, 0, 0, w, h, P.x + fx, P.y + fy + lid * (1 - k), P.w, P.h * k);
  }
}
