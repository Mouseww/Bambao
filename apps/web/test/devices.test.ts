import { beforeEach, describe, expect, it } from "vitest";
import { type DevicesClient, elapsed, handleDevicesFrame, lastSeen, loadDevices, pillLabel, servingName, showsNotOpen, useDevices } from "../src/lib/devices.ts";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const serving = (deviceId: string, deviceName: string) => ({ deviceId, deviceName, sessions: 1, since: NOW - 5 * MIN, models: [] });

const state = (over: Record<string, unknown> = {}) => ({ signedIn: true, connected: true, self: "a", open: true, devices: [], serving: [], ...over });

function fakeClient(answers: unknown[]): DevicesClient & { calls: number } {
	const c = {
		calls: 0,
		rpc: async () => {
			const answer = answers[c.calls++];
			if (answer instanceof Error) throw answer;
			return answer as never;
		},
	};
	return c;
}

describe("lastSeen", () => {
	it("says online for an online device whatever its timestamp", () => {
		expect(lastSeen(true, NOW - 3 * DAY, NOW, "zh")).toEqual({ key: "seenOnline" });
	});

	it("counts minutes, hours, yesterday and days", () => {
		expect(lastSeen(false, NOW - 20 * 1000, NOW, "zh")).toEqual({ key: "seenJustNow" });
		expect(lastSeen(false, NOW - 12 * MIN, NOW, "zh")).toEqual({ key: "seenMinutes", n: 12 });
		expect(lastSeen(false, new Date(NOW - 3 * HOUR - 5 * MIN).toISOString(), NOW, "zh")).toEqual({ key: "seenHours", n: 3 });
		expect(lastSeen(false, NOW - DAY - HOUR, NOW, "zh")).toEqual({ key: "seenYesterday" });
		expect(lastSeen(false, NOW - 5 * DAY, NOW, "en")).toEqual({ key: "seenDays", n: 5 });
	});

	it("falls back to a date after a month, and to plain offline without a timestamp", () => {
		expect(lastSeen(false, NOW - 40 * DAY, NOW, "en").key).toBe("seenDate");
		expect(lastSeen(false, null, NOW, "zh")).toEqual({ key: "seenNever" });
		expect(lastSeen(false, "not a date", NOW, "zh")).toEqual({ key: "seenNever" });
	});

	it("treats a clock slightly ahead as just now", () => {
		expect(lastSeen(false, NOW + 5 * MIN, NOW, "zh")).toEqual({ key: "seenJustNow" });
	});
});

describe("elapsed", () => {
	it("reads minutes, whole hours and hours with minutes", () => {
		expect(elapsed(NOW - 30 * 1000, NOW)).toEqual({ key: "ranUnderMinute" });
		expect(elapsed(NOW - 12 * MIN, NOW)).toEqual({ key: "ranMinutes", n: 12 });
		expect(elapsed(NOW - 2 * HOUR, NOW)).toEqual({ key: "ranHours", h: 2 });
		expect(elapsed(new Date(NOW - HOUR - 5 * MIN).toISOString(), NOW)).toEqual({ key: "ranHoursMinutes", h: 1, m: 5 });
	});
});

describe("pillLabel", () => {
	it("is hidden when nothing is served", () => {
		expect(pillLabel([])).toBeNull();
		expect(pillLabel(undefined)).toBeNull();
	});

	it("names the one device", () => {
		expect(pillLabel([serving("b", "笔记本")])).toEqual({ key: "servingOne", name: "笔记本" });
	});

	it("counts several devices, each once", () => {
		expect(pillLabel([serving("b", "笔记本"), serving("c", "家里电脑")])).toEqual({ key: "servingMany", n: 2 });
		expect(pillLabel([serving("b", "笔记本"), serving("b", "笔记本")])).toEqual({ key: "servingOne", name: "笔记本" });
	});
});

describe("servingName", () => {
	it("falls back to the first 8 characters of the device id when the name is empty", () => {
		expect(servingName(serving("0123456789abcdef", ""))).toBe("01234567");
		expect(servingName(serving("0123456789abcdef", "笔记本"))).toBe("笔记本");
		expect(pillLabel([serving("0123456789abcdef", "")])).toEqual({ key: "servingOne", name: "01234567" });
	});
});

describe("showsNotOpen", () => {
	it("only marks an online device that is not open", () => {
		expect(showsNotOpen({ online: true, open: false })).toBe(true);
		expect(showsNotOpen({ online: false, open: false })).toBe(false);
		expect(showsNotOpen({ online: true, open: true })).toBe(false);
	});
});

describe("devices store", () => {
	beforeEach(() => useDevices.setState({ state: null, error: null }));

	it("reads the list again on devices.changed and ignores other frames", async () => {
		const client = fakeClient([state({ open: false }), state({ open: true })]);
		await loadDevices(client);
		expect(useDevices.getState().state?.open).toBe(false);
		expect(handleDevicesFrame({ type: "sessions.changed" }, client)).toBe(false);
		expect(client.calls).toBe(1);
		expect(handleDevicesFrame({ type: "devices.changed" }, client)).toBe(true);
		await Promise.resolve();
		await Promise.resolve();
		expect(client.calls).toBe(2);
		expect(useDevices.getState().state?.open).toBe(true);
	});

	it("keeps the last list and records the error when a read fails", async () => {
		await loadDevices(fakeClient([state()]));
		await loadDevices(fakeClient([new Error("forbidden")]));
		expect(useDevices.getState().state).not.toBeNull();
		expect(useDevices.getState().error).toBe("forbidden");
	});

	it("drops an answer that arrives after a newer one", async () => {
		let releaseSlow: (v: unknown) => void = () => undefined;
		const slow: DevicesClient = { rpc: () => new Promise((r) => (releaseSlow = r)) as never };
		const first = loadDevices(slow);
		await loadDevices(fakeClient([state({ open: true })]));
		releaseSlow(state({ open: false }));
		await first;
		expect(useDevices.getState().state?.open).toBe(true);
	});

	it("does nothing without a client", async () => {
		await loadDevices(null);
		expect(useDevices.getState().state).toBeNull();
	});
});
