import { useEffect } from "react";
import { loadSizeIndex, loadWinPos, PET_SIZES, petDims, usePetHidden } from "../lib/petPrefs.ts";
import { openSession, openSettings, pluginActive, useStore } from "../lib/store.ts";
import { PetApp } from "./PetApp.tsx";

const LABEL = "pet";
const desktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Opens the desktop pet window while the "pet" plugin is on and she is not hidden, closes it otherwise. Desktop app only. */
export function PetLauncher() {
	const pluginOn = useStore((s) => pluginActive(s.plugins, "pet"));
	const hidden = usePetHidden();
	const on = pluginOn && !hidden;
	// The pet window is another window of the same app: it asks the main window to open a chat through storage.
	useEffect(() => {
		if (!desktop) return;
		const onStorage = (e: StorageEvent) => {
			if (e.key === "bambao.pet.openSettings") return openSettings("pet");
			const id = e.key === "bambao.pet.openSession" ? e.newValue?.split(":")[0] : undefined;
			if (id) void openSession(id);
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);
	useEffect(() => {
		if (!desktop) return;
		void (async () => {
			const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
			const existing = await WebviewWindow.getByLabel(LABEL);
			if (!on) return void (await existing?.close());
			if (existing) return;
			const { availableMonitors, primaryMonitor } = await import("@tauri-apps/api/window");
			const { w, h } = petDims(PET_SIZES[loadSizeIndex()] ?? 0.6);
			const monitors = await availableMonitors();
			const saved = loadWinPos();
			// the remembered spot only counts while it is still on some screen
			const home = saved && monitors.find((m) => saved.x >= m.position.x && saved.x < m.position.x + m.size.width && saved.y >= m.position.y && saved.y < m.position.y + m.size.height);
			let x = 100;
			let y = 100;
			if (saved && home) {
				x = Math.round(saved.x / home.scaleFactor);
				y = Math.round(saved.y / home.scaleFactor);
			} else {
				const m = await primaryMonitor();
				if (m) {
					// bottom right of the work area, clear of the taskbar
					x = Math.round((m.workArea.position.x + m.workArea.size.width) / m.scaleFactor - w - 24);
					y = Math.round((m.workArea.position.y + m.workArea.size.height) / m.scaleFactor - h - 16);
				}
			}
			new WebviewWindow(LABEL, {
				url: "index.html?pet=1",
				width: w,
				height: h,
				x,
				y,
				transparent: true,
				decorations: false,
				alwaysOnTop: true,
				skipTaskbar: true,
				resizable: false,
				shadow: false,
				focus: false,
			});
		})().catch((e) => console.warn("[pet] cannot open the pet window; rebuild the desktop app so its permissions include creating windows", e));
	}, [on]);
	// Web version: no extra window is possible, so the pet floats in the corner of the page instead.
	return !desktop && on ? <PetApp floating /> : null;
}
