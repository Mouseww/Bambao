import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PackageInstallLimit } from "../src/agent/pi/bounded-resolve.ts";

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** Stands in for PI's `resolve`: without a callback it installs, with one that says "skip" it only looks at the disk. */
function fakePi(install: () => Promise<unknown>) {
	const calls = { install: 0, look: 0 };
	const resolve = async (onMissing?: (source: string) => Promise<string>): Promise<unknown> => {
		if (onMissing && (await onMissing("npm:x")) === "skip") {
			calls.look++;
			return "on disk";
		}
		calls.install++;
		return install();
	};
	return { calls, resolve };
}

it("returns the full result when nothing is slow", async () => {
	const pi = fakePi(async () => "all");
	const limit = new PackageInstallLimit(10, 100);
	expect(await limit.run(pi.resolve)).toBe("all");
	expect(await limit.run(pi.resolve)).toBe("all");
	expect(pi.calls).toEqual({ install: 2, look: 0 });
});

it("starts the chat without the packages when their install hangs; later chats in any folder neither wait nor install", async () => {
	const a = fakePi(() => new Promise(() => {}));
	const b = fakePi(async () => "all");
	const limit = new PackageInstallLimit(10, 100);
	const first = limit.run(a.resolve);
	await vi.advanceTimersByTimeAsync(10);
	expect(await first).toBe("on disk");
	expect(await limit.run(b.resolve)).toBe("on disk");
	expect(a.calls.install).toBe(1);
	expect(b.calls.install).toBe(0);
});

it("tries again only after a pause once the slow install failed", async () => {
	let fail!: (e: Error) => void;
	const pi = fakePi(() => new Promise((_r, reject) => (fail = reject)));
	const limit = new PackageInstallLimit(10, 100);
	const first = limit.run(pi.resolve);
	await vi.advanceTimersByTimeAsync(10);
	await first;
	fail(new Error("registry unreachable"));
	await vi.advanceTimersByTimeAsync(50);
	expect(await limit.run(pi.resolve)).toBe("on disk");
	expect(pi.calls.install).toBe(1);
	await vi.advanceTimersByTimeAsync(60);
	void limit.run(pi.resolve);
	expect(pi.calls.install).toBe(2);
});

it("passes on an error that comes in time", async () => {
	const pi = fakePi(async () => Promise.reject(new Error("bad settings")));
	await expect(new PackageInstallLimit(10, 100).run(pi.resolve)).rejects.toThrow("bad settings");
});
