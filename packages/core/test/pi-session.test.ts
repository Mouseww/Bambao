// PiRuntimeSession over a stub AgentSession: only the adapter logic is exercised, no PI, model or network.
import { type AgentSession, type AgentSessionEvent, type ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { MessageRef, SessionEvent } from "@bambao/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PendingForks } from "../src/agent/pi/forks.ts";
import { FREEHAND_TIDY_ENTRY } from "../src/agent/pi/freehand-tidy.ts";
import { PiRuntime } from "../src/agent/pi/pi-runtime.ts";
import { CONTEXT_MODE_ENTRY, PI_CAPABILITIES, PiRuntimeSession, recallToolText, type PiSessionOptions } from "../src/agent/pi/pi-session.ts";
import type { SessionHooks } from "../src/agent/types.ts";
import { PermissionGate } from "../src/permission-gate.ts";
import { EXIT_PLAN_MODE } from "../src/permissions.ts";

function make(stub: Record<string, unknown>, hooks?: SessionHooks, extra?: Partial<PiSessionOptions>) {
	let push: ((e: AgentSessionEvent) => void) | undefined;
	// Same object as `stub`, so tests can change it after construction.
	const session = Object.assign(stub, { sessionId: "s1", subscribe: (fn: (e: AgentSessionEvent) => void) => ((push = fn), () => void (push = undefined)) });
	const notifyError = vi.fn();
	const adapter = new PiRuntimeSession({
		session: session as unknown as AgentSession,
		modelRuntime: { getModel: () => undefined } as unknown as ModelRuntime,
		gate: new PermissionGate(),
		hooks,
		notifyError,
		keepFork: () => {},
		...extra,
	});
	return { adapter, notifyError, fire: (e: unknown) => push?.(e as AgentSessionEvent), subscribed: () => push !== undefined };
}

describe("PiRuntimeSession", () => {
	it("reports PI's full capability set", () => {
		const { adapter } = make({});
		expect(adapter.capabilities).toBe(PI_CAPABILITIES);
		expect(adapter.capabilities).toMatchObject({ steering: true, followUpQueue: true, fork: true, treeNavigation: true, compaction: "manual+auto", contextBreakdown: true });
		expect(adapter.capabilities.permissionModes).toContain("plan");
		expect(adapter.id).toBe("s1");
		expect(adapter.nativeId).toBe("s1");
	});

	it("tools() hides exit_plan_mode and flags the active tools", () => {
		const { adapter } = make({
			getActiveToolNames: () => ["read"],
			getAllTools: () => [{ name: "read", description: "Read" }, { name: "bash" }, { name: EXIT_PLAN_MODE, description: "plan" }],
		});
		expect(adapter.tools()).toEqual([
			{ name: "read", description: "Read", active: true },
			{ name: "bash", description: "", active: false },
		]);
	});

	it("onPermissionMode toggles exit_plan_mode and emits permission_mode_changed", () => {
		let active = ["read"];
		const events: SessionEvent[] = [];
		const { adapter } = make({ getActiveToolNames: () => active, setActiveToolsByName: (names: string[]) => void (active = names) }, { event: (e) => void events.push(e) });
		adapter.onPermissionMode("plan");
		expect(active).toEqual(["read", EXIT_PLAN_MODE]);
		adapter.onPermissionMode("default");
		expect(active).toEqual(["read"]);
		expect(events).toEqual([
			{ type: "permission_mode_changed", mode: "plan" },
			{ type: "permission_mode_changed", mode: "default" },
		]);
	});

	it("maps PI events to slim events and host hooks, in order", () => {
		const calls: string[] = [];
		const { adapter, fire } = make(
			{},
			{
				event: (e) => void calls.push(`event:${e.type}`),
				sessionsChanged: () => void calls.push("sessionsChanged"),
				contextReplaced: () => void calls.push("contextReplaced"),
				settled: () => void calls.push("settled"),
			},
		);
		const seen: string[] = [];
		adapter.subscribe((e) => void seen.push(e.type));
		fire({ type: "agent_start" });
		fire({ type: "compaction_end", reason: "manual", aborted: false, result: {} });
		fire({ type: "compaction_end", reason: "manual", aborted: true });
		fire({ type: "agent_settled", aborted: false });
		expect(calls).toEqual([
			"event:agent_start",
			"sessionsChanged",
			"event:compaction_end",
			"contextReplaced",
			"event:compaction_end",
			"event:agent_settled",
			"sessionsChanged",
			"settled",
		]);
		expect(seen).toEqual(["agent_start", "compaction_end", "compaction_end", "agent_settled"]);
	});

	it("prompt delivers as a new turn when idle and as follow-up by default while streaming", async () => {
		const prompt = vi.fn(async (_text: string, opts: { preflightResult: (d: string) => void }) => opts.preflightResult("queued"));
		const stub = { isStreaming: false, prompt };
		const { adapter } = make(stub);
		expect(await adapter.prompt({ text: "hi" }, "send")).toBe("queued");
		expect(prompt.mock.calls[0]?.[1]).toMatchObject({ streamingBehavior: undefined });
		stub.isStreaming = true;
		await adapter.prompt({ text: "again" }, "send");
		await adapter.prompt({ text: "steer" }, "steer");
		expect(prompt.mock.calls[1]?.[1]).toMatchObject({ streamingBehavior: "followUp" });
		expect(prompt.mock.calls[2]?.[1]).toMatchObject({ streamingBehavior: "steer" });
	});

	it("prompt reports a late failure to the user even after it was accepted", async () => {
		const error = new Error("boom");
		const { adapter, notifyError } = make({ isStreaming: false, prompt: async (_t: string, o: { preflightResult: (d: string) => void }) => (o.preflightResult("started"), Promise.reject(error)) });
		expect(await adapter.prompt({ text: "x" }, "send")).toBe("started");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(notifyError).toHaveBeenCalledWith("boom");
	});

	it("unqueue removes the label and the real message together, guarding against a stale index", () => {
		const emit = vi.fn();
		const image = { type: "image", data: "d", mimeType: "image/png" };
		const stub = {
			_steeringMessages: ["a", "b"],
			_followUpMessages: [],
			_emitQueueUpdate: emit,
			agent: { steeringQueue: { messages: [{ content: [{ type: "text", text: "a" }] }, { content: [image] }] }, followUpQueue: { messages: [] } },
		};
		const { adapter } = make(stub);
		expect(() => adapter.unqueue("steer", 1, "zzz")).toThrowError(/messageAlreadySent/);
		expect(adapter.unqueue("steer", 1, "b")).toEqual({ text: "b", images: [image] });
		expect(stub._steeringMessages).toEqual(["a"]);
		expect(stub.agent.steeringQueue.messages).toHaveLength(1);
		expect(emit).toHaveBeenCalledTimes(1);
	});

	it("dispose detaches from PI", async () => {
		const dispose = vi.fn();
		const { adapter, subscribed } = make({ dispose });
		expect(subscribed()).toBe(true);
		await adapter.dispose();
		expect(subscribed()).toBe(false);
		expect(dispose).toHaveBeenCalled();
	});
});

describe("PiRuntimeSession.compact", () => {
	/** A chat of `tokens` estimated tokens (4 chars each) and a settings stub that records the overrides. */
	function compacting(tokens: number, configured: number, compact: () => Promise<unknown>) {
		const overrides: { compaction: { keepRecentTokens: number; modelOverrides?: Record<string, { keepRecentTokens: number }> } }[] = [];
		const stub = {
			model: { provider: "p", id: "m" },
			messages: [{ role: "user", content: "x".repeat(tokens * 4) }],
			settingsManager: { getCompactionKeepRecentTokens: () => configured, applyOverrides: (o: (typeof overrides)[number]) => void overrides.push(o) },
			compact: vi.fn(compact),
		};
		return { ...make(stub), stub, overrides };
	}

	it("caps keepRecentTokens at a third of a short chat while compacting, then restores the configured value", async () => {
		let finish!: () => void;
		const { adapter, stub, overrides } = compacting(3000, 20000, () => new Promise<void>((resolve) => (finish = resolve)));
		const done = adapter.compact("focus");
		expect(stub.compact).toHaveBeenCalledWith("focus");
		expect(overrides).toEqual([{ compaction: { keepRecentTokens: 1000, modelOverrides: { "p/m": { keepRecentTokens: 1000 } } } }]);
		finish();
		await done;
		expect(overrides).toHaveLength(2);
		expect(overrides[1]).toEqual({ compaction: { keepRecentTokens: 20000, modelOverrides: { "p/m": { keepRecentTokens: 20000 } } } });
	});

	it("restores the configured value and resolves when compaction fails", async () => {
		const { adapter, overrides } = compacting(3000, 20000, () => Promise.reject(new Error("nope")));
		await expect(adapter.compact()).resolves.toBeUndefined();
		expect(overrides.map((o) => o.compaction.keepRecentTokens)).toEqual([1000, 20000]);
	});

	it("leaves the setting alone when the configured value is within the cap", async () => {
		const { adapter, overrides } = compacting(90000, 20000, async () => {});
		await adapter.compact();
		expect(overrides).toEqual([]);
	});

	it("never rejects when restoring the setting throws", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const { adapter, stub } = compacting(3000, 20000, async () => {});
			let calls = 0;
			stub.settingsManager.applyOverrides = () => {
				if (++calls > 1) throw new Error("disk full");
			};
			await expect(adapter.compact()).resolves.toBeUndefined();
			expect(calls).toBe(2);
			expect(warn).toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});
});

describe("PiRuntimeSession message operations", () => {
	const user = { role: "user", content: "hello", timestamp: 1 };
	const assistant = { role: "assistant", content: [{ type: "text", text: "ok" }, { type: "toolCall", id: "c1", name: "read", arguments: {} }], timestamp: 2 };
	const result = { role: "toolResult", toolCallId: "c1", content: [], timestamp: 3 };
	const other = { role: "toolResult", toolCallId: "zz", content: [], timestamp: 4 };
	const refOf = (index: number, m: { role: string; timestamp: number }) => ({ index, role: m.role, timestamp: m.timestamp }) as MessageRef;

	function chat(overrides: Record<string, unknown> = {}, entries: object[] = [user, assistant, result, other]) {
		const edits: [string, null][] = [];
		const stub = {
			isStreaming: false,
			sessionFile: "/tmp/s.jsonl",
			refreshContext: vi.fn(),
			navigateTree: vi.fn(async (_id: string) => ({ cancelled: false })),
			sessionManager: {
				getCwd: () => "/work",
				getBranch: () => entries.map((m, i) => ({ type: "message", id: `e${i}`, message: m })),
				getLeafId: () => (entries.length ? `e${entries.length - 1}` : null),
				getEntry: (id: string) => ({ id, parentId: null }),
				branch: vi.fn(),
				resetLeaf: vi.fn(),
				appendContextEdit: (id: string, v: null) => void edits.push([id, v]),
			},
			...overrides,
		};
		return { ...make(stub), stub, edits };
	}

	it("refuses to locate a message while a reply is streaming", async () => {
		const { adapter } = chat({ isStreaming: true });
		await expect(adapter.deleteMessages(refOf(0, user))).rejects.toMatchObject({ code: "waitForReply" });
		await expect(adapter.rewind(refOf(0, user))).rejects.toMatchObject({ code: "waitForReply" });
		await expect(adapter.fork(refOf(0, user))).rejects.toMatchObject({ code: "waitForReply" });
	});

	it("reports messageChanged for a missing index or a mismatched role or timestamp", async () => {
		const { adapter, edits } = chat();
		await expect(adapter.deleteMessages({ ...refOf(9, user), timestamp: 12345 })).rejects.toMatchObject({ code: "messageChanged" });
		await expect(adapter.deleteMessages({ ...refOf(0, user), role: "assistant" })).rejects.toMatchObject({ code: "messageChanged" });
		await expect(adapter.rewind({ ...refOf(0, user), timestamp: 99 })).rejects.toMatchObject({ code: "messageChanged" });
		expect(edits).toEqual([]);
	});

	it("deleting an assistant message also drops its tool results, and refreshes the context", async () => {
		const { adapter, edits, stub } = chat();
		await adapter.deleteMessages(refOf(1, assistant));
		expect(edits.map(([id]) => id).sort()).toEqual(["e1", "e2"]);
		expect(edits.every(([, v]) => v === null)).toBe(true);
		expect(stub.refreshContext).toHaveBeenCalledTimes(1);
	});

	it("deleting a user message drops only that entry", async () => {
		const { adapter, edits, stub } = chat();
		await adapter.deleteMessages(refOf(0, user));
		expect(edits).toEqual([["e0", null]]);
		expect(stub.refreshContext).toHaveBeenCalledTimes(1);
	});

	it("rewind navigates to the user message at or before the ref and returns its text, or the edit", async () => {
		const { adapter, stub } = chat();
		expect(await adapter.rewind(refOf(1, assistant))).toEqual({ text: "hello" });
		expect(stub.navigateTree).toHaveBeenLastCalledWith("e0");
		expect(await adapter.rewind(refOf(0, user), "changed")).toEqual({ text: "changed" });
	});

	it("rewind returns the pictures of the user message", async () => {
		const image = { type: "image", data: "d", mimeType: "image/png" };
		const withImage = { role: "user", content: [{ type: "text", text: "see" }, image], timestamp: 5 };
		const { adapter } = chat({}, [withImage]);
		expect(await adapter.rewind(refOf(0, withImage))).toEqual({ text: "see", images: [image] });
	});

	it("rewind of an unanswered message steps back to its parent instead of leaving the leaf on it", async () => {
		const branch = vi.fn();
		const resetLeaf = vi.fn();
		const entry = (parentId: string | null) => ({ parentId });
		const sm = (leaf: string, parentId: string | null) => ({
			getCwd: () => "/work",
			getBranch: () => [{ type: "message", id: "e0", message: user }],
			getLeafId: () => leaf,
			getEntry: () => entry(parentId),
			branch,
			resetLeaf,
		});
		// Leaf is the user message and it has a parent: PI's navigateTree would be a no-op, so the adapter branches itself.
		const a = chat({ sessionManager: sm("e0", "p0") }, [user]);
		expect(await a.adapter.rewind(refOf(0, user))).toEqual({ text: "hello" });
		expect(branch).toHaveBeenCalledWith("p0");
		expect(a.stub.navigateTree).not.toHaveBeenCalled();
		expect(a.stub.refreshContext).toHaveBeenCalledTimes(1);
		// Root message: the leaf is reset.
		const b = chat({ sessionManager: sm("e0", null) }, [user]);
		await b.adapter.rewind(refOf(0, user), "changed");
		expect(resetLeaf).toHaveBeenCalledTimes(1);
		expect(b.stub.navigateTree).not.toHaveBeenCalled();
	});

	it("undoRewind puts the chat back while the leaf is still where the rewind left it, and only then", async () => {
		const branch = vi.fn();
		let leaf = "e2";
		const { adapter, stub } = chat({
			sessionManager: {
				getCwd: () => "/work",
				getBranch: () => [user, assistant, result].map((m, i) => ({ type: "message", id: `e${i}`, message: m })),
				getLeafId: () => leaf,
				getEntry: () => ({ parentId: null }),
				branch,
				resetLeaf: () => {
					leaf = "root";
				},
			},
		}, [user, assistant, result]);
		stub.navigateTree.mockImplementation(async () => {
			leaf = "p0";
			return { cancelled: false };
		});
		await adapter.rewind(refOf(0, user));
		adapter.undoRewind();
		expect(branch).toHaveBeenCalledWith("e2");
		// A second call, or a leaf that moved on since, does nothing.
		adapter.undoRewind();
		await adapter.rewind(refOf(0, user));
		leaf = "new-reply";
		adapter.undoRewind();
		expect(branch).toHaveBeenCalledTimes(1);
	});

	it("rewind rejects an empty edit without navigating, and a cancelled navigation as aborted", async () => {
		const { adapter, stub } = chat();
		await expect(adapter.rewind(refOf(0, user), "   ")).rejects.toMatchObject({ code: "messageEmpty" });
		expect(stub.navigateTree).not.toHaveBeenCalled();
		stub.navigateTree.mockResolvedValueOnce({ cancelled: true });
		await expect(adapter.rewind(refOf(0, user))).rejects.toMatchObject({ code: "aborted" });
	});

	it("rewind without a preceding user message reports messageNotFound", async () => {
		const { adapter } = chat({}, [assistant]);
		await expect(adapter.rewind(refOf(0, assistant))).rejects.toMatchObject({ code: "messageNotFound" });
	});
});

describe("PiRuntimeSession.fork", () => {
	const user = { role: "user", content: [{ type: "text", text: "first" }, { type: "text", text: " part" }], timestamp: 1 };
	const assistant = { role: "assistant", content: [], timestamp: 2 };
	const user2 = { role: "user", content: "second", timestamp: 3 };
	const refOf = (index: number, m: { role: string; timestamp: number }) => ({ index, role: m.role, timestamp: m.timestamp }) as MessageRef;
	afterEach(() => void vi.restoreAllMocks());

	function forking(sessionFile: string | undefined) {
		const stub = {
			isStreaming: false,
			sessionFile,
			sessionManager: {
				getCwd: () => "/work",
				getEntry: (id: string) => ({ id, parentId: id === "e0" ? null : `e${Number(id.slice(1)) - 1}` }),
				getBranch: () => [user, assistant, user2].map((m, i) => ({ type: "message", id: `e${i}`, message: m })),
			},
		};
		const kept: unknown[] = [];
		const made = make(stub, undefined, { keepFork: (m) => void kept.push(m) });
		const next = { createBranchedSession: vi.fn(), getSessionId: () => "fork-id", getSessionFile: () => "/tmp/fork.jsonl" };
		const open = vi.spyOn(SessionManager, "open").mockReturnValue(next as unknown as SessionManager);
		const create = vi.spyOn(SessionManager, "create").mockReturnValue(next as unknown as SessionManager);
		return { ...made, kept, next, open, create };
	}

	it("branches the stored file at the message when forking at an assistant message", async () => {
		const { adapter, kept, next, open, create } = forking("/tmp/s.jsonl");
		const out = await adapter.fork(refOf(1, assistant));
		expect(open).toHaveBeenCalledWith("/tmp/s.jsonl");
		expect(next.createBranchedSession).toHaveBeenCalledWith("e1");
		expect(create).not.toHaveBeenCalled();
		expect(out).toEqual({ runtime: "pi", id: "fork-id", nativeId: "fork-id", path: "/tmp/fork.jsonl", editorText: undefined });
		expect(kept).toEqual([next]);
	});

	it("forking at a user message branches just before it and returns its text for the editor", async () => {
		const { adapter, next } = forking("/tmp/s.jsonl");
		const out = await adapter.fork(refOf(2, user2));
		expect(next.createBranchedSession).toHaveBeenCalledWith("e1");
		expect(out.editorText).toBe("second");
		expect((await adapter.fork(refOf(0, user))).editorText).toBe("first part");
	});

	it("forking at the first user message starts an empty session that records its parent", async () => {
		const { adapter, next, open, create, kept } = forking("/tmp/s.jsonl");
		const out = await adapter.fork(refOf(0, user));
		expect(open).not.toHaveBeenCalled();
		expect(next.createBranchedSession).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledWith("/work", undefined, { parentSession: "/tmp/s.jsonl" });
		expect(out.id).toBe("fork-id");
		expect(kept).toEqual([next]);
	});

	it("a session without a file forks into a fresh session with no parent", async () => {
		const { adapter, create } = forking(undefined);
		await adapter.fork(refOf(1, assistant));
		expect(create).toHaveBeenCalledWith("/work", undefined, undefined);
	});
});

describe("PiRuntimeSession lifecycle", () => {
	it("dispose is idempotent: PI is disposed and the hook runs once", async () => {
		const dispose = vi.fn();
		const onDispose = vi.fn();
		const { adapter } = make({ dispose }, undefined, { onDispose });
		await Promise.all([adapter.dispose(), adapter.dispose()]);
		await adapter.dispose();
		expect(dispose).toHaveBeenCalledTimes(1);
		expect(onDispose).toHaveBeenCalledTimes(1);
	});

	it("keeps pre-compaction history visible, with the summary where it happened", () => {
		const branch = [
			{ type: "message", id: "e0", message: { role: "user", content: "hi", timestamp: 1 } },
			{ type: "message", id: "e1", message: { role: "assistant", content: [], timestamp: 2 } },
			{ type: "compaction", id: "e2", summary: "sum", tokensBefore: 10, firstKeptEntryId: "e1", timestamp: "2024-01-01T00:00:00Z" },
		];
		const { adapter } = make({ messages: [{ role: "compactionSummary" }], getAvailableThinkingLevels: () => [], getSteeringMessages: () => [], getFollowUpMessages: () => [], sessionManager: { getCwd: () => "/work", getBranch: () => branch } });
		expect(adapter.snapshotState().messages.map((m) => m.role)).toEqual(["user", "assistant", "compactionSummary"]);
		expect(adapter.messages().map((m) => m.role)).toEqual(["compactionSummary"]);
	});

	it("exposes the working directory without building a snapshot", () => {
		const { adapter } = make({ sessionManager: { getCwd: () => "/work" } });
		expect(adapter.cwd).toBe("/work");
	});
});

describe("PiRuntimeSession context mode and launch policy", () => {
	type Overrides = { compaction: { enabled?: boolean; reserveTokens?: number } };

	/** A real in-memory transcript plus a settings stub that records the in-memory compaction overrides. */
	function moded(extra: Partial<PiSessionOptions> = {}, stubExtra: Record<string, unknown> = {}) {
		const sessionManager = SessionManager.inMemory("/work");
		const overrides: Overrides[] = [];
		const settings = { getCompactionSettings: () => ({ enabled: false, reserveTokens: 16384, keepRecentTokens: 20000 }), applyOverrides: (o: Overrides) => void overrides.push(o) };
		let active = ["read"];
		const stub = { getActiveToolNames: () => active, setActiveToolsByName: (names: string[]) => { active = names; }, isStreaming: false, model: { provider: "p", id: "m", contextWindow: 100_000 }, sessionManager, ...stubExtra };
		const made = make(stub, undefined, { settingsManager: settings, compactPercent: 80, ...extra });
		const last = () => {
			const enabled = overrides.filter((o) => o.compaction.enabled !== undefined).at(-1)?.compaction.enabled;
			const reserve = overrides.filter((o) => o.compaction.reserveTokens !== undefined).at(-1)?.compaction.reserveTokens;
			return { enabled, reserve };
		};
		return { ...made, stub, sessionManager, overrides, last };
	}

	it("offers auto and freehand", () => {
		expect(PI_CAPABILITIES.contextModes).toEqual(["auto", "freehand"]);
	});

	it("is auto until a mode entry is on the branch, and stores the switch in the transcript", async () => {
		const { adapter, sessionManager } = moded();
		expect(adapter.contextMode()).toBe("auto");
		await adapter.setContextMode("freehand");
		expect(adapter.contextMode()).toBe("freehand");
		const entries = sessionManager.getBranch().filter((e) => e.type === "custom");
		expect(entries).toEqual([expect.objectContaining({ customType: CONTEXT_MODE_ENTRY, data: { mode: "freehand" } })]);
		// Setting the same mode again writes nothing.
		await adapter.setContextMode("freehand");
		expect(sessionManager.getBranch().filter((e) => e.type === "custom")).toHaveLength(1);
		await adapter.setContextMode("auto");
		expect(adapter.contextMode()).toBe("auto");
	});

	it("follows the branch: going back before the switch is auto again", async () => {
		const { adapter, sessionManager } = moded();
		const first = sessionManager.appendMessage({ role: "user", content: "hi", timestamp: 1 } as never);
		await adapter.setContextMode("freehand");
		sessionManager.branch(first);
		expect(adapter.contextMode()).toBe("auto");
	});

	it("ignores malformed mode entries", () => {
		const { adapter, sessionManager } = moded();
		sessionManager.appendCustomEntry(CONTEXT_MODE_ENTRY, { mode: "freehand" });
		sessionManager.appendCustomEntry(CONTEXT_MODE_ENTRY, { mode: "wild" });
		expect(adapter.contextMode()).toBe("freehand");
	});

	it("refuses unknown modes and switching mid-reply", async () => {
		const { adapter, stub } = moded();
		await expect(adapter.setContextMode("nope" as never)).rejects.toMatchObject({ code: "contextModeUnsupported" });
		stub.isStreaming = true;
		await expect(adapter.setContextMode("freehand")).rejects.toMatchObject({ code: "waitForReply" });
	});

	it("FreeHand keeps compaction on for overflow recovery; leaving it restores the user's choice", async () => {
		const { adapter, last } = moded({ autoCompaction: false });
		adapter.syncCompaction();
		expect(last()).toEqual({ enabled: false, reserve: 20_000 });
		await adapter.setContextMode("freehand");
		expect(last().enabled).toBe(true);
		adapter.setAutoCompaction(false);
		expect(last().enabled).toBe(true);
		await adapter.setContextMode("auto");
		expect(last().enabled).toBe(false);
	});

	it("takes PI's own setting when the policy gave none", () => {
		const { adapter, last } = moded();
		adapter.syncCompaction();
		expect(last().enabled).toBe(false);
	});

	it("applyPolicy applies compaction live and reports every key live", () => {
		const { adapter, last } = moded({ autoCompaction: true });
		const policy = { autoCompaction: false, compactPercent: 50, mode: null, veil: { enabled: false, relayBaseUrl: null }, skillDirs: [], mcpServers: [] };
		expect(adapter.applyPolicy(policy, ["autoCompaction", "compactPercent", "mode"])).toEqual({ live: ["autoCompaction", "compactPercent", "mode"], nextTurn: [], unsupported: [] });
		expect(last()).toEqual({ enabled: false, reserve: 50_000 });
	});

	it("applyPolicy keeps compaction on while FreeHand is active", async () => {
		const { adapter, last } = moded({ autoCompaction: true });
		await adapter.setContextMode("freehand");
		adapter.applyPolicy({ autoCompaction: false, compactPercent: 90, mode: null, veil: { enabled: false, relayBaseUrl: null }, skillDirs: [], mcpServers: [] }, ["autoCompaction", "compactPercent"]);
		expect(last()).toEqual({ enabled: true, reserve: 10_000 });
	});

	it("re-asserts compaction at each run start", () => {
		const { fire, overrides } = moded({ autoCompaction: true });
		fire({ type: "agent_start" });
		expect(overrides.length).toBeGreaterThan(0);
	});

	it("hides cancelled threshold compactions from clients while FreeHand is on", async () => {
		const { adapter, fire } = moded();
		const seen: string[] = [];
		adapter.subscribe((e) => void seen.push(`${e.type}:${(e as { reason?: string }).reason}`));
		fire({ type: "compaction_start", reason: "threshold" });
		await adapter.setContextMode("freehand");
		fire({ type: "compaction_start", reason: "threshold" });
		fire({ type: "compaction_end", reason: "threshold", aborted: true });
		fire({ type: "compaction_start", reason: "overflow" });
		expect(seen).toEqual(["compaction_start:threshold", "compaction_start:overflow"]);
	});

	it("binds the FreeHand controller to the session's mode and usage", async () => {
		const bind = vi.fn();
		const { adapter } = moded({ freehand: { bind } as never });
		const host = bind.mock.calls[0]?.[0] as { active: () => boolean };
		expect(host.active()).toBe(false);
		await adapter.setContextMode("freehand");
		expect(host.active()).toBe(true);
	});

	it("announces a stored FreeHand tidy to clients and ignores other appended entries", () => {
		const { adapter, fire } = moded();
		const seen: SessionEvent[] = [];
		adapter.subscribe((e) => void seen.push(e));
		const tidy = { id: "t1", anchor: { role: "toolResult", timestamp: 5 }, at: 6, removed: [{ ref: { role: "toolResult", timestamp: 3 }, excerpt: "x", tokens: 4 }], rewritten: [], contextBefore: 100, contextAfter: 40 };
		fire({ type: "entry_appended", entry: { type: "custom", customType: FREEHAND_TIDY_ENTRY, data: tidy } });
		// A tidy that lists nothing is stored for the display but not announced.
		fire({ type: "entry_appended", entry: { type: "custom", customType: FREEHAND_TIDY_ENTRY, data: { ...tidy, id: "t0", removed: [] } } });
		fire({ type: "entry_appended", entry: { type: "custom", customType: CONTEXT_MODE_ENTRY, data: { mode: "auto" } } });
		fire({ type: "entry_appended", entry: { type: "custom", customType: FREEHAND_TIDY_ENTRY, data: { broken: true } } });
		expect(seen).toEqual([{ type: "freehand_tidied", tidy }]);
	});

	describe("display of FreeHand edits", () => {
		const shown = { sessionName: undefined, thinkingLevel: "off", getAvailableThinkingLevels: () => [], getSteeringMessages: () => [], getFollowUpMessages: () => [], refreshContext: vi.fn(), navigateTree: vi.fn(async () => ({ cancelled: false })) };
		const ref = (index: number, role: string, timestamp: number) => ({ index, role, timestamp }) as MessageRef;
		const contentOf = (m: unknown) => (m as { content: unknown }).content;

		/** A chat where FreeHand rewrote the first user message, emptied a tool result and dropped the last reply; the second user message is untouched. */
		function freehandChat() {
			const made = moded({}, shown);
			const sm = made.sessionManager;
			const u1 = sm.appendMessage({ role: "user", content: "please read the whole file", timestamp: 1 } as never);
			sm.appendMessage({ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }], timestamp: 2 } as never);
			const r1 = sm.appendMessage({ role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "big output" }], timestamp: 3 } as never);
			sm.appendMessage({ role: "user", content: "second", timestamp: 4 } as never);
			const a2 = sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 5 } as never);
			sm.appendContextEdit(u1, { content: "read it" } as never);
			sm.appendContextEdit(r1, { content: [{ type: "text", text: "[removed by the model to save context]" }] } as never);
			sm.appendContextEdit(a2, null);
			sm.appendCustomEntry(FREEHAND_TIDY_ENTRY, { id: "t1", anchor: { role: "toolResult", timestamp: 3 }, at: 6, removed: [], rewritten: [], contextBefore: 10, contextAfter: 5 });
			return { ...made, r1, u1 };
		}

		it("recalls only tidied tool text on this branch and respects subsequent user deletion", () => {
			const { sessionManager: sm, r1, u1 } = freehandChat();
			expect(recallToolText(sm.getBranch(), r1)).toBe("big output");
			expect(recallToolText(sm.getBranch(), u1)).toBeUndefined();
			expect(recallToolText(moded().sessionManager.getBranch(), r1)).toBeUndefined();
			sm.appendContextEdit(r1, null);
			expect(recallToolText(sm.getBranch(), r1)).toBeUndefined();
			sm.branch(r1);
			expect(recallToolText(sm.getBranch(), r1)).toBeUndefined();
		});

		it("shows messages FreeHand removed or rewrote with their original content", () => {
			const { adapter } = freehandChat();
			const messages = adapter.snapshotState().messages;
			expect(messages.map((m) => [m.role, (m as { timestamp: number }).timestamp])).toEqual([["user", 1], ["assistant", 2], ["toolResult", 3], ["user", 4], ["assistant", 5]]);
			expect(contentOf(messages[0])).toBe("please read the whole file");
			expect(contentOf(messages[2])).toEqual([{ type: "text", text: "big output" }]);
			expect(contentOf(messages[4])).toEqual([{ type: "text", text: "done" }]);
		});

		it("still hides messages the user deletes, a FreeHand-removed one included, and refs by index hit the displayed message", async () => {
			const { adapter, sessionManager } = freehandChat();
			await adapter.deleteMessages(ref(3, "user", 4));
			await adapter.deleteMessages(ref(3, "assistant", 5));
			const messages = adapter.snapshotState().messages;
			expect(messages.map((m) => (m as { timestamp: number }).timestamp)).toEqual([1, 2, 3]);
			const deleted = sessionManager.getBranch().filter((e) => e.type === "context_edit").slice(-2);
			expect(deleted.map((e) => (e as { replacement: unknown }).replacement)).toEqual([null, null]);
			// Rewinding to the rewritten message offers what the user wrote, not FreeHand's rewrite.
			expect(await adapter.rewind(ref(1, "assistant", 2))).toEqual({ text: "please read the whole file" });
		});

		it("applies edits without a tidy record as before", () => {
			const { adapter, sessionManager } = moded({}, shown);
			const u1 = sessionManager.appendMessage({ role: "user", content: "hello", timestamp: 1 } as never);
			const u2 = sessionManager.appendMessage({ role: "user", content: "again", timestamp: 2 } as never);
			sessionManager.appendContextEdit(u1, { content: "edited" } as never);
			sessionManager.appendContextEdit(u2, null);
			const messages = adapter.snapshotState().messages;
			expect(messages.map((m) => contentOf(m))).toEqual(["edited"]);
		});
	});

	it("reports FreeHand only for a chat that ran in it", async () => {
		const live = {
			getSessionStats: () => ({ cost: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }),
			getContextUsage: () => undefined,
			systemPrompt: "",
			getActiveToolNames: () => [],
			getAllTools: () => [],
			messages: [],
		};
		const { adapter } = moded({}, { ...live, model: { provider: "p", id: "m", contextWindow: 100_000, cost: { input: 2 } } });
		expect(adapter.freehandReport()).toBeNull();
		await adapter.setContextMode("freehand");
		expect(adapter.freehandReport()).toMatchObject({ tidies: [], series: [], savedTokens: 0, contextWindow: 100_000 });
	});

	it("grants the gate the context file only while FreeHand is the mode, following branch switches", async () => {
		const gate = new PermissionGate();
		const { adapter, sessionManager, fire, stub } = moded({ gate, freehand: { bind: vi.fn(), file: "/data/ctx.md" } as never });
		expect(gate.contextFile).toBeUndefined();
		const first = sessionManager.appendMessage({ role: "user", content: "hi", timestamp: 1 } as never);
		await adapter.setContextMode("freehand");
		expect(gate.contextFile).toBe("/data/ctx.md");
		expect(stub.getActiveToolNames()).toEqual(["read", "freehand_context"]);
		await adapter.setContextMode("auto");
		expect(stub.getActiveToolNames()).toEqual(["read"]);
		expect(gate.contextFile).toBeUndefined();
		await adapter.setContextMode("freehand");
		// Going back before the switch is auto again; the next run start drops the grant.
		sessionManager.branch(first);
		fire({ type: "agent_start" });
		expect(gate.contextFile).toBeUndefined();
	});

	it("reports compaction failures through the injected log, not the console", () => {
		const warn = vi.fn();
		const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const { adapter } = moded({ log: { warn } }, { model: undefined });
			(adapter as unknown as { settingsManager(): unknown }).settingsManager = () => ({
				getCompactionSettings: () => {
					throw new Error("boom");
				},
			});
			adapter.syncCompaction();
			expect(warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
			expect(spy).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});
});

describe("pending forks", () => {
	const manager = (id: string) => ({ getSessionId: () => id }) as unknown as SessionManager;

	it("take hands a fork out once", () => {
		const forks = new PendingForks();
		const m = manager("f1");
		forks.keep("origin", m);
		expect(forks.take("f1")).toBe(m);
		expect(forks.take("f1")).toBeUndefined();
		expect(forks.size).toBe(0);
	});

	it("dropFrom forgets only the forks of that session", () => {
		const forks = new PendingForks();
		forks.keep("a", manager("f1"));
		forks.keep("a", manager("f2"));
		const kept = manager("f3");
		forks.keep("b", kept);
		forks.dropFrom("a");
		expect(forks.size).toBe(1);
		expect(forks.take("f1")).toBeUndefined();
		expect(forks.take("f3")).toBe(kept);
	});

	it("PiRuntime.resume resumes a fork from its stored manager, not from disk, and only once", async () => {
		const forks = new PendingForks();
		const m = manager("f1");
		forks.keep("origin", m);
		const attach = vi.fn(async (_m: SessionManager, _init: unknown) => ({ id: "f1" }));
		const runtime = Object.assign(Object.create(PiRuntime.prototype) as object, { forks, attach }) as unknown as PiRuntime;
		const init = {} as never;
		const ref = { runtime: "pi", id: "f1", nativeId: "f1", path: "/tmp/fork.jsonl" } as const;
		const open = vi.spyOn(SessionManager, "open").mockReturnValue(manager("from-disk"));
		try {
			await runtime.resume(ref, init);
			expect(attach).toHaveBeenLastCalledWith(m, init);
			expect(open).not.toHaveBeenCalled();
			await runtime.resume(ref, init);
			expect(open).toHaveBeenCalledWith("/tmp/fork.jsonl");
		} finally {
			open.mockRestore();
		}
	});
});
