// What the desktop pet is doing and why. Pure logic with an injected clock and dice, so it can be tested without a canvas.
// Renderers: "rig" = the layered standing girl (petRig.ts), "sprite" = the sheet rows (petPlayer.ts, for sitting and sleeping).
import type { RigMood } from "./petRig.ts";

export type PetKind = "idle" | "greet" | "waving" | "cheer" | "done" | "working" | "sleep";
export type PetView = { renderer: "rig"; mood: RigMood } | { renderer: "sprite"; state: "running" | "sleep" };
export type Reaction = "blink" | "wave" | "wake" | undefined;

export const GREET_MS = 1500;
export const WAVE_MS = 1400;
export const CHEER_MS = 1700;
export const DONE_MS = 2300;
export const SLEEP_AFTER_MS = 120_000;
export const REACT_GAP_MS = 6000;

export class PetBrain {
	kind: PetKind = "greet";
	/** Do-not-disturb: she sleeps until clicked. */
	dnd = false;
	private until: number;
	private idleSince: number;
	private running = 0;
	private reactAt = 0;

	constructor(now: number, private readonly random: () => number = Math.random) {
		this.until = now + GREET_MS;
		this.idleSince = now;
	}

	view(): PetView {
		switch (this.kind) {
			case "greet":
			case "waving":
				return { renderer: "rig", mood: "wave" };
			case "cheer":
			case "done":
				return { renderer: "rig", mood: "joy" };
			case "working":
				return { renderer: "sprite", state: "running" };
			case "sleep":
				return { renderer: "sprite", state: "sleep" };
			default:
				return { renderer: "rig", mood: "idle" };
		}
	}

	/** The number of sessions running right now changed. */
	setRunning(n: number, now: number): void {
		const was = this.running;
		this.running = n;
		if (n > 0) {
			this.kind = "working";
			this.dnd = false;
		} else if (was > 0) {
			this.show("done", DONE_MS, now);
		} else if (this.kind === "working") {
			this.settle(now);
		}
	}

	/** She was clicked: wake up, otherwise a little cheer. */
	click(now: number): void {
		if (this.kind === "sleep" || this.dnd) {
			this.dnd = false;
			this.show("greet", GREET_MS, now);
		} else if (this.kind === "idle") {
			this.show("cheer", CHEER_MS, now);
		}
	}

	toggleDnd(now: number): void {
		this.dnd = !this.dnd;
		if (this.dnd) this.kind = "sleep";
		else this.show("greet", GREET_MS, now);
	}

	/** The pointer came close. At most one reaction every REACT_GAP_MS. */
	near(now: number): Reaction {
		if (this.dnd || now < this.reactAt) return undefined;
		this.reactAt = now + REACT_GAP_MS;
		if (this.kind === "sleep") {
			this.show("greet", GREET_MS, now);
			return "wake";
		}
		if (this.kind === "idle" && this.random() < 0.5) {
			this.show("waving", WAVE_MS, now);
			return "wave";
		}
		return "blink";
	}

	/** Call every frame. */
	tick(now: number): void {
		if (this.kind === "idle" && !this.dnd && now - this.idleSince >= SLEEP_AFTER_MS) this.kind = "sleep";
		if ((this.kind === "greet" || this.kind === "waving" || this.kind === "cheer" || this.kind === "done") && now >= this.until) this.settle(now);
	}

	private show(kind: PetKind, ms: number, now: number): void {
		if (this.running > 0 && kind !== "done") return;
		this.kind = kind;
		this.until = now + ms;
	}

	private settle(now: number): void {
		if (this.running > 0) this.kind = "working";
		else if (this.dnd) this.kind = "sleep";
		else {
			this.kind = "idle";
			this.idleSince = now;
		}
	}
}
