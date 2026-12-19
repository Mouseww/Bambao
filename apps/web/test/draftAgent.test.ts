// Choosing an agent on the new-chat page after a workspace is picked: the empty session that picking created belongs to
// the previous agent and must be replaced, or the first message still goes to PI.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", globalThis);
vi.stubGlobal("addEventListener", () => undefined);
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
vi.stubGlobal("document", { querySelector: () => ({}), documentElement: { classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined }, style: { setProperty: () => undefined }, dataset: {} }, addEventListener: () => undefined, visibilityState: "visible" });
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
// The store reads browser globals while loading, so it is imported after they exist.
const { cancelWorkspaceWait, chooseWorkspace, materializeWorkspace, dismissToast, refreshCommands, setDraftAgent, toast, useStore } = await import("../src/lib/store.ts");

function snapshot(id: string, runtime: string, over: Record<string, unknown> = {}) {
	return {
		id,
		name: "",
		cwd: "/work/a",
		workspaceId: "w",
		messages: [],
		model: null,
		thinkingLevel: "off",
		availableThinkingLevels: [],
		permissionMode: "default",
		isStreaming: false,
		queue: { steering: [], followUp: [] },
		pendingUI: [],
		statuses: {},
		widgets: {},
		subagents: [],
		runtime,
		capabilities: {},
		...over,
	};
}

const cc = { id: "claude-code", name: "Claude Code", kind: "claude-code", health: { available: true }, capabilities: {} } as never;
const pi = { id: "pi", name: "PI", kind: "pi", health: { available: true }, capabilities: {} } as never;

describe("workspace startup", () => {
	it.each(["cancel", "timeout"])("retries after %s and discards a late prepared session", async (reason) => {
		vi.useFakeTimers();
		try {
			let finish!: (value: unknown) => void;
			const slow = new Promise((resolve) => { finish = resolve; });
			let count = 0;
			const rpc = vi.fn(async (method: string, _params: unknown) => {
				if (method === "session.create") return ++count === 1 ? slow : snapshot("retry", "pi");
				if (method === "commands.list") return [];
				return null;
			});
			const client = { rpc, subscribe: vi.fn(), unsubscribe: vi.fn(), clientFor() { return this; } };
			useStore.setState({ client: client as never, session: null, draftWorkspace: null, draftWorktree: true, toasts: [] });
			await chooseWorkspace("/work/a");
			const first = materializeWorkspace();
			expect(useStore.getState().pendingWorkspace).toBe("/work/a");
			if (reason === "timeout") await vi.advanceTimersByTimeAsync(120_000);
			else cancelWorkspaceWait();
			expect(await first).toBe(false);
			expect(useStore.getState().pendingWorkspace).toBeNull();
			expect(useStore.getState().draftWorkspace).toBe("/work/a");
			if (reason === "timeout") expect(useStore.getState().toasts[0]?.message).toContain("session.create");
			expect(await materializeWorkspace()).toBe(true);
			finish(snapshot("late", "pi"));
			await vi.advanceTimersByTimeAsync(1);
			expect(useStore.getState().session?.id).toBe("retry");
			expect(rpc).toHaveBeenCalledWith("session.delete", { sessionId: "late" });
			expect(client.subscribe).toHaveBeenCalledTimes(1);
		} finally {
			cancelWorkspaceWait();
			vi.useRealTimers();
		}
	});
});

describe("personal landing commands", () => {
	it("waits for a live chat even if the assistant has a main id", async () => {
		const rpc = vi.fn().mockResolvedValue([]);
		useStore.setState({ client: { rpc } as never, session: null, assistant: { home: "/home", mainId: "main", delegated: new Set(), pending: [] } });
		await refreshCommands();
		expect(rpc).not.toHaveBeenCalled();
		useStore.setState({ session: snapshot("personal", "pi") as never });
		await refreshCommands();
		expect(rpc).toHaveBeenCalledWith("commands.list", { sessionId: "personal" });
		useStore.setState({ assistant: null });
	});

	it("ignores failures from a chat left while loading commands", async () => {
		const rpc = vi.fn().mockRejectedValue(new Error("sessionNotOpen"));
		useStore.setState({ client: { rpc } as never, session: snapshot("old", "pi") as never, toasts: [] });
		const pending = refreshCommands();
		useStore.setState({ session: null });
		await pending;
		expect(useStore.getState().toasts).toEqual([]);
	});
});

it("dismisses just one error and preserves the timeout for the others", () => {
	vi.useFakeTimers();
	try {
		useStore.setState({ toasts: [] });
		toast("first", "error");
		toast("second", "error");
		dismissToast(useStore.getState().toasts[0]!.id);
		expect(useStore.getState().toasts.map((t) => t.message)).toEqual(["second"]);
		vi.advanceTimersByTime(8000);
		expect(useStore.getState().toasts).toEqual([]);
	} finally {
		vi.useRealTimers();
	}
});

describe("setDraftAgent", () => {
	let calls: { method: string; params: Record<string, unknown> }[];
	beforeEach(() => {
		calls = [];
		const client = {
			clientFor() {
				return this;
			},
			subscribe: () => undefined,
			unsubscribe: () => undefined,
			rpc: async (method: string, params: Record<string, unknown>) => {
				calls.push({ method, params });
				if (method === "session.create") return snapshot("new", String(params.runtime ?? "pi"));
				if (method === "runtime.models" || method === "model.list") return [];
				if (method === "session.stats") return null;
				if (method === "command.list" || method === "commands.list") return [];
				return null;
			},
		};
		useStore.setState({ client: client as never, draftRuntime: "pi", draftAgentId: "pi", draftModel: null, session: null });
	});

	it("replaces the empty session of the workspace just chosen with one of the chosen agent, in the same folder", async () => {
		useStore.setState({ session: { ...(snapshot("old", "pi") as object), tools: {}, banner: null, stats: null, pending: null } as never });
		await setDraftAgent(cc);
		const create = calls.find((c) => c.method === "session.create");
		expect(create?.params).toMatchObject({ cwd: "/work/a", runtime: "claude-code" });
		expect(useStore.getState().session?.id).toBe("new");
		expect(useStore.getState().session?.runtime).toBe("claude-code");
	});

	it("only changes the draft when there is no session yet", async () => {
		await setDraftAgent(cc);
		expect(calls.some((c) => c.method === "session.create")).toBe(false);
		expect(useStore.getState().draftRuntime).toBe("claude-code");
	});

	it("never replaces a conversation that already has messages", async () => {
		const withMessages = { ...(snapshot("old", "pi") as object), messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: {}, banner: null, stats: null, pending: null };
		useStore.setState({ session: withMessages as never });
		await setDraftAgent(pi);
		expect(calls.some((c) => c.method === "session.create")).toBe(false);
	});
});
