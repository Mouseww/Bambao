// ctx.sessions: what a plugin hears about chats, read-only, whichever agent runtime drives them.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginSessions, SessionSettledInfo, SessionSignal } from "@bambao/plugin-sdk";
import type { ChatMessage } from "@bambao/protocol";
import { describe, expect, it, vi } from "vitest";
import { PluginHost } from "../src/plugin-host.ts";

async function makeHost() {
	const dataDir = await mkdtemp(join(tmpdir(), "plugsessions-"));
	return new PluginHost({ host: "server", dataDir, agentDir: join(dataDir, "agent"), cwd: dataDir, settings: () => ({}), gateways: () => [] });
}

const signal = (kind: SessionSignal["kind"], extra: Partial<SessionSignal> = {}): SessionSignal => ({ sessionId: "s1", runtime: "pi", kind, at: 1, ...extra });
const user = (text: string, timestamp: number): ChatMessage => ({ role: "user", content: [{ type: "text", text }], timestamp }) as ChatMessage;

describe("ctx.sessions", () => {
	it("hands every signal and every settled run to each listening plugin", async () => {
		const host = await makeHost();
		const a: SessionSignal[] = [];
		const b: SessionSignal[] = [];
		const settled: SessionSettledInfo[] = [];
		await host.load({ name: "a", setup: (ctx) => (ctx.sessions.onSignal((s) => a.push(s)), ctx.sessions.onSettled((s) => settled.push(s))) }, "builtin");
		await host.load({ name: "b", setup: (ctx) => ctx.sessions.onSignal((s) => b.push(s)) }, "builtin");

		host.emitSignal(signal("steer", { text: "use pnpm" }));
		host.emitSignal(signal("abort", { runtime: "codex" }));
		host.emitSettled({ sessionId: "s1", runtime: "claude-code", aborted: true });

		expect(a.map((s) => s.kind)).toEqual(["steer", "abort"]);
		expect(b).toEqual(a);
		expect(a[0]?.text).toBe("use pnpm");
		expect(settled).toEqual([{ sessionId: "s1", runtime: "claude-code", aborted: true }]);
	});

	it("tells plugins when an agent starts a turn or a tool, and a throwing listener does not reach the caller", async () => {
		const host = await makeHost();
		const heard: string[] = [];
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		await host.load({ name: "bad", setup: (ctx) => ctx.sessions.onActivity(() => { throw new Error("boom"); }) }, "builtin");
		await host.load({ name: "good", setup: (ctx) => ctx.sessions.onActivity((a) => heard.push(a.kind === "tool" ? `tool:${a.tool}` : a.kind)) }, "builtin");
		expect(() => {
			host.emitActivity({ sessionId: "s1", runtime: "codex", kind: "start", at: 1 });
			host.emitActivity({ sessionId: "s1", runtime: "codex", kind: "tool", tool: "bash", at: 2 });
		}).not.toThrow();
		expect(heard).toEqual(["start", "tool:bash"]);
		quiet.mockRestore();
	});

	it("a listener that throws does not stop the others or reach the caller", async () => {
		const host = await makeHost();
		const heard: string[] = [];
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		await host.load({ name: "bad", setup: (ctx) => ctx.sessions.onSignal(() => { throw new Error("boom"); }) }, "builtin");
		await host.load({ name: "good", setup: (ctx) => ctx.sessions.onSignal((s) => heard.push(s.kind)) }, "builtin");
		expect(() => host.emitSignal(signal("failure", { text: "400" }))).not.toThrow();
		expect(heard).toEqual(["failure"]);
		quiet.mockRestore();
	});

	it("a plugin that was unloaded hears nothing more", async () => {
		const host = await makeHost();
		const heard: string[] = [];
		await host.load({ name: "gone", setup: (ctx) => ctx.sessions.onSignal((s) => heard.push(s.kind)) }, "builtin");
		host.emitSignal(signal("steer"));
		await host.dispose();
		host.emitSignal(signal("abort"));
		expect(heard).toEqual(["steer"]);
	});

	it("reads the transcript of an open chat, from an index and with a limit, and an unknown chat is empty", async () => {
		const host = await makeHost();
		const all = [user("one", 1), user("two", 2), user("three", 3), user("four", 4)];
		host.sessionMessages = (id) => (id === "open" ? all : []);
		let sessions: PluginSessions | undefined;
		await host.load({ name: "reader", setup: (ctx) => void (sessions = ctx.sessions) }, "builtin");

		expect((await sessions!.messages("open")).map((m) => m.timestamp)).toEqual([1, 2, 3, 4]);
		expect((await sessions!.messages("open", { afterIndex: 2 })).map((m) => m.timestamp)).toEqual([3, 4]);
		expect((await sessions!.messages("open", { afterIndex: 1, limit: 2 })).map((m) => m.timestamp)).toEqual([2, 3]);
		expect(await sessions!.messages("open", { afterIndex: -5, limit: 0 })).toEqual([]);
		expect(await sessions!.messages("missing")).toEqual([]);
	});
});
