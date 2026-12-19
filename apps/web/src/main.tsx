import "./lib/legacy-storage.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { focusHost } from "./lib/store.ts";
import { App } from "./App.tsx";
import { PanelApp } from "./components/PanelApp.tsx";
import { PetApp } from "./components/PetApp.tsx";
import { TrayMenuApp } from "./components/TrayMenuApp.tsx";
import { installBackHandler } from "./lib/back.ts";
import { installGlobalGuards } from "./lib/links.ts";
import { installSpotlight } from "./lib/spotlight.ts";
import { watchFullscreen } from "./lib/native.ts";
import "./lib/prefs.ts";
import { installKeyboardInset, installSafeArea } from "./lib/viewport.ts";
import "./styles.css";

installGlobalGuards();
installBackHandler();
installKeyboardInset();
installSafeArea();

// The desktop tray panel is a second window running this same bundle.
const isPanel = (window as { __BAMBAO_PANEL__?: boolean }).__BAMBAO_PANEL__ === true;
// ... and so is the tray's right-click menu, which draws only its card on a transparent window.
const isTrayMenu = (window as { __BAMBAO_TRAYMENU__?: boolean }).__BAMBAO_TRAYMENU__ === true;
// ... and so is the desktop pet, a small transparent window opened by the "pet" plugin.
const isPet = new URLSearchParams(window.location.search).has("pet");
if (isPanel || isTrayMenu || isPet) document.getElementById("splash")?.remove();
if (isTrayMenu || isPet) {
	document.documentElement.style.background = "transparent";
	document.body.style.background = "transparent";
}

installSpotlight();
if (window === window.top) watchFullscreen();
if ((window as Window & { __BAMBAO_CHAT__?: string }).__BAMBAO_CHAT__) {
	void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
		const win = getCurrentWindow();
		requestAnimationFrame(() => void win.show().then(() => win.setFocus()).catch(console.error));
	});
}
const root = createRoot(document.getElementById("root") as HTMLElement);
if (focusHost) focusHost.unmount = () => root.unmount();
root.render(<StrictMode>{isPet ? <PetApp floating={!("__TAURI_INTERNALS__" in window)} /> : isTrayMenu ? <TrayMenuApp /> : isPanel ? <PanelApp /> : <App />}</StrictMode>);
