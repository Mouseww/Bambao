import type { RuntimeInfo, ServerFrame, SessionSnapshot } from "@bambao/protocol";
import { describe, expect, it, vi } from "vitest";
import { deviceAgentId, parseDeviceAgent } from "../src/agent/remote/devices.ts";
import { PeerLink, type SocketLike, wsUrlOf } from "../src/agent/remote/link.ts";
import { peerGuard, RemoteAgentSession } from "../src/agent/remote/remote-session.ts";
import type { PeerLender } from "../src/agent/remote/lender.ts";

describe("device agent ids", () => {
	it("round-trips and rejects anything else", () => {
		const id = deviceAgentId("dev1", "claude-code");
		expect(id).toBe("dev:dev1:claude-code");
		expect(parseDeviceAgent(id)).toEqual({ deviceId: "dev1", agentId: "claude-code" });
		expect(parseDeviceAgent("dev:x:my:custom")).toEqual({ deviceId: "x", agentId: "my:custom" });
		for (const bad of [undefined, "claude-code", "dev:", "dev:x", "dev::a", "dev:x:"]) expect(parseDeviceAgent(bad)).toBeUndefined();
	});
});

class FakeSocket implements SocketLike {
	onopen: SocketLike["onopen"] = null;
	onmessage: SocketLike["onmessage"] = null;
	onclose: SocketLike["onclose"] = null;
	onerror: SocketLike["onerror"] = null;
	sent: any[] = [];
	closed = false;
	send(data: string): void {
		const f = JSON.parse(data);
		this.sent.push(f);
		if (f.type === "auth") queueMicrotask(() => this.say({ type: "auth_ok" }));
		if (f.type === "rpc") queueMicrotask(() => this.say({ type: "response", id: f.id, ok: true, data: { echo: f.method } }));
	}
	close(): void {
		this.closed = true;
		this.onclose?.({});
	}
	say(f: ServerFrame): void {
		this.onmessage?.({ data: JSON.stringify(f) });
	}
}

describe("PeerLink", () => {
	it("derives the socket address from the http one", () => {
		expect(wsUrlOf("https://a.example.com/x")).toBe("wss://a.example.com/ws");
		expect(wsUrlOf("http://192.168.1.2:7422")).toBe("ws://192.168.1.2:7422/ws");
	});
	it("signs in with the token, then answers rpc calls", async () => {
		const sock = new FakeSocket();
		const link = new PeerLink({ url: "http://h:1", token: "tok" }, () => sock);
		const p = link.rpc("runtime.list", {});
		queueMicrotask(() => sock.say({ type: "hello", protocol: 1, authRequired: true } as ServerFrame));
		await expect(p).resolves.toEqual({ echo: "runtime.list" });
		expect(sock.sent[0]).toEqual({ type: "auth", token: "tok" });
		expect(link.state).toBe("open");
	});
	it("asks for its subscriptions again after it reconnects", async () => {
		const socks: FakeSocket[] = [];
		const link = new PeerLink({ url: "http://h:1", token: "t" }, () => {
			const s = new FakeSocket();
			socks.push(s);
			queueMicrotask(() => s.say({ type: "hello", protocol: 1, authRequired: true } as ServerFrame));
			return s;
		});
		await link.ensure();
		link.subscribe("s1");
		socks[0]!.close();
		expect(link.state).toBe("closed");
		await link.ensure();
		expect(socks[1]!.sent.filter((f) => f.type === "subscribe")).toEqual([{ type: "subscribe", sessionId: "s1" }]);
	});
	it("fails with a clear error when the socket closes before it opens", async () => {
		const link = new PeerLink({ url: "http://h:1", token: "t" }, () => {
			const s = new FakeSocket();
			queueMicrotask(() => s.close());
			return s;
		});
		await expect(link.ensure()).rejects.toThrow(/deviceUnreachable/);
		expect(link.state).toBe("closed");
	});
});

const agent: RuntimeInfo = { id: "claude-code", name: "Claude Code", kind: "claude-code", health: { available: true }, capabilities: { steering: true, followUpQueue: false, compaction: "manual+auto", fork: true, treeNavigation: false, rewind: true, deleteMessage: false, thinkingLevels: [], images: true, liveToolListChange: true, systemPromptReplace: "restart", contextBreakdown: false, permissionModes: ["default"], nativeTools: ["exec"] } };

const snap = (over: Partial<SessionSnapshot> = {}): SessionSnapshot => ({ id: "remote-1", name: "", cwd: "/their", messages: [], model: { provider: "p", id: "m" }, thinkingLevel: "off", availableThinkingLevels: [], isStreaming: false, queue: { steering: [], followUp: [] }, ...over }) as unknown as SessionSnapshot;

function harness(opts: { remoteId?: string } = {}) {
	const listeners = new Set<(f: ServerFrame) => void>();
	const calls: { method: string; params: any }[] = [];
	const link = {
		ensure: async () => undefined,
		onFrame: (fn: (f: ServerFrame) => void) => (listeners.add(fn), () => listeners.delete(fn)),
		subscribe: vi.fn(),
		unsubscribe: vi.fn(),
		rpc: vi.fn(async (method: string, params: any) => {
			calls.push({ method, params });
			if (method === "workspace.list") return [{ id: "w", name: "w", path: "/their" }];
			if (method === "session.create" || method === "session.open") return snap();
			if (method === "session.stats") throw new Error("no stats");
			if (method === "chat.prompt") return { disposition: "started" };
			return null;
		}),
	};
	const lender: PeerLender = { open: vi.fn(async () => ({ token: "tok", url: "http://192.168.1.2:7422/peer-mcp" })), close: vi.fn() };
	const events: any[] = [];
	const evaluate = vi.fn(async () => undefined as { block: true; reason: string } | undefined);
	const askPermission = vi.fn(async () => "allow" as string | undefined);
	const init = { cwd: "/mine", permission: { evaluate }, ui: { askPermission }, hooks: { event: (e: unknown) => events.push(e), sessionsChanged: vi.fn(), settled: vi.fn() } } as never;
	const session = new RemoteAgentSession({ id: "local-1", cwd: "/mine", agent, link: link as never, lender, init, selfName: "A-PC", reach: "http://192.168.1.9:7422", ...(opts.remoteId ? { remoteId: opts.remoteId } : {}), model: { provider: "p", id: "m" } });
	return { session, link, lender, calls, events, evaluate, askPermission, say: (f: ServerFrame) => listeners.forEach((l) => l(f)) };
}

describe("RemoteAgentSession", () => {
	it("starts the chat on the other machine with the lent folder and the chosen model", async () => {
		const h = harness();
		await h.session.start();
		expect(h.lender.open).toHaveBeenCalledWith(expect.objectContaining({ id: "peer-local-1", cwd: "/mine", reach: "http://192.168.1.9:7422" }));
		const create = h.calls.find((c) => c.method === "session.create")!;
		expect(create.params).toMatchObject({ cwd: "/their", runtime: "claude-code", model: { provider: "p", id: "m" }, peer: { name: "A-PC", url: "http://192.168.1.2:7422/peer-mcp", token: "tok" } });
		expect(create.params.agent).toBeUndefined();
		expect(h.session.nativeId).toBe("remote-1");
		expect(h.link.subscribe).toHaveBeenCalledWith("remote-1");
	});
	it("reopens an existing chat instead of creating one", async () => {
		const h = harness({ remoteId: "remote-9" });
		await h.session.start();
		expect(h.calls.map((c) => c.method)).toContain("session.open");
		expect(h.calls.map((c) => c.method)).not.toContain("session.create");
		expect(h.session.nativeId).toBe("remote-9");
	});
	it("sends prompts and aborts to the other machine", async () => {
		const h = harness();
		await h.session.start();
		await expect(h.session.prompt({ text: "hi" }, "send")).resolves.toBe("started");
		expect(h.calls.find((c) => c.method === "chat.prompt")!.params).toEqual({ sessionId: "remote-1", text: "hi" });
		await h.session.prompt({ text: "next" }, "followUp");
		expect(h.calls.filter((c) => c.method === "chat.prompt")[1]!.params.delivery).toBe("followUp");
		await h.session.abort();
		expect(h.calls.some((c) => c.method === "chat.abort")).toBe(true);
	});
	it("relays their events but keeps their permission mode out, and resolves idle when they settle", async () => {
		const h = harness();
		await h.session.start();
		h.say({ type: "event", sessionId: "other", event: { type: "agent_start" } });
		expect(h.events).toEqual([]);
		h.say({ type: "event", sessionId: "remote-1", event: { type: "agent_start" } });
		h.say({ type: "event", sessionId: "remote-1", event: { type: "permission_mode_changed", mode: "bypassPermissions" } });
		expect(h.events).toEqual([{ type: "agent_start" }]);
		expect(h.session.isStreaming).toBe(true);
		let idle = false;
		void h.session.waitForIdle().then(() => (idle = true));
		h.say({ type: "event", sessionId: "remote-1", event: { type: "agent_settled", aborted: false } });
		await new Promise((r) => setTimeout(r, 0));
		expect(idle).toBe(true);
		expect(h.session.isStreaming).toBe(false);
	});
	it("answers their permission question with this chat's user", async () => {
		const h = harness();
		await h.session.start();
		h.say({ type: "ui.request", sessionId: "remote-1", request: { id: "q1", method: "permission", kind: "plan", plan: "p" } as never });
		await new Promise((r) => setTimeout(r, 0));
		expect(h.askPermission).toHaveBeenCalled();
		expect(h.calls.find((c) => c.method === "ui.respond")!.params).toEqual({ sessionId: "remote-1", requestId: "q1", response: { value: "allow" } });
	});
	it("cancels any other question it cannot show", async () => {
		const h = harness();
		await h.session.start();
		h.say({ type: "ui.request", sessionId: "remote-1", request: { id: "q2", method: "select", title: "t", options: [] } as never });
		await new Promise((r) => setTimeout(r, 0));
		expect(h.calls.find((c) => c.method === "ui.respond")!.params.response).toEqual({ cancelled: true });
	});
	it("takes the lent folder back if the chat could not start", async () => {
		const h = harness();
		h.link.rpc.mockImplementationOnce(async () => [] as never);
		await expect(h.session.start()).rejects.toThrow(/deviceNoWorkspace/);
	});
});

describe("peerGuard", () => {
	it("asks the chat's gate with the right read-only flag and passes its refusal back", async () => {
		const evaluate = vi.fn(async (c: { toolName: string }) => (c.toolName === "bash" ? { block: true as const, reason: "no" } : undefined));
		const guard = peerGuard({ evaluate } as never, () => "/mine");
		expect(await guard({ name: "read", args: { path: "a" }, toolCallId: "1" })).toEqual({ allow: true });
		expect(evaluate.mock.calls[0]![0]).toMatchObject({ toolName: "read", readOnly: true, cwd: "/mine" });
		expect(await guard({ name: "bash", args: { command: "rm -rf" }, toolCallId: "2" })).toEqual({ allow: false, reason: "no" });
		expect(evaluate.mock.calls[1]![0]).toMatchObject({ readOnly: false });
	});
});

describe("RemoteAgentSession limits of a share", () => {
	it("does not fail when the share may not change the thinking level", async () => {
		const h = harness();
		await h.session.start();
		h.link.rpc.mockImplementationOnce(async () => {
			throw new Error("shareForbidden");
		});
		await expect(h.session.setThinking("high")).resolves.toBeUndefined();
	});
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Devices, infoOf } from "../src/agent/remote/devices.ts";

describe("Devices", () => {
	const file = () => join(mkdtempSync(join(tmpdir(), "dev-")), "devices.json");
	const cred = { id: "d1", name: "Lee", url: "http://h:1", token: "tok" };

	it("keeps the list across a restart and never shows the token to clients", async () => {
		const f = file();
		const a = new Devices(f);
		await a.replace([cred, { id: "", name: "bad", url: "x", token: "t" }]);
		const b = new Devices(f);
		await b.load();
		expect(b.list()).toEqual([cred]);
		expect(infoOf(cred, "online")).toEqual({ id: "d1", name: "Lee", state: "online" });
	});
	it("reports a device it cannot reach as offline instead of failing", async () => {
		const d = new Devices(file(), () => {
			const s = new FakeSocket();
			queueMicrotask(() => s.close());
			return s;
		});
		await d.replace([cred]);
		expect(await d.agentsOf("d1")).toEqual({ state: "offline", agents: [] });
		await expect(Promise.resolve().then(() => d.link("nope"))).rejects.toThrow(/deviceNotFound/);
	});
	it("lists only the usable non-PI agents of a device, and drops its link when the credential changes", async () => {
		const sockets: FakeSocket[] = [];
		const d = new Devices(file(), () => {
			const s = new FakeSocket();
			sockets.push(s);
			s.send = (data: string) => {
				const f = JSON.parse(data);
				if (f.type === "auth") queueMicrotask(() => s.say({ type: "auth_ok" }));
				if (f.type === "rpc")
					queueMicrotask(() => s.say({ type: "response", id: f.id, ok: true, data: [agent, { ...agent, id: "codex", kind: "codex", health: { available: false } }, { ...agent, id: "pi", kind: "pi" }] }));
			};
			queueMicrotask(() => s.say({ type: "hello", protocol: 1, authRequired: true } as ServerFrame));
			return s;
		});
		await d.replace([cred]);
		const first = await d.agentsOf("d1");
		expect(first.state).toBe("online");
		expect(first.agents.map((a) => a.id)).toEqual(["claude-code"]);
		await d.replace([{ ...cred, token: "new" }]);
		expect(sockets[0]!.closed).toBe(true);
	});
});
