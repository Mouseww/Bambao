/** Breathing room kept between an upward popover and the top of the usable area, in px. */
export const SPACE_ABOVE_MARGIN = 12;
/** Gap between the trigger and the popover (the popover's own bottom margin), in px. */
export const SPACE_ABOVE_GAP = 8;
/** Never shrink the popover below this, so it stays usable in very short windows. */
export const SPACE_ABOVE_MIN = 120;

/**
 * Max height for a popover that opens upward from a trigger.
 * `triggerTop` is the trigger's top edge and `topInset` the bottom edge of anything overlaying the top (a title bar), both in viewport px.
 */
export function spaceAbove(triggerTop: number, topInset: number): number {
	const ceiling = Math.max(topInset, 0) + SPACE_ABOVE_MARGIN;
	const room = triggerTop - SPACE_ABOVE_GAP - ceiling;
	return Math.max(Math.floor(room), SPACE_ABOVE_MIN);
}

/** Parse a stored "1"/"0" flag; anything else falls back to `fallback`. */
export function parseFlag(raw: string | null, fallback: boolean): boolean {
	if (raw === "1") return true;
	if (raw === "0") return false;
	return fallback;
}
