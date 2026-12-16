import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModePolicy } from "@bambao/plugin-sdk";
import type { LaunchPolicyKey, RuntimeKind, SessionEvent } from "@bambao/protocol";
import { describe, expect, it, vi } from "vitest";
import type { LaunchPolicy } from "../src/agent/launch-policy.ts";
import { type PolicyApplyResult, PolicyCoordinator } from "../src/agent/policy-coordinator.ts";
import type { RuntimeSession } from "../src/agent/types.ts";
import { PermissionGate } from "../src/permission-gate.ts";
import { PluginHost } from "../src/plugin-host.ts";

async function makePlugins() {
	const dataDir = await mkdtemp(join(tmpdir(), "policycoord-"));
	return new PluginHost({ host: "server", dataDir, agentDir: join(dataDir, "agent"), cwd: dataDir, settings: () => ({}), gateways: () => [] });
}

const mode = (tools: string[]): ModePolicy => ({ id: "m", title: "M", compose: "append", prompt: "p", tools });

/** A session that records what it was asked to apply and answers with `answer`. */
function fakeSession(id: string, runtime: RuntimeKind, answer?: (changed: LaunchPolicyKey[]) => PolicyApplyResult) {
	const applied: { next: LaunchPolicy; changed: LaunchPolicyKey[] }[] = [];
	const session = {
		id,
		cwd: "/w",
		ref: () => ({ runtime, id, nativeId: id }),
		...(answer
			? {
					applyPolicy: (next: LaunchPolicy, changed: LaunchPolicyKey[]) => {
						applied.push({ next, changed });
						return answer(changed);
					},
				}
			: {}),
	} as unknown as RuntimeSession;
	return { session, applied };
}

async function setup() {
	const plugins = await makePlugins();
	let current: ModePolicy | null = null;
	await plugins.load({ name: "modes-fake", setup: (ctx) => ctx.policy.contribute(() => ({ mode: current })) }, "builtin");
	const settings = { autoCompaction: true, compactPercent: 80 };
	const events: { id: string; e: SessionEvent }[] = [];
	const coordinator = new PolicyCoordinator({ settings: () => settings, plugins, emit: (id, e) => events.push({ id, e }) });
	return { coordinator, settings, events, setMode: (m: ModePolicy | null) => (current = m) };
}

describe("PolicyCoordinator", () => {
	it("current() combines settings and plugin contributions", async () => {
		const { coordinator, setMode } = await setup();
		setMode(mode(["read"]));
		const p = await coordinator.current("s1", "codex", "/w");
		expect(p.autoCompaction).toBe(true);
		expect(p.compactPercent).toBe(80);
		expect(p.mode?.tools).toEqual(["read"]);
		expect(p.mcpServers).toEqual([]);
	});

	it("track() sets the gate whitelist from the mode", async () => {
		const { coordinator, setMode } = await setup();
		setMode(mode(["read", "grep"]));
		const gate = new PermissionGate();
		await coordinator.track("s1", { session: fakeSession("s1", "codex").session, gate });
		expect(gate.modeTools).toEqual(["read", "grep"]);
	});

	it("invalidate() applies changed keys and announces next-turn ones", async () => {
		vi.useFakeTimers();
		try {
			const { coordinator, settings, events, setMode } = await setup();
			const gate = new PermissionGate();
			const { session, applied } = fakeSession("s1", "claude-code", (changed) => ({ live: changed.filter((k) => k === "autoCompaction"), nextTurn: changed.filter((k) => k !== "autoCompaction"), unsupported: [] }));
			await coordinator.track("s1", { session, gate });

			settings.autoCompaction = false;
			setMode(mode(["read"]));
			coordinator.invalidate();
			coordinator.invalidate();
			await vi.advanceTimersByTimeAsync(200);
			await coordinator.flush();

			expect(applied).toHaveLength(1);
			expect(applied[0]?.changed).toEqual(["autoCompaction", "mode"]);
			expect(gate.modeTools).toEqual(["read"]);
			expect(events).toEqual([{ id: "s1", e: { type: "policy_pending", keys: ["mode"] } }]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does nothing when the policy did not change, and treats a missing applyPolicy as unsupported", async () => {
		const { coordinator, events, setMode } = await setup();
		const gate = new PermissionGate();
		await coordinator.track("s1", { session: fakeSession("s1", "acp").session, gate });
		await coordinator.flush();
		expect(events).toEqual([]);
		setMode(mode(["read"]));
		await coordinator.flush();
		// No applyPolicy: nothing waits for a next turn, but the gate still enforces the whitelist.
		expect(events).toEqual([]);
		expect(gate.modeTools).toEqual(["read"]);
	});

	it("track() seeds the baseline and whitelist synchronously from the launch policy, so the first change is applied", async () => {
		const { coordinator, setMode } = await setup();
		setMode(mode(["read"]));
		// The runtime asks for its launch policy while it starts, before the host tracks it.
		await coordinator.current("s1", "codex", "/w");
		const gate = new PermissionGate();
		const { session, applied } = fakeSession("s1", "codex", (changed) => ({ live: changed, nextTurn: [], unsupported: [] }));
		void coordinator.track("s1", { session, gate });
		expect(gate.modeTools).toEqual(["read"]);
		// A change arriving right away is diffed against the launch policy, not dropped.
		setMode(mode(["read", "grep"]));
		await coordinator.flush();
		expect(applied.map((a) => a.changed)).toEqual([["mode"]]);
		expect(gate.modeTools).toEqual(["read", "grep"]);
	});

	it("a refresh before the first computation still sets the whitelist and is not overwritten by it", async () => {
		const { coordinator, setMode } = await setup();
		const gate = new PermissionGate();
		const tracking = coordinator.track("s1", { session: fakeSession("s1", "codex").session, gate });
		setMode(mode(["read"]));
		await coordinator.flush();
		await tracking;
		expect(gate.modeTools).toEqual(["read"]);
	});

	it("untrack() stops updates", async () => {
		const { coordinator, setMode } = await setup();
		const gate = new PermissionGate();
		const { session, applied } = fakeSession("s1", "codex", (changed) => ({ live: [], nextTurn: changed, unsupported: [] }));
		await coordinator.track("s1", { session, gate });
		coordinator.untrack("s1");
		setMode(mode(["read"]));
		await coordinator.flush();
		expect(applied).toEqual([]);
		expect(gate.modeTools).toBeUndefined();
	});
});
