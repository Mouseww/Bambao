import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModePolicy, PolicyRequest } from "@bambao/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import { PluginHost } from "../src/plugin-host.ts";

async function makeHost(contextTimeoutMs?: number) {
	const dataDir = await mkdtemp(join(tmpdir(), "plugpolicy-"));
	return new PluginHost({
		host: "server",
		dataDir,
		agentDir: join(dataDir, "agent"),
		cwd: dataDir,
		settings: () => ({}),
		gateways: () => [],
		...(contextTimeoutMs ? { contextTimeoutMs } : {}),
	});
}

const req: PolicyRequest = { sessionId: "s1", runtime: "claude-code", cwd: "/w" };
const mode = (id: string): ModePolicy => ({ id, title: id, compose: "append", prompt: `${id} prompt`, tools: [] });

describe("plugin launch policy", () => {
	it("is empty without contributors", async () => {
		const host = await makeHost();
		expect(await host.collectPolicy(req)).toEqual({});
	});

	it("merges in plugin order and passes the request through", async () => {
		const host = await makeHost();
		const seen: PolicyRequest[] = [];
		await host.load({ name: "a", setup: (ctx) => ctx.policy.contribute((r) => (seen.push(r), { mode: mode("a"), skillDirs: ["/a/pdf"] })) }, "builtin");
		await host.load({ name: "b", setup: (ctx) => ctx.policy.contribute(async () => ({ mode: mode("b"), veil: { enabled: true, relayBaseUrl: null }, skillDirs: ["/b/pdf", "/b/docx"] })) }, "builtin");
		const merged = await host.collectPolicy(req);
		expect(merged.mode?.id).toBe("b");
		expect(merged.veil).toEqual({ enabled: true, relayBaseUrl: null });
		expect(merged.skillDirs).toEqual(["/a/pdf", "/b/docx"]);
		expect(seen[0]).toMatchObject(req);
	});

	it("skips contributors that throw or time out", async () => {
		const host = await makeHost(30);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await host.load({ name: "bad", setup: (ctx) => ctx.policy.contribute(() => { throw new Error("boom"); }) }, "builtin");
		await host.load({ name: "slow", setup: (ctx) => ctx.policy.contribute(() => new Promise(() => {})) }, "builtin");
		await host.load({ name: "good", setup: (ctx) => ctx.policy.contribute(() => ({ skillDirs: ["/g/x"] })) }, "builtin");
		expect(await host.collectPolicy(req)).toEqual({ skillDirs: ["/g/x"] });
		warn.mockRestore();
	});

	it("changed() reaches the host, and enabling or disabling a plugin counts as a change", async () => {
		const host = await makeHost();
		const onPolicyChanged = vi.fn();
		host.onPolicyChanged = onPolicyChanged;
		let notify: (() => void) | undefined;
		await host.load({ name: "toggle", optional: true, setup: (ctx) => { notify = () => ctx.policy.changed(); ctx.policy.contribute(() => ({ mode: mode("t") })); } }, "builtin");
		notify?.();
		expect(onPolicyChanged).toHaveBeenCalledTimes(1);
		const id = host.list().find((p) => p.name === "toggle")!.id;
		await host.setEnabled(id, false);
		expect(onPolicyChanged).toHaveBeenCalledTimes(2);
		expect(await host.collectPolicy(req)).toEqual({});
		// A torn-down registration cannot signal any more.
		notify?.();
		expect(onPolicyChanged).toHaveBeenCalledTimes(2);
	});
});
