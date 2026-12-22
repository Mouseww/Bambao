// Screen 10 and the context mode plumbing: a pending launch policy is announced only for agents that pick it up at
// their next turn, context_mode_changed and the snapshot carry the chat's mode, and a new chat sends the draft mode.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", globalThis);
// connLog.ts listens for pagehide while loading.
vi.stubGlobal("addEventListener", () => undefined);
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
vi.stubGlobal("document", { querySelector: () => ({}), documentElement: { classList: { add: () => undefined, remove: () => undefined, toggle: () => undefined }, style: { setProperty: () => undefined }, dataset: {} }, addEventListener: () => undefined, visibilityState: "visible" });
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
vi.stubGlobal("cancelAnimationFrame", (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
const { createSession, handleFrame, setContextMode, useStore } = await import("../src/lib/store.ts");
const { usePrefs } = await import("../src/lib/prefs.ts");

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

const tick = () => new Promise((r) => setTimeout(r, 5));
const active = (runtime: string, over: Record<string, unknown> = {}) =>
	({ ...(snapshot("s1", runtime) as object), contextMode: "auto", goal: null, tools: {}, banner: null, stats: null, pending: null, messageOffset: 0, ...over }) as never;

let calls: { method: string; params: Record<string, unknown> }[];

beforeEach(() => {
	calls = [];
	usePrefs.setState({ lang: "zh" });
	const client = {
		clientFor() {
			return this;
		},
		subscribe: () => undefined,
		unsubscribe: () => undefined,
		rpc: async (method: string, params: Record<string, unknown>) => {
			calls.push({ method, params });
			if (method === "session.create") return snapshot("new", String(params.runtime ?? "pi"), params.contextMode ? { contextMode: params.contextMode } : {});
			if (method === "runtime.models" || method === "model.list" || method === "command.list" || method === "commands.list") return [];
			return null;
		},
	};
	useStore.setState({ client: client as never, toasts: [], session: null, draftRuntime: "pi", draftAgentId: "pi", draftContextMode: null, draftModel: null, runtimes: [] });
});

describe("policy_pending", () => {
	it("toasts for a Claude Code chat", async () => {
		useStore.setState({ session: active("claude-code") });
		handleFrame({ type: "event", sessionId: "s1", event: { type: "policy_pending", keys: ["veil"] } } as never);
		await tick();
		expect(useStore.getState().toasts.map((t) => t.message)).toEqual(["设置已更新，下一轮开始生效"]);
	});

	it("stays quiet for a PI chat", async () => {
		useStore.setState({ session: active("pi") });
		handleFrame({ type: "event", sessionId: "s1", event: { type: "policy_pending", keys: ["mode"] } } as never);
		await tick();
		expect(useStore.getState().toasts).toEqual([]);
	});
});

describe("context mode", () => {
	it("follows context_mode_changed", async () => {
		useStore.setState({ session: active("pi") });
		handleFrame({ type: "event", sessionId: "s1", event: { type: "context_mode_changed", mode: "freehand" } } as never);
		await tick();
		expect(useStore.getState().session?.contextMode).toBe("freehand");
	});

	it("reads the snapshot's mode, auto when absent", async () => {
		await createSession("/work/a", snapshot("x", "pi") as never);
		expect(useStore.getState().session?.contextMode).toBe("auto");
		await createSession("/work/a", snapshot("y", "pi", { contextMode: "freehand" }) as never);
		expect(useStore.getState().session?.contextMode).toBe("freehand");
	});

	it("calls session.setContextMode for an open chat", async () => {
		useStore.setState({ session: active("pi", { capabilities: { contextModes: ["auto", "freehand"] } }) });
		await setContextMode("freehand");
		expect(calls.find((c) => c.method === "session.setContextMode")?.params).toEqual({ sessionId: "s1", mode: "freehand" });
		expect(useStore.getState().session?.contextMode).toBe("freehand");
	});

	it("passes the draft mode to session.create when the agent offers it", async () => {
		useStore.setState({ runtimes: [{ id: "pi", name: "PI", kind: "pi", health: { available: true }, capabilities: { contextModes: ["auto", "freehand"] } }] as never });
		await setContextMode("freehand");
		expect(useStore.getState().draftContextMode).toBe("freehand");
		await createSession("/work/a");
		expect(calls.find((c) => c.method === "session.create")?.params).toMatchObject({ cwd: "/work/a", contextMode: "freehand" });
	});

	it("drops a draft FreeHand the chosen agent does not offer", async () => {
		useStore.setState({ draftRuntime: "claude-code", draftAgentId: "claude-code", draftContextMode: "freehand", runtimes: [{ id: "claude-code", name: "Claude Code", kind: "claude-code", health: { available: true }, capabilities: {} }] as never });
		await createSession("/work/a");
		expect(calls.find((c) => c.method === "session.create")?.params).not.toHaveProperty("contextMode");
	});
});
