import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RECOVERY_CHECK_MS, watchLocalBackend } from "../src/lib/localRecovery.ts";

const target = { wsUrl: "ws://127.0.0.1:2/ws", httpBase: "http://127.0.0.1:2", label: "local" };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("recovering a dead local backend", () => {
	it("follows a restart that takes far longer than one check, and restarts only once", async () => {
		const restart = vi.fn(() => new Promise<typeof target>((resolve) => setTimeout(() => resolve(target), 60_000)));
		const onTarget = vi.fn();
		const stop = watchLocalBackend(target, { current: async () => target, alive: async () => false, restart, onState: vi.fn(), onTarget });
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS + 60_000);
		expect(restart).toHaveBeenCalledTimes(1);
		expect(onTarget).toHaveBeenCalledExactlyOnceWith(target);
		stop();
	});

	it("leaves a running server alone and notices when it dies later", async () => {
		let alive = true;
		const restart = vi.fn(async () => target);
		const stop = watchLocalBackend(target, { current: async () => target, alive: async () => alive, restart, onState: vi.fn(), onTarget: vi.fn() });
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS * 5);
		expect(restart).not.toHaveBeenCalled();
		alive = false;
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS);
		expect(restart).toHaveBeenCalledTimes(1);
		stop();
	});

	it("follows a server the desktop app restarted at another address", async () => {
		const moved = { ...target, wsUrl: "ws://127.0.0.1:3/ws", httpBase: "http://127.0.0.1:3" };
		const restart = vi.fn(async () => target);
		const onTarget = vi.fn();
		const stop = watchLocalBackend(target, { alive: async () => true, current: async () => moved, restart, onState: vi.fn(), onTarget });
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS * 3);
		expect(onTarget).toHaveBeenCalledExactlyOnceWith(moved);
		expect(restart).not.toHaveBeenCalled();
		stop();
	});

	it("reports a failed restart and tries again", async () => {
		const restart = vi.fn().mockRejectedValueOnce(new Error("no node")).mockResolvedValue(target);
		const onState = vi.fn();
		const onTarget = vi.fn();
		const stop = watchLocalBackend(target, { current: async () => target, alive: async () => false, restart, onState, onTarget });
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS);
		expect(onState).toHaveBeenLastCalledWith({ state: "failed", error: "no node" });
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS);
		expect(onTarget).toHaveBeenCalledWith(target);
		stop();
	});

	it("does not pull the page back once it moved on to another server", async () => {
		const onTarget = vi.fn();
		const stop = watchLocalBackend(target, { current: async () => target, alive: async () => false, restart: () => new Promise((resolve) => setTimeout(() => resolve(target), 3_000)), onState: vi.fn(), onTarget });
		await vi.advanceTimersByTimeAsync(RECOVERY_CHECK_MS + 1_000);
		stop();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(onTarget).not.toHaveBeenCalled();
	});
});
