import { afterEach, describe, expect, it, vi } from "vitest";
import { coalesceDeltas } from "../src/devices/coalesce.ts";
import type { WireEvent } from "../src/devices/pi-wire.ts";

const text = (delta: string, contentIndex = 0): WireEvent => ({ type: "text_delta", contentIndex, delta });

function setup() {
	vi.useFakeTimers();
	const sent: WireEvent[] = [];
	return { sent, out: coalesceDeltas((e) => void sent.push(e), 100) };
}

afterEach(() => {
	vi.useRealTimers();
});

describe("coalesceDeltas", () => {
	it("keeps a fast stream to about ten frames a second without losing text", () => {
		const { sent, out } = setup();
		for (let i = 0; i < 1000; i++) {
			out.push(text("a"));
			vi.advanceTimersByTime(1);
		}
		out.flush();
		expect(sent.length).toBeLessThanOrEqual(12);
		expect(sent.map((e) => (e.type === "text_delta" ? e.delta : "")).join("")).toBe("a".repeat(1000));
	});

	it("sends the first delta at once and held ones before any other event", () => {
		const { sent, out } = setup();
		out.push(text("a"));
		expect(sent).toEqual([text("a")]);
		out.push(text("b"));
		out.push(text("c"));
		out.push(text("d", 1));
		out.push({ type: "keepalive" });
		expect(sent).toEqual([text("a"), text("bc"), text("d", 1), { type: "keepalive" }]);
	});
});
