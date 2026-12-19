import "./lib/legacy-storage.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { detachedChat, focusHost } from "./lib/store.ts";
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
async function start() {
	if (isPet) {
		const { PetApp } = await import("./components/PetApp.tsx");
		return <PetApp floating={!("__TAURI_INTERNALS__" in window)} />;
	}
	if (isTrayMenu) {
		const { TrayMenuApp } = await import("./components/TrayMenuApp.tsx");
		return <TrayMenuApp />;
	}
	if (isPanel) {
		const { PanelApp } = await import("./components/PanelApp.tsx");
		return <PanelApp />;
	}
	if (detachedChat && !focusHost) {
		const { ChatWindow } = await import("./components/ChatWindow.tsx");
		return <ChatWindow />;
	}
	const { App } = await import("./App.tsx");
	return <App />;
}
void start().then((page) => root.render(<StrictMode>{page}</StrictMode>));
