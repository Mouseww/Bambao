import { afterEach, describe, expect, it, vi } from "vitest";
import { type CatalogRuntime, keepCatalogFresh } from "../src/agent/pi/catalog-refresh.ts";

/** A runtime whose vendor publishes `published` and hands it over on the next refresh. */
function fakeRuntime() {
	const state = { listed: ["claude-opus-5-5"], published: ["claude-opus-5-5"], forced: [] as boolean[] };
	const runtime: CatalogRuntime = {
		refresh: async ({ force }) => {
			state.forced.push(force === true);
			state.listed = [...state.published];
			return { errors: new Map() };
		},
		getAvailable: async () => state.listed.map((id) => ({ provider: "anthropic", id })),
	};
	return { state, runtime };
}

describe("keepCatalogFresh", () => {
	afterEach(() => vi.useRealTimers());

	it("forces a check at start, then checks on the interval, and reports only real changes", async () => {
		vi.useFakeTimers();
		const { state, runtime } = fakeRuntime();
		const onChange = vi.fn();
		const stop = keepCatalogFresh(runtime, onChange, 1000);
		await vi.advanceTimersByTimeAsync(0);
		expect(state.forced).toEqual([true]);
		expect(onChange).not.toHaveBeenCalled();

		state.published = ["claude-opus-5-5", "claude-opus-5-6"];
		await vi.advanceTimersByTimeAsync(1000);
		expect(state.forced).toEqual([true, false]);
		expect(onChange).toHaveBeenCalledTimes(1);

		stop();
		await vi.advanceTimersByTimeAsync(5000);
		expect(state.forced).toHaveLength(2);
	});

	it("keeps checking after a failed refresh", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const refresh = vi.fn().mockRejectedValue(new Error("offline"));
		const stop = keepCatalogFresh({ refresh, getAvailable: async () => [] }, vi.fn(), 1000);
		await vi.advanceTimersByTimeAsync(1000);
		expect(refresh).toHaveBeenCalledTimes(2);
		expect(warn).toHaveBeenCalled();
		stop();
		warn.mockRestore();
	});
});
