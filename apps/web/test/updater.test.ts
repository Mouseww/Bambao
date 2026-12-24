import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
	invoke: vi.fn(), restart: vi.fn(), install: vi.fn(), download: vi.fn(),
	state: { booted: true, conn: "open", sessions: [] as { running: boolean }[] },
	letActivity: () => {},
	prefs: { idleUpdate: true },
}));
vi.mock("../src/lib/backend.ts", () => ({ isAndroid: () => false, isDesktopShell: () => true, isTauri: () => true, localSupported: () => true, loadMode: () => "local", restartLocalBackend: mock.restart }));
vi.mock("../src/lib/prefs.ts", () => ({ usePrefs: { getState: () => mock.prefs } }));
vi.mock("../src/lib/store.ts", () => ({ useStore: { getState: () => mock.state, subscribe: (fn: () => void) => {
	mock.letActivity = fn;
	return () => { mock.letActivity = () => {}; };
} } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: async () => ({ version: "1.0.1", download: mock.download, install: mock.install }) }));
import { checkForUpdate, dismissUpdate, installUpdate, startIdleUpdater, useUpdater } from "../src/lib/updater.ts";

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetAllMocks();
	mock.download.mockResolvedValue(undefined);
	mock.state.conn = "open";
	mock.state.sessions = [];
	mock.prefs.idleUpdate = true;
	useUpdater.setState(useUpdater.getInitialState());
	// The check finds no mirror command here, so it falls back to the plugin's own `check`.
	await checkForUpdate(true);
	expect(useUpdater.getState().phase).toBe("available");
	mock.invoke.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

it("keeps the old backend running after Later", async () => {
	dismissUpdate();
	const stop = startIdleUpdater();
	await vi.advanceTimersByTimeAsync(180_000);
	stop();
	expect(mock.download).not.toHaveBeenCalled();
	expect(mock.invoke).not.toHaveBeenCalled();
});

it("restarts the full idle period after a short run between ticks", async () => {
	const stop = startIdleUpdater();
	await vi.advanceTimersByTimeAsync(130_000);
	mock.state.sessions = [{ running: true }];
	mock.letActivity();
	mock.state.sessions = [];
	mock.letActivity();
	await vi.advanceTimersByTimeAsync(30_000);
	expect(mock.download).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(120_000);
	stop();
	expect(mock.install).toHaveBeenCalledOnce();
});

it("does not count disconnected time as idle", async () => {
	mock.state.conn = "connecting";
	const stop = startIdleUpdater();
	await vi.advanceTimersByTimeAsync(180_000);
	stop();
	expect(mock.download).not.toHaveBeenCalled();
});

it("reconnects the local backend if installation fails after stopping it", async () => {
	mock.install.mockRejectedValue(new Error("installer failed"));
	await installUpdate();
	expect(mock.invoke).toHaveBeenCalledWith("stop_local_backend");
	expect(mock.restart).toHaveBeenCalledOnce();
	expect(useUpdater.getState().error).toContain("installer failed");
});

it("leaves the server alone when an agent starts during a background download", async () => {
	mock.download.mockImplementation(async () => { mock.state.sessions = [{ running: true }]; });
	const stop = startIdleUpdater();
	await vi.advanceTimersByTimeAsync(151_000);
	expect(mock.download).toHaveBeenCalledOnce();
	mock.state.sessions = [];
	await vi.advanceTimersByTimeAsync(120_000);
	expect(mock.invoke).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(10_000);
	stop();
	expect(mock.download).toHaveBeenCalledOnce();
	expect(mock.install).toHaveBeenCalledOnce();
});
