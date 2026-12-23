import { execFile } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const module = pathToFileURL(fileURLToPath(new URL("../src/stall-watch.ts", import.meta.url))).href;

/** Runs `body` in a fresh server-like process: the watch looks at the process's main thread, which a test worker is not. */
async function watched(body: string): Promise<{ out: string; ms: number }> {
	const code = `
		import { watchStalls } from ${JSON.stringify(module)};
		watchStalls((message) => console.log(message));
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		await sleep(1500);
		${body}
	`;
	const started = Date.now();
	const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { timeout: 30_000 });
	return { out: stdout + stderr, ms: Date.now() - started };
}

describe("watchStalls", () => {
	it("says how long the main thread was stuck and what it was running", async () => {
		const { out } = await watched(`
			function burnForTest() { const end = Date.now() + 4000; while (Date.now() < end); }
			burnForTest();
			await sleep(2000);
		`);
		expect(out).toMatch(/主线程卡顿 \d+ms/);
		expect(out).toContain("burnForTest");
	}, 40_000);

	// An attached debugger makes Node wait for it on exit; the server must still be able to restart.
	it("lets the process exit, also right after a stall", async () => {
		const { out, ms } = await watched(`
			const end = Date.now() + 3000;
			while (Date.now() < end);
			await sleep(1500);
			process.exit(0);
		`);
		expect(out).not.toContain("Waiting for the debugger");
		expect(ms).toBeLessThan(15_000);
	}, 40_000);
});
