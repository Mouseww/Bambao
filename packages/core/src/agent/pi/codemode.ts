import type { SettingsManager } from "@earendil-works/pi-coding-agent";

/**
 * PI registers `codemode` (the model writes a script that calls other tools, in parallel if it likes) but leaves it
 * inactive unless `defaultTools` adds it. Chats turn it on; an explicit `-codemode` in the user's own settings wins.
 * Every call the script makes still passes the permission gate, so nothing new is allowed by this.
 */
export function enableCodemode(settings: Pick<SettingsManager, "getDefaultTools" | "applyOverrides">): void {
	const current = settings.getDefaultTools();
	if (current?.some((t) => t === "-codemode" || t === "codemode" || t === "+codemode")) return;
	settings.applyOverrides({ defaultTools: [...(current ?? []), "+codemode"] });
}
