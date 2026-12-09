import { setPrefs, usePrefs } from "./prefs.ts";

/** First-run hints: each is a bubble pointing at an element marked `data-hint="<id>"`, shown once. */
export type HintId = "settings" | "voice" | "tabGateways" | "tabVoice";

/** A hint that waits for another to be dismissed first, so a new user never sees two bubbles at once. */
const HINT_AFTER: Partial<Record<HintId, HintId>> = { voice: "settings", tabGateways: "settings", tabVoice: "tabGateways" };

export function useHintVisible(id: HintId): boolean {
	const dep = HINT_AFTER[id];
	return usePrefs((p) => !p.seenHints[id] && (!dep || p.seenHints[dep] === true));
}

export function markHintSeen(id: HintId): void {
	const cur = usePrefs.getState().seenHints;
	if (!cur[id]) setPrefs({ seenHints: { ...cur, [id]: true } });
}

/** Settings → General: show every hint again. */
export function resetHints(): void {
	setPrefs({ seenHints: {} });
}
