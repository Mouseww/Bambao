// Keeps every live chat's launch policy current (docs/runtime-parity-impl-plan.md 1.4): computes it for runtimes that
// start a process, hands changes to live sessions, sets the permission gate's mode whitelist, and tells clients when a
// change waits for the next turn.
import type { LaunchPolicyKey, RuntimeKind, SessionEvent } from "@bambao/protocol";
import type { PermissionGate } from "../permission-gate.ts";
import type { PluginHost } from "../plugin-host.ts";
import { computeLaunchPolicy, diffPolicy, type LaunchPolicy } from "./launch-policy.ts";
import type { RuntimeSession } from "./types.ts";
import { userMcpServers } from "./user-mcp.ts";

export type PolicyApplyResult = { live: LaunchPolicyKey[]; nextTurn: LaunchPolicyKey[]; unsupported: LaunchPolicyKey[] };

export interface PolicyCoordinatorDeps {
	settings: () => { autoCompaction: boolean; compactPercent: number };
	plugins: PluginHost;
	emit: (sessionId: string, e: SessionEvent) => void;
}

interface TrackedLive {
	session: RuntimeSession;
	gate: PermissionGate;
}

interface Tracked {
	live: TrackedLive;
	/** Undefined until the first computation finished. */
	policy: LaunchPolicy | undefined;
}

/** Changes arriving in a burst (a plugin saving several files, a settings form) are applied once. */
const INVALIDATE_DEBOUNCE_MS = 150;

/** The gate's whitelist for a policy: the mode's tools, or no restriction. */
function modeToolsOf(policy: LaunchPolicy): readonly string[] | undefined {
	const tools = policy.mode?.tools ?? [];
	return tools.length ? [...tools] : undefined;
}

export class PolicyCoordinator {
	private readonly deps: PolicyCoordinatorDeps;
	private readonly tracked = new Map<string, Tracked>();
	/** Last policy each chat's runtime launched with (from `current`). */
	private readonly launched = new Map<string, LaunchPolicy>();
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** The refresh in progress (or the last one); refreshes never overlap. */
	private running: Promise<void> = Promise.resolve();

	constructor(deps: PolicyCoordinatorDeps) {
		this.deps = deps;
	}

	/** The policy a runtime launches with; remembered per chat so `track` starts from exactly what the process got. */
	async current(sessionId: string | undefined, runtime: RuntimeKind, cwd: string): Promise<LaunchPolicy> {
		const policy = await this.compute(sessionId, runtime, cwd);
		if (sessionId) this.launched.set(sessionId, policy);
		return policy;
	}

	private async compute(sessionId: string | undefined, runtime: RuntimeKind, cwd: string): Promise<LaunchPolicy> {
		const { plugins } = this.deps;
		const [contribution, mcpServers] = await Promise.all([plugins.collectPolicy({ sessionId, runtime, cwd }), userMcpServers(plugins).catch(() => [])]);
		const { autoCompaction, compactPercent } = this.deps.settings();
		return computeLaunchPolicy({ autoCompaction, compactPercent, contribution, mcpServers });
	}

	/**
	 * After attach: remember the policy and set gate.modeTools. When the runtime already asked for its launch policy,
	 * that value is the baseline and the whitelist is set synchronously, so no tool call and no change slips in between.
	 */
	async track(id: string, live: TrackedLive): Promise<void> {
		const seeded = this.launched.get(id);
		if (seeded) {
			this.tracked.set(id, { live, policy: seeded });
			live.gate.modeTools = modeToolsOf(seeded);
			return;
		}
		this.tracked.set(id, { live, policy: undefined });
		try {
			const policy = await this.policyOf(live);
			const entry = this.tracked.get(id);
			// Closed or re-attached while the policy was being computed, or a refresh already set a newer one.
			if (!entry || entry.live !== live || entry.policy) return;
			this.tracked.set(id, { live, policy });
			live.gate.modeTools = modeToolsOf(policy);
		} catch {
			// A failing contributor leaves the chat on its defaults; the next invalidate tries again.
		}
	}

	untrack(id: string): void {
		this.tracked.delete(id);
		this.launched.delete(id);
	}

	/** Debounced 150 ms: recompute every tracked session; call session.applyPolicy, set gate.modeTools; emit policy_pending when nextTurn is non-empty. */
	invalidate(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.flush();
		}, INVALIDATE_DEBOUNCE_MS);
		this.timer.unref?.();
	}

	/** Runs a pending invalidation now and resolves when every tracked session has its new policy (tests, shutdown). */
	flush(): Promise<void> {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		this.running = this.running.then(() => this.refreshAll()).catch(() => {});
		return this.running;
	}

	private policyOf(live: TrackedLive): Promise<LaunchPolicy> {
		return this.compute(live.session.id, live.session.ref().runtime, live.session.cwd);
	}

	private async refreshAll(): Promise<void> {
		await Promise.all([...this.tracked.entries()].map(([id, entry]) => this.refresh(id, entry)));
	}

	private async refresh(id: string, entry: Tracked): Promise<void> {
		let next: LaunchPolicy;
		try {
			next = await this.policyOf(entry.live);
		} catch {
			return;
		}
		const now = this.tracked.get(id);
		if (!now || now.live !== entry.live) return;
		const { session, gate } = entry.live;
		gate.modeTools = modeToolsOf(next);
		this.tracked.set(id, { live: entry.live, policy: next });
		const changed = now.policy ? diffPolicy(now.policy, next) : [];
		if (!changed.length) return;
		const result = this.apply(session, next, changed);
		if (result.nextTurn.length) this.deps.emit(id, { type: "policy_pending", keys: result.nextTurn });
	}

	/** A runtime that throws, or has no `applyPolicy`, supports none of the keys. */
	private apply(session: RuntimeSession, next: LaunchPolicy, changed: LaunchPolicyKey[]): PolicyApplyResult {
		const none: PolicyApplyResult = { live: [], nextTurn: [], unsupported: [...changed] };
		if (!session.applyPolicy) return none;
		try {
			return session.applyPolicy(next, changed);
		} catch {
			return none;
		}
	}
}
