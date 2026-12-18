// Keeps the pet's feet (bottom centre of her window) in the same place while the window grows upward for the card or
// menu and shrinks back. Everything is in physical screen pixels and nothing here touches the window itself, so it can
// be tested without one.
//
// The old version told "our own move" from "the user dragged her" by time (moves within 400 ms of a resize were ours).
// On Windows the move events can arrive late, and one that was stale, read together with the new size, moved the
// remembered feet to a wrong spot, so closing the menu put her an offset away. Here the window itself is the judge:
// before each resize it is compared with where we last put her, and only a real difference (the user or the OS moved
// her) changes the anchor.

export interface Feet {
	cx: number;
	bottom: number;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Pixels two positions may differ and still count as the same (rounding at fractional scaling). */
export const TOLERANCE = 2;
const KEEP_OURS = 16;

const feetOf = (r: Rect): Feet => ({ cx: r.x + r.width / 2, bottom: r.y + r.height });

export class FeetAnchor {
	private placed: Feet | null = null;
	private ours: Array<{ x: number; y: number }> = [];

	/** The feet to keep for the next resize, given the window as it is right now. */
	anchor(now: Rect): Feet {
		const here = feetOf(now);
		if (!this.placed || Math.abs(here.cx - this.placed.cx) > TOLERANCE || Math.abs(here.bottom - this.placed.bottom) > TOLERANCE) this.placed = here;
		return this.placed;
	}

	/** Where the window's top left goes so that, at the size the system really gave it, her feet stay on the anchor. */
	place(size: { width: number; height: number }): { x: number; y: number } {
		if (!this.placed) throw new Error("anchor() first");
		const p = { x: Math.round(this.placed.cx - size.width / 2), y: Math.round(this.placed.bottom - size.height) };
		this.ours.push(p);
		if (this.ours.length > KEEP_OURS) this.ours.shift();
		return p;
	}

	/** True when a move event is the result of a position we set ourselves, however late it arrives. */
	isOurs(p: { x: number; y: number }): boolean {
		return this.ours.some((o) => Math.abs(o.x - p.x) <= TOLERANCE && Math.abs(o.y - p.y) <= TOLERANCE);
	}

	/** The user dragged her: her feet are wherever the window is now. */
	moved(now: Rect): void {
		this.placed = feetOf(now);
	}

	/** True when the window's feet are where we put them (after setPosition, to catch an OS that moved or clamped it). */
	holds(now: Rect): boolean {
		if (!this.placed) return false;
		const here = feetOf(now);
		return Math.abs(here.cx - this.placed.cx) <= TOLERANCE && Math.abs(here.bottom - this.placed.bottom) <= TOLERANCE;
	}
}
