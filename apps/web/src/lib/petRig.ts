// Layered pet puppet: draws the parts of the standing girl and moves them (blink, eyes that follow, head tilt, wave,
// expressions). Positions are in the pixel space of the standing still (864x1152, see scripts/pet/build_rig.py);
// `scale` turns that into canvas pixels. scripts/pet/rig.js is the plain-JS twin used by the art preview.

const TAU = Math.PI * 2;
const BLINK_MS = 160;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

export interface RigPart {
	ax: number;
	ay: number;
	aw: number;
	ah: number;
	x: number;
	y: number;
	w: number;
	h: number;
}
export interface RigData {
	k: number;
	parts: Record<string, RigPart>;
	anchors: {
		neck: [number, number];
		shoulderL: [number, number];
		shoulderR: [number, number];
		eyeL: [number, number];
		eyeR: [number, number];
		lidY: number;
		feet: number;
	};
}

export type RigMood = "idle" | "wave" | "joy" | "sad" | "surprised";
interface Face {
	eyes: "open" | "happy";
	mouth: string;
	browLift: number;
}
const MOODS: Record<RigMood, Face> = {
	idle: { eyes: "open", mouth: "mouth_closed", browLift: 0 },
	wave: { eyes: "open", mouth: "mouth_open", browLift: 6 },
	joy: { eyes: "happy", mouth: "mouth_open", browLift: 8 },
	sad: { eyes: "open", mouth: "mouth_frown", browLift: -2 },
	surprised: { eyes: "open", mouth: "mouth_o", browLift: 12 },
};

export class RigPuppet {
	/** Canvas pixels per still pixel. */
	scale: number;
	/** Gap between the feet and the bottom of the canvas, in canvas pixels. */
	pad: number;
	private mood: RigMood = "idle";
	private moodSince = 0;
	private gazeTarget = { x: 0, y: 0 };
	private gaze = { x: 0, y: 0 };
	private blinkAt = 0;
	private nextBlink = 2500;
	private readonly eyeBuf: HTMLCanvasElement;
	private readonly irisBuf: HTMLCanvasElement;

	constructor(
		private readonly ctx: CanvasRenderingContext2D,
		private readonly atlas: CanvasImageSource,
		private readonly rig: RigData,
		opts: { scale?: number; pad?: number } = {},
	) {
		this.scale = opts.scale ?? 0.12;
		this.pad = opts.pad ?? 4;
		this.eyeBuf = document.createElement("canvas");
		this.irisBuf = document.createElement("canvas");
	}

	setMood(mood: RigMood, now: number): void {
		if (mood === this.mood) return;
		this.mood = mood;
		this.moodSince = now;
	}

	/** Where she looks, each axis -1..1 in screen direction. */
	look(dx: number, dy: number): void {
		this.gazeTarget = { x: clamp(dx, -1, 1), y: clamp(dy, -1, 1) };
	}

	blink(now: number): void {
		this.blinkAt = now;
		this.nextBlink = now + 2500 + Math.random() * 3000;
	}

	/** 0 = eyes open, 1 = shut. */
	private blinkAmount(now: number): number {
		if (now >= this.nextBlink && this.nextBlink > this.blinkAt + 1) this.blink(now);
		const t = (now - this.blinkAt) / BLINK_MS;
		if (t < 0 || t > 1) return 0;
		return Math.sin(Math.PI * t) ** 0.7;
	}

	private at(name: string, dx = 0, dy = 0): void {
		const p = this.rig.parts[name];
		if (p) this.ctx.drawImage(this.atlas, p.ax, p.ay, p.aw, p.ah, p.x + dx, p.y + dy, p.w, p.h);
	}

	private turned(cx: number, cy: number, deg: number, fn: () => void): void {
		const { ctx } = this;
		ctx.save();
		ctx.translate(cx, cy);
		ctx.rotate((deg * Math.PI) / 180);
		ctx.translate(-cx, -cy);
		fn();
		ctx.restore();
	}

	draw(now: number): void {
		const { ctx, rig, scale } = this;
		const A = rig.anchors;
		const m = MOODS[this.mood];
		const t = now / 1000;
		const since = (now - this.moodSince) / 1000;
		// smooth the gaze so the eyes and head glide instead of snapping
		this.gaze.x = lerp(this.gaze.x, this.gazeTarget.x, 0.14);
		this.gaze.y = lerp(this.gaze.y, this.gazeTarget.y, 0.14);
		const { x: gx, y: gy } = this.gaze;

		const breath = Math.sin((t * TAU) / 3.4);
		const beat = Math.sin(t * TAU * 1.3);
		const hop = this.mood === "joy" ? Math.abs(beat) * -26 : 0;
		const bodyDy = breath * 5 + hop;
		const headRot = gx * 3 + Math.sin((t * TAU) / 5.1) * 1.1 + (this.mood === "sad" ? 4 : 0) + (this.mood === "joy" ? beat * 3 : 0);
		const headDy = breath * 7 + hop + (this.mood === "sad" ? 14 : 0) + gy * 6;
		const sway = Math.sin((t * TAU) / 4.2) * 1.5;

		ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
		ctx.save();
		ctx.translate(ctx.canvas.width / 2 - 431.5 * scale, ctx.canvas.height - this.pad - A.feet * scale);
		ctx.scale(scale, scale);
		ctx.imageSmoothingQuality = "high";

		this.at("legs", 0, hop * 0.4);
		this.turned(A.shoulderL[0], A.shoulderL[1], -sway, () => this.at("arm_l_down", 0, bodyDy * 0.6));
		if (this.mood === "wave") {
			const w = Math.sin(t * TAU * 2.1) * 9 * Math.min(1, since / 0.25);
			this.turned(A.shoulderR[0], A.shoulderR[1], w, () => this.at("arm_r_wave", 0, bodyDy * 0.6));
		} else {
			this.turned(A.shoulderR[0], A.shoulderR[1], sway, () => this.at("arm_r_down", 0, bodyDy * 0.6));
		}
		ctx.save();
		ctx.translate(0, 860 + bodyDy * 0.5);
		ctx.scale(1, 1 + breath * 0.008);
		ctx.translate(0, -860 - bodyDy * 0.5);
		this.at("torso", 0, bodyDy * 0.5);
		ctx.restore();

		// the head and everything on it turn about the neck
		this.turned(A.neck[0], A.neck[1] + bodyDy, headRot, () => {
			ctx.save();
			ctx.translate(0, headDy);
			this.at("hair_back", -gx * 3, 0);
			this.at("face");
			this.drawFace(now, m, gx, gy);
			this.at("hair_front", gx * 3, -gy * 2);
			this.at("hood", -gx * 1.5, 0);
			ctx.restore();
		});
		ctx.restore();
	}

	private drawFace(now: number, m: Face, gx: number, gy: number): void {
		const fx = gx * 9; // the features slide toward what she looks at
		const fy = gy * 6;
		const b = this.blinkAmount(now);
		const eyes = m.eyes === "happy" ? "happy" : b > 0.88 ? "closed" : "open";
		this.at("brows", fx, fy - m.browLift - b * 3);
		if (eyes === "happy") this.at("eyes_happy", fx, fy);
		else if (eyes === "closed") this.at("eyes_closed", fx, fy);
		else this.drawEyes(fx, fy, gx, gy, b);
		this.at(m.mouth, fx, fy);
	}

	/** Open eyes: base, iris clipped to the white, all squashed toward the upper lid when blinking. */
	private drawEyes(fx: number, fy: number, gx: number, gy: number, b: number): void {
		const { ctx, rig, atlas } = this;
		const P = rig.parts.eyes;
		const mask = rig.parts.eye_mask;
		const iris = rig.parts.iris;
		if (!P || !mask || !iris) return;
		const w = P.aw;
		const h = P.ah;
		for (const c of [this.eyeBuf, this.irisBuf]) {
			if (c.width !== w || c.height !== h) {
				c.width = w;
				c.height = h;
			}
		}
		const ib = this.irisBuf.getContext("2d");
		const eb = this.eyeBuf.getContext("2d");
		if (!ib || !eb) return;
		ib.clearRect(0, 0, w, h);
		for (const e of [rig.anchors.eyeL, rig.anchors.eyeR]) {
			const cx = (e[0] - P.x + gx * 6) * rig.k;
			const cy = (e[1] - P.y + gy * 4) * rig.k;
			ib.drawImage(atlas, iris.ax, iris.ay, iris.aw, iris.ah, cx - iris.aw / 2, cy - iris.ah / 2, iris.aw, iris.ah);
		}
		ib.globalCompositeOperation = "destination-in";
		ib.drawImage(atlas, mask.ax, mask.ay, mask.aw, mask.ah, 0, 0, w, h);
		ib.globalCompositeOperation = "source-over";
		eb.clearRect(0, 0, w, h);
		eb.drawImage(atlas, P.ax, P.ay, P.aw, P.ah, 0, 0, w, h);
		eb.drawImage(this.irisBuf, 0, 0);
		const lid = rig.anchors.lidY - P.y;
		const k = 1 - b * 0.92;
		ctx.drawImage(this.eyeBuf, 0, 0, w, h, P.x + fx, P.y + fy + lid * (1 - k), P.w, P.h * k);
	}
}
