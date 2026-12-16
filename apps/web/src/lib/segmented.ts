// Look of one option of the Segmented control (SettingsView), kept apart so the state rules test alone.

/** Selected options get the raised background; disabled ones keep the muted text and cursor either way. */
export function segmentClass(selected: boolean, disabled: boolean): string {
	const base = "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors";
	const surface = selected ? "bg-ink-800 shadow-sm" : "";
	const text = disabled ? "cursor-not-allowed text-ink-600" : selected ? "text-ink-100" : "text-ink-400 hover:text-ink-200";
	return [base, surface, text].filter(Boolean).join(" ");
}
