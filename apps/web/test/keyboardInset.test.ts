import { afterEach, describe, expect, it, vi } from "vitest";

const noop = () => undefined;

/** A phone-sized window whose height and visual viewport the test moves around. */
function setup(coarse: boolean) {
	const props = new Map<string, string>();
	const vvListeners: Record<string, () => void> = {};
	const win = {
		innerWidth: 600,
		innerHeight: 800,
		scrollX: 0,
		scrollY: 0,
		scrollTo: noop,
		matchMedia: (q: string) => ({ matches: q.includes("max-width") ? true : coarse, addEventListener: noop, removeEventListener: noop }),
		addEventListener: noop,
		removeEventListener: noop,
		visualViewport: { height: 800, offsetTop: 0, addEventListener: (n: string, f: () => void) => (vvListeners[n] = f), removeEventListener: noop },
	};
	vi.stubGlobal("window", win);
	vi.stubGlobal("requestAnimationFrame", (f: () => void) => (f(), 0));
	vi.stubGlobal("document", {
		documentElement: { style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k), getPropertyValue: (k: string) => props.get(k) ?? "" } },
		activeElement: { matches: () => true },
	});
	return { win, props, vvListeners };
}

afterEach(() => vi.unstubAllGlobals());

describe("keyboard inset", () => {
	it("a touch keyboard leaves the layout height, so the remote canvas can reach under it", async () => {
		const { win, props, vvListeners } = setup(true);
		const { installKeyboardInset } = await import("../src/lib/viewport.ts");
		installKeyboardInset();
		expect(props.has("--keyboard-inset")).toBe(false);
		// The keyboard shrinks the visual viewport and, in some WebViews, the layout viewport too.
		win.visualViewport.height = 450;
		win.innerHeight = 450;
		vvListeners.resize?.();
		expect(props.get("--keyboard-inset")).toBe("350px");
	});

	it("a narrow desktop window shrinking while a field has the focus is not a keyboard", async () => {
		const { win, props, vvListeners } = setup(false);
		const { installKeyboardInset } = await import("../src/lib/viewport.ts");
		installKeyboardInset();
		win.visualViewport.height = 450;
		win.innerHeight = 450;
		vvListeners.resize?.();
		expect(props.has("--keyboard-inset")).toBe(false);
	});

	it("knows whether the keyboard is showing, not just whether a field has the focus", async () => {
		const { win, props, vvListeners } = setup(true);
		const { installKeyboardInset, keyboardShown } = await import("../src/lib/viewport.ts");
		installKeyboardInset();
		expect(keyboardShown()).toBe(false);
		// iOS and Chrome: only the visual viewport shrinks.
		win.visualViewport.height = 450;
		vvListeners.resize?.();
		expect(keyboardShown()).toBe(true);
		win.visualViewport.height = 800;
		vvListeners.resize?.();
		// The Android app shrinks the whole WebView: the inset is all there is to go by.
		win.visualViewport.height = 450;
		win.innerHeight = 450;
		vvListeners.resize?.();
		expect(props.get("--keyboard-inset")).toBe("350px");
		expect(keyboardShown()).toBe(true);
		// Back key: the keyboard goes, the focused field stays (the stub's activeElement is still a field).
		win.visualViewport.height = 800;
		win.innerHeight = 800;
		vvListeners.resize?.();
		expect(props.has("--keyboard-inset")).toBe(false);
		expect(keyboardShown()).toBe(false);
	});
});
