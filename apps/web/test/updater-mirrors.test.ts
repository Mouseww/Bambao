import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
	invoke: vi.fn(), check: vi.fn(), install: vi.fn(),
	/** Download behaviour per mirror prefix. */
	download: vi.fn(),
}));
vi.mock("../src/lib/backend.ts", () => ({ isAndroid: () => false, isDesktopShell: () => true, isTauri: () => true, localSupported: () => true, loadMode: () => "remote", restartLocalBackend: vi.fn() }));
vi.mock("../src/lib/prefs.ts", () => ({ usePrefs: { getState: () => ({ previewChannel: false, idleUpdate: false }) } }));
vi.mock("../src/lib/store.ts", () => ({ useStore: { getState: () => ({ sessions: [] }), subscribe: () => () => {} } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("@tauri-apps/plugin-updater", () => ({
	check: mock.check,
	Update: class {
		version = "9.0.0";
		constructor(private meta: { mirror: string }) {}
		download = (onEvent: () => void) => mock.download(this.meta.mirror, onEvent);
		install = () => mock.install(this.meta.mirror);
	},
}));
import { checkForUpdate, installUpdate, useUpdater } from "../src/lib/updater.ts";

const MANIFEST = "https://github.com/Mouseww/Bambao/releases/latest/download/latest.json";
const PREFIXES = ["https://a.example/", "https://b.example/", ""];

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetAllMocks();
	mock.invoke.mockImplementation(async (command: string, args: { mirror?: string }) => {
		if (command === "github_sources") return { prefixes: PREFIXES, body: "{}" };
		if (command === "updater_check_at") return { mirror: args.mirror };
		return undefined;
	});
	useUpdater.setState(useUpdater.getInitialState());
	await checkForUpdate(true);
});
afterEach(() => { vi.useRealTimers(); });

it("checks through the best mirror, with GitHub behind it", () => {
	expect(mock.invoke).toHaveBeenCalledWith("updater_check_at", { endpoints: [`https://a.example/${MANIFEST}`, MANIFEST], mirror: "https://a.example/" });
	expect(mock.check).not.toHaveBeenCalled();
	expect(useUpdater.getState().phase).toBe("available");
});

it("switches to the next source when a download fails", async () => {
	mock.download.mockImplementation(async (mirror: string) => {
		if (mirror === "https://a.example/") throw new Error("502");
	});
	await installUpdate();
	expect(mock.install).toHaveBeenCalledExactlyOnceWith("https://b.example/");
});

it("switches to the next source when a download stalls", async () => {
	mock.download.mockImplementation((mirror: string) => (mirror === "https://a.example/" ? new Promise(() => {}) : Promise.resolve()));
	const installing = installUpdate();
	// The stall clock starts with the download, after a few dynamic imports.
	await vi.waitFor(() => expect(mock.download).toHaveBeenCalled());
	await vi.advanceTimersByTimeAsync(30_000);
	await installing;
	expect(mock.install).toHaveBeenCalledExactlyOnceWith("https://b.example/");
});

it("reports the last error when every source fails", async () => {
	mock.download.mockRejectedValue(new Error("offline"));
	await installUpdate();
	expect(mock.download).toHaveBeenCalledTimes(PREFIXES.length);
	expect(mock.install).not.toHaveBeenCalled();
	expect(useUpdater.getState()).toMatchObject({ phase: "error", error: "offline" });
});
