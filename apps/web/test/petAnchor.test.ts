import { describe, expect, it } from "vitest";
import { FeetAnchor } from "../src/lib/petAnchor.ts";

const win = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

describe("FeetAnchor", () => {
	it("keeps her feet while the window grows for a menu and shrinks back", () => {
		const a = new FeetAnchor();
		let w = win(1000, 800, 115, 160); // feet: cx 1057.5, bottom 960
		a.anchor(w);
		const open = a.place({ width: 288, height: 460 });
		w = win(open.x, open.y, 288, 460);
		expect(Math.abs(w.x + w.width / 2 - 1057.5)).toBeLessThanOrEqual(1);
		expect(w.y + w.height).toBe(960);
		// the window really is where we put it, so the next resize keeps the same feet
		a.anchor(w);
		const closed = a.place({ width: 115, height: 160 });
		expect(closed).toEqual({ x: 1000, y: 800 });
	});

	it("is not moved by a late event from an earlier resize", () => {
		const a = new FeetAnchor();
		a.anchor(win(1000, 800, 115, 160));
		const p1 = a.place({ width: 288, height: 300 });
		const p2 = a.place({ width: 288, height: 460 });
		// both positions are ours, in whatever order their events show up
		expect(a.isOurs(p1)).toBe(true);
		expect(a.isOurs(p2)).toBe(true);
		expect(a.isOurs({ x: 700, y: 100 })).toBe(false);
	});

	it("follows the user when the window was dragged somewhere else", () => {
		const a = new FeetAnchor();
		a.anchor(win(1000, 800, 115, 160));
		a.place({ width: 288, height: 460 });
		// the window is not at all where we left it: someone moved her
		const feet = a.anchor(win(300, 200, 288, 460));
		expect(feet).toEqual({ cx: 444, bottom: 660 });
		expect(a.place({ width: 115, height: 160 })).toEqual({ x: 387, y: 500 });
	});

	it("does not creep when sizes round by a pixel", () => {
		const a = new FeetAnchor();
		a.anchor(win(1000, 800, 115, 160));
		for (let i = 0; i < 50; i++) {
			const open = a.place({ width: 289, height: 461 }); // the system gave one pixel more than asked
			a.anchor(win(open.x, open.y, 289, 461));
			const closed = a.place({ width: 116, height: 161 });
			a.anchor(win(closed.x, closed.y, 116, 161));
		}
		const last = a.place({ width: 115, height: 160 });
		expect(Math.abs(last.x - 1000)).toBeLessThanOrEqual(1);
		expect(Math.abs(last.y - 800)).toBeLessThanOrEqual(1);
	});

	it("holds() notices an OS that moved or clamped the window", () => {
		const a = new FeetAnchor();
		a.anchor(win(1000, 800, 115, 160));
		const p = a.place({ width: 288, height: 460 });
		expect(a.holds(win(p.x, p.y, 288, 460))).toBe(true);
		expect(a.holds(win(p.x, 0, 288, 460))).toBe(false);
	});
});
