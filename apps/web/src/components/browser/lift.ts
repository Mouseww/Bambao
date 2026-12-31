/** Space kept between a lifted field and the top of the keyboard, in CSS pixels. */
export const LIFT_MARGIN = 12;

/**
 * How far to slide the remote page up so a field stays above the soft keyboard.
 * `top` is where the unshifted page starts on screen, `field` its place in the page (x, y, w, h), `scale` and `oy` how
 * the page sits in the canvas, `visibleBottom` the bottom of the visual viewport and `covered` how much the keyboard
 * hides (the page cannot usefully move further than that: the canvas ends there).
 */
export function liftFor(top: number, oy: number, scale: number, field: readonly [number, number, number, number], visibleBottom: number, covered: number): number {
	const bottom = top + oy + (field[1] + field[3]) * scale;
	return Math.round(Math.min(Math.max(0, bottom + LIFT_MARGIN - visibleBottom), Math.max(0, covered)));
}
