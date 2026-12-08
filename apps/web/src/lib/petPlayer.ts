// Sprite player for the desktop pet. Source of truth for the art pipeline is scripts/pet (see docs/desktop-pet.md).
//
// A Petdex sheet only holds looping rows, so the hand-over between rows is done here:
//  - drawn transitions: when the skin has in-between frames for a change of state they play one after another
//    (pet.json bambao.transitions), then the new loop starts;
//  - otherwise a change of posture squashes down, cross-fades and pops up, and the same posture only cross-fades;
//  - blinks: a blink row (same pose, eyes shut) shows for a moment every few seconds.
// A new state always starts on its frame 0.

export const CELL_W = 192;
export const CELL_H = 208;
const FLOOR = 202; // feet line inside a cell

const POSE_SWAP = { out: 110, mix: 100, in: 260 };
const SOFT_SWAP = { out: 0, mix: 150, in: 120 };
const SEQ_CUT = 40;
const BLINK = { ms: 130, gapMin: 2500, gapMax: 5500, doubleChance: 0.2, doubleGap: 110 };

export interface PetStateDef {
	row: number;
	frames: number;
	ms: number;
	posture: string;
}
export interface PetExtras {
	sheet: CanvasImageSource;
	frameMs: number;
	cutMs?: number;
	frames: Record<string, [number, number]>;
	sequences: Record<string, string[]>;
	blinkRows: Record<string, number>;
}
interface Ref {
	name: string;
	t0: number;
}
type Timing = { out: number; mix: number; in: number };
type Swap =
	| { kind: "seq"; from: Ref; to: Ref; start: number; frames: string[] }
	| { kind: "squash"; from: Ref; to: Ref; start: number; timing: Timing };

const easeIn = (k: number) => k * k;
const easeOutBack = (k: number) => {
	const c = 1.9;
	return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2;
};
const clamp01 = (k: number) => Math.min(1, Math.max(0, k));
/** Solid-over cross-fade: the old image stays opaque for the first half, so the figure never looks see-through. */
const fadeOld = (k: number) => (k < 0.5 ? 1 : 2 * (1 - k));
const fadeNew = (k: number) => Math.min(1, 2 * k);

export class PetPlayer {
	private current: Ref | null = null;
	private swap: Swap | null = null;
	private blinkAt = Number.POSITIVE_INFINITY;
	private blinkSecond = false;
	/** Sizes the drawing; 1 = one sheet cell per canvas cell. */
	scale: number;
	/** false = states change with a hard cut: no drawn in-betweens, no squash. Blinks stay. */
	transitions = true;

	constructor(
		private readonly ctx: CanvasRenderingContext2D,
		private readonly sheet: CanvasImageSource,
		private readonly states: Record<string, PetStateDef>,
		private readonly extras: PetExtras | null,
		opts: { scale?: number } = {},
	) {
		this.scale = opts.scale ?? 1;
	}

	get state(): string | undefined {
		return this.swap ? this.swap.to.name : this.current?.name;
	}

	setState(name: string, now: number): void {
		if (!this.states[name]) return;
		if (!this.current) {
			this.current = { name, t0: now };
			this.scheduleBlink(now);
			return;
		}
		if (this.state === name) return;
		if (!this.transitions) {
			this.swap = null;
			this.current = { name, t0: now };
			this.scheduleBlink(now);
			return;
		}
		const from = this.swap ? this.swap.to : this.current;
		const drawn = this.extras?.sequences[`${from.name}>${name}`];
		if (drawn?.length && this.extras) {
			this.swap = { kind: "seq", from, to: { name, t0: now + drawn.length * this.extras.frameMs }, start: now, frames: drawn };
			return;
		}
		const timing = this.states[from.name]?.posture === this.states[name]?.posture ? SOFT_SWAP : POSE_SWAP;
		this.swap = { kind: "squash", from, to: { name, t0: now + timing.out }, start: now, timing };
	}

	private frameIndex(ref: Ref, now: number): number {
		const s = this.states[ref.name];
		if (!s) return 0;
		const t = Math.max(0, now - ref.t0);
		return Math.floor(((t % s.ms) / s.ms) * s.frames);
	}

	/** Blink right now (a reaction, on top of the random ones). */
	blinkNow(now: number): void {
		this.blinkAt = now;
		this.blinkSecond = true; // no double blink straight after
	}

	private scheduleBlink(now: number): void {
		const second = !this.blinkSecond && Math.random() < BLINK.doubleChance;
		const gap = second ? BLINK.doubleGap : BLINK.gapMin + Math.random() * (BLINK.gapMax - BLINK.gapMin);
		this.blinkSecond = second;
		this.blinkAt = now + gap;
	}

	private blinking(now: number): boolean {
		if (now < this.blinkAt) return false;
		if (now < this.blinkAt + BLINK.ms) return true;
		this.scheduleBlink(this.blinkAt + BLINK.ms);
		return this.blinking(now);
	}

	private swapLength(swap: Swap): number {
		if (swap.kind === "seq") return swap.frames.length * (this.extras?.frameMs ?? 0) + (this.extras?.cutMs ?? SEQ_CUT);
		return swap.timing.out + swap.timing.mix + swap.timing.in;
	}

	draw(now: number): void {
		const { ctx } = this;
		ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
		if (!this.current) return;
		if (this.swap && now - this.swap.start >= this.swapLength(this.swap)) {
			this.current = this.swap.to;
			this.swap = null;
			this.scheduleBlink(now);
		}
		if (!this.swap) this.drawState(this.current, now, 1, 1, 1, this.blinking(now));
		else if (this.swap.kind === "seq") this.drawSequence(this.swap, now);
		else this.drawSquash(this.swap, now);
	}

	/** Drawn in-betweens: frame i holds from i * frameMs; the new state follows the last one. */
	private drawSequence(swap: Extract<Swap, { kind: "seq" }>, now: number): void {
		const ex = this.extras;
		if (!ex) return;
		const keys: Array<string | Ref> = [swap.from, ...swap.frames, swap.to];
		const p = now - swap.start;
		const s = Math.min(keys.length - 1, Math.floor(p / ex.frameMs) + 1);
		const cut = ex.cutMs ?? SEQ_CUT;
		const k = cut > 0 ? clamp01((p - (s - 1) * ex.frameMs) / cut) : 1;
		const show = (key: string | Ref, alpha: number) => {
			if (typeof key === "string") this.drawExtra(key, alpha);
			else this.drawState(key, now, 1, 1, alpha, false);
		};
		const old = keys[s - 1];
		const next = keys[s];
		if (old && k < 1) show(old, fadeOld(k));
		if (next) show(next, k < 1 ? fadeNew(k) : 1);
	}

	private drawSquash(swap: Extract<Swap, { kind: "squash" }>, now: number): void {
		const { from, to, start, timing } = swap;
		const p = now - start;
		const outEnd = timing.out;
		const mixEnd = outEnd + timing.mix;
		const squash = timing === POSE_SWAP ? 0.11 : 0.03;
		if (p < outEnd) {
			const k = easeIn(clamp01(p / outEnd));
			this.drawState(from, now, 1 + squash * 0.6 * k, 1 - squash * k, 1, false);
		} else if (p < mixEnd) {
			const k = clamp01((p - outEnd) / timing.mix);
			const sy = 1 - squash;
			const sx = 1 + squash * 0.6;
			this.drawState(from, now, sx, sy, fadeOld(k), false);
			this.drawState(to, now, sx, sy, fadeNew(k), false);
		} else {
			const k = clamp01((p - mixEnd) / timing.in);
			this.drawState(to, now, 1 + squash * 0.6 * (1 - easeOutBack(k)), 1 - squash + squash * easeOutBack(k), 1, false);
		}
	}

	private drawState(ref: Ref, now: number, sx: number, sy: number, alpha: number, blink: boolean): void {
		const i = this.frameIndex(ref, now);
		const blinkRow = blink ? this.extras?.blinkRows[ref.name] : undefined;
		if (blinkRow !== undefined && this.extras) this.drawCell(this.extras.sheet, i, blinkRow, sx, sy, alpha);
		else this.drawCell(this.sheet, i, this.states[ref.name]?.row ?? 0, sx, sy, alpha);
	}

	private drawExtra(name: string, alpha: number): void {
		const at = this.extras?.frames[name];
		if (at && this.extras) this.drawCell(this.extras.sheet, at[0], at[1], 1, 1, alpha);
	}

	private drawCell(sheet: CanvasImageSource, col: number, row: number, sx: number, sy: number, alpha: number): void {
		if (alpha <= 0) return;
		const { ctx, scale } = this;
		ctx.save();
		ctx.globalAlpha = alpha;
		ctx.translate((CELL_W / 2) * scale, FLOOR * scale);
		ctx.scale(sx * scale, sy * scale);
		ctx.drawImage(sheet, col * CELL_W, row * CELL_H, CELL_W, CELL_H, -CELL_W / 2, -FLOOR, CELL_W, CELL_H);
		ctx.restore();
	}
}
